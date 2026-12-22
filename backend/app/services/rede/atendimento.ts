import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import { lerConfiguracao } from '#services/configuracoes'
import { comoAtor, iso, RedeErro } from '#services/rede/comum'
import { abrirSalaDoSistema, encerrarSalaDoSistema } from '#services/sala/sala'
import { storage } from '#services/storage_service'

/**
 * O pedido do bula acompanhando a consulta por vídeo (etapa 6, 21/12/2026).
 * As passagens e as travas estão no banco (0041 e 0043); aqui só se decide
 * QUANDO cada uma acontece:
 *
 *   pago ──(médico entra na chamada)──► em_atendimento ──(finalizar + desfecho)──► concluido
 *    │                                        │                                    (honorário liberado)
 *    │ médico não entrou no prazo             │ paciente nunca entrou e passou a tolerância
 *    ▼                                        ▼
 *   nao_atendido (devolução automática)     paciente_ausente (dinheiro retido; admin decide)
 *
 * O médico só lê a queixa e as fotos do pedido que ELE aceitou, depois de pago.
 */

const VIVOS_NA_SALA = ['pago', 'em_atendimento']

async function medicoDoUsuario(userId: number, client: any = db) {
  return (await client.rawQuery(`SELECT id FROM tele_medicos WHERE user_id = ?`, [userId])).rows[0] as { id: number } | undefined
}

/** Pedido ligado à consulta, se a consulta veio do bula e é deste médico. */
async function pedidoDaConsulta(userId: number, appointmentId: number, client: any = db, travar = false) {
  const m = await medicoDoUsuario(userId, client)
  if (!m) return null
  const p = (
    await client.rawQuery(`SELECT * FROM tele_pedidos WHERE appointment_id = ? AND medico_id = ?${travar ? ' FOR UPDATE' : ''}`, [appointmentId, m.id])
  ).rows[0]
  return p ? { p, medicoId: Number(m.id) } : null
}

/** A consulta tem pedido do bula ainda em andamento? (trava o "finalizar" comum) */
export async function pedidoVivoDaConsulta(appointmentId: number, client: any = db): Promise<boolean> {
  const r = await client.rawQuery(`SELECT 1 FROM tele_pedidos WHERE appointment_id = ? AND status = ANY(?) LIMIT 1`, [appointmentId, VIVOS_NA_SALA])
  return r.rows.length > 0
}

/** Pedido pago: a sala nasce na hora, para o paciente já ter por onde entrar. */
export async function aoPagar(pedidoId: number) {
  const p = (await db.rawQuery(`SELECT appointment_id, modalidade, status FROM tele_pedidos WHERE id = ?`, [pedidoId])).rows[0]
  if (!p || p.status !== 'pago' || p.modalidade !== 'video' || !p.appointment_id) return
  await abrirSalaDoSistema(Number(p.appointment_id))
}

/** O médico entrou na chamada: pedido pago vira "em atendimento". */
export async function medicoNaChamada(userId: number, appointmentId: number) {
  await db.transaction(async (trx) => {
    const x = await pedidoDaConsulta(userId, appointmentId, trx, true)
    if (!x || x.p.status !== 'pago' || x.p.modalidade !== 'video') return
    await comoAtor(trx, 'medico', x.medicoId, null)
    await trx.rawQuery(`UPDATE tele_pedidos SET status = 'em_atendimento' WHERE id = ?`, [x.p.id])
    logger.info({ pedido: x.p.id }, '[rede] pedido em atendimento')
  })
}

/** O paciente entrou na sala (aceitou o termo): marca no pedido, uma vez. */
export async function pacienteNaSala(appointmentId: number) {
  await db.transaction(async (trx) => {
    const p = (await trx.rawQuery(`SELECT id, conta_id FROM tele_pedidos WHERE appointment_id = ? AND status = ANY(?) AND paciente_entrou_em IS NULL FOR UPDATE`, [
      appointmentId,
      VIVOS_NA_SALA,
    ])).rows[0]
    if (!p) return
    await comoAtor(trx, 'paciente', Number(p.conta_id), null)
    await trx.rawQuery(`UPDATE tele_pedidos SET paciente_entrou_em = now() WHERE id = ?`, [p.id])
  })
}

