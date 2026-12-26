import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'
import Appointment from '#models/appointment'
import MedicalRecord from '#models/medical_record'
import MedicalRecordAddendum from '#models/medical_record_addendum'
import type User from '#models/user'
import { valorDoBloco, type BlocoContingencia } from '#services/compartilhado/canonico'
import { aplicarPatchRegistro, travarConsulta, VITAIS_REGISTRO } from '#services/prontuario/patch_registro'
import { patchMedicalRecordValidator } from '#validators/medical_record'
import { pedidoVivoDaConsulta } from '#services/rede/atendimento'

/**
 * Pendências da contingência: o que voltou com conflito e precisa de alguém.
 * O médico vê as do prontuário dele; a secretária, as da agenda e do cadastro
 * da clínica; o admin, todas da clínica. A resolução é uma vez só (trigger).
 */
const ZONA = 'America/Sao_Paulo'

export const RESOLUCOES: Record<string, string[]> = {
  bloco_editado_nos_dois: ['aplicada', 'mantida'],
  prontuario_finalizado: ['adendo', 'mantida'],
  horario_ocupado: ['conferido', 'remarcada'],
  consulta_mudou: ['conferido'],
  paciente_cpf_existe: ['conferido'],
  paciente_possivel_duplicado: ['conferido', 'separado'],
  finalizar_pendente: ['finalizada', 'mantida'],
}

export class ErroPendencia extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string
  ) {
    super(message)
  }
}

function escopo(q: any, user: User) {
  if (user.role === 'super_admin') {
    if (user.clinicId) q.where('p.clinic_id', user.clinicId)
    return q
  }
  q.where('p.clinic_id', user.clinicId!)
  if (user.role === 'admin') return q
  if (user.role === 'doctor') return q.where('p.para', 'medico').where('p.user_id', user.id)
  return q.where('p.para', 'secretaria')
}

export async function listarPendencias(user: User, opcoes: { abertas?: boolean } = {}) {
  const filtros: string[] = []
  const params: unknown[] = []
  if (user.role === 'super_admin') {
    if (user.clinicId) {
      filtros.push('p.clinic_id = ?')
      params.push(user.clinicId)
    }
  } else {
    filtros.push('p.clinic_id = ?')
    params.push(user.clinicId)
    if (user.role === 'doctor') {
      filtros.push(`p.para = 'medico' AND p.user_id = ?`)
      params.push(user.id)
    } else if (user.role !== 'admin') filtros.push(`p.para = 'secretaria'`)
  }
  if (opcoes.abertas !== false) filtros.push('p.resolvida_em IS NULL')
  else {
    filtros.push(`(p.resolvida_em IS NULL OR p.resolvida_em > now() - interval '30 days')`)
  }
  const r = await db.rawQuery(
    `SELECT p.id, p.tipo, p.para, p.alvo_tipo, p.alvo_id, p.detalhe, p.criada_em, p.resolvida_em, p.resolucao,
            a.scheduled_at, a.status AS consulta_status, pa.full_name AS paciente
       FROM contingencia_pendencias p
       LEFT JOIN appointments a ON p.alvo_tipo = 'consulta' AND a.id::text = p.alvo_id
       LEFT JOIN patients pa ON pa.id = CASE WHEN p.alvo_tipo = 'paciente' THEN p.alvo_id::int ELSE a.patient_id END
      ${filtros.length ? 'WHERE ' + filtros.join(' AND ') : ''}
      ORDER BY p.criada_em DESC
      LIMIT 200`,
    params
  )
  return r.rows.map((l: any) => ({
    id: Number(l.id),
    tipo: l.tipo,
    para: l.para,
    alvoTipo: l.alvo_tipo,
    alvoId: l.alvo_id,
    detalhe: l.detalhe ?? {},
    criadaEm: l.criada_em,
    resolvidaEm: l.resolvida_em,
    resolucao: l.resolucao,
    consulta: l.scheduled_at ? { em: l.scheduled_at, status: l.consulta_status } : null,
    paciente: l.paciente ?? null,
    resolucoes: RESOLUCOES[l.tipo] ?? [],
  }))
}

async function pendenciaDoUsuario(user: User, id: number) {
  const q = db.from('contingencia_pendencias as p').where('p.id', id).select('p.*')
  escopo(q, user)
  const p = await q.first()
  if (!p) throw new ErroPendencia(404, 'PENDENCIA_NAO_ENCONTRADA', 'Pendência não encontrada.')
  return p
}

