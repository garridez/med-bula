import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Landing pública (16/12/2026): catálogo de planos e pedidos de contato.
 *
 * plans — o que a landing mostra em "Preço", editado pelo super_admin em
 * /admin/planos. Este catálogo NÃO cobra ninguém: a mensalidade de cada
 * clínica continua em clinics.monthly_fee, gravada na contratação. Mudar o
 * preço aqui não muda o de quem já assina. Preço em centavos (inteiro).
 *
 * leads — quem pediu contato pela landing. Dado pessoal (LGPD): só o que o
 * formulário pede, mais a versão do texto de consentimento aceito. O IP não é
 * guardado; só um hash com o APP_KEY, para limitar envios repetidos.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('plans', (table) => {
      table.increments('id').notNullable()
      table.string('name', 80).notNullable()
      table.string('description', 255).nullable()
      table.integer('price_cents').notNullable()
      table.enum('period', ['mensal', 'anual']).notNullable().defaultTo('mensal')
      table.string('price_note', 120).nullable()
      table.json('features').notNullable()
      table.boolean('highlighted').notNullable().defaultTo(false)
      table.boolean('is_active').notNullable().defaultTo(true)
      table.smallint('sort_order').notNullable().defaultTo(0)
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
      table.check('?? >= 0', ['price_cents'], 'plans_price_cents_positivo')
    })

    this.schema.createTable('leads', (table) => {
      table.increments('id').notNullable()
      table.string('name', 120).notNullable()
      table.string('phone', 15).notNullable()
      table.string('email', 160).nullable()
      table.string('specialty', 120).nullable()
      table.string('city', 120).nullable()
      table.string('message', 1000).nullable()
      table.string('source', 80).nullable()
      table.string('consent_version', 20).notNullable()
      table.string('ip_hash', 64).notNullable()
      table
        .enum('status', ['novo', 'em_contato', 'cliente', 'descartado'])
        .notNullable()
        .defaultTo('novo')
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()
      table.index(['ip_hash', 'created_at'])
      table.index(['status', 'created_at'])
    })
  }

  async down() {
    this.schema.dropTable('leads')
    this.schema.dropTable('plans')
  }
}
