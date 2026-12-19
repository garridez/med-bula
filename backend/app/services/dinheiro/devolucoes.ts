import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import { EfiErro, efiPix } from '#services/efi/cliente'
import { iso, RedeErro } from '#services/rede/comum'
import { efeitoDoErro, idNosso, mensagemEfi, valorEfi } from '#services/dinheiro/comum'

/**
 * Devolução do Pix ao paciente (PUT /v2/pix/{e2e}/devolucao/{id}).
 *
 * A linha 'pendente' nasce no banco (pedido não atendido, Pix fora do prazo)
 * ou pelo admin (cobrança de teste, nova tentativa depois de recusada). Aqui:
 *  - 'pendente' ou 'incerto' → 'enviando' (o reenvio repete o MESMO id: a Efí
 *    responde a devolução que já existe, nunca devolve duas vezes);
 *  - 2xx: EM_PROCESSAMENTO / DEVOLVIDO / NAO_REALIZADO conforme a resposta;
 *  - 4xx (menos 409/429): 'recusado' (não saiu); 409/429/5xx/rede: 'incerto';
 *  - 'devolvido' só com o rtrId que a Efí devolve.
 */

export interface Devolucao {
  id: number
  cobrancaId: number
  pedidoId: number | null
  idDevolucao: string
  valorCentavos: number
  motivo: string
  detalhe: string | null
  status: string
  rtrId: string | null
  erro: string | null
  tentativas: number
  criadaEm: string | null
  concluidaEm: string | null
}

export function serializarDevolucao(d: any): Devolucao {
  return {
    id: Number(d.id),
    cobrancaId: Number(d.cobranca_id),
    pedidoId: d.pedido_id ? Number(d.pedido_id) : null,
    idDevolucao: d.id_devolucao,
    valorCentavos: Number(d.valor_centavos),
    motivo: d.motivo,
    detalhe: d.detalhe ?? null,
    status: d.status,
    rtrId: d.rtr_id ?? null,
    erro: d.erro ?? null,
    tentativas: Number(d.tentativas),
    criadaEm: iso(d.criada_em),
    concluidaEm: iso(d.concluida_em),
  }
}

export const DEVOLUCAO_VIVA = ['pendente', 'enviando', 'em_processamento', 'incerto'] as const

/** Admin pede a devolução (cobrança de teste, ou nova tentativa depois de recusada). */
export async function pedirDevolucao(cobrancaId: number, adminId: number, detalhe: string): Promise<Devolucao> {
  const c = await db.from('tele_cobrancas').where('id', cobrancaId).first()
  if (!c) throw new RedeErro(404, 'Cobrança não encontrada.')
  if (c.status !== 'paga') throw new RedeErro(409, 'Só se devolve cobrança paga.', 'NAO_PAGA')
  const r = await db.rawQuery(
    `INSERT INTO tele_devolucoes (cobranca_id, pedido_id, id_devolucao, valor_centavos, motivo, detalhe, criada_por)
     VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *`,
    [c.id, c.pedido_id, idNosso('dv', c.id, 30), c.pago_valor_centavos, c.teste ? 'teste' : 'admin', detalhe, adminId]
  )
  return enviarDevolucao(Number(r.rows[0].id))
}

