import type { HttpContext } from '@adonisjs/core/http'
import { conferirCids, normalizarCodigo } from '#services/cid/cid10'
import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'
import MedicalRecord from '#models/medical_record'
import MedicalRecordAddendum from '#models/medical_record_addendum'
import Appointment from '#models/appointment'
import Patient from '#models/patient'
import {
  upsertMedicalRecordValidator,
  patchMedicalRecordValidator,
  adendoValidator,
} from '#validators/medical_record'
import { resolverModelo } from '#services/prontuario/resolver'
import {
  fotografar,
  juntarSnapshot,
  normalizarValorBloco,
  type BlocoSnapshot,
} from '#services/prontuario/modelos'

function scopeToClinic(query: any, ctx: HttpContext) {
  const user = ctx.auth.getUserOrFail()
  if (user.role !== 'super_admin') {
    query.where('clinic_id', user.clinicId!)
  }
  return query
}

const CAMPOS = ['subjective', 'objective', 'assessment', 'plan', 'notes'] as const
const VITAIS = ['bp', 'hr', 'rr', 'temp', 'spo2', 'weight', 'height', 'glucose', 'waist', 'headCirc'] as const
const ENCERRADA = ['completed', 'cancelled', 'no_show', 'expired']

const FINALIZADO = {
  code: 'PRONTUARIO_FINALIZADO',
  error: 'Este prontuário foi finalizado e não aceita alteração. Para corrigir ou completar, registre um adendo.',
}

/** Texto em branco vira null; o resto fica como o médico escreveu. */
const textoOuNull = (v: string | null | undefined) => (typeof v === 'string' && v.trim() ? v.replace(/\u0000/g, '') : null)

function comAdendos(query: any) {
  return query.preload('adendos', (q: any) =>
    q.orderBy('created_at', 'asc').orderBy('id', 'asc').preload('doctor', (d: any) => d.select('id', 'fullName', 'crm', 'crmUf'))
  )
}

export default class MedicalRecordsController {
  /**
   * GET /api/medical-records?patientId=&appointmentId=
   */
  async index({ request, auth }: HttpContext) {
    const patientId = Number(request.input('patientId') ?? 0)
    const appointmentId = Number(request.input('appointmentId') ?? 0)

    const query = MedicalRecord.query().orderBy('created_at', 'desc').preload('doctor')
    comAdendos(query)
    scopeToClinic(query, { auth } as HttpContext)

    if (patientId) query.where('patient_id', patientId)
    if (appointmentId) query.where('appointment_id', appointmentId).orderBy('id', 'asc')

    const records = await query
    return { data: records }
  }

  /**
   * GET /api/medical-records/:id
   */
  async show({ params, auth, response }: HttpContext) {
    const query = MedicalRecord.query().where('id', Number(params.id)).preload('doctor').preload('patient')
    comAdendos(query)
    scopeToClinic(query, { auth } as HttpContext)
    const record = await query.first()
    if (!record) return response.notFound({ error: 'Prontuário não encontrado' })
    return { data: record }
  }

