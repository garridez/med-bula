import { DateTime } from 'luxon'
import vine from '@vinejs/vine'
import type { HttpContext } from '@adonisjs/core/http'
import Document from '#models/document'
import DocumentDispensing from '#models/document_dispensing'
import { whatsapp } from '#services/whatsapp_service'
import {
  EnvioRecusado,
  enviarDocumentoPorWhatsApp,
  enviosDoDocumento,
  textoDaMensagem,
  urlDocumento,
} from '#services/whatsapp/enviar_documento'
import { isValidCnpj, digitsOnlyCnpj, formatCnpj } from '#utils/cnpj'
import db from '@adonisjs/lucid/services/db'
import { createHmac, timingSafeEqual } from 'node:crypto'
import env from '#start/env'

/** Erros seguidos no código do paciente antes de bloquear o link. */
const OTP_MAX_FALHAS = 5
const OTP_MINUTOS_BLOQUEIO = 15

const NAO_ASSINADO =
  'O médico ainda não assinou este documento digitalmente. Se você recebeu a via impressa e assinada, é ela que vale.'

type ResultadoCodigo = 'ok' | 'errado' | 'bloqueado'

/**
 * Confere o código do paciente contando a tentativa ANTES de comparar, em um
 * UPDATE só: pedidos em paralelo não passam do limite. Acertar zera a conta.
 */
async function conferirCodigo(document: Document, otp: string): Promise<ResultadoCodigo> {
  const r = await db.rawQuery(
    `UPDATE documents
        SET otp_falhas = CASE WHEN otp_bloqueado_ate IS NOT NULL THEN 1 ELSE otp_falhas + 1 END,
            otp_bloqueado_ate = CASE
              WHEN (CASE WHEN otp_bloqueado_ate IS NOT NULL THEN 1 ELSE otp_falhas + 1 END) >= ?
              THEN now() + (? * interval '1 minute') ELSE NULL END
      WHERE id = ? AND (otp_bloqueado_ate IS NULL OR otp_bloqueado_ate <= now())
      RETURNING id`,
    [OTP_MAX_FALHAS, OTP_MINUTOS_BLOQUEIO, document.id]
  )
  if (!r.rows?.length) return 'bloqueado'

  const phone = (document.patient?.phone ?? '').replace(/\D/g, '')
  if (phone.length < 4 || otp !== phone.slice(-4)) return 'errado'

  await db.from('documents').where('id', document.id).update({ otp_falhas: 0, otp_bloqueado_ate: null })
  return 'ok'
}

const assinado = (d: Document) => d.status === 'signed' || d.status === 'delivered'

/*
 | Chave curta de acesso ao PDF, entregue depois do código certo.
 |
 | O link do PDF vai para a barra de endereço quando o paciente abre ou baixa
 | o arquivo (navegador interno do WhatsApp não mostra PDF dentro da página).
 | Antes ele levava `?otp=` com os 4 dígitos do telefone: ficavam no
 | histórico e nos logs, e cada abertura contava como tentativa. Agora leva
 | `?k=<validade>.<HMAC(APP_KEY, token.validade)>`, que vale 30 minutos e
 | só para este documento.
 */
const CHAVE_PDF_MINUTOS = 30

function assinaturaChave(token: string, validade: number): string {
  return createHmac('sha256', env.get('APP_KEY')).update(`pdf.${token}.${validade}`).digest('hex').slice(0, 32)
}

function chavePdf(token: string): string {
  const validade = Math.floor(Date.now() / 1000) + CHAVE_PDF_MINUTOS * 60
  return `${validade}.${assinaturaChave(token, validade)}`
}

function chavePdfValida(token: string, k: string): boolean {
  const m = /^(\d{10})\.([0-9a-f]{32})$/.exec(k)
  if (!m) return false
  const validade = Number(m[1])
  if (validade < Math.floor(Date.now() / 1000)) return false
  const esperado = Buffer.from(assinaturaChave(token, validade), 'hex')
  const recebido = Buffer.from(m[2], 'hex')
  return esperado.length === recebido.length && timingSafeEqual(esperado, recebido)
}

/** "(31) •••••-••••": mostra só o DDD. Os 4 últimos dígitos são o código. */
function dicaTelefone(phone: string): string {
  return phone.length >= 10 ? `(${phone.slice(0, 2)}) •••••-••••` : 'telefone cadastrado'
}

const verifyValidator = vine.compile(
  vine.object({
    otp: vine.string().trim().regex(/^\d{4}$/),
  })
)

const dispenseValidator = vine.compile(
  vine.object({
    cnpj: vine.string().trim(),
    name: vine.string().trim().maxLength(200).optional().nullable(),
  })
)

