// @ts-nocheck
/**
 * Vídeos da central de ajuda que vêm com o repositório (22/12/2026):
 * database/dados/ajuda/videos/<slug>.mp4 + .vtt, publicados pelo ajuda:importar no boot.
 *
 *   cd backend/build && (env do banco) npx tsx ../scripts/testar_ajuda_videos_pasta.ts
 *   (API rodando em 3399 com o mesmo banco e STORAGE_DRIVER=local)
 *
 * SÓ EM BANCO DESCARTÁVEL.
 */
import pg from 'pg'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, copyFileSync, readdirSync, existsSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const API = process.env.API || 'http://127.0.0.1:3399'
const banco = process.env.DB_DATABASE || ''
if (!/(_teste|_test|_e\d+)$/.test(banco)) {
  console.error(`Banco "${banco}" não parece descartável.`)
  process.exit(2)
}
const pool = new pg.Pool({
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 5432),
  user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD || undefined,
  database: banco,
})
const um = async (sql: string, p: unknown[] = []) => (await pool.query(sql, p)).rows[0]
let falhas = 0
let total = 0
function ck(nome: string, ok: boolean, extra = '') {
  total++
  console.log((ok ? '  OK    ' : '  FALHA ') + nome + (extra ? ` -> ${extra}` : ''))
  if (!ok) falhas++
}
function cpfCom(base9: string) {
  const d = base9.split('').map(Number)
  for (const t of [9, 10]) {
    let s = 0
    for (let i = 0; i < t; i++) s += d[i] * (t + 1 - i)
    d.push(((s * 10) % 11) % 10)
  }
  return d.join('')
}
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')

