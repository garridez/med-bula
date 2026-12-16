import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Agenda pública — regra recorrente de atendimento.
 *
 * O que não existia: `appointments` guarda o que JÁ foi marcado, não o que o
 * médico se dispõe a atender. A tela de agenda é uma leitura dos compromissos.
 * Sem uma regra de disponibilidade, não há como o portal saber que terça das
 * 14h às 18h é horário de consulta e quarta não é.
 *
 * A agenda continua sendo a do consultório, abastecida pela secretária. Estas
 * regras só descrevem a JANELA em que o portal pode oferecer horário; tudo que
 * a secretária marcar por dentro some da oferta automaticamente, porque o
 * gerador de slots subtrai os appointments existentes.
 *
 * Escopo: só modalidades que ocupam horário. Assíncrona e sob demanda não têm
 * hora marcada — vivem em tele_requests.
 */
export default class extends BaseSchema {
  protected tableName = 'doctor_availability_rules'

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

      table
        .integer('clinic_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('clinics')
        .onDelete('CASCADE')

      table.enum('modality', ['presencial', 'tele_agendada']).notNullable()

      // 0 = domingo … 6 = sábado (mesma convenção do Date do JS).
      table.smallint('weekday').notNullable()

      // Hora LOCAL (America/Sao_Paulo). A conversão para UTC acontece na
      // expansão dos slots, nunca no front.
      table.time('start_time').notNullable()
      table.time('end_time').notNullable()

      table.integer('slot_minutes').defaultTo(30).notNullable()

      /** Sobrepõe o preço padrão do perfil, quando presente. */
      table.decimal('price', 10, 2).nullable()

      /** Rótulo do local exibido ao paciente ("Consultório Centro"). */
      table.string('location_label', 160).nullable()

      /** Vigência da regra. Nulo = sem limite. */
      table.date('valid_from').nullable()
      table.date('valid_until').nullable()

      table.boolean('is_active').defaultTo(true).notNullable()

      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()

      table.index(['doctor_id', 'weekday', 'is_active'], 'dar_doctor_weekday_idx')
    })

    this.schema.raw(`
      ALTER TABLE doctor_availability_rules
      ADD CONSTRAINT dar_horario_valido CHECK (end_time > start_time)
    `)

    this.schema.raw(`
      ALTER TABLE doctor_availability_rules
      ADD CONSTRAINT dar_weekday_valido CHECK (weekday BETWEEN 0 AND 6)
    `)

    this.schema.raw(`
      ALTER TABLE doctor_availability_rules
      ADD CONSTRAINT dar_slot_valido CHECK (slot_minutes BETWEEN 5 AND 240)
    `)
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