const TYPE_LABELS = {
  prescription: 'sua receita',
  exam_request: 'seu pedido de exame',
  medical_certificate: 'seu atestado',
} as const

/** Mapeia tipo de doc → metadados de quem dá baixa */
const DISPENSING_META = {
  prescription: {
    actorType: 'pharmacy' as const,
    actor: 'farmácia',
    cnpjLabel: 'CNPJ da farmácia',
    nameLabel: 'Nome da farmácia (opcional)',
    actionLabel: 'Registrar',
    description: 'Registre a dispensação dos medicamentos.',
  },
  exam_request: {
    actorType: 'lab' as const,
    actor: 'laboratório',
    cnpjLabel: 'CNPJ do laboratório',
    nameLabel: 'Nome do laboratório (opcional)',
    actionLabel: 'Registrar',
    description: 'Registre a entrada do pedido no laboratório.',
  },
  medical_certificate: {
    actorType: 'employer' as const,
    actor: 'empresa',
    cnpjLabel: 'CNPJ da empresa',
    nameLabel: 'Razão social (opcional)',
    actionLabel: 'Registrar',
    description: 'Registre o recebimento do atestado.',
  },
}

/**
 * Endpoints PÚBLICOS, sem auth middleware. Há dois fluxos:
 *
 *  1) PACIENTE (recebe link via WhatsApp): /api/public/r/:token + OTP
 *     OTP = últimos 4 dígitos do telefone do paciente.
 *
 *  2) FARMÁCIA / LABORATÓRIO / EMPRESA (escaneia QR no PDF): mesmo /api/public/r/:token
 *     mas com query ?baixa=1. Não pede OTP, só CNPJ. CNPJ é registrado pra
 *     auditoria, e o documento é marcado como entregue/dispensado.
 *
 * Justificativa de não pedir OTP no fluxo 2: a farmácia não tem o telefone
 * do paciente. O QR no PDF físico é o token de acesso. CNPJ serve pra log.
 */
export default class DocumentDeliveryController {
  /**
   * GET /api/public/r/:token  → meta-info pra a tela.
   */
  async preview({ params, response }: HttpContext) {
    const token = params.token as string
    const document = await Document.query()
      .where('delivery_token', token)
      .preload('patient')
      .preload('doctor')
      .first()

    if (!document) {
      return response.notFound({ error: 'Documento não encontrado ou link expirado' })
    }
    if (document.status === 'cancelled') {
      return response.gone({ error: 'Documento cancelado' })
    }

    const patient = document.patient
    const phone = (patient?.phone ?? '').replace(/\D/g, '')
    const masked = patient?.fullName ? this.maskName(patient.fullName) : 'Paciente'
    const phoneHint = dicaTelefone(phone)

    const dispensing = DISPENSING_META[document.type] ?? DISPENSING_META.prescription

    // Conta dispensações prévias (warning pra farmácia)
    const priorCount = await DocumentDispensing.query()
      .where('document_id', document.id)
      .count('* as total')
    const priorDispensings = Number((priorCount[0] as any)?.$extras?.total ?? 0)

    return {
      data: {
        type: document.type,
        typeLabel: TYPE_LABELS[document.type] ?? 'seu documento',
        status: document.status,
        assinado: assinado(document),
        patientName: masked,
        patientCpf: this.maskCpf(patient?.cpf ?? null),
        phoneHint,
        doctorName: document.doctor?.fullName ?? null,
        clinicName: 'Clínica',
        dispensing,
        priorDispensings,
      },
    }
  }

  /**
   * POST /api/public/r/:token/verify  body: { otp }, fluxo paciente
   */
  async verify({ params, request, response }: HttpContext) {
    const { otp } = await request.validateUsing(verifyValidator)
    const token = params.token as string

    const document = await Document.query()
      .where('delivery_token', token)
      .preload('patient')
      .first()
    if (!document) return response.notFound({ error: 'Link inválido' })
    if (document.status === 'cancelled') {
      return response.gone({ error: 'Documento cancelado' })
    }

    const phone = (document.patient?.phone ?? '').replace(/\D/g, '')
    if (phone.length < 4) {
      return response.badRequest({ error: 'Paciente sem telefone cadastrado' })
    }
    if (!assinado(document)) {
      return response.conflict({ error: NAO_ASSINADO, code: 'NAO_ASSINADO' })
    }
    const resultado = await conferirCodigo(document, otp)
    if (resultado === 'bloqueado') {
      return response.tooManyRequests({
        error: `Muitas tentativas. Espere ${OTP_MINUTOS_BLOQUEIO} minutos e tente de novo.`,
        code: 'CODIGO_BLOQUEADO',
      })
    }
    if (resultado === 'errado') {
      return response.unauthorized({ error: 'Código incorreto. Confira os 4 últimos dígitos do seu telefone.' })
    }

    if (!document.firstViewedAt) document.firstViewedAt = DateTime.now()
    if (!document.deliveredAt) {
      document.deliveredAt = DateTime.now()
      if (document.status === 'signed') document.status = 'delivered'
    }
    document.viewCount = (document.viewCount ?? 0) + 1
    await document.save()

    return {
      data: {
        ok: true,
        pdfUrl: `/api/public/r/${token}/pdf?k=${chavePdf(token)}`,
        type: document.type,
        status: document.status,
      },
    }
  }