/** Detalhe: no prontuário, o texto que ficou guardado e o que está no registro. */
export async function detalharPendencia(user: User, id: number) {
  const p = await pendenciaDoUsuario(user, id)
  const saida: Record<string, unknown> = { id: Number(p.id), tipo: p.tipo, detalhe: p.detalhe, resolucoes: RESOLUCOES[p.tipo] ?? [] }
  if ((p.tipo === 'bloco_editado_nos_dois' || p.tipo === 'prontuario_finalizado') && p.detalhe?.versaoId) {
    if (user.role === 'secretary') throw new ErroPendencia(404, 'PENDENCIA_NAO_ENCONTRADA', 'Pendência não encontrada.')
    const v = await db.from('prontuario_versoes_contingencia').where('id', p.detalhe.versaoId).first()
    const registro = await MedicalRecord.query().where('appointment_id', Number(p.alvo_id)).orderBy('id', 'asc').first()
    saida.bloco = v?.bloco_id
    saida.noAparelho = v?.valor ?? null
    saida.escritoEm = v?.escrito_no_aparelho_em
    saida.noRegistro = v ? valorDoBloco(registro?.serialize(), v.bloco_id as BlocoContingencia) : null
    saida.registroFinalizado = !!registro?.finalizadoEm
  }
  return saida
}

/** Texto legível de um valor de bloco, para o adendo. */
export function textoDoValor(valor: unknown): string {
  if (valor == null) return ''
  if (typeof valor === 'string') return valor.trim()
  if (typeof valor === 'number' || typeof valor === 'boolean') return String(valor)
  if (Array.isArray(valor)) {
    return valor
      .map((v) => (v && typeof v === 'object' && 'code' in (v as any) ? `${(v as any).code} ${(v as any).description ?? ''}`.trim() : textoDoValor(v)))
      .filter(Boolean)
      .join('; ')
  }
  if (typeof valor === 'object') {
    return Object.entries(valor as Record<string, unknown>)
      .map(([k, v]) => {
        const t = textoDoValor(v)
        return t ? `${k}: ${t}` : ''
      })
      .filter(Boolean)
      .join('; ')
  }
  return ''
}

