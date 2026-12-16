import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Agenda pública — exceções à regra recorrente.
 *
 * Férias, feriado, congresso, "quinta que vem não atendo". Subtrai da janela
 * gerada por doctor_availability_rules.
 *
 * Separado das regras de propósito: bloqueio é evento pontual com data cheia,
 * regra é recorrência semanal. Misturar os dois em uma tabela só obrigaria a
 * inventar regra com validade de um dia toda vez que o médico tirasse uma
 * tarde de folga.
 *
 * Não confundir com appointment cancelado: bloqueio impede que o horário seja
 * OFERECIDO; cancelamento devolve um horário já marcado.
 */
export default class extends BaseSchema {
  protected tableName = 'doctor_availability_blocks'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id').notNullable()

      table
        .integer('doctor_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('users')
        .onDelete('CASCADE')

      table.timestamp('starts_at').notNullable()
      table.timestamp('ends_at').notNullable()

      table.string('reason', 200).nullable()

      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()

      table.index(['doctor_id', 'starts_at'], 'dab_doctor_inicio_idx')
    })

    this.schema.raw(`
      ALTER TABLE doctor_availability_blocks
      ADD CONSTRAINT dab_intervalo_valido CHECK (ends_at > starts_at)
    `)
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
