import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * IA do computador (med.bula Local, claude/medbula-local-windows.md, seção 9).
 *
 * Sem conexão, a escuta vira texto e o SOAP é organizado pela IA instalada no
 * computador do médico. Quando a conexão volta, a operação `ia.local` da fila
 * da contingência traz a trilha:
 *
 * - `ia_escutas.local_*`: quanto a IA do computador transcreveu. Separado dos
 *   contadores de hoje (`segundos`, `trechos`...), que medem o que o servidor
 *   transcreveu e valem para o teto do dia. O texto da conversa não vem.
 * - `ia_sugestoes.onde = 'computador'`: o que a IA do computador sugeriu, com
 *   o aparelho e a operação que trouxe. Cada sugestão existe uma vez só por
 *   consulta (id local); se chegar de novo, só a decisão pode mudar, de
 *   pendente para aceita ou ignorada.
 */
const TIPOS_ANTES = `'paciente.criar', 'consulta.encaixe', 'consulta.status', 'prontuario.bloco',
          'documento.papel', 'consulta.finalizar', 'escuta.abrir', 'acesso.ficha'`

export default class extends BaseSchema {
  async up() {
    // A operação nova da fila da contingência.
    this.schema.raw(`
      ALTER TABLE contingencia_operacoes
        DROP CONSTRAINT contingencia_operacoes_tipo_chk,
        ADD CONSTRAINT contingencia_operacoes_tipo_chk CHECK (tipo IN (${TIPOS_ANTES}, 'ia.local'))
    `)

    this.schema.alterTable('ia_escutas', (table) => {
      table.integer('local_segundos').notNullable().defaultTo(0)
      table.integer('local_trechos').notNullable().defaultTo(0)
      table.integer('local_caracteres').notNullable().defaultTo(0)
      table.integer('local_falhas').notNullable().defaultTo(0)
      table.string('local_modelo', 80).nullable()
    })
    this.schema.raw(`
      ALTER TABLE ia_escutas
        ADD CONSTRAINT ia_escutas_local_chk CHECK (
          local_segundos >= 0 AND local_trechos >= 0 AND local_caracteres >= 0 AND local_falhas >= 0)
    `)

    this.schema.alterTable('ia_sugestoes', (table) => {
      table.string('onde', 12).notNullable().defaultTo('servidor')
      table.uuid('aparelho_id').nullable()
      table.uuid('contingencia_operacao_id').nullable()
      table.string('local_id', 40).nullable()
    })
    this.schema.raw(`
      ALTER TABLE ia_sugestoes
        ADD CONSTRAINT ia_sugestoes_aparelho_fk FOREIGN KEY (aparelho_id)
          REFERENCES contingencia_aparelhos (id) ON DELETE SET NULL,
        ADD CONSTRAINT ia_sugestoes_contingencia_operacao_fk FOREIGN KEY (contingencia_operacao_id)
          REFERENCES contingencia_operacoes (id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
        ADD CONSTRAINT ia_sugestoes_onde_chk CHECK (onde IN ('servidor', 'computador')),
        ADD CONSTRAINT ia_sugestoes_onde_origem_chk CHECK (
          (onde = 'servidor' AND contingencia_operacao_id IS NULL AND local_id IS NULL AND aparelho_id IS NULL)
          OR (onde = 'computador' AND contingencia_operacao_id IS NOT NULL AND local_id IS NOT NULL)),
        ADD CONSTRAINT ia_sugestoes_local_automatica_chk CHECK (onde = 'servidor' OR NOT aceita_automaticamente)
    `)
    // aparelho_id pode virar nulo (aparelho apagado); a operação fica e segura a trilha.
    this.schema.raw(`
      CREATE UNIQUE INDEX ia_sugestoes_local_uniq ON ia_sugestoes (appointment_id, local_id)
        WHERE local_id IS NOT NULL
    `)
  }

  async down() {
    this.schema.raw(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM ia_sugestoes WHERE onde = 'computador') THEN
          RAISE EXCEPTION 'há sugestão da IA do computador; o down da 0058 não apaga a trilha';
        END IF;
      END $$
    `)
    this.schema.raw(`DROP INDEX IF EXISTS ia_sugestoes_local_uniq`)
    this.schema.raw(`
      ALTER TABLE ia_sugestoes
        DROP CONSTRAINT IF EXISTS ia_sugestoes_local_automatica_chk,
        DROP CONSTRAINT IF EXISTS ia_sugestoes_onde_origem_chk,
        DROP CONSTRAINT IF EXISTS ia_sugestoes_onde_chk,
        DROP CONSTRAINT IF EXISTS ia_sugestoes_contingencia_operacao_fk,
        DROP CONSTRAINT IF EXISTS ia_sugestoes_aparelho_fk
    `)
    this.schema.alterTable('ia_sugestoes', (table) => {
      table.dropColumn('onde')
      table.dropColumn('aparelho_id')
      table.dropColumn('contingencia_operacao_id')
      table.dropColumn('local_id')
    })
    this.schema.raw(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM contingencia_operacoes WHERE tipo = 'ia.local') THEN
          RAISE EXCEPTION 'há operação ia.local gravada; o down da 0058 não apaga a trilha';
        END IF;
      END $$
    `)
    this.schema.raw(`
      ALTER TABLE contingencia_operacoes
        DROP CONSTRAINT contingencia_operacoes_tipo_chk,
        ADD CONSTRAINT contingencia_operacoes_tipo_chk CHECK (tipo IN (${TIPOS_ANTES}))
    `)
    this.schema.raw(`ALTER TABLE ia_escutas DROP CONSTRAINT IF EXISTS ia_escutas_local_chk`)
    this.schema.alterTable('ia_escutas', (table) => {
      table.dropColumn('local_segundos')
      table.dropColumn('local_trechos')
      table.dropColumn('local_caracteres')
      table.dropColumn('local_falhas')
      table.dropColumn('local_modelo')
    })
  }
}
