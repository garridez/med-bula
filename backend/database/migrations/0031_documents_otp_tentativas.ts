import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Link público do documento (/r/:token): limite de tentativas do código.
 *
 * O código do paciente são os 4 últimos dígitos do telefone. Sem limite, as
 * 10.000 combinações saem em minutos. Depois de 5 erros seguidos o link fica
 * bloqueado por 15 minutos; acertar zera a contagem.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('documents', (table) => {
      table.integer('otp_falhas').notNullable().defaultTo(0)
      table.timestamp('otp_bloqueado_ate', { useTz: true }).nullable()
    })
    this.schema.raw(`
      ALTER TABLE documents
        ADD CONSTRAINT documents_otp_falhas_nao_negativo CHECK (otp_falhas >= 0)
    `)
  }

  async down() {
    this.schema.raw('ALTER TABLE documents DROP CONSTRAINT IF EXISTS documents_otp_falhas_nao_negativo')
    this.schema.alterTable('documents', (table) => {
      table.dropColumn('otp_bloqueado_ate')
      table.dropColumn('otp_falhas')
    })
  }
}
