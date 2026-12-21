import type { HttpContext } from '@adonisjs/core/http'
import { DateTime } from 'luxon'
import Patient from '#models/patient'
import Appointment from '#models/appointment'
import MedicalRecord from '#models/medical_record'
import Document from '#models/document'
import {
  createPatientValidator,
  updatePatientValidator,
} from '#validators/patient'

/**
 * Aplica isolamento por clínica:
 * - super_admin vê tudo
 * - demais só veem pacientes da própria clínica
 */
function scopeToClinic(query: any, ctx: HttpContext) {
  const user = ctx.auth.getUserOrFail()
  if (user.role !== 'super_admin') {
    query.where('clinic_id', user.clinicId!)
  }
  return query
}

/**
 * O vine.date() entrega um Date do JS à meia-noite LOCAL do dia digitado.
 * Converte para DateTime do Luxon pelos componentes locais, para o model
 * guardar (e serializar) o mesmo dia, em qualquer fuso do container.
 * Devolve `undefined` se o campo não veio, `null` se veio vazio e
 * `false` se a data está fora da faixa aceitável para um nascimento.
 */
function normalizarNascimento(v: unknown): DateTime | null | undefined | false {
  if (v === undefined) return undefined
  if (v === null || v === '') return null
  let dt: DateTime
  if (v instanceof Date) {
    dt = DateTime.fromObject({ year: v.getFullYear(), month: v.getMonth() + 1, day: v.getDate() })
  } else if (DateTime.isDateTime(v)) {
    dt = v.startOf('day')
  } else {
    dt = DateTime.fromISO(String(v).slice(0, 10))
  }
  if (!dt.isValid) return false
  if (dt.year < 1900 || dt > DateTime.now().endOf('day')) return false
  return dt
}

/** Paciente com o mesmo CPF na clínica (ativo ou removido). */
function buscarPorCpf(clinicId: number, cpf: string, ignorarId?: number) {
  const q = Patient.query().where('clinic_id', clinicId).where('cpf', cpf)
  if (ignorarId) q.whereNot('id', ignorarId)
  return q.first()
}

function respostaDuplicado(response: HttpContext['response'], existente: Patient) {
  return response.conflict({
    error: `Já existe um paciente com este CPF nesta clínica: ${existente.fullName}.`,
    code: 'PACIENTE_DUPLICADO',
    patient: { id: existente.id, fullName: existente.fullName, isActive: existente.isActive },
  })
}

/** Corrida entre dois cadastros simultâneos: o índice único do banco segura. */
function violouUnicidadeCpf(e: any) {
  return e?.code === '23505' && String(e?.constraint ?? '').includes('cpf')
}

export default class PatientsController {
  /**
   * GET /api/patients?q=&limit=
   */
  async index({ request, auth }: HttpContext) {
    const q = (request.input('q') as string | undefined)?.trim()
    const limit = Math.min(Number(request.input('limit', 50)), 200)

    const query = Patient.query()
      .where('is_active', true)
      .orderBy('full_name', 'asc')
      .limit(limit)

    scopeToClinic(query, { auth } as HttpContext)

    if (q && q.length > 0) {
      // CPF e telefone ficam só em dígitos no banco: "083.899" também acha.
      const digitos = q.replace(/\D/g, '')
      query.where((b) => {
        b.whereILike('full_name', `%${q}%`)
        b.orWhereILike('cpf', `%${q}%`)
        b.orWhereILike('phone', `%${q}%`)
        if (digitos.length >= 3 && digitos !== q) {
          b.orWhere('cpf', 'like', `%${digitos}%`)
          b.orWhere('phone', 'like', `%${digitos}%`)
        }
      })
    }

    const patients = await query
    return { data: patients }
  }

