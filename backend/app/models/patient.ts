import { DateTime } from 'luxon'
import { BaseModel, column, belongsTo, hasMany } from '@adonisjs/lucid/orm'
import type { BelongsTo, HasMany } from '@adonisjs/lucid/types/relations'
import Clinic from '#models/clinic'
import Appointment from '#models/appointment'
import MedicalRecord from '#models/medical_record'

export default class Patient extends BaseModel {
  @column({ isPrimary: true })
  declare id: number

  @column()
  declare clinicId: number

  @column()
  declare fullName: string

  @column()
  declare cpf: string | null

  @column()
  declare rg: string | null

  @column.date({
    /**
     * Aceita string ISO ('1986-11-02') ou luxon.DateTime no input. O frontend
     * manda string vinda de <input type="date">, o seeder pode mandar DateTime.
     * Sem esse prepare, Lucid rejeita strings com "must be an instance of DateTime".
     */
    prepare: (v: any) => {
      if (!v) return null
      if (typeof v === 'string') return DateTime.fromISO(v.slice(0, 10))
      if (DateTime.isDateTime(v)) return v
      // Date nativo (do vine.date()): meia-noite local do dia digitado.
      if (v instanceof Date) {
        return DateTime.fromObject({ year: v.getFullYear(), month: v.getMonth() + 1, day: v.getDate() })
      }
      return v
    },
    /**
     * O valor em memória pode não ser DateTime (logo depois de um create/merge
     * com Date ou string). Antes, `v.toISODate()` quebrava a resposta com 500
     * mesmo com o paciente já gravado.
     */
    serialize: (v: unknown) => {
      if (!v) return null
      if (DateTime.isDateTime(v)) return v.toISODate()
      if (v instanceof Date) {
        return DateTime.fromObject({ year: v.getFullYear(), month: v.getMonth() + 1, day: v.getDate() }).toISODate()
      }
      if (typeof v === 'string') return v.slice(0, 10)
      return null
    },
  })
  declare birthDate: DateTime | null

  @column()
  declare gender: 'M' | 'F' | 'O' | null

  @column()
  declare weightKg: number | null

  @column()
  declare heightCm: number | null

  @column()
  declare phone: string | null

  @column()
  declare email: string | null

  @column()
  declare address: string | null

  @column()
  declare city: string | null

  @column()
  declare state: string | null

  @column()
  declare zipcode: string | null

  @column()
  declare notes: string | null

  // Drop P — Dados clínicos independentes de consulta
  @column({ columnName: 'clinical_history' })
  declare clinicalHistory: string | null

  @column({ columnName: 'surgical_history' })
  declare surgicalHistory: string | null

  @column({ columnName: 'family_history' })
  declare familyHistory: string | null

  @column()
  declare habits: string | null

  @column()
  declare allergies: string | null

  @column({ columnName: 'medications_in_use' })
  declare medicationsInUse: string | null

  /**
   * Lista de CID-10 do paciente.
   * [{ code: 'E11', description: 'Diabetes tipo 2', recordedAt: ISO, recordedBy: userId }]
   */
  @column({
    prepare: (v) => (v ? JSON.stringify(v) : null),
    consume: (v) => (typeof v === 'string' ? JSON.parse(v) : v),
  })
  declare diagnoses: Array<{
    code: string
    description: string
    recordedAt: string
    recordedBy?: number
  }> | null

  @column({
    prepare: (v) => (v ? JSON.stringify(v) : null),
    consume: (v) => (typeof v === 'string' ? JSON.parse(v) : v),
  })
  declare extra: Record<string, unknown> | null

  @column()
  declare isActive: boolean

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime | null

  @belongsTo(() => Clinic)
  declare clinic: BelongsTo<typeof Clinic>

  @hasMany(() => Appointment)
  declare appointments: HasMany<typeof Appointment>

  @hasMany(() => MedicalRecord)
  declare medicalRecords: HasMany<typeof MedicalRecord>

  /** Last 4 digits of phone — used as OTP for the patient delivery flow */
  get phoneOtp(): string | null {
    if (!this.phone) return null
    const digits = this.phone.replace(/\D/g, '')
    return digits.length >= 4 ? digits.slice(-4) : null
  }
}
