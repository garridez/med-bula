import { DateTime } from 'luxon'
import { BaseModel, column, belongsTo, hasMany } from '@adonisjs/lucid/orm'
import type { BelongsTo, HasMany } from '@adonisjs/lucid/types/relations'
import Clinic from '#models/clinic'
import Patient from '#models/patient'
import User from '#models/user'
import Appointment from '#models/appointment'
import MedicalRecordAddendum from '#models/medical_record_addendum'
import type { LayoutSnapshot } from '#services/prontuario/modelos'

export default class MedicalRecord extends BaseModel {
  @column({ isPrimary: true })
  declare id: number

  @column()
  declare clinicId: number

  @column()
  declare patientId: number

  @column()
  declare doctorId: number

  @column()
  declare appointmentId: number | null

  @column()
  declare subjective: string | null

  @column()
  declare objective: string | null

  @column()
  declare assessment: string | null

  @column()
  declare plan: string | null

  @column()
  declare notes: string | null

  @column({
    prepare: (v) => (v ? JSON.stringify(v) : null),
    consume: (v) => (typeof v === 'string' ? JSON.parse(v) : v),
  })
  declare vitals: Record<string, unknown> | null

  @column({
    prepare: (v) => (v ? JSON.stringify(v) : null),
    consume: (v) => (typeof v === 'string' ? JSON.parse(v) : v),
  })
  declare aiSummary: Record<string, unknown> | null

  /** Valores dos blocos extras do modelo: { [idDoBloco]: valor }. */
  @column({
    prepare: (v) => (v ? JSON.stringify(v) : null),
    consume: (v) => (typeof v === 'string' ? JSON.parse(v) : v),
  })
  declare blocks: Record<string, unknown> | null

  /** CID-10 da avaliação: [{ code, description }]. */
  @column({
    prepare: (v) => (v ? JSON.stringify(v) : null),
    consume: (v) => (typeof v === 'string' ? JSON.parse(v) : v),
  })
  declare cids: Array<{ code: string; description: string }> | null

  /** Nome, letra e tipo de cada bloco como o registro foi escrito. */
  @column({
    prepare: (v) => (v ? JSON.stringify(v) : null),
    consume: (v) => (typeof v === 'string' ? JSON.parse(v) : v),
  })
  declare layoutSnapshot: LayoutSnapshot | null

  @column()
  declare templateRef: string | null

  /**
   * A trava. Preenchido pelo banco quando a consulta é finalizada; daí em
   * diante o registro não aceita alteração (gatilho medical_records_trava).
   * Correção entra como adendo.
   */
  @column.dateTime()
  declare finalizadoEm: DateTime | null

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

  @hasMany(() => MedicalRecordAddendum, { foreignKey: 'medicalRecordId' })
  declare adendos: HasMany<typeof MedicalRecordAddendum>
}
