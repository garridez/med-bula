import { DateTime } from 'luxon'
import { BaseModel, column, belongsTo } from '@adonisjs/lucid/orm'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'
import User from '#models/user'

/**
 * Exceção pontual: férias, feriado, tarde de folga.
 *
 * Impede que o horário seja OFERECIDO. Diferente de appointment cancelado,
 * que devolve um horário já marcado.
 */
export default class DoctorAvailabilityBlock extends BaseModel {
  public static table = 'doctor_availability_blocks'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare doctorId: number

  @column.dateTime()
  declare startsAt: DateTime

  @column.dateTime()
  declare endsAt: DateTime

  @column()
  declare reason: string | null

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime | null

  @belongsTo(() => User, { foreignKey: 'doctorId' })
  declare doctor: BelongsTo<typeof User>
}
