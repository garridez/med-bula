import { DateTime } from 'luxon'
import { BaseModel, column, belongsTo } from '@adonisjs/lucid/orm'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'
import User from '#models/user'

export type DisplayMode = 'contato' | 'agenda'

const decimalConsumer = {
  consume: (v: any) => (v == null ? null : Number(v)),
  serialize: (v: any) => (v == null ? null : Number(v)),
}

/**
 * Pareamento com o perfil do médico no bula.com.br e preferências de exposição.
 *
 * O padrão é `contato`: o perfil segue mostrando só WhatsApp e telefone.
 * Publicar agenda é opt-in, e desligar não cancela o que já foi confirmado.
 */
export default class DoctorPublicProfile extends BaseModel {
  public static table = 'doctor_public_profiles'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare doctorId: number

  /** Opaco e rotacionável. É o que aparece na URL pública. */
  @column()
  declare publicToken: string

  @column()
  declare displayMode: DisplayMode

  @column()
  declare externalProfileId: number | null

  @column()
  declare acceptsPresencial: boolean

  @column()
  declare acceptsTeleAgendada: boolean

  @column()
  declare acceptsTeleAssincrona: boolean

  @column()
  declare acceptsTeleOnDemand: boolean

  @column(decimalConsumer)
  declare defaultPrice: number | null

  @column()
  declare leadTimeMinutes: number

  @column()
  declare horizonDays: number

  @column()
  declare holdMinutes: number

  @column()
  declare asyncSlaHours: number

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime | null

  @belongsTo(() => User, { foreignKey: 'doctorId' })
  declare doctor: BelongsTo<typeof User>

  /** Modalidades habilitadas, na forma que a API pública devolve. */
  get modalities(): string[] {
    const lista: string[] = []
    if (this.acceptsPresencial) lista.push('presencial')
    if (this.acceptsTeleAgendada) lista.push('tele_agendada')
    if (this.acceptsTeleAssincrona) lista.push('tele_assincrona')
    if (this.acceptsTeleOnDemand) lista.push('tele_on_demand')
    return lista
  }
}
