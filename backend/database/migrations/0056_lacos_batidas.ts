import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Troca sem queda no deploy (23/12/2026): com dois backends ao mesmo tempo,
 * só o que segura a trava do Postgres roda os laços (app/services/lider.ts).
 * Cada volta grava aqui a batida: a integridade avisa quando nenhum laço
 * anda (dinheiro parado) e mostra qual processo está rodando.
 *
 * Só nomes de laço, processo e hora: nenhum dado de pessoa.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('lacos_batidas', (table) => {
      table.string('nome', 30).primary()
      table.string('instancia', 120).notNullable()
      table.timestamp('batida_em', { useTz: true }).notNullable()
    })
  }

  async down() {
    this.schema.dropTableIfExists('lacos_batidas')
  }
}