  /**
   * GET /api/patients/:id
   */
  async show({ params, auth, response }: HttpContext) {
    const query = Patient.query().where('id', Number(params.id))
    scopeToClinic(query, { auth } as HttpContext)
    const patient = await query.first()
    if (!patient) return response.notFound({ error: 'Paciente não encontrado' })

    await patient.load('appointments', (q) =>
      q.orderBy('scheduled_at', 'desc').limit(20).preload('doctor')
    )

    return { data: patient }
  }

  /**
   * POST /api/patients
   */
  async store({ request, auth, response }: HttpContext) {
    const data = await request.validateUsing(createPatientValidator)
    const user = auth.getUserOrFail()

    // Paciente sempre pertence a uma clínica. O super_admin não tem clínica:
    // cadastra entrando como um usuário dela.
    if (!user.clinicId) {
      return response.badRequest({
        error: 'Seu usuário não está ligado a uma clínica. Entre com um usuário da clínica para cadastrar pacientes.',
      })
    }

    const nascimento = normalizarNascimento(data.birthDate)
    if (nascimento === false) {
      return response.unprocessableEntity({
        errors: [{ field: 'birthDate', message: 'Data de nascimento inválida.' }],
      })
    }
    const dados = { ...data, birthDate: nascimento ?? null }

    if (dados.cpf) {
      const existente = await buscarPorCpf(user.clinicId, dados.cpf)
      if (existente && existente.isActive) return respostaDuplicado(response, existente)
      if (existente) {
        // Mesmo CPF de um paciente removido da lista: é a mesma pessoa.
        // Reativa e atualiza com o que acabou de ser digitado; histórico e
        // prontuário continuam (guarda mínima de 20 anos).
        // Só sobrescreve o que veio preenchido: o formulário rápido da agenda
        // não pode apagar e-mail, endereço ou dados clínicos antigos.
        const preenchidos = Object.fromEntries(
          Object.entries(dados).filter(([, v]) => v !== null && v !== undefined && v !== '')
        )
        existente.merge({ ...preenchidos, isActive: true } as any)
        await existente.save()
        return response.created({ data: existente, reactivated: true })
      }
    }

    try {
      const patient = await Patient.create({
        ...dados,
        clinicId: user.clinicId,
        isActive: true,
      } as any)
      return response.created({ data: patient })
    } catch (e) {
      if (violouUnicidadeCpf(e) && dados.cpf) {
        const existente = await buscarPorCpf(user.clinicId, dados.cpf)
        if (existente) return respostaDuplicado(response, existente)
      }
      throw e
    }
  }

  /**
   * PATCH /api/patients/:id
   */
  async update({ params, request, auth, response }: HttpContext) {
    const data = await request.validateUsing(updatePatientValidator)

    const query = Patient.query().where('id', Number(params.id))
    scopeToClinic(query, { auth } as HttpContext)
    const patient = await query.first()
    if (!patient) return response.notFound({ error: 'Paciente não encontrado' })

    const nascimento = normalizarNascimento(data.birthDate)
    if (nascimento === false) {
      return response.unprocessableEntity({
        errors: [{ field: 'birthDate', message: 'Data de nascimento inválida.' }],
      })
    }
    const dados: Record<string, unknown> = { ...data }
    if (nascimento !== undefined) dados.birthDate = nascimento

    if (data.cpf && data.cpf !== patient.cpf) {
      const existente = await buscarPorCpf(patient.clinicId, data.cpf, patient.id)
      if (existente) return respostaDuplicado(response, existente)
    }

    patient.merge(dados as any)
    try {
      await patient.save()
    } catch (e) {
      if (violouUnicidadeCpf(e) && data.cpf) {
        const existente = await buscarPorCpf(patient.clinicId, data.cpf, patient.id)
        if (existente) return respostaDuplicado(response, existente)
      }
      throw e
    }

    return { data: patient }
  }

  /**
   * DELETE /api/patients/:id  (soft delete)
   */
  async destroy({ params, auth, response }: HttpContext) {
    const query = Patient.query().where('id', Number(params.id))
    scopeToClinic(query, { auth } as HttpContext)
    const patient = await query.first()
    if (!patient) return response.notFound({ error: 'Paciente não encontrado' })

    patient.isActive = false
    await patient.save()

    return { ok: true }
  }