export async function enviarDevolucao(devolucaoId: number): Promise<Devolucao> {
  const pronta = await db.transaction(async (trx) => {
    const d = (await trx.rawQuery(`SELECT * FROM tele_devolucoes WHERE id = ? FOR UPDATE`, [devolucaoId])).rows[0]
    if (!d) throw new RedeErro(404, 'Devolução não encontrada.')
    if (!['pendente', 'incerto'].includes(d.status)) return { d, enviar: false, e2e: null }
    const c = (await trx.rawQuery(`SELECT e2e FROM tele_cobrancas WHERE id = ?`, [d.cobranca_id])).rows[0]
    const at = (await trx.rawQuery(`UPDATE tele_devolucoes SET status = 'enviando', erro = NULL WHERE id = ? RETURNING *`, [d.id])).rows[0]
    return { d: at, enviar: true, e2e: c.e2e as string }
  })
  if (!pronta.enviar) return serializarDevolucao(pronta.d)
  const d = pronta.d
  try {
    const r = await efiPix('put', `/v2/pix/${encodeURIComponent(pronta.e2e!)}/devolucao/${d.id_devolucao}`, {
      valor: valorEfi(Number(d.valor_centavos)),
    })
    logger.info({ devolucao: d.id }, '[dinheiro] devolução enviada')
    return aplicarDevolucao(d, r)
  } catch (e) {
    const efeito = efeitoDoErro(e)
    const at = await db.rawQuery(
      `UPDATE tele_devolucoes SET status = ?, erro = ? WHERE id = ? AND status = 'enviando' RETURNING *`,
      [efeito, efeito === 'recusado' ? mensagemEfi(e) : 'Sem resposta clara da Efí. Conferindo.', d.id]
    )
    logger.warn({ devolucao: d.id, http: (e as EfiErro)?.status }, `[dinheiro] devolução ${efeito}`)
    return serializarDevolucao(at.rows[0] ?? d)
  }
}

async function aplicarDevolucao(d: any, r: Record<string, any>): Promise<Devolucao> {
  const st = String(r.status ?? '').toUpperCase()
  const rtr = String(r.rtrId ?? '') || null
  const novo = st === 'DEVOLVIDO' && rtr ? 'devolvido' : st === 'NAO_REALIZADO' ? 'nao_realizado' : 'em_processamento'
  const at = await db.rawQuery(
    `UPDATE tele_devolucoes
        SET status = CASE WHEN status IN ('devolvido', 'nao_realizado', 'recusado') THEN status ELSE ? END,
            rtr_id = coalesce(rtr_id, ?), ultima_consulta_em = now(),
            erro = CASE WHEN ? = 'nao_realizado' THEN ? ELSE NULL END
      WHERE id = ? RETURNING *`,
    [novo, rtr, novo, `O banco não completou a devolução.${r.motivo ? ` ${String(r.motivo)}` : ''}`.slice(0, 480), d.id]
  )
  const linha = at.rows[0] ?? d
  if (linha.status === 'devolvido') logger.info({ devolucao: d.id, pedido: d.pedido_id }, '[dinheiro] Pix devolvido')
  if (linha.status === 'nao_realizado') logger.error({ devolucao: d.id }, '[dinheiro] devolução NÃO realizada: o admin abre outra')
  return serializarDevolucao(linha)
}

/** Pergunta à Efí como está a devolução. Incerto sem rastro: reenvia o mesmo id. */
export async function conferirDevolucao(devolucaoId: number): Promise<Devolucao> {
  const d = await db.from('tele_devolucoes').where('id', devolucaoId).first()
  if (!d) throw new RedeErro(404, 'Devolução não encontrada.')
  if (d.status === 'pendente') return enviarDevolucao(d.id)
  if (!['enviando', 'em_processamento', 'incerto'].includes(d.status)) return serializarDevolucao(d)
  const c = await db.from('tele_cobrancas').where('id', d.cobranca_id).select('e2e').first()
  try {
    const r = await efiPix('get', `/v2/pix/${encodeURIComponent(c.e2e)}/devolucao/${d.id_devolucao}`)
    if (d.status === 'enviando') {
      await db.rawQuery(`UPDATE tele_devolucoes SET status = 'incerto' WHERE id = ? AND status = 'enviando'`, [d.id])
    }
    return aplicarDevolucao({ ...d, status: d.status === 'enviando' ? 'incerto' : d.status }, r)
  } catch (e) {
    if (e instanceof EfiErro && e.status === 404) {
      // A Efí não conhece: o envio não chegou. Reenviar repete o mesmo id.
      if (d.status === 'enviando') {
        await db.rawQuery(`UPDATE tele_devolucoes SET status = 'incerto' WHERE id = ? AND status = 'enviando'`, [d.id])
      }
      if (d.status !== 'em_processamento') return enviarDevolucao(d.id)
    }
    await db.rawQuery(`UPDATE tele_devolucoes SET ultima_consulta_em = now() WHERE id = ?`, [d.id])
    return serializarDevolucao(d)
  }
}