  /**
   * POST /api/medical-records (caminho antigo, mantido).
   * Com appointmentId, atualiza o registro da consulta; sem, cria um novo.
   * Só os campos enviados mudam. Registro finalizado não é alterado.
   */
  async upsert({ request, auth, response }: HttpContext) {
    const data = await request.validateUsing(upsertMedicalRecordValidator)
    const user = auth.getUserOrFail()

    if (!user.clinicId && user.role !== 'super_admin') {
      return response.badRequest({ error: 'Usuário sem clínica' })
    }

    const patient = await Patient.query().where('id', data.patientId).where('clinic_id', user.clinicId!).first()
    if (!patient) {
      return response.notFound({ error: 'Paciente não encontrado' })
    }

    let record: MedicalRecord | null = null
    if (data.appointmentId) {
      record = await MedicalRecord.query()
        .where('appointment_id', data.appointmentId)
        .where('clinic_id', user.clinicId!)
        .orderBy('id', 'asc')
        .first()
    }
    if (record?.finalizadoEm) return response.conflict(FINALIZADO)

    const mudancas: Record<string, unknown> = {}
    for (const c of CAMPOS) if (data[c] !== undefined) mudancas[c] = textoOuNull(data[c])
    if (data.vitals !== undefined) mudancas.vitals = data.vitals ?? null

    if (record) {
      record.merge(mudancas as any)
      await record.save()
    } else {
      if (data.appointmentId) {
        const consulta = await Appointment.query()
          .where('id', data.appointmentId)
          .where('clinic_id', user.clinicId!)
          .where('patient_id', patient.id)
          .first()
        if (!consulta) return response.notFound({ error: 'Consulta não encontrada' })
        if (ENCERRADA.includes(consulta.status)) return response.conflict(FINALIZADO)
      }
      record = await MedicalRecord.create({
        clinicId: user.clinicId!,
        patientId: data.patientId,
        doctorId: user.id,
        appointmentId: data.appointmentId ?? null,
        ...mudancas,
      } as any)
    }

    await record.load('doctor')
    return { data: record }
  }

  /**
   * PATCH /api/medical-records/consulta/:appointmentId
   *
   * Salvamento por bloco: só o que vem na requisição muda. Cria o registro
   * da consulta se ainda não existir. Grava no registro a fotografia do
   * modelo em uso (nome, letra e tipo de cada bloco).
   */
  async patchConsulta({ params, request, auth, response }: HttpContext) {
    const data = await request.validateUsing(patchMedicalRecordValidator)
    const user = auth.getUserOrFail()
    if (!user.clinicId) return response.badRequest({ error: 'Usuário sem clínica' })

    const consulta = await Appointment.query()
      .where('id', Number(params.appointmentId) || 0)
      .where('clinic_id', user.clinicId)
      .first()
    if (!consulta) return response.notFound({ error: 'Consulta não encontrada' })

    const erro = await db.transaction(async (trx) => {
      // Duas abas salvando ao mesmo tempo não criam dois registros.
      await trx.rawQuery('SELECT pg_advisory_xact_lock(?, ?)', [7036, consulta.id])

      let record = await MedicalRecord.query({ client: trx })
        .where('appointment_id', consulta.id)
        .where('clinic_id', consulta.clinicId)
        .orderBy('id', 'asc')
        .first()
      if (record?.finalizadoEm) return { status: 409, body: FINALIZADO }
      if (!record && ENCERRADA.includes(consulta.status)) return { status: 409, body: FINALIZADO }

      const modelo = await resolverModelo(user, data.modelo ?? record?.templateRef)
      const foto = fotografar(modelo.ref, modelo.nome, modelo.estrutura)

      // Blocos que este registro conhece: os do modelo em uso e os que ele já
      // tinha de um modelo anterior.
      const defs = new Map<string, BlocoSnapshot>()
      for (const b of record?.layoutSnapshot?.blocos ?? []) defs.set(b.id, b)
      for (const b of foto.blocos) defs.set(b.id, b)

      const blocks: Record<string, unknown> = { ...(record?.blocks ?? {}) }
      for (const [id, valor] of Object.entries(data.blocks ?? {})) {
        const def = defs.get(id)
        if (!def || def.base !== null || def.tipo === 'vitais') {
          return { status: 422, body: { error: 'Bloco desconhecido neste modelo de prontuário.' } }
        }
        const v = normalizarValorBloco(def.tipo, valor)
        if (v === undefined) return { status: 422, body: { error: `Valor inválido no bloco "${def.titulo}".` } }
        if (v === null) delete blocks[id]
        else blocks[id] = v
      }

      const mudancas: Record<string, unknown> = {}
      for (const c of CAMPOS) {
        const v = data.campos?.[c]
        if (v !== undefined) mudancas[c] = textoOuNull(v)
      }
      if (data.vitals !== undefined) {
        const vitais: Record<string, unknown> = { ...((record?.vitals as any) ?? {}) }
        for (const k of VITAIS) {
          const v = (data.vitals as any)?.[k]
          if (v === undefined) continue
          if (v === null || v === '') delete vitais[k]
          else vitais[k] = v
        }
        mudancas.vitals = Object.keys(vitais).length ? vitais : null
      }
      if (data.cids !== undefined) {
        const vistos = new Set<string>()
        // "G470" vira "G47.0"; sem descrição, entra a da tabela oficial. Código
        // fora da tabela continua aceito (não perde o que o médico escreveu).
        const brutos = (data.cids ?? []).map((c) => ({ code: normalizarCodigo(c.code) ?? c.code, description: (c.description ?? '').trim() }))
        const oficiais = await conferirCids(brutos.map((c) => c.code))
        const cids = brutos
          .map((c) => ({ code: c.code, description: c.description || oficiais.get(c.code)?.descricao || '' }))
          .filter((c) => (vistos.has(c.code) ? false : (vistos.add(c.code), true)))
        mudancas.cids = cids.length ? cids : null
      }
      mudancas.blocks = Object.keys(blocks).length ? blocks : null
      mudancas.layoutSnapshot = juntarSnapshot(foto, record?.layoutSnapshot, new Set(Object.keys(blocks)))
      mudancas.templateRef = modelo.ref

      if (record) {
        record.useTransaction(trx)
        record.merge(mudancas as any)
        await record.save()
      } else {
        record = await MedicalRecord.create(
          {
            clinicId: consulta.clinicId,
            patientId: consulta.patientId,
            doctorId: user.role === 'doctor' ? user.id : consulta.doctorId,
            appointmentId: consulta.id,
            ...mudancas,
          } as any,
          { client: trx }
        )
      }
      return null
    })
    if (erro) return response.status(erro.status).send(erro.body)

    const q = MedicalRecord.query().where('appointment_id', consulta.id).orderBy('id', 'asc').preload('doctor')
    comAdendos(q)
    return { data: await q.firstOrFail() }
  }

