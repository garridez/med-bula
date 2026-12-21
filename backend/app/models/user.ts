import { DateTime } from 'luxon'
import hash from '@adonisjs/core/services/hash'
import { compose } from '@adonisjs/core/helpers'
import { BaseModel, column, belongsTo, hasMany } from '@adonisjs/lucid/orm'
import type { BelongsTo, HasMany } from '@adonisjs/lucid/types/relations'
import { withAuthFinder } from '@adonisjs/auth/mixins/lucid'
import { TokensComPoucaEscrita } from '#services/tokens_pouca_escrita'
import Clinic from '#models/clinic'
import Appointment from '#models/appointment'

export type UserRole = 'super_admin' | 'admin' | 'doctor' | 'secretary'

const AuthFinder = withAuthFinder(() => hash.use('scrypt'), {
  uids: ['email'],
  passwordColumnName: 'password',
})

export default class User extends compose(BaseModel, AuthFinder) {
  @column({ isPrimary: true })
  declare id: number

  @column()
  declare clinicId: number | null

  @column()
  declare fullName: string

  @column()
  declare email: string

  @column({ serializeAs: null })
  declare password: string

  @column()
  declare phone: string | null

  @column()
  declare cpf: string | null

  @column()
  declare role: UserRole

  @column()
  declare crm: string | null

  @column()
  declare crmUf: string | null

  @column()
  declare specialty: string | null

  /**
   * Especialidades da lista do CFM (app/utils/especialidades_cfm.ts), com
   * RQE opcional e uma principal. `specialty` (texto) acompanha a principal.
   */
  @column({
    prepare: (v) => (v ? JSON.stringify(v) : null),
    consume: (v) => (typeof v === 'string' ? JSON.parse(v) : v),
  })
  declare especialidades: Array<{ codigo: string; rqe: string | null; principal: boolean }> | null

  @column()
  declare generalista: boolean

  /** Modelo de prontuário padrão do médico: 'm:<id>' ou 'p:<chave>'. */
  @column()
  declare modeloProntuario: string | null

  @column()
  declare address: string | null

  @column({
    consume: (v) => (v == null ? null : Number(v)),
  })
  declare consultationPrice: number | null

  @column()
  declare signatureProvider: string | null

  /** Drop 5d, split de retenção da clínica */
  @column()
  declare splitType: 'percentual' | 'absoluto' | null

  @column({
    consume: (v) => (v == null ? null : Number(v)),
  })
  declare splitValue: number | null

  @column({
    prepare: (v) => (v ? JSON.stringify(v) : null),
    consume: (v) => (typeof v === 'string' ? JSON.parse(v) : v),
  })
  declare permissions: Record<string, boolean> | null

  /** Preferências do médico que valem em qualquer aparelho (escuta automática, ganchos). */
  @column({
    prepare: (v: Record<string, unknown> | null) => (v ? JSON.stringify(v) : null),
    consume: (v: unknown) => (typeof v === 'string' ? JSON.parse(v) : (v ?? null)),
    serializeAs: null,
  })
  declare preferencias: { escutaAutomatica?: boolean | null; ganchos?: boolean } | null

  @column()
  declare isActive: boolean

  /** CRM conferido (manual no portal do CFM ou pelo web service). Ver migration 0030. */
  @column.dateTime()
  declare crmVerificadoEm: DateTime | null

  @column()
  declare crmVerificadoPor: number | null

  @column()
  declare crmVerificacaoFonte: 'manual' | 'cfm' | null

  @column()
  declare crmVerificacaoObs: string | null

  @column({
    prepare: (v) => (v ? JSON.stringify(v) : null),
    consume: (v) => (typeof v === 'string' ? JSON.parse(v) : v),
  })
  declare crmVerificacaoDados: Record<string, unknown> | null

  /** Senha redefinida pelo super admin: até trocar, o usuário só troca a senha. */
  @column.dateTime()
  declare senhaTemporariaAte: DateTime | null

  @column.dateTime()
  declare lastLoginAt: DateTime | null

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime | null

  @belongsTo(() => Clinic)
  declare clinic: BelongsTo<typeof Clinic>

  @hasMany(() => Appointment, { foreignKey: 'doctorId' })
  declare appointments: HasMany<typeof Appointment>

  static accessTokens = TokensComPoucaEscrita.forModel<typeof User>(User, {
    expiresIn: '30 days',
    prefix: 'mb_',
    table: 'auth_access_tokens',
    type: 'auth_token',
    tokenSecretLength: 40,
  })

  serializeExtras() {
    return {
      isDoctor: this.role === 'doctor',
      isAdmin: this.role === 'admin' || this.role === 'super_admin',
      isSuperAdmin: this.role === 'super_admin',
      crmVerificado: !!this.crmVerificadoEm,
      senhaTemporaria: !!this.senhaTemporariaAte,
    }
  }
}