  /**
   * POST /api/public/r/:token/dispense  body: { cnpj, name? }, fluxo farmácia/lab/empresa
   *
   * Sem OTP. CNPJ valida formato + dígitos verificadores. Cria registro de
   * dispensing pra audit trail e retorna URL do PDF (que aceita o
   * dispensingId no lugar do OTP).
   */
  async dispense({ params, request, response }: HttpContext) {
    const data = await request.validateUsing(dispenseValidator)
    const token = params.token as string

    const document = await Document.query()
      .where('delivery_token', token)
      .preload('patient')
      .first()
    if (!document) return response.notFound({ error: 'Link inválido' })
    if (document.status === 'cancelled') {
      return response.gone({ error: 'Documento cancelado' })
    }
    // Receita com número do SNCR: a dispensação vale só se registrada no
    // SNCR (RDC 1.000/2025, art. 13). A baixa daqui não substitui.
    if (document.sncrModo === 'numerado') {
      return response.conflict({
        error: `Receita controlada com número do SNCR (${document.sncrNumero}). Registre a dispensação em sncr.anvisa.gov.br.`,
      })
    }

    const cnpj = digitsOnlyCnpj(data.cnpj)
    if (!isValidCnpj(cnpj)) {
      return response.badRequest({
        error: 'CNPJ inválido. Confira os dígitos.',
      })
    }

    const meta = DISPENSING_META[document.type] ?? DISPENSING_META.prescription

    const dispensing = await DocumentDispensing.create({
      documentId: document.id,
      cnpj,
      name: data.name?.trim() || null,
      actorType: meta.actorType,
      ipAddress: request.ip(),
      dispensedAt: DateTime.now(),
    } as any)

    if (!document.deliveredAt) {
      document.deliveredAt = DateTime.now()
      if (document.status === 'signed') document.status = 'delivered'
      await document.save()
    }

    return {
      data: {
        ok: true,
        dispensingId: dispensing.id,
        cnpjFormatted: formatCnpj(cnpj),
        pdfUrl: `/api/public/r/${token}/pdf?dispensingId=${dispensing.id}`,
      },
    }
  }

  /**
   * GET /api/public/r/:token/pdf?k=xxxx  OR  ?dispensingId=xxx  OR  ?otp=xxxx
   * `k` é a chave curta que o verify devolve (o caminho do paciente hoje);
   * `otp` continua aceito para link antigo. `baixar=1` manda como anexo.
   */
  async pdf({ params, request, response }: HttpContext) {
    const otp = (request.input('otp') as string | undefined) ?? ''
    const chave = String(request.input('k') ?? '')
    const dispensingId = (request.input('dispensingId') as string | undefined) ?? ''
    const token = params.token as string

    const document = await Document.query()
      .where('delivery_token', token)
      .preload('patient')
      .first()
    if (!document) return response.notFound({ error: 'Link inválido' })
    if (document.status === 'cancelled') return response.gone({ error: 'Cancelado' })

    let authorized = false

    // Path 0: chave curta do paciente (depois do código certo), só assinado.
    if (chave) {
      if (!assinado(document)) {
        return response.conflict({ error: NAO_ASSINADO, code: 'NAO_ASSINADO' })
      }
      if (!chavePdfValida(token, chave)) {
        return response.unauthorized({
          error: 'Este link do PDF venceu. Volte à página do documento e digite o código de novo.',
          code: 'CHAVE_VENCIDA',
        })
      }
      authorized = true
    }

    // Path 1: paciente (OTP = últimos 4 do telefone), só documento assinado
    // e com o mesmo limite de tentativas do verify.
    if (!authorized && otp) {
      if (!assinado(document)) {
        return response.conflict({ error: NAO_ASSINADO, code: 'NAO_ASSINADO' })
      }
      const resultado = await conferirCodigo(document, otp)
      if (resultado === 'bloqueado') {
        return response.tooManyRequests({ error: 'Muitas tentativas. Tente mais tarde.' })
      }
      if (resultado === 'ok') authorized = true
    }

    // Path 2: farmácia/lab/empresa (dispensingId válido)
    if (!authorized && dispensingId) {
      const dispensing = await DocumentDispensing.query()
        .where('id', dispensingId)
        .where('document_id', document.id)
        .first()
      if (dispensing) authorized = true
    }

    if (!authorized) {
      return response.unauthorized({ error: 'Não autorizado' })
    }

    const base64 = document.pdfSignedBase64 ?? document.pdfUnsignedBase64
    if (!base64) return response.notFound({ error: 'PDF indisponível' })

    const nomes: Record<string, string> = {
      prescription: 'receita',
      exam_request: 'pedido-de-exames',
      medical_certificate: 'atestado',
    }
    const arquivo = `${nomes[document.type] ?? 'documento'}-${document.id.slice(0, 8)}.pdf`
    const anexo = request.input('baixar') === '1'
    response.header('Content-Type', 'application/pdf')
    response.header('Content-Disposition', `${anexo ? 'attachment' : 'inline'}; filename="${arquivo}"`)
    // Documento com dado de paciente: nada de cache compartilhado.
    response.header('Cache-Control', 'private, no-store')
    return response.send(Buffer.from(base64, 'base64'))
  }

