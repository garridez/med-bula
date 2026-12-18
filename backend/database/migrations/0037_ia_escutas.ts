import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Escuta da consulta pelo microfone (18/12/2026).
 *
 * Cada vez que o médico liga a escuta nasce uma linha aqui, com o
 * consentimento do paciente (quando, qual versão do termo e qual médico
 * declarou). É a trilha de que a escuta foi autorizada.
 *
 * O que NÃO é guardado: o áudio (passa pela memória do servidor a caminho
 * da transcrição e é descartado) e o texto transcrito (fica na aba do
 * médico até virar sugestão). Aqui ficam só os contadores: segundos,
 * trechos, caracteres e falhas.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('ia_escutas', (table) => {
      table.increments('id').notNullable()
      table.integer('clinic_id').unsigned().notNullable().references('id').inTable('clinics').onDelete('CASCADE')
      table.integer('doctor_id').unsigned().notNullable().references('id').inTable('users').onDelete('CASCADE')
      table.integer('appointment_id').unsigned().notNullable().references('id').inTable('appointments').onDelete('CASCADE')
      table.integer('patient_id').unsigned().notNullable().references('id').inTable('patients').onDelete('CASCADE')
      table.timestamp('consentimento_em').notNullable()
      table.string('consentimento_termo', 20).notNullable()
      table.timestamp('iniciada_em').notNullable().defaultTo(this.now())
      table.timestamp('encerrada_em').nullable()
      table.integer('segundos').notNullable().defaultTo(0)
      table.integer('trechos').notNullable().defaultTo(0)
      table.integer('caracteres').notNullable().defaultTo(0)
      table.integer('falhas').notNullable().defaultTo(0)
      table.index(['doctor_id', 'iniciada_em'])
      table.index(['appointment_id'])
    })
    this.schema.raw(`
      ALTER TABLE ia_escutas
        ADD CONSTRAINT ia_escutas_contadores_chk
          CHECK (segundos >= 0 AND trechos >= 0 AND caracteres >= 0 AND falhas >= 0),
        ADD CONSTRAINT ia_escutas_ordem_chk
          CHECK (encerrada_em IS NULL OR encerrada_em >= iniciada_em)
    `)
  }

  async down() {
    this.schema.dropTableIfExists('ia_escutas')
  }
}