export async function resolverPendencia(user: User, id: number, resolucao: string) {
  const p = await pendenciaDoUsuario(user, id)
  if (p.resolvida_em) throw new ErroPendencia(409, 'PENDENCIA_RESOLVIDA', 'Esta pendência já foi resolvida.')
  if (!(RESOLUCOES[p.tipo] ?? []).includes(resolucao)) {
    throw new ErroPendencia(422, 'RESOLUCAO_INVALIDA', 'Escolha inválida para esta pendência.')
  }
  const clinicaProntuario = ['bloco_editado_nos_dois', 'prontuario_finalizado', 'finalizar_pendente']
  if (clinicaProntuario.includes(p.tipo) && user.role !== 'doctor' && user.role !== 'admin') {
    throw new ErroPendencia(403, 'SO_MEDICO', 'Só o médico resolve o que é do prontuário.')
  }

  await db.transaction(async (trx) => {
    const marcar = () =>
      trx
        .from('contingencia_pendencias')
        .where('id', p.id)
        .update({ resolvida_em: new Date(), resolvida_por: user.id, resolucao })

    if (p.tipo === 'bloco_editado_nos_dois' && resolucao === 'aplicada') {
      const consulta = await Appointment.query({ client: trx }).where('id', Number(p.alvo_id)).where('clinic_id', p.clinic_id).firstOrFail()
      const v = await trx.from('prontuario_versoes_contingencia').where('id', p.detalhe.versaoId).first()
      if (!v) throw new ErroPendencia(409, 'VERSAO_NAO_ENCONTRADA', 'O texto guardado não foi encontrado.')
      await travarConsulta(trx, consulta.id)
      const bloco = String(v.bloco_id)
      const valor = v.valor
      const patch: Record<string, unknown> = {}
      if (bloco === 'vitais') {
        const obj = valor && typeof valor === 'object' ? valor : {}
        patch.vitals = Object.fromEntries(VITAIS_REGISTRO.map((k) => [k, (obj as any)[k] ?? null]))
      } else if (bloco === 'cids') patch.cids = Array.isArray(valor) ? valor : []
      else if (bloco.startsWith('campo:')) patch.campos = { [bloco.slice(6)]: typeof valor === 'string' ? valor : null }
      else patch.blocks = { [bloco.slice(2)]: valor }
      const validado = await patchMedicalRecordValidator.validate(patch)
      const erro = await aplicarPatchRegistro(trx, consulta, user, validado)
      if (erro?.status === 409) {
        throw new ErroPendencia(409, 'PRONTUARIO_FINALIZADO', 'O prontuário foi finalizado: o texto só pode virar adendo.')
      }
      if (erro) throw new ErroPendencia(erro.status, 'VALOR_INVALIDO', String(erro.body.error ?? 'Valor inválido.'))
    }

    if (p.tipo === 'prontuario_finalizado' && resolucao === 'adendo') {
      const consulta = await Appointment.query({ client: trx }).where('id', Number(p.alvo_id)).where('clinic_id', p.clinic_id).firstOrFail()
      const v = await trx.from('prontuario_versoes_contingencia').where('id', p.detalhe.versaoId).first()
      if (!v) throw new ErroPendencia(409, 'VERSAO_NAO_ENCONTRADA', 'O texto guardado não foi encontrado.')
      await travarConsulta(trx, consulta.id)
      let registro = await MedicalRecord.query({ client: trx }).where('appointment_id', consulta.id).orderBy('id', 'asc').first()
      if (registro && !registro.finalizadoEm) {
        throw new ErroPendencia(409, 'PRONTUARIO_ABERTO', 'O prontuário está aberto: aplique o texto direto nele.')
      }
      if (!registro) {
        registro = await MedicalRecord.create(
          {
            clinicId: consulta.clinicId,
            patientId: consulta.patientId,
            doctorId: consulta.doctorId,
            appointmentId: consulta.id,
            finalizadoEm: consulta.atendimentoEncerradoEm ?? DateTime.now(),
          } as any,
          { client: trx }
        )
      }
      const quando = DateTime.fromJSDate(new Date(v.escrito_no_aparelho_em)).setZone(ZONA).toFormat("dd/MM/yyyy 'às' HH:mm")
      const corpo = textoDoValor(v.valor) || '(vazio)'
      const texto = `Registrado sem conexão em ${quando}, antes de o prontuário ser finalizado: ${corpo}`.slice(0, 20000)
      await MedicalRecordAddendum.create({ medicalRecordId: registro.id, clinicId: consulta.clinicId, doctorId: user.id, texto }, { client: trx })
    }

    if (p.tipo === 'finalizar_pendente' && resolucao === 'finalizada') {
      const consulta = await Appointment.query({ client: trx }).where('id', Number(p.alvo_id)).where('clinic_id', p.clinic_id).firstOrFail()
      if (user.role === 'doctor' && consulta.doctorId !== user.id) throw new ErroPendencia(403, 'SO_MEDICO', 'Só o médico da consulta finaliza.')
      const abertas = await trx
        .from('contingencia_pendencias')
        .where('alvo_tipo', 'consulta')
        .where('alvo_id', String(consulta.id))
        .whereIn('tipo', ['bloco_editado_nos_dois', 'prontuario_finalizado'])
        .whereNull('resolvida_em')
        .count('* as n')
        .first()
      if (Number(abertas?.n ?? 0) > 0) {
        throw new ErroPendencia(409, 'PENDENCIAS_ANTES', 'Resolva antes o texto do prontuário desta consulta.')
      }
      if (await pedidoVivoDaConsulta(consulta.id, trx)) throw new ErroPendencia(409, 'PEDIDO_BULA', 'Consulta de pedido do bula segue o fluxo do pedido.')
      if (consulta.status !== 'completed') {
        if (!['in_progress', 'scheduled', 'confirmed'].includes(consulta.status)) {
          throw new ErroPendencia(409, 'CONSULTA_MUDOU', 'A consulta não está mais aberta.')
        }
        const pedidoEm = p.detalhe?.pedidoEm ? DateTime.fromISO(String(p.detalhe.pedidoEm)) : DateTime.now()
        const fim = pedidoEm.isValid ? pedidoEm : DateTime.now()
        await trx.rawQuery(
          `UPDATE appointments
              SET status = 'completed',
                  atendimento_iniciado_em = COALESCE(atendimento_iniciado_em, ?),
                  atendimento_encerrado_em = GREATEST(?, COALESCE(atendimento_iniciado_em, ?)),
                  atendimento_encerramento = 'medico',
                  updated_at = now()
            WHERE id = ?`,
          [fim.toJSDate(), fim.toJSDate(), fim.toJSDate(), consulta.id]
        )
      }
    }

    await marcar()
  })
  return { ok: true }
}

/** Quantas abertas este usuário tem (para o selo no menu). */
export async function contarPendencias(user: User) {
  const q = db.from('contingencia_pendencias as p').whereNull('p.resolvida_em').count('* as n')
  escopo(q, user)
  const r = await q.first()
  return Number(r?.n ?? 0)
}
