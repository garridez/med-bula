import { DateTime } from 'luxon'
import { BaseModel, column } from '@adonisjs/lucid/orm'

export type LeadStatus = 'novo' | 'em_contato' | 'cliente' | 'descartado'

/**
 * Pedido de contato vindo da landing (migration 0027). Dado pessoal:
 * apagar quando não servir mais (o admin tem o botão).
 */
export default class Lead extends BaseModel {
  @column({ isPrimary: true })
  declare id: number

  @column()
  declare name: string

  /** Só dígitos, com DDD. */
  @column()
  declare phone: string

  @column()
  declare email: string | null

  @column()
  declare specialty: string | null

  @column()
  declare city: string | null

  @column()
  declare message: string | null

  /** utm_source ou origem informada pela página. */
  @column()
  declare source: string | null

  @column()
  declare consentVersion: string

  /** sha256(APP_KEY:ip). Nunca sai na API. */
  @column({ serializeAs: null })
  declare ipHash: string

  @column()
  declare status: LeadStatus

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime | null
}