  /**
   * POST /api/medical-records/consulta/:appointmentId/adendos  (só médico)
   *
   * Adendo de prontuário finalizado. Não se edita nem se apaga.
   * Consulta finalizada sem registro ganha um registro vazio já fechado,
   * para o adendo ter onde morar.
   */
  async adendo({ params, request, auth, response }: HttpContext) {
    const { texto } = await request.validateUsing(adendoValidator)
    const user = auth.getUserOrFail()
    if (!user.clinicId) return response.badRequest({ error: 'Usuário sem clínica' })

    const consulta = await Appointment.query()
      .where('id', Number(params.appointmentId) || 0)
      .where('clinic_id', user.clinicId)
      .first()
    if (!consulta) return response.notFound({ error: 'Consulta não encontrada' })

    const erro = await db.transaction(async (trx) => {
      await trx.rawQuery('SELECT pg_advisory_xact_lock(?, ?)', [7036, consulta.id])
      let record = await MedicalRecord.query({ client: trx })
        .where('appointment_id', consulta.id)
        .where('clinic_id', consulta.clinicId)
        .orderBy('id', 'asc')
        .first()

      if (record && !record.finalizadoEm) {
        return {
          status: 409,
          body: { code: 'PRONTUARIO_ABERTO', error: 'O prontuário desta consulta ainda está aberto: escreva direto nele.' },
        }
      }
      if (!record) {
        if (consulta.status !== 'completed') {
          return {
            status: 409,
            body: { code: 'PRONTUARIO_ABERTO', error: 'Adendo só existe em consulta finalizada.' },
          }
        }
        record = await MedicalRecord.create(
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
      await MedicalRecordAddendum.create(
        { medicalRecordId: record.id, clinicId: consulta.clinicId, doctorId: user.id, texto },
        { client: trx }
      )
      return null
    })
    if (erro) return response.status(erro.status).send(erro.body)

    const q = MedicalRecord.query().where('appointment_id', consulta.id).orderBy('id', 'asc').preload('doctor')
    comAdendos(q)
    return { data: await q.firstOrFail() }
  }
}
