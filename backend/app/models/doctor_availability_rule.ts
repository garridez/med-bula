import { DateTime } from 'luxon'
import { BaseModel, column, belongsTo } from '@adonisjs/lucid/orm'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'
import User from '#models/user'
import Clinic from '#models/clinic'

/** Modalidades que ocupam horário na agenda. */
export type BookableModality = 'presencial' | 'tele_agendada'

const decimalConsumer = {
  consume: (v: any) => (v == null ? null : Number(v)),
  serialize: (v: any) => (v == null ? null : Number(v)),
}

/**
 * Janela recorrente em que o portal pode oferecer horário deste médico.
 *
 * Não é a agenda: a agenda é `appointments`, abastecida pela secretária. Esta
 * regra só descreve o contorno; o gerador de slots subtrai dela tudo que já
 * estiver marcado.
 */
export default class DoctorAvailabilityRule extends BaseModel {
  public static table = 'doctor_availability_rules'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare doctorId: number

  @column()
  declare clinicId: number

  @column()
  declare modality: BookableModality

  /** 0 = domingo … 6 = sábado. */
  @column()
  declare weekday: number

  /** Hora local (America/Sao_Paulo), formato HH:mm:ss. */
  @column()
  declare startTime: string

  @column()
  declare endTime: string

  @column()
  declare slotMinutes: number

  @column(decimalConsumer)
  declare price: number | null

  @column()
  declare locationLabel: string | null

  @column.date()
  declare validFrom: DateTime | null

  @column.date()
  declare validUntil: DateTime | null

  @column()
  declare isActive: boolean

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime | null

  @belongsTo(() => User, { foreignKey: 'doctorId' })
  declare doctor: BelongsTo<typeof User>

  @belongsTo(() => Clinic)
  declare clinic: BelongsTo<typeof Clinic>
}