  /**
   * GET /api/patients/:id/history?limit=10&excludeAppointmentId=N
   *
   * Retorna últimas consultas do paciente, com SOAP + documentos aninhados.
   * Usado pela sala de consulta pra mostrar histórico na sidebar direita.
   *
   * excludeAppointmentId: se passado, omite essa consulta (a atual). Evita
   * mostrar "histórico" da consulta em andamento.
   */
  async history({ params, request, auth, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const limit = Math.min(Number(request.input('limit', 10)), 50)
    const exclude = Number(request.input('excludeAppointmentId', 0))

    const patient = await Patient.find(params.id)
    if (!patient || (user.role !== 'super_admin' && patient.clinicId !== user.clinicId)) {
      return response.notFound({ error: 'Paciente não encontrado' })
    }

    // Carrega consultas + médico + record SOAP + documentos
    const appointmentsQuery = Appointment.query()
      .where('patient_id', patient.id)
      .where('clinic_id', patient.clinicId)
      .whereNot('status', 'cancelled')
      .orderBy('scheduled_at', 'desc')
      .limit(limit)
      .preload('doctor', (q) => q.select('id', 'fullName', 'crm', 'crmUf', 'specialty'))
      .preload('insurance')
    if (exclude) appointmentsQuery.whereNot('id', exclude)

    const appointments = await appointmentsQuery
    const apptIds = appointments.map((a) => a.id)
    if (apptIds.length === 0) {
      return { data: [] }
    }

    const records = await MedicalRecord.query()
      .whereIn('appointment_id', apptIds)
      .orderBy('id', 'desc')
      .preload('adendos', (q) =>
        q.orderBy('created_at', 'asc').orderBy('id', 'asc').preload('doctor', (d) => d.select('id', 'fullName'))
      )
    // Em ordem decrescente de id: o Map fica com o primeiro registro da consulta.
    const recordsByAppt = new Map(records.map((r) => [r.appointmentId, r]))

    const documents = await Document.semPdf()
      .whereIn('appointment_id', apptIds)
      .orderBy('created_at', 'asc')
    const docsByAppt = new Map<number, Document[]>()
    for (const d of documents) {
      // Já filtrado por whereIn(appointment_id, apptIds), então != null
      const apptId = d.appointmentId!
      const list = docsByAppt.get(apptId) ?? []
      list.push(d)
      docsByAppt.set(apptId, list)
    }

    const data = appointments.map((a) => {
      const rec = recordsByAppt.get(a.id)
      return {
        id: a.id,
        scheduledAt: a.scheduledAt,
        status: a.status,
        reason: a.reason,
        doctor: a.doctor
          ? {
              id: a.doctor.id,
              fullName: a.doctor.fullName,
              crm: a.doctor.crm,
              crmUf: a.doctor.crmUf,
              specialty: a.doctor.specialty,
            }
          : null,
        insurance: a.insurance ? { id: a.insurance.id, name: a.insurance.name } : null,
        record: rec
          ? {
              subjective: rec.subjective,
              objective: rec.objective,
              assessment: rec.assessment,
              plan: rec.plan,
              notes: rec.notes,
              vitals: rec.vitals,
              blocks: rec.blocks,
              cids: rec.cids,
              layoutSnapshot: rec.layoutSnapshot,
              finalizadoEm: rec.finalizadoEm,
              adendos: rec.adendos.map((ad) => ({
                id: ad.id,
                texto: ad.texto,
                createdAt: ad.createdAt,
                doctor: ad.doctor ? { id: ad.doctor.id, fullName: ad.doctor.fullName } : null,
              })),
            }
          : null,
        documents: (docsByAppt.get(a.id) ?? []).map((d) => ({
          id: d.id,
          type: d.type,
          status: d.status,
          createdAt: d.createdAt,
        })),
      }
    })

    return { data }
  }
}
