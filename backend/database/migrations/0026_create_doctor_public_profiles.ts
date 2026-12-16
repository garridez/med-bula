import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Agenda pública — pareamento com o perfil do bula.com.br e preferências.
 *
 * O portal tem um diretório de médicos vindo do CNES, com perfis que o próprio
 * médico reivindica. Esta tabela é o que liga a conta do med.bula àquele
 * perfil, e o que o médico controla sobre a própria exposição.
 *
 * DOIS MODOS, E O PADRÃO É O FECHADO.
 * `display_mode = 'contato'` mantém o perfil como é hoje: botão de WhatsApp e
 * telefone, sem expor horário nenhum. Publicar agenda é opt-in explícito e
 * reversível — e desligar não cancela nada que já foi confirmado.
 *
 * `public_token` é opaco e rotacionável: é ele que aparece na URL pública, e
 * se vazar o médico gera outro sem que a conta seja afetada.
 */
export default class extends BaseSchema {
  protected tableName = 'doctor_public_profiles'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id').notNullable()

      table
        .integer('doctor_id')
        .unsigned()
        .notNullable()
        .unique()
        .references('id')
        .inTable('users')
        .onDelete('CASCADE')

      table.uuid('public_token').notNullable().unique()

      table.enum('display_mode', ['contato', 'agenda']).defaultTo('contato').notNullable()

      /** id do médico na tabela `medicos` do bula. Só para conciliação. */
      table.integer('external_profile_id').nullable()

      table.boolean('accepts_presencial').defaultTo(true).notNullable()
      table.boolean('accepts_tele_agendada').defaultTo(false).notNullable()
      table.boolean('accepts_tele_assincrona').defaultTo(false).notNullable()
      table.boolean('accepts_tele_on_demand').defaultTo(false).notNullable()

      table.decimal('default_price', 10, 2).nullable()

      /** Antecedência mínima entre agora e o primeiro slot ofertado. */
      table.integer('lead_time_minutes').defaultTo(120).notNullable()

      /** Quantos dias à frente a agenda fica publicada. */
      table.integer('horizon_days').defaultTo(30).notNullable()

      /** Validade da reserva enquanto aguarda confirmação no WhatsApp. */
      table.integer('hold_minutes').defaultTo(30).notNullable()

      /** SLA prometido ao paciente na modalidade assíncrona. */
      table.integer('async_sla_hours').defaultTo(24).notNullable()

      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()

      table.index(['public_token'], 'dpp_token_idx')
    })

    this.schema.raw(`
      ALTER TABLE doctor_public_profiles
      ADD CONSTRAINT dpp_janelas_validas CHECK (
        lead_time_minutes >= 0
        AND horizon_days BETWEEN 1 AND 180
        AND hold_minutes BETWEEN 5 AND 1440
        AND async_sla_hours BETWEEN 1 AND 168
      )
    `)
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
