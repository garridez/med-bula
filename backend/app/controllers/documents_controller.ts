import type { HttpContext } from '@adonisjs/core/http'
import crypto from 'node:crypto'
import env from '#start/env'
import Document from '#models/document'
import Patient from '#models/patient'
import User from '#models/user'
import Clinic from '#models/clinic'
import PdfService from '#services/pdf_service'
import { sha256Base64 } from '#utils/hash'
import { createDocumentValidator } from '#validators/document'
import type { PrescriptionItem } from '#models/document'
import { emitirReceita, inutilizarNumeroDoDocumento, planejarReceita } from '#services/sncr/emissao'
import { SncrErro } from '#services/sncr/lotes_service'
import db from '@adonisjs/lucid/services/db'
import { ultimoEnvioPorDocumento } from '#services/whatsapp/enviar_documento'

function scopeToClinic(query: any, ctx: HttpContext) {
  const user = ctx.auth.getUserOrFail()
  if (user.role !== 'super_admin') {
    query.where('clinic_id', user.clinicId!)
  }
  return query
}

function makeDeliveryToken(): string {
  return crypto.randomBytes(16).toString('hex')
}

const TYPE_LABELS = {
  prescription: 'Receita',
  exam_request: 'Pedido de exame',
  medical_certificate: 'Atestado',
} as const

export default class DocumentsController {
  /**
   * GET /api/documents?patientId=&appointmentId=&type=
   */
  async index({ request, auth }: HttpContext) {
    const query = Document.semPdf()
      .orderBy('created_at', 'desc')
      .preload('patient')
      .preload('doctor')
      .limit(200)
    scopeToClinic(query, { auth } as HttpContext)

    const patientId = Number(request.input('patientId') ?? 0)
    const appointmentId = Number(request.input('appointmentId') ?? 0)
    const type = request.input('type') as string | undefined

    if (patientId) query.where('patient_id', patientId)
    if (appointmentId) query.where('appointment_id', appointmentId)
    if (type) query.where('type', type)

    const documents = await query
    // Último envio pelo WhatsApp de cada documento (uma consulta só).
    const envios = await ultimoEnvioPorDocumento(documents.map((d) => d.id))
    return {
      data: documents.map((d) => ({ ...d.serialize(), whatsapp: envios.get(d.id) ?? null })),
    }
  }

  /**
   * GET /api/documents/:id
   */
  async show({ params, auth, response }: HttpContext) {
    const query = Document.query()
      .where('id', String(params.id))
      .preload('patient')
      .preload('doctor')
    scopeToClinic(query, { auth } as HttpContext)
    const document = await query.first()
    if (!document) return response.notFound({ error: 'Documento não encontrado' })
    return { data: document }
  }

