import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Consulta avulsa, etapa 1 (19/12/2026): conta do paciente no nível da
 * plataforma.
 *
 * Até aqui todo paciente pertencia a uma clínica (`patients.clinic_id`). O
 * pedido de consulta avulsa nasce antes de existir médico, logo antes de
 * existir clínica. Estas quatro tabelas não têm `clinic_id`:
 *
 *  - plat_contas: o login. Um celular = uma conta, sempre de adulto.
 *  - plat_pessoas: quem é atendido. O titular da conta e os dependentes
 *    ("para outra pessoa"). Menor só entra como dependente.
 *  - plat_codigos: código de acesso mandado pelo WhatsApp. Guardado em hash.
 *  - plat_sessoes: sessão do paciente. Guardada em hash; sai por revogação.
 *
 * O paciente só vira linha em `patients` (na clínica do médico) depois do
 * aceite e do pagamento. A ligação é `patients.plat_pessoa_id` (0040).
 *
 * Travas no banco:
 *  - celular no formato 55 + DDD + 9 + 8 dígitos;
 *  - um titular por conta; titular com 18 anos ou mais; ninguém nasce no
 *    futuro; dependente tem parentesco, titular não;
 *  - conta e pessoa não são apagadas (o pedido e o prontuário apontam para
 *    elas); sessão sai por `revogada_em`.
 */
export default class extends BaseSchema {
  async up() {
    // Funções de guarda usadas por várias tabelas da plataforma (0039 a 0042).
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION plat_nao_apaga() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION '%: linha não é apagada', TG_TABLE_NAME;
      END;
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION plat_so_insere() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION '%: só aceita linha nova (sem UPDATE nem DELETE)', TG_TABLE_NAME;
      END;
      $$ LANGUAGE plpgsql
    `)

    // ------------------------------------------------------------ plat_contas
    this.schema.createTable('plat_contas', (table) => {
      table.increments('id').notNullable()
      table.string('celular', 13).notNullable()
      table.timestamp('verificado_em', { useTz: true }).nullable()
      table.timestamp('bloqueada_em', { useTz: true }).nullable()
      table.string('bloqueio_motivo', 200).nullable()
      /** De onde veio o primeiro clique (página do bula). Só métrica. */
      table.string('origem_primeira', 120).nullable()
      table.timestamp('criado_em', { useTz: true }).notNullable().defaultTo(this.now())
      table.timestamp('atualizado_em', { useTz: true }).nullable()
      table.unique(['celular'], { indexName: 'plat_contas_celular_unq' })
    })
    this.schema.raw(`
      ALTER TABLE plat_contas
        ADD CONSTRAINT plat_contas_celular_chk CHECK (celular ~ '^55[1-9][0-9]9[0-9]{8}$'),
        ADD CONSTRAINT plat_contas_bloqueio_chk
          CHECK ((bloqueada_em IS NULL) = (bloqueio_motivo IS NULL))
    `)
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION plat_contas_guarda() RETURNS trigger AS $$
      BEGIN
        IF NEW.celular IS DISTINCT FROM OLD.celular THEN
          RAISE EXCEPTION 'plat_contas: o celular da conta não muda (troca de número é conta nova)';
        END IF;
        IF NEW.criado_em IS DISTINCT FROM OLD.criado_em THEN
          RAISE EXCEPTION 'plat_contas: criado_em não muda';
        END IF;
        NEW.atualizado_em := now();
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER plat_contas_guarda_upd BEFORE UPDATE ON plat_contas
        FOR EACH ROW EXECUTE FUNCTION plat_contas_guarda()
    `)
    this.schema.raw(`
      CREATE TRIGGER plat_contas_nao_apaga BEFORE DELETE ON plat_contas
        FOR EACH ROW EXECUTE FUNCTION plat_nao_apaga()
    `)

