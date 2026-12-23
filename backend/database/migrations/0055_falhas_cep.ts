import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Busca de CEP (23/12/2026): o serviço "cep" (ViaCEP e BrasilAPI) entra na
 * lista de comunicações cujas falhas a integridade registra.
 */
export default class extends BaseSchema {
  async up() {
    // Sem "?" no SQL: o schema.raw do Knex trata "?" como parâmetro.
    this.schema.raw(`
      ALTER TABLE integracao_falhas DROP CONSTRAINT integracao_falhas_servico_chk;
      ALTER TABLE integracao_falhas
        ADD CONSTRAINT integracao_falhas_servico_chk CHECK (servico IN (
          'whatsapp', 'efi', 'ia', 'vidaas', 'sncr', 'cfm', 'armazenamento', 'bula', 'turn', 'banco', 'cep'));
    `)
  }

  async down() {
    this.schema.raw(`
      DELETE FROM integracao_falhas WHERE servico = 'cep';
      ALTER TABLE integracao_falhas DROP CONSTRAINT integracao_falhas_servico_chk;
      ALTER TABLE integracao_falhas
        ADD CONSTRAINT integracao_falhas_servico_chk CHECK (servico IN (
          'whatsapp', 'efi', 'ia', 'vidaas', 'sncr', 'cfm', 'armazenamento', 'bula', 'turn', 'banco'));
    `)
  }
}
