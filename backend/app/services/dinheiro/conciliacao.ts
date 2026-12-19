import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import { efiConfigurada, efiPix } from '#services/efi/cliente'
import { iso } from '#services/rede/comum'
import { centavosDe } from '#services/dinheiro/comum'

/**
 * Conferência: o saldo da conta Efí cobre o que é de terceiros?
 *   a repassar   = créditos liberados e em envio + ajustes pendentes e em envio
 *   retido       = créditos previstos (pedido pago, ainda não concluído ou em averiguação)
 *   devoluções   = devoluções ainda não concluídas
 *   ok           = saldo ≥ a repassar + retido + devoluções
 * Conferência que não fecha suspende o envio automático (pagamentos.ts) até a
 * próxima que fechar. Saldo ilegível (sem o escopo gn.balance.read) = não fecha.
 */

export interface Conciliacao {
  id: number
  rodadaEm: string | null
  automatica: boolean
  saldoCentavos: number | null
  aRepassarCentavos: number
  retidoCentavos: number
  devolucoesCentavos: number
  ok: boolean
  detalhe: Record<string, any> | null
}

export function serializarConciliacao(c: any): Conciliacao {
  return {
    id: Number(c.id),
    rodadaEm: iso(c.rodada_em),
    automatica: c.rodada_por == null,
    saldoCentavos: c.saldo_efi_centavos == null ? null : Number(c.saldo_efi_centavos),
    aRepassarCentavos: Number(c.a_repassar_centavos),
    retidoCentavos: Number(c.retido_centavos),
    devolucoesCentavos: Number(c.devolucoes_pendentes_centavos),
    ok: !!c.ok,
    detalhe: c.detalhe ?? null,
  }
}

export async function obrigacoes() {
  const r = (
    await db.rawQuery(
      `SELECT
         (SELECT coalesce(sum(valor_centavos), 0) FROM tele_repasses WHERE status IN ('liberado', 'em_pagamento'))
           + (SELECT coalesce(sum(valor_centavos), 0) FROM tele_ajustes WHERE status IN ('pendente', 'em_pagamento')) AS a_repassar,
         (SELECT coalesce(sum(valor_centavos), 0) FROM tele_repasses WHERE status = 'previsto') AS retido,
         (SELECT coalesce(sum(valor_centavos), 0) FROM tele_devolucoes
           WHERE status IN ('pendente', 'enviando', 'em_processamento', 'incerto')) AS devolucoes,
         (SELECT count(*) FROM tele_repasses WHERE status = 'previsto') AS n_retidos,
         (SELECT count(*) FROM tele_pedidos WHERE status = 'paciente_ausente') AS n_averiguacao,
         (SELECT count(*) FROM tele_cobrancas WHERE status = 'paga' AND pago_valor_centavos <> valor_centavos) AS n_divergentes`
    )
  ).rows[0]
  return {
    aRepassar: Number(r.a_repassar),
    retido: Number(r.retido),
    devolucoes: Number(r.devolucoes),
    nRetidos: Number(r.n_retidos),
    nAveriguacao: Number(r.n_averiguacao),
    nDivergentes: Number(r.n_divergentes),
  }
}

export async function conciliar(adminId: number | null): Promise<Conciliacao> {
  const o = await obrigacoes()
  let saldo: number | null = null
  let erroSaldo: string | null = null
  if (efiConfigurada()) {
    try {
      const r = await efiPix('get', '/v2/gn/saldo')
      saldo = centavosDe(r.saldo)
      if (saldo == null) erroSaldo = 'A Efí devolveu um saldo ilegível.'
    } catch (e: any) {
      erroSaldo = `Saldo indisponível: ${String(e?.message ?? e).slice(0, 200)}`
    }
  } else {
    erroSaldo = 'Efí não configurada.'
  }
  const total = o.aRepassar + o.retido + o.devolucoes
  const ok = saldo != null && saldo >= total
  const linha = (
    await db.rawQuery(
      `INSERT INTO tele_conciliacoes (rodada_por, saldo_efi_centavos, a_repassar_centavos, retido_centavos,
                                      devolucoes_pendentes_centavos, ok, detalhe)
       VALUES (?, ?, ?, ?, ?, ?, ?::jsonb) RETURNING *`,
      [
        adminId,
        saldo,
        o.aRepassar,
        o.retido,
        o.devolucoes,
        ok,
        JSON.stringify({
          obrigacoesCentavos: total,
          sobraCentavos: saldo == null ? null : saldo - total,
          erroSaldo,
          retidos: o.nRetidos,
          emAveriguacao: o.nAveriguacao,
          cobrancasDivergentes: o.nDivergentes,
        }),
      ]
    )
  ).rows[0]
  if (!ok) logger.error({ conciliacao: linha.id, saldo, total }, '[dinheiro] conferência NÃO fecha: envio automático suspenso')
  return serializarConciliacao(linha)
}
