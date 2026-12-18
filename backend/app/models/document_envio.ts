import { DateTime } from 'luxon'
import { BaseModel, column, belongsTo } from '@adonisjs/lucid/orm'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'
import Document from '#models/document'

export type StatusEnvio =
  | 'criado'
  | 'incerto'
  | 'aceito'
  | 'enviado'
  | 'entregue'
  | 'lido'
  | 'erro_envio'
  | 'falhou'

/**
 * Envio de documento ao paciente pelo WhatsApp. Ver migration 0035: a linha
 * nasce antes da chamada à Meta e o status só anda para a frente.
 *
 * Gravação só pelo serviço `whatsapp/enviar_documento.ts` e pelo webhook de
 * status (UPDATE condicional). O modelo serve para leitura.
 */
export default class DocumentEnvio extends BaseModel {
  static table = 'document_envios'

  @column({ isPrimary: true })
  declare id: string

  @column()
  declare documentId: string

  @column()
  declare clinicId: number

  @column()
  declare enviadoPor: number

  @column()
  declare canal: 'whatsapp'

  /** Fora da serialização: a tela recebe o número mascarado. */
  @column({ serializeAs: null })
  declare telefone: string

  @column()
  declare template: string

  @column()
  declare idioma: string

  @column()
  declare status: StatusEnvio

  @column({ serializeAs: null })
  declare wamid: string | null

  @column()
  declare erroCodigo: number | null

  @column()
  declare erroTitulo: string | null

  @column.dateTime()
  declare criadoEm: DateTime

  @column.dateTime()
  declare aceitoEm: DateTime | null

  @column.dateTime()
  declare enviadoEm: DateTime | null

  @column.dateTime()
  declare entregueEm: DateTime | null

  @column.dateTime()
  declare lidoEm: DateTime | null

  @column.dateTime()
  declare falhouEm: DateTime | null

  @column.dateTime()
  declare atualizadoEm: DateTime

  @belongsTo(() => Document)
  declare document: BelongsTo<typeof Document>
}