  /**
   * POST /api/documents
   * Cria + gera PDF + calcula hash. Status fica 'awaiting_signature' aguardando
   * o Drop 4 plugar o Vidaas.
   */
  async store({ request, auth, response }: HttpContext) {
    const data = await request.validateUsing(createDocumentValidator)
    const user = auth.getUserOrFail()
    if (!user.clinicId && user.role !== 'super_admin') {
      return response.badRequest({ error: 'Usuário sem clínica' })
    }
    // A união do payload no validator não chega a escolher o ramo do tipo
    // (a condição recebe o payload, não o documento). Até corrigir lá, o
    // pedido de exames confere aqui: nome e TUSS de 8 dígitos.
    if (data.type === 'exam_request') {
      const itens = (data.payload as any)?.items
      if (!Array.isArray(itens) || !itens.length || itens.length > 100) {
        return response.unprocessableEntity({ error: 'Adicione pelo menos um exame.' })
      }
      for (const i of itens) {
        if (typeof i?.name !== 'string' || !i.name.trim() || i.name.length > 200) {
          return response.unprocessableEntity({ error: 'Todo exame precisa de nome.' })
        }
        if (i.tuss !== undefined && i.tuss !== null && i.tuss !== '' && !/^\d{8}$/.test(String(i.tuss))) {
          return response.unprocessableEntity({ error: `Código TUSS inválido: ${String(i.tuss).slice(0, 20)}` })
        }
      }
    }

    // Carrega contexto do PDF
    const patient = await Patient.query()
      .where('id', data.patientId)
      .where('clinic_id', user.clinicId!)
      .first()
    if (!patient) return response.notFound({ error: 'Paciente não encontrado' })

    // Consulta e prontuário informados têm de ser deste paciente e desta
    // clínica: documento de um paciente não pode ficar preso à consulta de outro.
    if (data.appointmentId) {
      const consulta = await db
        .from('appointments')
        .where({ id: data.appointmentId, clinic_id: user.clinicId, patient_id: patient.id })
        .first()
      if (!consulta) {
        return response.unprocessableEntity({ error: 'A consulta informada não é deste paciente.' })
      }
    }
    if (data.medicalRecordId) {
      const prontuario = await db
        .from('medical_records')
        .where({ id: data.medicalRecordId, clinic_id: user.clinicId, patient_id: patient.id })
        .first()
      if (!prontuario) {
        return response.unprocessableEntity({ error: 'O prontuário informado não é deste paciente.' })
      }
    }

    const clinic = await Clinic.find(user.clinicId)
    if (!clinic) return response.badRequest({ error: 'Clínica não encontrada' })

    const doctor = user.role === 'doctor' ? user : await User.find(user.id)
    if (!doctor) return response.badRequest({ error: 'Médico não encontrado' })

    // Receituário controlado (SNCR, RDC 1.000/2025). Com item controlado, a
    // receita vira um documento por item controlado (com número do SNCR ou,
    // para RCE e RET, sem número até 03/03/2027) mais um com os itens comuns.
    // Regras em app/services/sncr/emissao.ts.
    if (data.type === 'prescription') {
      const itens = ((data.payload as any)?.items ?? []) as PrescriptionItem[]
      const plano = await planejarReceita(itens, { user: doctor, patient, clinic })
      if (plano.problemas.length) {
        return response.unprocessableEntity({
          error: plano.problemas.join(' '),
          code: 'SNCR_PENDENCIAS',
          problemas: plano.problemas,
          pendenciasPaciente: plano.pendenciasPaciente,
          itens: plano.classificados,
        })
      }
      if (plano.controlados.length) {
        try {
          const docs = await emitirReceita(plano, {
            user: doctor,
            patient,
            clinic,
            appointmentId: data.appointmentId ?? null,
            medicalRecordId: data.medicalRecordId ?? null,
            titulo: data.title ?? null,
          })
          for (const d of docs) {
            await d.load('patient')
            await d.load('doctor')
          }
          return response.created({ data: docs[0], documentos: docs })
        } catch (e) {
          if (e instanceof SncrErro) return response.status(e.status).send({ error: e.message, code: e.codigo })
          throw e
        }
      }
    }

    // Cria o registro inicial
    const document = await Document.create({
      clinicId: user.clinicId!,
      patientId: data.patientId,
      doctorId: user.role === 'doctor' ? user.id : user.id, // futuramente: secretária pode emitir em nome de médico
      appointmentId: data.appointmentId ?? null,
      medicalRecordId: data.medicalRecordId ?? null,
      type: data.type,
      title: data.title ?? TYPE_LABELS[data.type],
      payload: data.payload as any,
      status: 'awaiting_signature',
      signatureProvider: null,
      deliveryToken: makeDeliveryToken(),
      viewCount: 0,
    } as any)

    // Gera PDF
    const pdfService = new PdfService()
    const frontendUrl = env.get('FRONTEND_URL', 'http://localhost:3000').split(',')[0].trim()
    // QR no PDF aponta pro fluxo de baixa (farmácia/lab/empresa, sem OTP).
    // O paciente acessa pelo link do WhatsApp, que NÃO tem ?baixa=1.
    const publicUrl = `${frontendUrl}/r/${document.deliveryToken}?baixa=1`
    const pdfBuffer = await pdfService.generate({
      document,
      patient,
      doctor,
      clinic,
      publicUrl,
    })
    const pdfBase64 = pdfBuffer.toString('base64')
    const pdfHash = sha256Base64(pdfBuffer)

    document.merge({
      pdfUnsignedBase64: pdfBase64,
      pdfUnsignedSha256: pdfHash,
    } as any)
    await document.save()

    await document.load('patient')
    await document.load('doctor')

    return response.created({ data: document })
  }

  /**
   * GET /api/documents/:id/pdf
   * Stream o PDF (assinado se disponível, senão o unsigned).
   */
  async pdf({ params, auth, response }: HttpContext) {
    const query = Document.query().where('id', String(params.id))
    scopeToClinic(query, { auth } as HttpContext)
    const document = await query.first()
    if (!document) return response.notFound({ error: 'Documento não encontrado' })

    const base64 = document.pdfSignedBase64 ?? document.pdfUnsignedBase64
    if (!base64) {
      return response.notFound({ error: 'PDF não gerado ainda' })
    }
    const buffer = Buffer.from(base64, 'base64')

    response.header('Content-Type', 'application/pdf')
    response.header(
      'Content-Disposition',
      `inline; filename="${document.type}-${document.id.slice(0, 8)}.pdf"`
    )
    return response.send(buffer)
  }

  /**
   * DELETE /api/documents/:id  (cancela documento, não pode reverter)
   */
  async destroy({ params, auth, response }: HttpContext) {
    const query = Document.query().where('id', String(params.id))
    scopeToClinic(query, { auth } as HttpContext)
    const document = await query.first()
    if (!document) return response.notFound({ error: 'Documento não encontrado' })

    if (document.status === 'signed' || document.status === 'delivered') {
      return response.badRequest({
        error: 'Documento já assinado/entregue não pode ser cancelado',
      })
    }

    // Documento com número do SNCR: o número vira inutilizado na mesma
    // transação (não volta para o estoque; o SNCR não tem devolução).
    await db.transaction(async (trx) => {
      document.useTransaction(trx)
      document.status = 'cancelled'
      await document.save()
      if (document.sncrNumero) await inutilizarNumeroDoDocumento(document.id, trx)
    })
    return { ok: true }
  }
}
