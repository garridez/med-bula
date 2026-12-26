import PDFDocument from 'pdfkit'
import QRCode from 'qrcode'
import type Document from '#models/document'
import type Patient from '#models/patient'
import type User from '#models/user'
import type Clinic from '#models/clinic'
import { LOGO_PNG_BUFFER } from '#utils/logo'
import { gerarPdfDocumento, type TipoDocumentoPdf } from '#services/compartilhado/pdf_documentos'

/**
 * PDF dos documentos comuns: receita simples, pedido de exames e atestado.
 * Receita controlada tem gerador próprio (app/services/sncr).
 *
 * O desenho mora em services/compartilhado/pdf_documentos.ts, que também
 * desenha no navegador o papel do modo contingência. Aqui só se monta o que
 * ele precisa a partir dos modelos e se desenha o QR code.
 *
 * O arquivo gerado aqui é o que o VIDaaS assina (PAdES): o texto não pode
 * afirmar que já está assinado, porque o mesmo arquivo é visto antes da
 * assinatura e também impresso. A faixa de assinatura diz como conferir.
 */
export interface PdfContext {
  document: Document
  patient: Patient
  doctor: User
  clinic: Clinic
  /** URL pública do QR code (registro de recebimento por farmácia, laboratório ou empresa) */
  publicUrl?: string
}

const TIPOS: TipoDocumentoPdf[] = ['prescription', 'exam_request', 'medical_certificate']

function emitidoEm(document: Document): Date {
  const c: any = document.createdAt
  if (!c) return new Date()
  if (typeof c.toJSDate === 'function') return c.toJSDate()
  const d = new Date(String(c))
  return Number.isNaN(d.getTime()) ? new Date() : d
}

async function qrDoRecebimento(url: string | undefined): Promise<Buffer | undefined> {
  if (!url) return undefined
  try {
    const dataUrl = await QRCode.toDataURL(url, { margin: 0, width: 184, color: { dark: '#000000', light: '#ffffff' } })
    return Buffer.from(dataUrl.split(',')[1], 'base64')
  } catch {
    return undefined
  }
}

export default class PdfService {
  async generate(ctx: PdfContext): Promise<Buffer> {
    const tipo = ctx.document.type as TipoDocumentoPdf
    if (!TIPOS.includes(tipo)) throw new Error(`Tipo de documento desconhecido: ${ctx.document.type}`)
    const p: any = ctx.patient
    const m: any = ctx.doctor
    const c: any = ctx.clinic
    const bytes = await gerarPdfDocumento(
      {
        tipo,
        payload: ctx.document.payload ?? {},
        emitidoEm: emitidoEm(ctx.document),
        paciente: { fullName: p.fullName, cpf: p.cpf, birthDate: p.birthDate, address: p.address, city: p.city, state: p.state, zipcode: p.zipcode },
        medico: { fullName: m.fullName, crm: m.crm, crmUf: m.crmUf, specialty: m.specialty, address: m.address, phone: m.phone },
        clinica: { name: c.name, address: c.address, cnpj: c.cnpj, phone: c.phone },
        qrPng: await qrDoRecebimento(ctx.publicUrl),
      },
      { PDFDocument, logo: LOGO_PNG_BUFFER }
    )
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  }
}
