import { randomUUID, createHmac, timingSafeEqual, createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import db from '@adonisjs/lucid/services/db'
import env from '#start/env'
import { storage } from '#services/storage_service'

/**
 * Vídeos da central de ajuda. Ficam no mesmo bucket dos arquivos do med.bula,
 * em ajuda/videos/<slug>/<uuid>.mp4 (não é dado de paciente: é tela com dados
 * de demonstração). A legenda (WebVTT) fica no banco.
 *
 * Entrega: no S3, URL assinada de 15 min (o <video> não manda o token de
 * login). Sem S3 (dev), uma URL do próprio backend com validade e assinatura
 * HMAC, servida com Range para o player poder pular.
 */

export class VideoInvalido extends Error {
  constructor(
    public status: number,
    mensagem: string,
    public code: string
  ) {
    super(mensagem)
  }
}

export const VIDEO_MAX_BYTES = 20 * 1024 * 1024

/** Lê a duração do MP4 (caixa mvhd). null se não achar. */
export function duracaoMp4(buf: Buffer): number | null {
  const i = buf.indexOf('mvhd', 0, 'latin1')
  if (i < 4) return null
  const versao = buf[i + 4]
  try {
    if (versao === 1) {
      const escala = buf.readUInt32BE(i + 4 + 4 + 16)
      const dur = Number(buf.readBigUInt64BE(i + 4 + 4 + 16 + 4))
      return escala ? dur / escala : null
    }
    const escala = buf.readUInt32BE(i + 4 + 4 + 8)
    const dur = buf.readUInt32BE(i + 4 + 4 + 8 + 4)
    return escala ? dur / escala : null
  } catch {
    return null
  }
}

/** Confere que é MP4 de verdade (caixa ftyp no começo). */
export function pareceMp4(buf: Buffer): boolean {
  return buf.length > 12 && buf.toString('latin1', 4, 8) === 'ftyp'
}

/** Legenda WebVTT aceitável (tamanho, cabeçalho, sem nada que pareça HTML ativo). */
export function limparVtt(bruto: string | null | undefined): string | null {
  if (bruto == null) return null
  const t = String(bruto).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim()
  if (!t) return null
  if (!t.startsWith('WEBVTT')) throw new VideoInvalido(422, 'A legenda precisa ser um arquivo WebVTT (.vtt).', 'LEGENDA')
  if (t.length > 50000) throw new VideoInvalido(422, 'Legenda grande demais.', 'LEGENDA')
  if (/<\s*(script|iframe|img|a\s)/i.test(t)) throw new VideoInvalido(422, 'A legenda tem marcação não aceita.', 'LEGENDA')
  return t + '\n'
}

/** `userId` null = publicado pelo sistema (vídeo que veio com o deploy, em database/dados/ajuda/videos). */
export async function enviarVideo(slug: string, video: Buffer, legenda: string | null, userId: number | null) {
  const artigo = (await db.rawQuery(`SELECT slug FROM ajuda_artigos WHERE slug = ?`, [slug])).rows[0]
  if (!artigo) throw new VideoInvalido(404, `Não existe artigo "${slug}".`, 'ARTIGO')
  if (!pareceMp4(video)) throw new VideoInvalido(422, 'O arquivo não é um MP4.', 'VIDEO_FORMATO')
  if (video.length > VIDEO_MAX_BYTES) throw new VideoInvalido(413, 'Vídeo acima de 20 MB.', 'VIDEO_GRANDE')
  const vtt = limparVtt(legenda)
  const duracao = duracaoMp4(video)
  if (duracao != null && (duracao <= 0 || duracao > 900)) throw new VideoInvalido(422, 'Vídeo com duração inválida (máximo 15 min).', 'VIDEO_DURACAO')

  const chave = `ajuda/videos/${slug}/${randomUUID()}.mp4`
  const salvo = await storage().put(chave, video, { contentType: 'video/mp4' })
  await db.transaction(async (trx) => {
    // Trava o artigo para dois envios simultâneos não deixarem dois vídeos ativos.
    await trx.rawQuery(`SELECT 1 FROM ajuda_artigos WHERE slug = ? FOR UPDATE`, [slug])
    await trx.rawQuery(`UPDATE ajuda_videos SET ativo = false, substituido_em = now() WHERE artigo_slug = ? AND ativo`, [slug])
    await trx.rawQuery(
      `INSERT INTO ajuda_videos (artigo_slug, chave, bytes, sha256, duracao_s, legenda_vtt, enviado_por) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [slug, chave, salvo.size, salvo.sha256, duracao == null ? null : Math.round(duracao * 100) / 100, vtt, userId] as any[]
    )
  })
  return { slug, bytes: salvo.size, duracao, legenda: !!vtt }
}

export type ResultadoPasta = {
  publicados: string[]
  legendas: string[]
  iguais: number
  doAdmin: string[]
  erros: Array<{ arquivo: string; motivo: string }>
}

/**
 * Publica os vídeos que vêm com o repositório (`<slug>.mp4` e, se houver, `<slug>.vtt`),
 * pelo mesmo caminho do envio do admin. Roda no boot, depois dos artigos.
 *
 * - Mesmo conteúdo (sha256) do vídeo ativo: nada a fazer (só a legenda, se mudou no repositório).
 * - Conteúdo que nunca foi publicado para o artigo: publica e substitui o ativo.
 * - Conteúdo que já foi publicado antes (ex.: o vídeo voltou a uma versão anterior no git):
 *   publica de novo só se o ativo também veio do repositório. Se alguém trocou ou tirou o
 *   vídeo no admin, a escolha do admin fica (volta em `doAdmin`).
 * - Erro num vídeo (artigo inexistente, não é MP4, grande demais, S3 fora) não para os outros
 *   nem a carga dos artigos; volta em `erros` para o log, e a integridade mostra o que faltou.
 */
export async function publicarVideosDaPasta(pasta: string): Promise<ResultadoPasta> {
  const r: ResultadoPasta = { publicados: [], legendas: [], iguais: 0, doAdmin: [], erros: [] }
  const nomes = (await fs.readdir(pasta).catch(() => [] as string[])).filter((n) => n.endsWith('.mp4')).sort()
  for (const nome of nomes) {
    const slug = nome.slice(0, -4)
    try {
      if (!/^[a-z0-9-]+$/.test(slug)) throw new VideoInvalido(422, 'Nome do arquivo precisa ser <slug>.mp4.', 'NOME')
      const video = await fs.readFile(path.join(pasta, nome))
      const bruta = await fs.readFile(path.join(pasta, `${slug}.vtt`), 'utf8').catch(() => null)
      const legenda = limparVtt(bruta)
      const sha = createHash('sha256').update(video).digest('hex')
      const ativo = (
        await db.rawQuery(`SELECT id, sha256, enviado_por, legenda_vtt FROM ajuda_videos WHERE artigo_slug = ? AND ativo`, [slug])
      ).rows[0]
      if (ativo && ativo.sha256 === sha) {
        if (legenda && legenda !== ativo.legenda_vtt) {
          await db.rawQuery(`UPDATE ajuda_videos SET legenda_vtt = ? WHERE id = ?`, [legenda, ativo.id])
          r.legendas.push(slug)
        } else r.iguais++
        continue
      }
      const jaVisto = (await db.rawQuery(`SELECT 1 FROM ajuda_videos WHERE artigo_slug = ? AND sha256 = ? LIMIT 1`, [slug, sha])).rows[0]
      if (jaVisto && !(ativo && ativo.enviado_por === null)) {
        r.doAdmin.push(slug)
        continue
      }
      await enviarVideo(slug, video, legenda, null)
      r.publicados.push(slug)
    } catch (e: any) {
      r.erros.push({ arquivo: nome, motivo: e instanceof VideoInvalido ? e.message : String(e?.message ?? e) })
    }
  }
  return r
}

const shaDaPasta = new Map<string, { chave: string; sha: string }>()

/**
 * Vídeos da pasta do repositório que deviam estar no ar e não estão (para a integridade):
 * o ativo do artigo não é o arquivo do repositório e não foi o admin que trocou ou tirou.
 * Guarda o sha256 por nome+tamanho+data, para não reler 80 MB a cada varredura.
 */
export async function videosDaPastaNaoPublicados(pasta: string): Promise<string[]> {
  const nomes = (await fs.readdir(pasta).catch(() => [] as string[])).filter((n) => n.endsWith('.mp4')).sort()
  const faltam: string[] = []
  for (const nome of nomes) {
    const slug = nome.slice(0, -4)
    const arq = path.join(pasta, nome)
    const st = await fs.stat(arq).catch(() => null)
    if (!st) continue
    const chave = `${st.size}:${st.mtimeMs}`
    let c = shaDaPasta.get(arq)
    if (!c || c.chave !== chave) {
      c = { chave, sha: createHash('sha256').update(await fs.readFile(arq)).digest('hex') }
      shaDaPasta.set(arq, c)
    }
    const v = (
      await db.rawQuery(
        `SELECT bool_or(ativo AND sha256 = ?) AS no_ar, bool_or(sha256 = ?) AS visto,
                bool_or(ativo AND enviado_por IS NULL) AS ativo_do_repo
           FROM ajuda_videos WHERE artigo_slug = ?`,
        [c.sha, c.sha, slug]
      )
    ).rows[0]
    if (v?.no_ar) continue
    if (v?.visto && !v?.ativo_do_repo) continue // decisão do admin
    faltam.push(slug)
  }
  return faltam
}

/** Tira o vídeo do artigo (o arquivo continua no bucket, que tem versões). */
export async function retirarVideo(slug: string): Promise<boolean> {
  const r = await db.rawQuery(`UPDATE ajuda_videos SET ativo = false, substituido_em = now() WHERE artigo_slug = ? AND ativo`, [slug])
  return (r.rowCount ?? 0) > 0
}

function assinar(id: number, validade: number): string {
  return createHmac('sha256', env.get('APP_KEY')).update(`ajuda-video.${id}.${validade}`).digest('hex').slice(0, 32)
}

/** Confere a URL assinada do backend (driver local). */
export function conferirAssinatura(id: number, validade: number, ass: string): boolean {
  if (!Number.isFinite(validade) || validade < Date.now() / 1000) return false
  const certo = Buffer.from(assinar(id, validade))
  const veio = Buffer.from(String(ass ?? ''))
  return certo.length === veio.length && timingSafeEqual(certo, veio)
}

/** URL para o player e a legenda do vídeo ativo do artigo. */
/** URL do S3 (absoluta) ou do backend (relativa, a tela põe o endereço da API na frente). */
export async function videoDoArtigo(slug: string) {
  const v = (
    await db.rawQuery(`SELECT id, chave, duracao_s, legenda_vtt FROM ajuda_videos WHERE artigo_slug = ? AND ativo`, [slug])
  ).rows[0]
  if (!v) return null
  let url = await storage().signedUrl(v.chave, { expiresInSeconds: 900 })
  if (!url) {
    const validade = Math.floor(Date.now() / 1000) + 900
    url = `/api/public/ajuda/videos/${v.id}?ate=${validade}&ass=${assinar(Number(v.id), validade)}`
  }
  return {
    url,
    duracao: v.duracao_s == null ? null : Number(v.duracao_s),
    legenda: v.legenda_vtt as string | null,
    expiraEmS: 900,
    // Muda quando o vídeo muda: o player usa para não reaproveitar cache velho.
    versao: createHash('sha256').update(v.chave).digest('hex').slice(0, 12),
  }
}

/** Arquivo do vídeo (driver local) e o tamanho, para responder com Range. */
export async function arquivoDoVideo(id: number): Promise<Buffer | null> {
  const v = (await db.rawQuery(`SELECT chave FROM ajuda_videos WHERE id = ?`, [id])).rows[0]
  if (!v) return null
  return storage().get(v.chave)
}
