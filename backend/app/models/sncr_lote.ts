import { DateTime } from 'luxon'
import { randomUUID } from 'node:crypto'
import { BaseModel, beforeCreate, column } from '@adonisjs/lucid/orm'
import type { AmbienteSncr, TipoSncr } from '#services/sncr/tipos'

export type StatusLoteSncr =
  | 'criado'
  | 'enviado'
  | 'concluido'
  | 'sem_saldo'
  | 'erro'
  | 'incerto'
  | 'expirado'

/** Pedido de números ao SNCR. Ver a migration 0028 para as travas. */
export default class SncrLote extends BaseModel {
  static selfAssignPrimaryKey = true
  static table = 'sncr_lotes'

  @beforeCreate()
  static assignUuid(model: SncrLote) {
    if (!model.id) model.id = randomUUID()
  }

  @column({ isPrimary: true })
  declare id: string

  @column()
  declare clinicId: number | null

  @column()
  declare doctorId: number

  @column()
  declare ambiente: AmbienteSncr

  @column()
  declare tipo: TipoSncr

  @column()
  declare conselho: string

  @column()
  declare uf: string

  @column()
  declare documento: string

  @column()
  declare cnpj: string | null

  @column()
  declare quantidadePedida: number | null

  @column()
  declare status: StatusLoteSncr

  @column()
  declare httpStatus: number | null

  // jsonb: o driver do pg já devolve o valor lido (não fazer JSON.parse, que
  // quebra quando a resposta gravada é uma string).
  @column({
    prepare: (v) => (v == null ? null : JSON.stringify(v)),
    serializeAs: null,
  })
  declare resposta: unknown

  @column()
  declare mensagem: string | null

  @column()
  declare saldoSncr: number | null

  @column()
  declare inicio: string | null

  @column()
  declare fim: string | null

  @column()
  declare quantidadeInformada: number | null

  @column()
  declare quantidadeRecebida: number | null

  @column.dateTime()
  declare enviadoEm: DateTime | null

  @column.dateTime()
  declare respondidoEm: DateTime | null

  /** Números lidos depois, da resposta gravada, sem novo pedido (migration 0033). */
  @column.dateTime()
  declare recuperadoEm: DateTime | null

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime | null
}