  /**
   * POST /api/documents/:id/send-whatsapp  (auth)
   *
   * Com a Cloud API configurada (WHATSAPP_PROVIDER=meta + token + número),
   * envia o template pelo número do bula e devolve o envio ('aceito' não é
   * entrega: a tela acompanha por GET /documents/:id/envios). Sem integração,
   * ou se a Meta recusar na hora, devolve enviado:false com o texto e o link
   * para o médico mandar pelo WhatsApp dele. Nunca diz "enviado" sem wamid.
   */
  async sendToWhatsApp({ params, auth, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const document = await Document.query()
      .where('id', params.id)
      .where('clinic_id', user.clinicId!)
      .preload('patient')
      .preload('doctor')
      .first()
    if (!document) return response.notFound({ error: 'Documento não encontrado' })

    if (document.status === 'cancelled') {
      return response.conflict({ error: 'Documento cancelado não é enviado.' })
    }
    if (!assinado(document)) {
      return response.conflict({ error: 'Assine o documento antes de enviar ao paciente.' })
    }
    const phone = (document.patient?.phone ?? '').replace(/\D/g, '')
    if (phone.length < 10) {
      return response.badRequest({
        error: 'Paciente sem telefone com DDD no cadastro. Complete a ficha para enviar pelo WhatsApp.',
      })
    }

    const url = urlDocumento(document)
    const mensagem = textoDaMensagem(document)
    const manual = { url, telefone: phone, mensagem }

    // Sem integração de envio, quem manda é o próprio médico, pelo WhatsApp
    // dele: a tela abre a conversa com a mensagem pronta.
    if (!whatsapp.enviaDeVerdade()) {
      return { data: { ok: true, enviado: false, automatico: false, ...manual } }
    }

    try {
      const envio = await enviarDocumentoPorWhatsApp(document, user.id)
      const recusado = envio.status === 'erro_envio'
      return {
        data: {
          ok: true,
          automatico: true,
          // 'incerto' também não é "enviado": a tela mostra o aviso.
          enviado: !recusado && envio.status !== 'incerto',
          envio,
          ...manual,
        },
      }
    } catch (e) {
      if (e instanceof EnvioRecusado) {
        return response.status(e.status).send({ error: e.message, code: e.code })
      }
      throw e
    }
  }

  /**
   * GET /api/documents/:id/envios  (auth)
   * Envios do documento pelo WhatsApp, mais novo primeiro.
   */
  async envios({ params, auth, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const document = await Document.query()
      .where('id', params.id)
      .where('clinic_id', user.clinicId!)
      .select('id')
      .first()
    if (!document) return response.notFound({ error: 'Documento não encontrado' })
    return { data: await enviosDoDocumento(document.id) }
  }

  // ----- Helpers -----
  private maskName(name: string): string {
    const parts = name.split(' ').filter(Boolean)
    if (parts.length <= 1) return parts[0] ?? ''
    return parts[0] + ' ' + parts.slice(1).map((p) => p[0]?.toUpperCase() + '.').join(' ')
  }

  private maskCpf(cpf: string | null): string | null {
    if (!cpf) return null
    const d = cpf.replace(/\D/g, '')
    if (d.length !== 11) return cpf
    return `***.${d.slice(3, 6)}.${d.slice(6, 9)}-**`
  }
}
