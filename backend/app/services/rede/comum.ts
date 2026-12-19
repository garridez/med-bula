import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import type { HttpContext } from '@adonisjs/core/http'

/**
 * Peças comuns da rede (consulta avulsa).
 */

export type Ator = 'medico' | 'admin' | 'sistema' | 'paciente' | 'efi'

/** Erro com status HTTP e mensagem para a tela. */
export class RedeErro extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
    public extra: Record<string, unknown> = {}
  ) {
    super(message)
  }
}

/**
 * Diz ao banco quem está agindo nesta transação: os gatilhos gravam a trilha
 * (tele_eventos, tele_medico_eventos) e conferem quem pode decidir o quê.
 */
export async function comoAtor(trx: TransactionClientContract, ator: Ator, atorId: number | null, motivo?: string | null) {
  await trx.rawQuery(
    `SELECT set_config('tele.ator_tipo', ?, true), set_config('tele.ator_id', ?, true), set_config('tele.motivo', ?, true)`,
    [ator, atorId == null ? '' : String(atorId), (motivo ?? '').slice(0, 300)]
  )
}

/**
 * Mensagem de um RAISE EXCEPTION dos gatilhos da rede, pronta para a tela
 * ("tele_medicos: enviar para análise exige ..." vira "Enviar para análise
 * exige ..."). Null quando o erro não veio de um gatilho da rede.
 */
export function mensagemDoGatilho(e: any): string | null {
  if (e?.code !== 'P0001') return null
  // O knex põe o SQL na frente da mensagem ("UPDATE ... - tele_pedidos: ...").
  const m = /(?:^|\s-\s)(tele_[a-z_]+|plat_[a-z_]+|patients|plano portal):\s*(.+)$/s.exec(String(e?.message ?? ''))
  if (!m) return null
  const texto = m[2].trim()
  return texto.charAt(0).toUpperCase() + texto.slice(1) + (/[.!?]$/.test(texto) ? '' : '.')
}

/** Responde RedeErro e erro de gatilho; o resto sobe para o handler. */
export function responderErro(ctx: HttpContext, e: any) {
  if (e instanceof RedeErro) {
    return ctx.response.status(e.status).send({ error: e.message, code: e.code, ...e.extra })
  }
  const g = mensagemDoGatilho(e)
  if (g) return ctx.response.conflict({ error: g, code: 'REGRA_DA_REDE' })
  throw e
}

/** Atrás do Cloudflare Tunnel + Traefik: o IP real vem no cabeçalho. */
export function ipDe(request: HttpContext['request']): string {
  const cf = request.header('cf-connecting-ip')
  const xff = request.header('x-forwarded-for')?.split(',')[0]?.trim()
  return cf || xff || request.ip()
}

export const iso = (v: unknown): string | null => {
  if (!v) return null
  const d = v instanceof Date ? v : new Date(String(v))
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

/** Preço vigente de cada modalidade (o que o médico recebe e o paciente paga). */
export async function precosVigentes(client: any = db) {
  const r = await client.rawQuery(
    `SELECT p.modalidade, p.id, p.honorario_centavos, p.taxa_centavos, p.vigente_desde
       FROM tele_precos p
      WHERE p.id IN (SELECT tele_preco_vigente('video') UNION SELECT tele_preco_vigente('escrita'))`
  )
  const saida: Record<'video' | 'escrita', null | { id: number; honorarioCentavos: number; taxaCentavos: number; totalCentavos: number; vigenteDesde: string | null }> = {
    video: null,
    escrita: null,
  }
  for (const l of r.rows) {
    saida[l.modalidade as 'video' | 'escrita'] = {
      id: Number(l.id),
      honorarioCentavos: Number(l.honorario_centavos),
      taxaCentavos: Number(l.taxa_centavos),
      totalCentavos: Number(l.honorario_centavos) + Number(l.taxa_centavos),
      vigenteDesde: iso(l.vigente_desde),
    }
  }
  return saida
}
