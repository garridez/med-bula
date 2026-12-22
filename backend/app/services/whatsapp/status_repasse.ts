import { createHmac, timingSafeEqual } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import { anotarFalha } from '#services/integridade/falhas'

/**
 * Status de entrega repassados pelo bula.
 *
 * O webhook da Meta é um só por app e mora no bula. Toda mensagem do med.bula
 * sai com biz_opaque_callback_data = 'medbula:<id do envio>'; o bula, ao ver
 * esse prefixo num status, repassa para POST /api/webhooks/whatsapp/status
 * (job na fila do bula, com novas tentativas).
 *
 * Assinatura: cabeçalho `X-MedBula-Assinatura: t=<unix>,v1=<hex>`, com
 *   chave = HMAC-SHA256(WHATSAPP_TOKEN, 'medbula-status-v1')  (hex)
 *   v1    = HMAC-SHA256(chave, `${t}.${corpo cru}`)          (hex)
 * O token é o mesmo nos dois sistemas (mesma conta da Meta), então não há
 * segredo novo para configurar. Trocou o token num lado, troque no outro.
 * Diferença de relógio aceita: 5 minutos.
 */

export const TOLERANCIA_S = 300
const ROTULO_CHAVE = 'medbula-status-v1'

export function chaveRepasse(token: string): string {
  return createHmac('sha256', token).update(ROTULO_CHAVE).digest('hex')
}

export function assinar(token: string, t: number, corpo: string): string {
  return createHmac('sha256', chaveRepasse(token)).update(`${t}.${corpo}`).digest('hex')
}

export function assinaturaValida(
  cabecalho: string | null | undefined,
  corpo: string,
  token: string,
  agora = Math.floor(Date.now() / 1000)
): boolean {
  if (!cabecalho || !token) return false
  const partes = Object.fromEntries(
    String(cabecalho)
      .split(',')
      .map((p) => p.trim().split('='))
      .filter((kv) => kv.length === 2)
  ) as Record<string, string>
  const t = Number(partes.t)
  const v1 = partes.v1 ?? ''
  if (!Number.isInteger(t) || Math.abs(agora - t) > TOLERANCIA_S) return false
  if (!/^[0-9a-f]{64}$/.test(v1)) return false
  const esperado = Buffer.from(assinar(token, t, corpo), 'hex')
  const recebido = Buffer.from(v1, 'hex')
  return esperado.length === recebido.length && timingSafeEqual(esperado, recebido)
}

export interface StatusRepassado {
  envio: string
  wamid?: string | null
  status: string
  timestamp?: string | number | null
  erros?: { code?: number | string | null; title?: string | null }[] | null
}

