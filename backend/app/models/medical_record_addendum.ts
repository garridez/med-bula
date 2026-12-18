import { DateTime } from 'luxon'
import { BaseModel, column, belongsTo } from '@adonisjs/lucid/orm'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'
import User from '#models/user'

/**
 * Adendo de prontuário finalizado. O banco não aceita UPDATE nem DELETE
 * nesta tabela: adendo errado se corrige com outro adendo.
 */
export default class MedicalRecordAddendum extends BaseModel {
  static table = 'medical_record_addenda'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare medicalRecordId: number

  @column()
  declare clinicId: number

  @column()
  declare doctorId: number

  @column()
  declare texto: string

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @belongsTo(() => User, { foreignKey: 'doctorId' })
  declare doctor: BelongsTo<typeof User>
}
