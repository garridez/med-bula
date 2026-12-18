/**
 * SNCR (Sistema Nacional de Controle de Receituários, Anvisa).
 *
 * Base: RDC 1.000/2025. Notificações de Receita eletrônicas desde 30/09/2026,
 * só com número do SNCR. RCE e RET eletrônicas podem sair sem número até
 * 03/03/2027 (art. 18, redação da RDC 1.046/2026); a partir de 04/03/2027,
 * só com número. Receituário eletrônico controlado só vale se o serviço de
 * prescrição estiver integrado ao SNCR por API.
 *
 * Fonte técnica: "Manual da API SNCR" (3ª edição, set/2026) e o Swagger do
 * ambiente de homologação (sncr-api 1.2.1), lidos em 17/12/2026.
 */

/** Notificações de Receita: numeração autorizada antes pela Visa local. */
export const TIPOS_NR = ['NRA', 'NRB', 'NRB2', 'NRR', 'NRT'] as const
/** Receita de Controle Especial e Receita sujeita a Retenção: blocos de 1.000. */
export const TIPOS_BRANCA = ['RCE', 'RET'] as const
export const TIPOS_SNCR = [...TIPOS_NR, ...TIPOS_BRANCA] as const

export type TipoNr = (typeof TIPOS_NR)[number]
export type TipoBranca = (typeof TIPOS_BRANCA)[number]
export type TipoSncr = (typeof TIPOS_SNCR)[number]

export type AmbienteSncr = 'hmg' | 'prd'

export const ROTULO_TIPO: Record<TipoSncr, string> = {
  NRA: 'Notificação de Receita A (amarela)',
  NRB: 'Notificação de Receita B (azul)',
  NRB2: 'Notificação de Receita B2 (azul)',
  NRR: 'Notificação de Receita de retinoides',
  NRT: 'Notificação de Receita de talidomida',
  RCE: 'Receita de Controle Especial',
  RET: 'Receita sujeita a retenção (antimicrobiano ou GLP-1)',
}

export function isTipoNr(t: string): t is TipoNr {
  return (TIPOS_NR as readonly string[]).includes(t)
}

export function isTipoBranca(t: string): t is TipoBranca {
  return (TIPOS_BRANCA as readonly string[]).includes(t)
}

/** Limites da API (Manual da API SNCR, itens 2.3.1.5 e 2.3.2.5). */
export const LIMITES_API = {
  /** NR: por chamada, mínimo e máximo. */
  nrMinPorPedido: 10,
  nrMaxPorPedido: 50,
  /** NR: 50 por tipo, por prescritor, por dia. */
  nrMaxPorDia: 50,
  /** RCE/RET: cada chamada devolve um bloco de 1.000. */
  brancaPorPedido: 1000,
  /** RCE/RET: 3 chamadas por mês por inscrição (3.000 por tipo). */
  brancaPedidosPorMes: 3,
} as const

/**
 * Trava nossa, para não gastar a cota do médico: o manual pede que a
 * plataforma evite pedido antecipado ou excessivo, porque a mesma cota serve
 * às outras plataformas que o médico usa. Com este saldo ainda disponível no
 * med.bula, um pedido novo do mesmo tipo é recusado.
 */
export const SALDO_QUE_BLOQUEIA_PEDIDO: Record<TipoSncr, number> = {
  NRA: 20,
  NRB: 20,
  NRB2: 20,
  NRR: 20,
  NRT: 20,
  RCE: 200,
  RET: 200,
}

/** Pedido criado e não executado (login gov.br abandonado) expira. */
export const MINUTOS_PEDIDO_CRIADO = 15
/** Pedido enviado sem resposta gravada vira "incerto" depois disso. */
export const MINUTOS_PEDIDO_ENVIADO = 2
