import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Integridade do sistema (21/12/2026). Tela /admin/integridade.
 * Modelo e travas: claude/medbula-integridade.md.
 *
 * 1. `integracao_falhas`: toda chamada a um serviço de fora que falhou
 *    (WhatsApp, Efí, IA, VIDaaS, SNCR, CFM, S3, repasse do bula).
 *    - Agregada por minuto: o mesmo erro do mesmo serviço no mesmo minuto vira
 *      uma linha com `repeticoes`. Meta fora do ar não enche o banco.
 *    - Sem dado pessoal nem clínico: a mensagem passa pelo filtro do serviço
 *      (números longos, e-mails e tokens viram •••) e o banco limita o tamanho.
 *      `ref` é só tipo e id interno ("oferta:12"), nunca telefone ou nome.
 *    - Só o super admin lê. Apagada depois de 30 dias.
 * 2. `integridade_verificacoes`: resultado de cada rodada de verificação das
 *    conexões (manual pelo botão ou automática a cada 30 min). Fica a última
 *    semana. O resultado não leva segredo: só estado, tempo e mensagem.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('integracao_falhas', (table) => {
      table.bigIncrements('id')
      table.string('servico', 20).notNullable()
      table.string('operacao', 80).notNullable()
      table.smallint('http_status').nullable()
      table.string('codigo', 60).nullable()
      table.string('mensagem', 300).notNullable()
      table.string('ref', 80).nullable()
      table.string('assinatura', 200).notNullable()
      table.timestamp('minuto', { useTz: true }).notNullable()
      table.timestamp('primeira_em', { useTz: true }).notNullable().defaultTo(this.now())
      table.timestamp('ultima_em', { useTz: true }).notNullable().defaultTo(this.now())
      table.integer('repeticoes').notNullable().defaultTo(1)
      table.unique(['assinatura', 'minuto'], { indexName: 'integracao_falhas_minuto_uniq' })
      table.index(['ultima_em'], 'integracao_falhas_ultima_idx')
      table.index(['servico', 'ultima_em'], 'integracao_falhas_servico_idx')
    })
    // Sem "?" no SQL: o schema.raw do Knex trata "?" como parâmetro.
    this.schema.raw(`
      ALTER TABLE integracao_falhas
        ADD CONSTRAINT integracao_falhas_servico_chk CHECK (servico IN (
          'whatsapp', 'efi', 'ia', 'vidaas', 'sncr', 'cfm', 'armazenamento', 'bula', 'turn', 'banco')),
        ADD CONSTRAINT integracao_falhas_status_chk CHECK (http_status IS NULL OR http_status BETWEEN 100 AND 599),
        ADD CONSTRAINT integracao_falhas_repeticoes_chk CHECK (repeticoes >= 1),
        ADD CONSTRAINT integracao_falhas_minuto_chk CHECK (minuto = date_trunc('minute', minuto)),
        ADD CONSTRAINT integracao_falhas_texto_chk CHECK (
          char_length(btrim(operacao)) >= 1 AND char_length(btrim(mensagem)) >= 1
          AND mensagem !~ E'[\\n\\r]' AND (ref IS NULL OR ref ~ '^[a-z_]{1,30}(:[0-9a-f-]{1,40}){0,1}$')),
        ADD CONSTRAINT integracao_falhas_ordem_chk CHECK (ultima_em >= primeira_em)
    `)

    this.schema.createTable('integridade_verificacoes', (table) => {
      table.bigIncrements('id')
      table.string('origem', 12).notNullable()
      table.integer('rodada_por').unsigned().nullable().references('id').inTable('users').onDelete('SET NULL')
      table.timestamp('iniciada_em', { useTz: true }).notNullable()
      table.timestamp('terminada_em', { useTz: true }).notNullable()
      table.smallint('erros').notNullable()
      table.smallint('avisos').notNullable()
      table.jsonb('resultado').notNullable()
      table.index(['terminada_em'], 'integridade_verificacoes_quando_idx')
    })
    this.schema.raw(`
      ALTER TABLE integridade_verificacoes
        ADD CONSTRAINT integridade_verificacoes_origem_chk CHECK (origem IN ('manual', 'automatica')),
        ADD CONSTRAINT integridade_verificacoes_quem_chk CHECK (origem = 'automatica' OR rodada_por IS NOT NULL),
        ADD CONSTRAINT integridade_verificacoes_contagem_chk CHECK (erros >= 0 AND avisos >= 0),
        ADD CONSTRAINT integridade_verificacoes_ordem_chk CHECK (terminada_em >= iniciada_em),
        ADD CONSTRAINT integridade_verificacoes_formato_chk CHECK (jsonb_typeof(resultado) = 'array')
    `)
  }

  async down() {
    this.schema.dropTableIfExists('integridade_verificacoes')
    this.schema.dropTableIfExists('integracao_falhas')
  }
}