/** O que o médico vê do pedido na tela da consulta. */
export async function pedidoParaMedico(userId: number, appointmentId: number) {
  const x = await pedidoDaConsulta(userId, appointmentId)
  if (!x) return null
  const { p } = x
  const rede = await lerConfiguracao('tele.rede')
  const anexos = (
    await db.rawQuery(`SELECT id, mime, largura, altura FROM tele_pedido_anexos WHERE pedido_id = ? AND apagado_em IS NULL ORDER BY id`, [p.id])
  ).rows
  const esperaAte = p.medico_entrou_em ? new Date(new Date(p.medico_entrou_em).getTime() + rede.toleranciaFaltaMin * 60_000) : null
  return {
    codigo: p.codigo as string,
    status: p.status as string,
    modalidade: p.modalidade as string,
    especialidade: (p.especialidade as string | null) ?? null,
    queixa: (p.queixa as string | null) ?? null,
    fotos: anexos.map((a: any) => ({ id: Number(a.id), mime: a.mime, largura: a.largura, altura: a.altura })),
    pagoEm: iso(p.pago_em),
    medicoEntrouEm: iso(p.medico_entrou_em),
    pacienteEntrouEm: iso(p.paciente_entrou_em),
    toleranciaFaltaMin: rede.toleranciaFaltaMin,
    /** A partir de quando "Paciente não apareceu" fica disponível. */
    ausenciaAPartirDe: !p.paciente_entrou_em && esperaAte ? esperaAte.toISOString() : null,
    honorarioCentavos: Number(p.honorario_centavos),
  }
}

/** Foto do pedido, só para o médico que aceitou e com o pedido pago em diante. */
export async function fotoParaMedico(userId: number, appointmentId: number, anexoId: number) {
  const x = await pedidoDaConsulta(userId, appointmentId)
  if (!x || !['pago', 'em_atendimento', 'paciente_ausente', 'concluido'].includes(x.p.status)) return null
  const a = (
    await db.rawQuery(`SELECT chave_s3, mime FROM tele_pedido_anexos WHERE id = ? AND pedido_id = ? AND apagado_em IS NULL`, [anexoId, x.p.id])
  ).rows[0]
  if (!a) return null
  return { dados: await storage().get(a.chave_s3), mime: a.mime as string }
}

/**
 * Finaliza a consulta do pedido: fecha a consulta e o prontuário e conclui o
 * pedido com o desfecho. O honorário é liberado pelo banco.
 */
export async function concluirPedido(userId: number, appointmentId: number, desfecho: 'resolvido' | 'presencial') {
  await db.transaction(async (trx) => {
    const x = await pedidoDaConsulta(userId, appointmentId, trx, true)
    if (!x) throw new RedeErro(404, 'Esta consulta não veio de um pedido do bula.', 'SEM_PEDIDO')
    const { p, medicoId } = x
    if (!VIVOS_NA_SALA.includes(p.status)) throw new RedeErro(409, 'Este pedido já foi encerrado.', 'PEDIDO_ENCERRADO')
    if (!p.paciente_entrou_em) {
      throw new RedeErro(409, 'O paciente não entrou na sala de vídeo. Se ele não apareceu, use "Paciente não apareceu".', 'PACIENTE_NAO_ENTROU')
    }
    await comoAtor(trx, 'medico', medicoId, null)
    if (p.status === 'pago') await trx.rawQuery(`UPDATE tele_pedidos SET status = 'em_atendimento' WHERE id = ?`, [p.id])

    const a = (await trx.rawQuery(`SELECT id, clinic_id, patient_id, doctor_id, status FROM appointments WHERE id = ? FOR UPDATE`, [appointmentId])).rows[0]
    if (a.status !== 'completed') {
      await trx.rawQuery(
        `UPDATE appointments
            SET status = 'completed',
                atendimento_iniciado_em = coalesce(atendimento_iniciado_em, now()),
                atendimento_encerrado_em = coalesce(atendimento_encerrado_em, now()),
                updated_at = now()
          WHERE id = ?`,
        [appointmentId]
      )
    }
    // Consulta finalizada fecha o prontuário (gatilho da 0036). Sem nada
    // escrito, o registro nasce fechado: correção depois é adendo.
    await trx.rawQuery('SELECT pg_advisory_xact_lock(?, ?)', [7036, appointmentId])
    const reg = (await trx.rawQuery(`SELECT id, finalizado_em FROM medical_records WHERE appointment_id = ? ORDER BY id LIMIT 1`, [appointmentId])).rows[0]
    if (!reg) {
      await trx.rawQuery(
        `INSERT INTO medical_records (clinic_id, patient_id, doctor_id, appointment_id, finalizado_em, created_at, updated_at)
         VALUES (?, ?, ?, ?, now(), now(), now())`,
        [a.clinic_id, a.patient_id, a.doctor_id, appointmentId]
      )
    } else if (!reg.finalizado_em) {
      await trx.rawQuery(`UPDATE medical_records SET finalizado_em = now() WHERE id = ? AND finalizado_em IS NULL`, [reg.id])
    }
    await trx.rawQuery(`UPDATE tele_pedidos SET status = 'concluido', desfecho = ? WHERE id = ?`, [desfecho, p.id])
    logger.info({ pedido: p.id, desfecho }, '[rede] pedido concluído')
  })
  await encerrarSalaDoSistema(appointmentId).catch(() => undefined)
}

