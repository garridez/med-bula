import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Exames com TUSS e baterias salvas pelo médico (21/12/2026).
 *
 * tuss_procedimentos: TUSS 22 (Terminologia de procedimentos e eventos em
 * saúde) da ANS, do arquivo oficial "Padrão TISS - Representação de
 * Conceitos em Saúde". Carregada por `node ace tuss:importar` (roda no boot,
 * pula se o arquivo for o mesmo). Código some do arquivo: fica `ativo=false`
 * (pedido antigo continua apontando para ele).
 *
 * exame_modelos: bateria de exames do médico ("Rotina do diabético",
 * "Pré-operatório"). Só o médico que criou lê, usa e altera. Não guarda nada
 * do paciente: só nomes, códigos TUSS e orientações.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('tuss_procedimentos', (table) => {
      table.string('codigo', 8).primary()
      table.text('termo').notNullable()
      table.text('descricao').nullable()
      table.date('inicio_vigencia').nullable()
      table.date('fim_vigencia').nullable()
      table.string('versao', 6).notNullable()
      table.boolean('ativo').notNullable().defaultTo(true)
      table.timestamp('atualizado_em', { useTz: true }).notNullable().defaultTo(this.now())
    })
    this.schema.raw(`
      ALTER TABLE tuss_procedimentos
        ADD CONSTRAINT tuss_codigo_chk CHECK (codigo ~ '^[0-9]{8}$'),
        ADD CONSTRAINT tuss_versao_chk CHECK (versao ~ '^[0-9]{6}$'),
        ADD COLUMN busca text GENERATED ALWAYS AS (lower(immutable_unaccent(codigo || ' ' || termo))) STORED
    `)
    this.schema.raw(`CREATE INDEX tuss_busca_trgm_idx ON tuss_procedimentos USING gin (busca gin_trgm_ops)`)

    this.schema.createTable('tuss_importacoes', (table) => {
      table.increments('id')
      table.string('versao', 6).notNullable()
      table.string('arquivo_hash', 64).notNullable()
      table.integer('linhas').notNullable()
      table.integer('novos').notNullable()
      table.integer('alterados').notNullable()
      table.integer('desativados').notNullable()
      table.timestamp('em', { useTz: true }).notNullable().defaultTo(this.now())
    })

    this.schema.createTable('exame_modelos', (table) => {
      table.increments('id')
      table.integer('clinic_id').notNullable().references('id').inTable('clinics').onDelete('CASCADE')
      table.integer('doctor_id').notNullable().references('id').inTable('users').onDelete('CASCADE')
      table.string('nome', 80).notNullable()
      table.jsonb('itens').notNullable()
      table.timestamp('criado_em', { useTz: true }).notNullable().defaultTo(this.now())
      table.timestamp('atualizado_em', { useTz: true }).notNullable().defaultTo(this.now())
      table.index(['doctor_id'])
    })
    this.schema.raw(`
      ALTER TABLE exame_modelos
        ADD CONSTRAINT exame_modelos_itens_chk CHECK (
          jsonb_typeof(itens) = 'array' AND jsonb_array_length(itens) BETWEEN 1 AND 60
        ),
        ADD CONSTRAINT exame_modelos_nome_chk CHECK (length(btrim(nome)) BETWEEN 1 AND 80)
    `)
    this.schema.raw(`CREATE UNIQUE INDEX exame_modelos_nome_unico ON exame_modelos (doctor_id, lower(btrim(nome)))`)
  }

  async down() {
    this.schema.dropTableIfExists('exame_modelos')
    this.schema.dropTableIfExists('tuss_importacoes')
    this.schema.dropTableIfExists('tuss_procedimentos')
  }
}