const MAPA: Record<string, { status: string; coluna: string; de: string[] }> = {
  sent: { status: 'enviado', coluna: 'enviado_em', de: ['criado', 'incerto', 'aceito'] },
  delivered: {
    status: 'entregue',
    coluna: 'entregue_em',
    de: ['criado', 'incerto', 'aceito', 'enviado'],
  },
  read: {
    status: 'lido',
    coluna: 'lido_em',
    de: ['criado', 'incerto', 'aceito', 'enviado', 'entregue'],
  },
  failed: { status: 'falhou', coluna: 'falhou_em', de: ['criado', 'incerto', 'aceito', 'enviado'] },
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type ResultadoStatus = 'aplicado' | 'complementado' | 'ignorado' | 'desconhecido'

/**
 * Aplica um status. Fora de ordem (lido antes de entregue) não volta o status:
 * só preenche a hora que faltava. wamid diferente do gravado é ignorado.
 */
export async function aplicarStatus(s: StatusRepassado): Promise<ResultadoStatus> {
  const envio = String(s.envio ?? '').replace(/^medbula:/, '')
  const regra = MAPA[String(s.status ?? '')]
  if (!regra) return 'ignorado'
  if (regra.status === 'falhou') {
    // Falha de entrega (depois do "aceito"): também vai para a tela de integridade.
    const tipo = /^([a-z_]{1,30}):(\d{1,12})$/.exec(envio)
    const erro = (s.erros ?? [])[0] ?? null
    anotarFalha({
      servico: 'whatsapp',
      operacao: `entrega ${tipo ? tipo[1] : UUID.test(envio) ? 'documento' : 'mensagem'}`,
      codigo: erro?.code ?? null,
      mensagem: String(erro?.title || 'Falha na entrega informada pela Meta'),
      ref: tipo ? `${tipo[1]}:${tipo[2]}` : UUID.test(envio) ? `documento:${envio.toLowerCase()}` : null,
    })
  }
  // Oferta de consulta ao médico (etapa 4): 'oferta:<id>'.
  const oferta = /^oferta:(\d{1,12})$/.exec(envio)
  if (oferta) return aplicarStatusOferta(Number(oferta[1]), s, regra.status)
  // Código de acesso do paciente: não há onde gravar; a falha vai para o log.
  if (/^codigo:\d{1,12}$/.test(envio)) {
    if (regra.status === 'falhou') {
      logger.warn({ envio, erro: (s.erros ?? [])[0] ?? null }, '[paciente] código de acesso não entregue')
    }
    return 'ignorado'
  }
  // Link da sala de vídeo (0045): 'sala:<id>'. Mesma regra dos documentos.
  const sala = /^sala:(\d{1,12})$/.exec(envio)
  if (sala) return aplicarNaTabela('tele_sala_envios', Number(sala[1]), s, regra)
  // Convite à rede (0049): 'convite:<id do envio>'.
  const convite = /^convite:(\d{1,12})$/.exec(envio)
  if (convite) return aplicarNaTabela('tele_convite_envios', Number(convite[1]), s, regra)
  if (!UUID.test(envio)) return 'ignorado'
  return aplicarNaTabela('document_envios', envio, s, regra)
}

/**
 * Aplica o status numa tabela de envios com o desenho de 0035 (document_envios
 * e tele_sala_envios). O nome da tabela vem só desta lista fixa.
 */
async function aplicarNaTabela(
  tabela: 'document_envios' | 'tele_sala_envios' | 'tele_convite_envios',
  envio: string | number,
  s: StatusRepassado,
  regra: { status: string; coluna: string; de: string[] }
): Promise<ResultadoStatus> {
  const wamid = s.wamid ? String(s.wamid).slice(0, 200) : null
  const ts = Number(s.timestamp)
  const quando = Number.isFinite(ts) && ts > 1_500_000_000 ? ts : Math.floor(Date.now() / 1000)
  const erro = (s.erros ?? [])[0] ?? null
  const erroCodigo = erro && Number.isFinite(Number(erro.code)) ? Number(erro.code) : null
  const erroTitulo =
    regra.status === 'falhou'
      ? String(erro?.title || 'Falha na entrega informada pela Meta').slice(0, 290)
      : null

  const existe = await db.rawQuery(`SELECT wamid FROM ${tabela} WHERE id = ?`, [envio])
  if (!existe.rows.length) return 'desconhecido'
  const wamidGravado = existe.rows[0].wamid as string | null
  if (wamid && wamidGravado && wamid !== wamidGravado) return 'ignorado'

  const coluna = regra.coluna // vem do MAPA fixo, nunca do payload
  const sets = [`status = ?`, `wamid = COALESCE(wamid, ?)`, `${coluna} = to_timestamp(?)`]
  const valores: unknown[] = [regra.status, wamid, quando]
  if (regra.status === 'falhou') {
    sets.push('erro_codigo = ?', 'erro_titulo = ?')
    valores.push(erroCodigo, erroTitulo)
  }
  const u = await db.rawQuery(
    `UPDATE ${tabela} SET ${sets.join(', ')}
      WHERE id = ? AND status = ANY(?::text[])`,
    [...valores, envio, regra.de]
  )
  if (u.rowCount) return 'aplicado'

  // Já está à frente (ou encerrado): só completa a hora deste passo, se faltar.
  if (regra.status !== 'falhou') {
    const c = await db.rawQuery(
      `UPDATE ${tabela}
          SET ${coluna} = COALESCE(${coluna}, to_timestamp(?)), wamid = COALESCE(wamid, ?)
        WHERE id = ? AND ${coluna} IS NULL AND status NOT IN ('erro_envio', 'falhou')`,
      [quando, wamid, envio]
    )
    if (c.rowCount) return 'complementado'
  }
  return 'ignorado'
}

/** Mesma ordem dos documentos: o status só anda para a frente. */
async function aplicarStatusOferta(id: number, s: StatusRepassado, novo: string): Promise<ResultadoStatus> {
  const de = MAPA[String(s.status)]!.de
  const wamid = s.wamid ? String(s.wamid).slice(0, 200) : null
  const atual = (await db.rawQuery('SELECT wamid FROM tele_ofertas WHERE id = ?', [id])).rows[0]
  if (!atual) return 'desconhecido'
  if (wamid && atual.wamid && wamid !== atual.wamid) return 'ignorado'
  const u = await db.rawQuery(
    `UPDATE tele_ofertas SET envio_status = ?, wamid = COALESCE(wamid, ?)
      WHERE id = ? AND envio_status = ANY(?::text[])`,
    [novo, wamid, id, de]
  )
  return u.rowCount ? 'aplicado' : 'ignorado'
}