/** O paciente pagou e não apareceu: dinheiro retido, a equipe averigua. */
export async function marcarPacienteAusente(userId: number, appointmentId: number) {
  const rede = await lerConfiguracao('tele.rede')
  await db.transaction(async (trx) => {
    const x = await pedidoDaConsulta(userId, appointmentId, trx, true)
    if (!x) throw new RedeErro(404, 'Esta consulta não veio de um pedido do bula.', 'SEM_PEDIDO')
    const { p, medicoId } = x
    if (p.status !== 'em_atendimento') {
      throw new RedeErro(409, p.status === 'pago' ? 'Entre na chamada e aguarde o paciente antes de marcar a falta.' : 'Este pedido já foi encerrado.', 'FORA_DE_HORA')
    }
    if (p.paciente_entrou_em) throw new RedeErro(409, 'O paciente entrou na sala: não é falta.', 'PACIENTE_ENTROU')
    const falta = new Date(p.medico_entrou_em).getTime() + rede.toleranciaFaltaMin * 60_000 - Date.now()
    if (falta > 0) {
      throw new RedeErro(409, `Aguarde o paciente por mais ${Math.ceil(falta / 60_000)} min antes de marcar a falta.`, 'TOLERANCIA', {
        aPartirDe: new Date(Date.now() + falta).toISOString(),
      })
    }
    await comoAtor(trx, 'medico', medicoId, 'Paciente não entrou na sala')
    await trx.rawQuery(`UPDATE tele_pedidos SET status = 'paciente_ausente' WHERE id = ?`, [p.id])
    await trx.rawQuery(`UPDATE appointments SET status = 'no_show', updated_at = now() WHERE id = ? AND status NOT IN ('completed', 'cancelled')`, [appointmentId])
    logger.info({ pedido: p.id }, '[rede] paciente ausente')
  })
  await encerrarSalaDoSistema(appointmentId).catch(() => undefined)
}

/**
 * Médico que não entrou na sala no prazo depois do Pix: o pedido vira
 * "não atendido" (o banco cancela o crédito e enfileira a devolução) e o
 * médico sai da fila de disponíveis. Roda pelo varredor.
 */
export async function varrerMedicosAusentes() {
  const rede = await lerConfiguracao('tele.rede')
  const atrasados = (
    await db.rawQuery(
      `SELECT id FROM tele_pedidos
        WHERE status = 'pago' AND modalidade = 'video' AND medico_entrou_em IS NULL
          AND greatest(pago_em, coalesce(remarcado_para, pago_em)) < now() - make_interval(mins => ?)
        LIMIT 50`,
      [rede.medicoEntraEmMin]
    )
  ).rows
  for (const { id } of atrasados) {
    try {
      const consulta = await db.transaction(async (trx) => {
        const p = (await trx.rawQuery(`SELECT * FROM tele_pedidos WHERE id = ? FOR UPDATE`, [id])).rows[0]
        if (!p || p.status !== 'pago' || p.medico_entrou_em) return null
        await comoAtor(trx, 'sistema', null, 'Médico não entrou na sala no prazo')
        await trx.rawQuery(`UPDATE tele_pedidos SET status = 'nao_atendido' WHERE id = ?`, [id])
        await trx.rawQuery(`UPDATE appointments SET status = 'cancelled', updated_at = now() WHERE id = ? AND status NOT IN ('completed', 'cancelled')`, [p.appointment_id])
        // Aceitou, o paciente pagou e ele não entrou: para de receber até ligar de
        // novo no painel (o painel mostra o motivo).
        await trx.rawQuery(
          `UPDATE tele_medicos SET recebe_ofertas = false, recebe_desligado_em = now(), recebe_desligado_motivo = 'faltou_video', recebe_mudou_em = now()
            WHERE id = ? AND recebe_ofertas`,
          [p.medico_id]
        )
        return Number(p.appointment_id)
      })
      if (consulta) {
        logger.warn({ pedido: id }, '[rede] médico não entrou: pedido não atendido, devolução enfileirada')
        await encerrarSalaDoSistema(consulta).catch(() => undefined)
      }
    } catch (e: any) {
      logger.warn({ pedido: id, erro: e?.message }, '[rede] falta do médico não registrada')
    }
  }
}

