import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * NEUTRALIZADA em 15/12/2026 (ROADMAP P0 0.2).
 *
 * Esta migration gravava nome e CPF de uma pessoa real no usuário de
 * teste do seeder — em qualquer banco novo, produção inclusive.
 * Migration não é lugar de dado de pessoa.
 *
 * O arquivo continua existindo (com o mesmo nome) porque já consta como
 * executado nos bancos de desenvolvimento; removê-lo quebraria o
 * migration:status deles. Os dados de demonstração ficam só no seeder,
 * que não roda em produção.
 */
export default class extends BaseSchema {
  async up() {}

  async down() {}
}