    // ----------------------------------------------------------- plat_pessoas
    this.schema.createTable('plat_pessoas', (table) => {
      table.increments('id').notNullable()
      table.integer('conta_id').unsigned().notNullable().references('id').inTable('plat_contas').onDelete('RESTRICT')
      table.boolean('titular').notNullable().defaultTo(false)
      table.string('nome', 200).notNullable()
      table.date('nascimento').notNullable()
      table.string('sexo', 1).nullable()
      /** Só dígitos. Obrigatório antes do Pix (a aplicação cobra na hora de pagar). */
      table.string('cpf', 11).nullable()
      table.string('parentesco', 12).nullable()
      table.boolean('ativo').notNullable().defaultTo(true)
      table.timestamp('criado_em', { useTz: true }).notNullable().defaultTo(this.now())
      table.timestamp('atualizado_em', { useTz: true }).nullable()
      table.index(['conta_id'], 'plat_pessoas_conta_idx')
    })
    this.schema.raw(`
      ALTER TABLE plat_pessoas
        ADD CONSTRAINT plat_pessoas_nome_chk CHECK (length(btrim(nome)) >= 3),
        ADD CONSTRAINT plat_pessoas_sexo_chk CHECK (sexo IS NULL OR sexo IN ('M','F','O')),
        ADD CONSTRAINT plat_pessoas_cpf_chk CHECK (cpf IS NULL OR cpf ~ '^[0-9]{11}$'),
        ADD CONSTRAINT plat_pessoas_parentesco_chk
          CHECK (parentesco IS NULL OR parentesco IN ('filho','conjuge','pai_mae','outro')),
        ADD CONSTRAINT plat_pessoas_titular_parentesco_chk
          CHECK (titular = (parentesco IS NULL))
    `)
    this.schema.raw(`
      CREATE UNIQUE INDEX plat_pessoas_um_titular
        ON plat_pessoas (conta_id) WHERE titular
    `)
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION plat_pessoas_guarda() RETURNS trigger AS $$
      BEGIN
        IF TG_OP = 'UPDATE' THEN
          IF NEW.conta_id IS DISTINCT FROM OLD.conta_id THEN
            RAISE EXCEPTION 'plat_pessoas: a pessoa não muda de conta';
          END IF;
          IF NEW.titular IS DISTINCT FROM OLD.titular THEN
            RAISE EXCEPTION 'plat_pessoas: titular e dependente não trocam de papel';
          END IF;
          NEW.atualizado_em := now();
        END IF;
        IF NEW.nascimento > current_date THEN
          RAISE EXCEPTION 'plat_pessoas: nascimento no futuro';
        END IF;
        IF NEW.nascimento < current_date - interval '125 years' THEN
          RAISE EXCEPTION 'plat_pessoas: nascimento inválido';
        END IF;
        IF NEW.titular AND NEW.nascimento > (current_date - interval '18 years')::date THEN
          RAISE EXCEPTION 'plat_pessoas: o titular da conta precisa ter 18 anos ou mais';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER plat_pessoas_guarda BEFORE INSERT OR UPDATE ON plat_pessoas
        FOR EACH ROW EXECUTE FUNCTION plat_pessoas_guarda()
    `)
    this.schema.raw(`
      CREATE TRIGGER plat_pessoas_nao_apaga BEFORE DELETE ON plat_pessoas
        FOR EACH ROW EXECUTE FUNCTION plat_nao_apaga()
    `)

    // ----------------------------------------------------------- plat_codigos
    this.schema.createTable('plat_codigos', (table) => {
      table.bigIncrements('id')
      table.string('celular', 13).notNullable()
      table.string('codigo_hash', 64).notNullable()
      table.timestamp('expira_em', { useTz: true }).notNullable()
      table.smallint('tentativas').notNullable().defaultTo(0)
      table.timestamp('usado_em', { useTz: true }).nullable()
      /** Hash do IP com o APP_KEY, só para limitar pedidos repetidos. */
      table.string('ip_hash', 64).notNullable()
      table.timestamp('criado_em', { useTz: true }).notNullable().defaultTo(this.now())
      table.index(['celular', 'criado_em'], 'plat_codigos_celular_idx')
      table.index(['ip_hash', 'criado_em'], 'plat_codigos_ip_idx')
    })
    this.schema.raw(`
      ALTER TABLE plat_codigos
        ADD CONSTRAINT plat_codigos_celular_chk CHECK (celular ~ '^55[1-9][0-9]9[0-9]{8}$'),
        ADD CONSTRAINT plat_codigos_tentativas_chk CHECK (tentativas BETWEEN 0 AND 10),
        ADD CONSTRAINT plat_codigos_validade_chk CHECK (expira_em > criado_em)
    `)

    // ----------------------------------------------------------- plat_sessoes
    this.schema.createTable('plat_sessoes', (table) => {
      table.bigIncrements('id')
      table.integer('conta_id').unsigned().notNullable().references('id').inTable('plat_contas').onDelete('RESTRICT')
      table.string('token_hash', 64).notNullable()
      table.timestamp('expira_em', { useTz: true }).notNullable()
      table.timestamp('revogada_em', { useTz: true }).nullable()
      table.timestamp('ultimo_uso_em', { useTz: true }).nullable()
      table.string('ip_hash', 64).nullable()
      table.timestamp('criado_em', { useTz: true }).notNullable().defaultTo(this.now())
      table.unique(['token_hash'], { indexName: 'plat_sessoes_token_unq' })
      table.index(['conta_id'], 'plat_sessoes_conta_idx')
    })
  }

  async down() {
    this.schema.dropTableIfExists('plat_sessoes')
    this.schema.dropTableIfExists('plat_codigos')
    this.schema.dropTableIfExists('plat_pessoas')
    this.schema.dropTableIfExists('plat_contas')
    this.schema.raw('DROP FUNCTION IF EXISTS plat_pessoas_guarda()')
    this.schema.raw('DROP FUNCTION IF EXISTS plat_contas_guarda()')
    this.schema.raw('DROP FUNCTION IF EXISTS plat_so_insere()')
    this.schema.raw('DROP FUNCTION IF EXISTS plat_nao_apaga()')
  }
}
