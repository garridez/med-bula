import { DateTime } from 'luxon'
import { randomUUID } from 'node:crypto'
import { BaseModel, beforeCreate, column, belongsTo } from '@adonisjs/lucid/orm'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'
import Clinic from '#models/clinic'
import Patient from '#models/patient'
import User from '#models/user'
import Appointment from '#models/appointment'
import MedicalRecord from '#models/medical_record'

export type DocumentType = 'prescription' | 'exam_request' | 'medical_certificate'
export type DocumentStatus =
  | 'draft'
  | 'awaiting_signature'
  | 'signed'
  | 'delivered'
  | 'cancelled'

export type PrescriptionType =
  | 'simples'
  | 'duas_vias'
  | 'controle_especial'
  | 'controle_antimicrobiano'

export type UsageType =
  | 'nao_informada'
  | 'uso_continuo'
  | 'comprimidos'
  | 'embalagens'
  | 'unidades'

/**
 * Drop C, Item de prescrição com autocomplete.
 *
 * Modo 1, medicamento do catálogo: medicationId + medicationTitle + posology
 * Modo 2, texto livre: freeText
 *
 * Campos legados mantidos como optional pra renderizar receitas antigas.
 */
export interface PrescriptionItem {
  // Catálogo
  medicationId?: string | null
  medicationTitle?: string | null
  activeIngredient?: string | null
  laboratoryName?: string | null
  category?: string | null
  unit?: string | null

  // Texto livre
  freeText?: string | null

  // Comum
  posology?: string | null
  prescriptionType?: PrescriptionType
  usageType?: UsageType
  usageQuantity?: number | null
  /** CID-10 do item (anabolizante, lista C5). */
  cid?: string | null
  /** Fora do catálogo, preenchido pelo médico (receita controlada). */
  manual?: { nome?: string | null; principio?: string | null; concentracao?: string | null; forma?: string | null } | null

  // Legados
  name?: string
  dose?: string
  route?: string
  frequency?: string
  duration?: string
  notes?: string
  controlled?: boolean
}

export interface ExamItem {
  name: string
  tuss?: string
  notes?: string
}

export interface CertificatePayload {
  reason?: string | null
  daysOff: number
  cid?: string
  notes?: string
}

export type DocumentPayload =
  | { items: PrescriptionItem[] }
  | { items: ExamItem[] }
  | CertificatePayload

export default class Document extends BaseModel {
  /**
   * Os dois PDFs em base64 moram na própria linha (centenas de KB cada).
   * Lista que não serve o PDF usa esta consulta, que não os traz do banco.
   */
  static semPdf() {
    const fora = new Set(['pdf_unsigned_base64', 'pdf_signed_base64'])
    const colunas = [...this.$columnsDefinitions.values()].map((c) => c.columnName).filter((c) => !fora.has(c))
    return this.query().select(colunas.map((c) => `documents.${c}`))
  }

  static selfAssignPrimaryKey = true
  static table = 'documents'

  /**
   * Gera UUID em JS antes do insert. Necessário porque selfAssignPrimaryKey=true
   * faz o Lucid não ler de volta o gen_random_uuid() do Postgres, e o modelo
   * fica com id undefined, quebrando qualquer .save() subsequente.
   */
  @beforeCreate()
  static assignUuid(model: Document) {
    if (!model.id) {
      model.id = randomUUID()
    }
  }

  @column({ isPrimary: true })
  declare id: string

  @column()
  declare clinicId: number

  @column()
  declare patientId: number

  @column()
  declare doctorId: number

  @column()
  declare appointmentId: number | null

  @column()
  declare medicalRecordId: number | null

  @column()
  declare type: DocumentType

  @column()
  declare title: string | null

  @column({
    prepare: (v) => (v ? JSON.stringify(v) : null),
    consume: (v) => (typeof v === 'string' ? JSON.parse(v) : v),
  })
  declare payload: DocumentPayload

  @column({ serializeAs: null, columnName: 'pdf_unsigned_base64' })
  declare pdfUnsignedBase64: string | null

  @column({ columnName: 'pdf_unsigned_sha256' })
  declare pdfUnsignedSha256: string | null

  @column({ serializeAs: null, columnName: 'pdf_signed_base64' })
  declare pdfSignedBase64: string | null

  // Receituário controlado (SNCR). Migration 0029: não mudam depois de gravados.
  @column({ columnName: 'sncr_tipo' })
  declare sncrTipo: 'NRA' | 'NRB' | 'NRB2' | 'NRR' | 'NRT' | 'RCE' | 'RET' | null

  @column({ columnName: 'sncr_modo' })
  declare sncrModo: 'numerado' | 'transicao' | null

  @column({ columnName: 'sncr_numero' })
  declare sncrNumero: string | null

  @column({ columnName: 'sncr_ambiente' })
  declare sncrAmbiente: 'hmg' | 'prd' | null

  @column()
  declare signatureProvider: string | null

  // Resposta do provedor de assinatura. Fica no servidor.
  @column({
    serializeAs: null,
    prepare: (v) => (v ? JSON.stringify(v) : null),
    consume: (v) => (typeof v === 'string' ? JSON.parse(v) : v),
  })
  declare signatureMetadata: Record<string, unknown> | null

  @column()
  declare status: DocumentStatus

  @column()
  declare deliveryToken: string | null

  @column.dateTime()
  declare deliveredAt: DateTime | null

  @column.dateTime()
  declare firstViewedAt: DateTime | null

  @column()
  declare viewCount: number

  /** Erros seguidos no código do link público e bloqueio temporário (migration 0031). */
  @column()
  declare otpFalhas: number

  @column.dateTime()
  declare otpBloqueadoAte: DateTime | null

  @column()
  declare pharmacyCnpj: string | null

  @column.dateTime()
  declare dispensedAt: DateTime | null

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime | null

  @belongsTo(() => Clinic)
  declare clinic: BelongsTo<typeof Clinic>

  @belongsTo(() => Patient)
  declare patient: BelongsTo<typeof Patient>

  @belongsTo(() => User, { foreignKey: 'doctorId' })
  declare doctor: BelongsTo<typeof User>

  @belongsTo(() => Appointment)
  declare appointment: BelongsTo<typeof Appointment>

  @belongsTo(() => MedicalRecord)
  declare medicalRecord: BelongsTo<typeof MedicalRecord>
}
