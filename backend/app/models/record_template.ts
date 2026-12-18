import { DateTime } from 'luxon'
import { BaseModel, column } from '@adonisjs/lucid/orm'
import type { Estrutura } from '#services/prontuario/modelos'

/**
 * Modelo de prontuário do médico: como a tela dele é montada. Só
 * configuração; nenhum dado clínico mora aqui.
 */
export default class RecordTemplate extends BaseModel {
  static table = 'record_templates'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare clinicId: number

  @column()
  declare doctorId: number

  @column()
  declare nome: string

  @column({
    prepare: (v) => JSON.stringify(v),
    consume: (v) => (typeof v === 'string' ? JSON.parse(v) : v),
  })
  declare estrutura: Estrutura

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime | null
}
