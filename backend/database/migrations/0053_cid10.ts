import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Tabela oficial da CID-10 (22/12/2026), para a busca de CID no prontuário,
 * no atestado e na ficha do paciente, e para conferir o CID que a IA sugere.
 *
 * Fonte: DATASUS, "CID-10 em arquivos CSV" (versão 2008, a que o SUS usa),
 * http://www2.datasus.gov.br/cid10/V2008/downloads/CID10CSV.zip: categorias
 * (3 caracteres, "J11") e subcategorias (4, gravadas com ponto, "J11.1"),
 * mais os códigos de emergência da COVID-19 (U07.1, U07.2, U09.9, U10.9) do
 * Ministério da Saúde. Carregada por `node ace cid:importar` (no boot) a
 * partir de database/dados/cid10_datasus_2008.csv.
 *
 * Código que sumir de uma carga nova fica ativo=false (registro antigo que o
 * usa continua legível). Nada de dado de paciente aqui.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('cid10', (table) => {
      table.string('codigo', 6).primary()
      table.string('nivel', 12).notNullable()
      table.text('descricao').notNullable()
      /** Restrição de sexo da tabela (M ou F), só informativa. */
      table.string('sexo', 1).nullable()
      table.string('versao', 20).notNullable()
      table.boolean('ativo').notNullable().defaultTo(true)
      table.timestamp('atualizado_em', { useTz: true }).notNullable().defaultTo(this.now())
    })
    this.schema.raw(`
      ALTER TABLE cid10
        ADD CONSTRAINT cid10_codigo_chk CHECK (codigo ~ '^[A-Z][0-9]{2}([.][0-9A-Z])*$' AND length(codigo) IN (3, 5)),
        ADD CONSTRAINT cid10_nivel_chk CHECK ((nivel = 'categoria' AND length(codigo) = 3) OR (nivel = 'subcategoria' AND length(codigo) = 5)),
        ADD CONSTRAINT cid10_sexo_chk CHECK (sexo IS NULL OR sexo IN ('M', 'F')),
        ADD COLUMN busca text GENERATED ALWAYS AS (
          lower(immutable_unaccent(codigo || ' ' || replace(codigo, '.', '') || ' ' || descricao))
        ) STORED
    `)
    this.schema.raw(`CREATE INDEX cid10_busca_trgm_idx ON cid10 USING gin (busca gin_trgm_ops)`)

    this.schema.createTable('cid10_importacoes', (table) => {
      table.increments('id')
      table.string('versao', 20).notNullable()
      table.string('arquivo_hash', 64).notNullable()
      table.integer('linhas').notNullable()
      table.integer('novos').notNullable()
      table.integer('alterados').notNullable()
      table.integer('desativados').notNullable()
      table.timestamp('em', { useTz: true }).notNullable().defaultTo(this.now())
    })
  }

  async down() {
    this.schema.dropTableIfExists('cid10_importacoes')
    this.schema.dropTableIfExists('cid10')
  }
}