/**
 * Decisão do admin sobre o pedido em averiguação (paciente ausente):
 *  - liberar: honorário vai ao médico (desfecho ausência do paciente);
 *  - devolver: paciente recebe o Pix de volta;
 *  - remarcar: nova consulta com o mesmo médico, na data combinada.
 */
export async function decidirAusencia(
  adminId: number,
  codigo: string,
  d: { decisao: 'liberar' | 'devolver' | 'remarcar'; motivo: string; quando?: Date | null }
) {
  const rede = await lerConfiguracao('tele.rede')
  const consulta = await db.transaction(async (trx) => {
    const p = (await trx.rawQuery(`SELECT * FROM tele_pedidos WHERE codigo = ? FOR UPDATE`, [codigo])).rows[0]
    if (!p) throw new RedeErro(404, 'Pedido não encontrado.')
    if (p.status !== 'paciente_ausente') throw new RedeErro(409, 'Este pedido não está em averiguação.', 'FORA_DE_AVERIGUACAO')
    await comoAtor(trx, 'admin', adminId, d.motivo)
    if (d.decisao === 'liberar') {
      await trx.rawQuery(`UPDATE tele_pedidos SET status = 'concluido', desfecho = 'ausencia_paciente' WHERE id = ?`, [p.id])
      return null
    }
    if (d.decisao === 'devolver') {
      await trx.rawQuery(`UPDATE tele_pedidos SET status = 'nao_atendido' WHERE id = ?`, [p.id])
      return null
    }
    if (Number(p.remarcacoes) >= rede.remarcacoesMax) {
      throw new RedeErro(409, `Este pedido já foi remarcado ${p.remarcacoes} vez(es), o limite. Libere o honorário ou devolva.`, 'LIMITE_REMARCACAO')
    }
    if (!d.quando || d.quando.getTime() <= Date.now() + 60_000) throw new RedeErro(422, 'Informe a nova data, no futuro.', 'DATA')
    const antiga = (await trx.rawQuery(`SELECT * FROM appointments WHERE id = ?`, [p.appointment_id])).rows[0]
    const nova = (
      await trx.rawQuery(
        `INSERT INTO appointments (clinic_id, doctor_id, patient_id, scheduled_at, duration_minutes, status, reason,
                                   modality, origin, external_ref, price, payment_status, payment_method, pix_txid, created_at)
         VALUES (?, ?, ?, ?, 30, 'confirmed', ?, 'tele_on_demand', 'bula', ?, ?, 'paid', 'pix', ?, now()) RETURNING id`,
        [
          antiga.clinic_id,
          antiga.doctor_id,
          antiga.patient_id,
          d.quando,
          'Teleconsulta pelo bula.com.br (remarcada)',
          `pedido:${p.codigo}:r${Number(p.remarcacoes) + 1}`,
          antiga.price,
          antiga.pix_txid,
        ]
      )
    ).rows[0]
    await trx.rawQuery(
      `UPDATE tele_pedidos SET status = 'pago', appointment_id = ?, remarcado_para = ?, remarcacoes = remarcacoes + 1 WHERE id = ?`,
      [nova.id, d.quando, p.id]
    )
    return Number(nova.id)
  })
  if (consulta) await abrirSalaDoSistema(consulta).catch((e) => logger.warn({ consulta, erro: e?.message }, '[rede] sala da remarcação não abriu'))
  logger.info({ pedido: codigo, decisao: d.decisao }, '[rede] averiguação decidida')
}
