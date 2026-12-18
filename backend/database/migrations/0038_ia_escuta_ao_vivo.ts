import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Escuta ao vivo (18/12/2026).
 *
 * - `configuracoes`: interruptores da plataforma que o dono liga e desliga
 *   no admin, sem deploy. O primeiro é `ia.escuta` (modo ao vivo ou por
 *   trechos, e o SOAP se formando durante a consulta). Só configuração:
 *   nenhum dado de paciente mora aqui.
 * - `ia_escutas.modo`: como aquela escuta foi transcrita (ao vivo ou por
 *   trechos), para o custo de cada modo aparecer no admin. `parciais` conta
 *   quantas vezes o SOAP foi organizado durante a consulta.
 * - `ia_sugestoes` passa a aceitar o tipo `duvida` (ponto que a IA não
 *   conseguiu atribuir com segurança e o médico confere com o paciente) e
 *   `ia_interacoes` o tipo `parcial` (organização durante a escuta).
 *
 * Continua valendo: áudio e texto da conversa não são gravados.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('configuracoes', (table) => {
      table.string('chave', 60).primary()
      table.jsonb('valor').notNullable()
      table.integer('updated_by').unsigned().nullable().references('id').inTable('users').onDelete('SET NULL')
      table.timestamp('updated_at').notNullable().defaultTo(this.now())
    })
    this.schema.alterTable('ia_escutas', (table) => {
      table.string('modo', 8).notNullable().defaultTo('trechos')
      table.integer('parciais').notNullable().defaultTo(0)
    })
    this.schema.raw(`
      ALTER TABLE ia_escutas
        ADD CONSTRAINT ia_escutas_modo_chk CHECK (modo IN ('vivo', 'trechos')),
        ADD CONSTRAINT ia_escutas_parciais_chk CHECK (parciais >= 0)
    `)
    this.schema.raw(`
      ALTER TABLE ia_sugestoes DROP CONSTRAINT ia_sugestoes_tipo_chk;
      ALTER TABLE ia_sugestoes
        ADD CONSTRAINT ia_sugestoes_tipo_chk CHECK (tipo IN ('texto', 'cid', 'orientacao', 'vitais', 'duvida'));
      ALTER TABLE ia_interacoes DROP CONSTRAINT ia_interacoes_tipo_chk;
      ALTER TABLE ia_interacoes
        ADD CONSTRAINT ia_interacoes_tipo_chk CHECK (tipo IN ('resumo', 'sugestoes', 'transcricao', 'pergunta', 'parcial'))
    `)
  }

  async down() {
    this.schema.raw(`
      DELETE FROM ia_interacoes WHERE tipo = 'parcial';
      ALTER TABLE ia_interacoes DROP CONSTRAINT ia_interacoes_tipo_chk;
      ALTER TABLE ia_interacoes
        ADD CONSTRAINT ia_interacoes_tipo_chk CHECK (tipo IN ('resumo', 'sugestoes', 'transcricao', 'pergunta'));
      DELETE FROM ia_sugestoes WHERE tipo = 'duvida';
      ALTER TABLE ia_sugestoes DROP CONSTRAINT ia_sugestoes_tipo_chk;
      ALTER TABLE ia_sugestoes
        ADD CONSTRAINT ia_sugestoes_tipo_chk CHECK (tipo IN ('texto', 'cid', 'orientacao', 'vitais'))
    `)
    this.schema.raw(`
      ALTER TABLE ia_escutas DROP CONSTRAINT IF EXISTS ia_escutas_modo_chk, DROP CONSTRAINT IF EXISTS ia_escutas_parciais_chk
    `)
    this.schema.alterTable('ia_escutas', (table) => {
      table.dropColumn('modo')
      table.dropColumn('parciais')
    })
    this.schema.dropTableIfExists('configuracoes')
  }
}
