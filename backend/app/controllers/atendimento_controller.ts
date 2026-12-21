import { pedidoVivoDaConsulta } from '#services/rede/atendimento'
import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'

/**
 * Atendimento em andamento (migration 0034).
 *
 * A consulta pode ser minimizada: o médico mexe no resto do sistema e volta.
 * Enquanto ele usa o sistema, a tela manda sinais de atividade. Consulta "em
 * atendimento" sem sinal há mais de PARADO_MIN minutos, ou de outro dia, é
 * tratada como parada: a tela pergunta ao médico se ele continua ou finaliza.
 *
 * Nada aqui finaliza consulta sozinho.
 */
const FUSO = 'America/Sao_Paulo'
/** Sem atividade por este tempo, a consulta aberta vira "parada". */
export const PARADO_MIN = 40

// Última atividade conhecida. Consulta anterior à migration não tem o campo:
// vale a última alteração da linha.
const ULTIMA = `COALESCE(a.atendimento_atividade_em, a.updated_at, a.created_at)`
const PARADO = `(
  ${ULTIMA} < now() - interval '${PARADO_MIN} minutes'
  OR (COALESCE(a.atendimento_iniciado_em, a.scheduled_at) AT TIME ZONE '${FUSO}')::date
     < (now() AT TIME ZONE '${FUSO}')::date
)`

async function abertosDe(doctorId: number) {
  const r = await db.rawQuery(
    `SELECT a.id, a.patient_id, p.full_name AS patient_name,
            a.atendimento_iniciado_em AS iniciado_em,
            (a.scheduled_at AT TIME ZONE '${FUSO}')::date = (now() AT TIME ZONE '${FUSO}')::date AS agendada_hoje,
            ${ULTIMA} AS atividade_em,
            ${PARADO} AS parado,
            (SELECT count(*) FROM documents d
              WHERE d.appointment_id = a.id AND d.status = 'awaiting_signature') AS sem_assinatura
       FROM appointments a
       JOIN patients p ON p.id = a.patient_id
      WHERE a.doctor_id = ? AND a.status = 'in_progress'
      ORDER BY COALESCE(a.atendimento_iniciado_em, a.scheduled_at) DESC
      LIMIT 20`,
    [doctorId]
  )
  const iso = (v: any) => (v ? new Date(v).toISOString() : null)
  return (r.rows as any[]).map((l) => ({
    id: Number(l.id),
    patientId: Number(l.patient_id),
    patientName: l.patient_name as string,
    iniciadoEm: iso(l.iniciado_em),
    atividadeEm: iso(l.atividade_em),
    parado: !!l.parado,
    agendadaHoje: !!l.agendada_hoje,
    semAssinatura: Number(l.sem_assinatura),
  }))
}

export default class AtendimentoController {
  /**
   * GET /api/atendimentos/abertos
   * Consultas deste médico que estão "em atendimento".
   */
  async abertos({ auth }: HttpContext) {
    const user = auth.getUserOrFail()
    return { data: await abertosDe(user.id), paradoMin: PARADO_MIN }
  }

  /**
   * POST /api/atendimentos/atividade
   * A tela chama enquanto o médico usa o sistema. Não reaviva consulta que já
   * está parada: essa só volta pelo "continuar".
   */
  async atividade({ auth }: HttpContext) {
    const user = auth.getUserOrFail()
    await db.rawQuery(
      `UPDATE appointments a
          SET atendimento_atividade_em = now()
        WHERE a.doctor_id = ? AND a.status = 'in_progress'
          AND NOT ${PARADO}
          AND ${ULTIMA} < now() - interval '20 seconds'`,
      [user.id]
    )
    return { data: await abertosDe(user.id), paradoMin: PARADO_MIN }
  }

  /**
   * POST /api/atendimentos/:id/continuar
   * O médico disse que a consulta continua.
   */
  async continuar({ params, auth, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const r = await db.rawQuery(
      `UPDATE appointments
          SET atendimento_atividade_em = now(),
              atendimento_iniciado_em = COALESCE(atendimento_iniciado_em, now())
        WHERE id = ? AND doctor_id = ? AND status = 'in_progress'
        RETURNING id`,
      [Number(params.id) || 0, user.id]
    )
    if (!r.rows.length) return response.notFound({ error: 'Atendimento não está aberto.' })
    return { data: await abertosDe(user.id), paradoMin: PARADO_MIN }
  }

  /**
   * POST /api/atendimentos/:id/finalizar
   * Finaliza uma consulta que ficou aberta, com o horário da última atividade
   * (e não o de agora, que daria uma duração que não aconteceu).
   */
  async finalizar({ params, auth, response }: HttpContext) {
    const user = auth.getUserOrFail()
    if (await pedidoVivoDaConsulta(Number(params.id) || 0)) {
      return response.conflict({
        code: 'PEDIDO_BULA',
        error: 'Esta consulta veio de um pedido do bula. Abra a consulta e finalize por lá, informando o desfecho.',
      })
    }
    const r = await db.rawQuery(
      `UPDATE appointments a
          SET status = 'completed',
              atendimento_encerrado_em = LEAST(
                now(),
                GREATEST(${ULTIMA}, COALESCE(a.atendimento_iniciado_em, ${ULTIMA}))
              ),
              atendimento_encerramento = 'retomado',
              updated_at = now()
        WHERE a.id = ? AND a.doctor_id = ? AND a.status = 'in_progress'
        RETURNING a.id, a.atendimento_encerrado_em`,
      [Number(params.id) || 0, user.id]
    )
    if (!r.rows.length) return response.notFound({ error: 'Atendimento não está aberto.' })
    return {
      data: await abertosDe(user.id),
      paradoMin: PARADO_MIN,
      encerradoEm: new Date(r.rows[0].atendimento_encerrado_em).toISOString(),
    }
  }
}
