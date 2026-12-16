import { DateTime } from 'luxon'
import { BaseModel, column } from '@adonisjs/lucid/orm'

/**
 * Plano exibido na landing (migration 0027). Só catálogo: quem cobra é
 * clinics.monthly_fee, congelado na contratação.
 */
export default class Plan extends BaseModel {
  @column({ isPrimary: true })
  declare id: number

  @column()
  declare name: string

  @column()
  declare description: string | null

  /** Inteiro em centavos. R$ 199,90 = 19990. */
  @column()
  declare priceCents: number

  @column()
  declare period: 'mensal' | 'anual'

  /** Linha curta abaixo do preço: "por médico", "cancele quando quiser". */
  @column()
  declare priceNote: string | null

  @column({
    prepare: (v: string[] | null) => JSON.stringify(v ?? []),
    consume: (v: unknown) => (typeof v === 'string' ? JSON.parse(v) : (v ?? [])),
  })
  declare features: string[]

  @column()
  declare highlighted: boolean

  @column()
  declare isActive: boolean

  @column()
  declare sortOrder: number

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime | null
}