function importar(pasta: string, ...extra: string[]): { codigo: number; saida: string } {
  try {
    const saida = execFileSync('node', ['ace', 'ajuda:importar', `--pasta=${pasta}`, ...extra], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return { codigo: 0, saida }
  } catch (e: any) {
    return { codigo: e.status ?? 1, saida: String(e.stdout ?? '') + String(e.stderr ?? '') }
  }
}
async function chamar(metodo: string, caminho: string, token?: string | null, corpo?: unknown) {
  const r = await fetch(`${API}${caminho}`, {
    method: metodo,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
  })
  const t = await r.text()
  let body: any = t
  try {
    body = t ? JSON.parse(t) : null
  } catch {}
  return { status: r.status, body }
}
const ativo = (slug: string) => um(`SELECT id, sha256, enviado_por, legenda_vtt, duracao_s, chave FROM ajuda_videos WHERE artigo_slug = $1 AND ativo`, [slug])
const quantos = async (slug: string) => Number((await um(`SELECT count(*)::int n FROM ajuda_videos WHERE artigo_slug = $1`, [slug])).n)

const SAIDA = '/home/claude/tutoriais/saida'
const ORIG = join(process.cwd(), '..', 'database', 'dados', 'ajuda')

async function main() {
  // Pasta de teste: os artigos do repositório + uma pasta videos/ montada aqui.
  const pasta = mkdtempSync(join(tmpdir(), 'ajuda-videos-'))
  for (const n of readdirSync(ORIG).filter((n) => n.endsWith('.md'))) copyFileSync(join(ORIG, n), join(pasta, n))
  const vids = join(pasta, 'videos')
  mkdirSync(vids)
  for (const s of ['cid10-na-avaliacao', 'receita']) {
    copyFileSync(join(SAIDA, `${s}.mp4`), join(vids, `${s}.mp4`))
    copyFileSync(join(SAIDA, `${s}.vtt`), join(vids, `${s}.vtt`))
  }
  copyFileSync(join(SAIDA, 'teleconsulta.mp4'), join(vids, 'artigo-que-nao-existe.mp4'))
  writeFileSync(join(vids, 'atestado.mp4'), 'isto não é um vídeo')
  writeFileSync(join(vids, 'Nome Errado.mp4'), readFileSync(join(SAIDA, 'receita.mp4')))
  const shaCid = sha(readFileSync(join(vids, 'cid10-na-avaliacao.mp4')))
  const shaRec = sha(readFileSync(join(vids, 'receita.mp4')))

  // Começa sem vídeo nesses artigos (o banco pode ter vídeo de outra rodada).
  await pool.query(`DELETE FROM ajuda_videos WHERE artigo_slug = ANY($1)`, [['cid10-na-avaliacao', 'receita', 'atestado']])

  console.log('\n[1] Primeira carga publica os vídeos da pasta')
  const n0 = { cid: await quantos('cid10-na-avaliacao'), rec: await quantos('receita') }
  let r = importar(pasta)
  ck('a carga termina bem mesmo com vídeos com problema', r.codigo === 0, `código ${r.codigo}`)
  ck('log lista os publicados', /Vídeos publicados \(2\): cid10-na-avaliacao, receita/.test(r.saida), r.saida.split('\n').filter((l) => /Vídeo/.test(l)).join(' | '))
  ck('log avisa do artigo que não existe', /artigo-que-nao-existe\.mp4 não publicado: Não existe artigo/.test(r.saida))
  ck('log avisa do arquivo que não é MP4', /atestado\.mp4 não publicado: O arquivo não é um MP4/.test(r.saida))
  ck('log avisa do nome fora do padrão', /Nome Errado\.mp4 não publicado/.test(r.saida))
  let a = await ativo('cid10-na-avaliacao')
  ck('vídeo do CID ativo, com o conteúdo do arquivo', a?.sha256 === shaCid)
  ck('publicado pelo sistema (enviado_por vazio)', a && a.enviado_por === null)
  ck('com a legenda do .vtt', a?.legenda_vtt?.startsWith('WEBVTT') && a.legenda_vtt.includes('-->'))
  ck('com a duração lida do MP4', Math.abs(Number(a?.duracao_s) - 51.4) < 0.2, String(a?.duracao_s))
  ck('o arquivo está no storage', existsSync(join(process.env.STORAGE_LOCAL_DIR || '', a?.chave || 'x')))
  ck('receita também', (await ativo('receita'))?.sha256 === shaRec)
  ck('um registro novo por artigo', (await quantos('cid10-na-avaliacao')) === n0.cid + 1 && (await quantos('receita')) === n0.rec + 1)
  ck('atestado continua sem vídeo', !(await ativo('atestado')))
  ck('os artigos continuam carregados', Number((await um(`SELECT count(*)::int n FROM ajuda_artigos WHERE ativo`)).n) === readdirSync(pasta).filter((n) => n.endsWith('.md')).length)

  console.log('\n[2] Rodar de novo não sobe nada')
  r = importar(pasta)
  ck('nenhum publicado', !/Vídeos publicados/.test(r.saida))
  ck('diz que já estavam publicados', /2 vídeo\(s\) já publicados/.test(r.saida), r.saida.split('\n').filter((l) => /vídeo/i.test(l)).join(' | '))
  ck('sem registro novo', (await quantos('cid10-na-avaliacao')) === n0.cid + 1)

  console.log('\n[3] Só a legenda mudou')
  const idRec = (await ativo('receita')).id
  appendFileSync(join(vids, 'receita.vtt'), '\n99\n00:00:40.000 --> 00:00:41.000\nLegenda nova do teste.\n')
  r = importar(pasta)
  const rec = await ativo('receita')
  ck('legenda atualizada no mesmo vídeo', rec.id === idRec && rec.legenda_vtt.includes('Legenda nova do teste.'), r.saida.split('\n').filter((l) => /Legenda/.test(l)).join(' | '))

  console.log('\n[4] Vídeo trocado à mão no admin não é desfeito no próximo deploy')
  const adm = (await chamar('POST', '/api/auth/login', null, { email: 'dono@medbula.teste', password: 'Plataforma-Bula-2026!x' })).body.token
  const outro = readFileSync(join(SAIDA, 'pedido-de-exames.mp4'))
  const f = new FormData()
  f.append('video', new Blob([outro], { type: 'video/mp4' }), 'cid10-na-avaliacao.mp4')
  const up = await fetch(`${API}/api/admin/ajuda/videos/cid10-na-avaliacao`, { method: 'POST', headers: { Authorization: `Bearer ${adm}`, Accept: 'application/json' }, body: f })
  ck('admin troca o vídeo', up.status === 200, String(up.status))
  ck('o ativo é o do admin', (await ativo('cid10-na-avaliacao'))?.sha256 === sha(outro))
  r = importar(pasta)
  ck('depois da carga, continua o do admin', (await ativo('cid10-na-avaliacao'))?.sha256 === sha(outro))
  ck('e a carga não sobe o do repositório de novo', !/Vídeos publicados/.test(r.saida))
  ck('o log diz que manteve o do admin', /Mantido o vídeo trocado ou retirado no admin: cid10-na-avaliacao/.test(r.saida))

  console.log('\n[5] Arquivo novo no repositório substitui o vídeo ativo')
  const novo = readFileSync(join(SAIDA, 'agendar-consulta.mp4'))
  writeFileSync(join(vids, 'cid10-na-avaliacao.mp4'), novo)
  const antes = await quantos('cid10-na-avaliacao')
  r = importar(pasta)
  ck('publicado', /Vídeos publicados \(1\): cid10-na-avaliacao/.test(r.saida))
  ck('o ativo é o arquivo novo', (await ativo('cid10-na-avaliacao'))?.sha256 === sha(novo))
  ck('o anterior fica guardado', (await quantos('cid10-na-avaliacao')) === antes + 1)
  ck('só um ativo', Number((await um(`SELECT count(*)::int n FROM ajuda_videos WHERE artigo_slug = 'cid10-na-avaliacao' AND ativo`)).n) === 1)

  console.log('\n[5b] Voltar o arquivo a uma versão anterior (git revert) volta o vídeo')
  writeFileSync(join(vids, 'cid10-na-avaliacao.mp4'), readFileSync(join(SAIDA, 'cid10-na-avaliacao.mp4')))
  r = importar(pasta)
  ck('a versão anterior volta ao ar', (await ativo('cid10-na-avaliacao'))?.sha256 === shaCid, r.saida.split('\n').filter((l) => /cid10/.test(l)).join(' | '))

  console.log('\n[5c] Vídeo tirado no admin não volta no próximo deploy')
  const del = await fetch(`${API}/api/admin/ajuda/videos/cid10-na-avaliacao`, { method: 'DELETE', headers: { Authorization: `Bearer ${adm}`, Accept: 'application/json' } })
  ck('admin tira o vídeo', del.status === 200, String(del.status))
  r = importar(pasta)
  ck('continua sem vídeo depois da carga', !(await ativo('cid10-na-avaliacao')))
  ck('e o log diz que manteve a escolha do admin', /Mantido o vídeo trocado ou retirado no admin: cid10-na-avaliacao/.test(r.saida))

  console.log('\n[6] O vídeo publicado pelo deploy chega ao médico')
  const S = String(Date.now()).slice(-6)
  const em = `vid${S}@teste.local`
  const cl = await chamar('POST', '/api/admin/clinics', adm, {
    clinic: { name: 'Consultório Vídeo', plan: 'consultorio' },
    initialUser: { fullName: 'Médica do Vídeo', email: em, password: 'senha-do-medico-1', cpf: cpfCom(`8${S}12`.slice(0, 9)), crm: `8${S.slice(-4)}`, crmUf: 'MG' },
  })
  if (cl.status !== 201) throw new Error('conta: ' + JSON.stringify(cl.body))
  const med = (await chamar('POST', '/api/auth/login', null, { email: em, password: 'senha-do-medico-1' })).body.token
  const art = await chamar('GET', '/api/ajuda/artigos/receita/video', med)
  const url = art.body?.data?.url
  ck('o artigo traz o vídeo', !!url, JSON.stringify(art.body ?? null).slice(0, 120))
  if (url) {
    const bytes = Buffer.from(await (await fetch(url.startsWith('http') ? url : API + url)).arrayBuffer())
    ck('e o arquivo servido é o do repositório', sha(bytes) === shaRec)
  }

  console.log('\n[7] --sem-videos e artigo inválido')
  writeFileSync(join(vids, 'receita.mp4'), readFileSync(join(SAIDA, 'horarios-da-rede.mp4')))
  r = importar(pasta, '--sem-videos')
  ck('--sem-videos não mexe nos vídeos', !/Vídeo/.test(r.saida) && (await ativo('receita'))?.sha256 === shaRec)
  // O link quebrado vai no corpo (antes da primeira seção): o fim do arquivo é o roteiro do vídeo.
  const atestado = readFileSync(join(pasta, 'atestado.md'), 'utf8')
  writeFileSync(join(pasta, 'atestado.md'), atestado.replace('\n## ', '\nVeja [nada](/ajuda/artigo-fantasma).\n\n## '))
  r = importar(pasta)
  ck('artigo inválido para a carga (código 1)', r.codigo === 1)
  ck('e nenhum vídeo sobe nessa carga', (await ativo('receita'))?.sha256 === shaRec)

  // Volta o banco ao estado dos artigos do repositório.
  importar(ORIG, '--sem-videos')
  console.log(`\n${total - falhas}/${total}`)
  await pool.end()
  if (falhas) process.exit(1)
}
main().catch(async (e) => {
  console.error(e)
  await pool.end()
  process.exit(1)
})
