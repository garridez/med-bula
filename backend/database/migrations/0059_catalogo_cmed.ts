import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Catálogo de medicamentos completado pela lista de preços da CMED (Anvisa),
 * conferida todo dia pelo servidor (claude/catalogo-cmed-e-fora-do-catalogo.md).
 *
 * - `medications.origem`: 'cliquerx' (o catálogo de sempre, importado no boot)
 *   ou 'cmed' (o que a lista da CMED trouxe e o Cliquerx não tem). A
 *   importação do Cliquerx passa a apagar só as linhas dela.
 * - `medications.cmed`: de onde veio a linha da CMED (GGREM, registro,
 *   substância, apresentação, tarja, data da lista). Preenchido só nela.
 * - `catalogo_atualizacoes`: cada checagem da rotina, com o resultado.
 * - `integracao_falhas`: o serviço 'cmed' entra na lista.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('medications', (table) => {
      table.string('origem', 10).notNullable().defaultTo('cliquerx')
      table.jsonb('cmed').nullable()
      table.index(['origem'], 'medications_origem_idx')
    })
    this.schema.raw(`
      ALTER TABLE medications
        ADD CONSTRAINT medications_origem_chk CHECK (origem IN ('cliquerx', 'cmed')),
        ADD CONSTRAINT medications_cmed_chk CHECK ((origem = 'cmed') = (cmed IS NOT NULL))
    `)

    this.schema.createTable('catalogo_atualizacoes', (table) => {
      table.bigIncrements('id')
      table.string('fonte', 10).notNullable()
      table.string('arquivo', 200).nullable()
      table.date('publicada_em').nullable()
      table.string('status', 12).notNullable()
      table.integer('linhas').notNullable().defaultTo(0)
      table.integer('novos').notNullable().defaultTo(0)
      table.integer('atualizados').notNullable().defaultTo(0)
      table.integer('desativados').notNullable().defaultTo(0)
      table.integer('ignorados').notNullable().defaultTo(0)
      table.integer('ms').notNullable().defaultTo(0)
      table.string('erro', 300).nullable()
      table.timestamp('criado_em', { useTz: true }).notNullable().defaultTo(this.now())
      table.index(['fonte', 'criado_em'], 'catalogo_atualizacoes_fonte_idx')
    })
    // Sem "?" no SQL: o schema.raw do Knex trata "?" como parâmetro.
    this.schema.raw(`
      ALTER TABLE catalogo_atualizacoes
        ADD CONSTRAINT catalogo_atualizacoes_fonte_chk CHECK (fonte IN ('cmed')),
        ADD CONSTRAINT catalogo_atualizacoes_status_chk CHECK (status IN ('ok', 'sem_mudanca', 'erro')),
        ADD CONSTRAINT catalogo_atualizacoes_numeros_chk CHECK (
          linhas >= 0 AND novos >= 0 AND atualizados >= 0 AND desativados >= 0 AND ignorados >= 0 AND ms >= 0),
        ADD CONSTRAINT catalogo_atualizacoes_erro_chk CHECK ((status = 'erro') = (erro IS NOT NULL)),
        ADD CONSTRAINT catalogo_atualizacoes_ok_chk CHECK (status <> 'ok' OR (arquivo IS NOT NULL AND publicada_em IS NOT NULL));

      ALTER TABLE integracao_falhas DROP CONSTRAINT integracao_falhas_servico_chk;
      ALTER TABLE integracao_falhas
        ADD CONSTRAINT integracao_falhas_servico_chk CHECK (servico IN (
          'whatsapp', 'efi', 'ia', 'vidaas', 'sncr', 'cfm', 'armazenamento', 'bula', 'turn', 'banco', 'cep', 'cmed'));
    `)
  }

  async down() {
    // Receita antiga pode apontar para item da CMED: a volta recusa se houver.
    this.schema.raw(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM medications WHERE origem = 'cmed') THEN
          RAISE EXCEPTION 'Há itens da CMED no catálogo; a migration 0059 não pode ser desfeita.';
        END IF;
      END $$;

      DELETE FROM integracao_falhas WHERE servico = 'cmed';
      ALTER TABLE integracao_falhas DROP CONSTRAINT integracao_falhas_servico_chk;
      ALTER TABLE integracao_falhas
        ADD CONSTRAINT integracao_falhas_servico_chk CHECK (servico IN (
          'whatsapp', 'efi', 'ia', 'vidaas', 'sncr', 'cfm', 'armazenamento', 'bula', 'turn', 'banco', 'cep'));
    `)
    this.schema.dropTable('catalogo_atualizacoes')
    this.schema.raw(`
      ALTER TABLE medications DROP CONSTRAINT medications_cmed_chk, DROP CONSTRAINT medications_origem_chk
    `)
    this.schema.alterTable('medications', (table) => {
      table.dropIndex(['origem'], 'medications_origem_idx')
      table.dropColumn('cmed')
      table.dropColumn('origem')
    })
  }
}
