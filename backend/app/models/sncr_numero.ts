import { DateTime } from 'luxon'
import { BaseModel, column } from '@adonisjs/lucid/orm'
import type { AmbienteSncr, TipoSncr } from '#services/sncr/tipos'

export type StatusNumeroSncr = 'disponivel' | 'usado' | 'inutilizado'

/**
 * Um número do SNCR. Usado ou inutilizado nunca volta a disponível e nenhum
 * número é apagado: o trigger sncr_numeros_trava recusa (migration 0028).
 */
export default class SncrNumero extends BaseModel {
  static table = 'sncr_numeros'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare loteId: string

  @column()
  declare clinicId: number | null

  @column()
  declare doctorId: number

  @column()
  declare ambiente: AmbienteSncr

  @column()
  declare tipo: TipoSncr

  @column()
  declare numero: string

  @column()
  declare numeroDigitos: string

  @column()
  declare status: StatusNumeroSncr

  @column()
  declare documentId: string | null

  @column.dateTime()
  declare usadoEm: DateTime | null

  @column.dateTime()
  declare inutilizadoEm: DateTime | null

  @column()
  declare motivo: string | null

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime | null
}
