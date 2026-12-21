import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Rede Bula Consultas até o CTA (decisões do Diego de 21/12/2026).
 *
 * 1. Áreas do médico: `tele_medicos.atende_especialidades` (já existia, sem
 *    tela) ganha limite de 10 códigos; `atende_geral` diz se ele recebe
 *    pedido sem área (clínica geral).
 * 2. Triagem por IA: `tele_pedidos.especialidade` (já existia) passa a ser
 *    preenchida no envio. `triagem_*` registram quem decidiu, só na passagem
 *    rascunho → aberto. O texto da queixa não vai para a trilha.
 * 3. Oferta em duas ondas: `tele_ofertas.onda` (1 = área, 2 = todos) e
 *    `tele_pedidos.oferta_geral_em` (gravado uma vez, com o pedido aberto).
 * 4. Convite em massa: `tele_convites.recusado_em` ("Não quero receber":
 *    nunca volta a nulo) e `tele_convite_envios`, com o desenho de
 *    document_envios (grava antes de chamar a Meta, status só anda para a
 *    frente, nada apagado, um em andamento e no máximo 2 por convite).
 */
export default class extends BaseSchema {
  async up() {
    // ------------------------------------------------------------ 1. áreas
    this.schema.alterTable('tele_medicos', (table) => {
      table.boolean('atende_geral').notNullable().defaultTo(true)
    })
    this.schema.raw(`
      ALTER TABLE tele_medicos ADD CONSTRAINT tele_medicos_areas_chk CHECK (
        atende_especialidades IS NULL
        OR (jsonb_typeof(atende_especialidades) = 'array' AND jsonb_array_length(atende_especialidades) <= 10)
      )
    `)

    // --------------------------------------------------- 2 e 3. pedido e oferta
    // Os códigos da lista do CFM passam de 10 letras ("ginecologia_e_obstetricia").
    this.schema.raw(`ALTER TABLE tele_pedidos ALTER COLUMN especialidade TYPE varchar(60)`)
    this.schema.alterTable('tele_pedidos', (table) => {
      table.string('triagem_origem', 8).nullable()
      table.string('triagem_modelo', 80).nullable()
      table.timestamp('triagem_em', { useTz: true }).nullable()
      table.timestamp('oferta_geral_em', { useTz: true }).nullable()
    })
    this.schema.raw(`
      ALTER TABLE tele_pedidos ADD CONSTRAINT tele_pedidos_triagem_chk
        CHECK (triagem_origem IS NULL OR triagem_origem IN ('ia', 'padrao'))
    `)
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION tele_pedidos_triagem_guarda() RETURNS trigger AS $$
      BEGIN
        IF (NEW.triagem_origem IS DISTINCT FROM OLD.triagem_origem
            OR NEW.triagem_modelo IS DISTINCT FROM OLD.triagem_modelo
            OR NEW.triagem_em IS DISTINCT FROM OLD.triagem_em)
           AND NOT (OLD.status = 'rascunho' AND NEW.status = 'aberto') THEN
          RAISE EXCEPTION 'tele_pedidos: a triagem só é gravada no envio do pedido';
        END IF;
        IF NEW.oferta_geral_em IS DISTINCT FROM OLD.oferta_geral_em THEN
          IF OLD.oferta_geral_em IS NOT NULL THEN
            RAISE EXCEPTION 'tele_pedidos: a abertura da oferta a todos não muda';
          END IF;
          IF NEW.status <> 'aberto' THEN
            RAISE EXCEPTION 'tele_pedidos: só pedido aberto é ofertado a todos';
          END IF;
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_pedidos_triagem_guarda BEFORE UPDATE ON tele_pedidos
        FOR EACH ROW EXECUTE FUNCTION tele_pedidos_triagem_guarda()
    `)

    this.schema.alterTable('tele_ofertas', (table) => {
      table.smallint('onda').notNullable().defaultTo(1)
    })
    this.schema.raw(`ALTER TABLE tele_ofertas ADD CONSTRAINT tele_ofertas_onda_chk CHECK (onda IN (1, 2))`)
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION tele_ofertas_onda_guarda() RETURNS trigger AS $$
      BEGIN
        IF NEW.onda IS DISTINCT FROM OLD.onda THEN
          RAISE EXCEPTION 'tele_ofertas: a onda da oferta não muda';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_ofertas_onda_guarda BEFORE UPDATE ON tele_ofertas
        FOR EACH ROW EXECUTE FUNCTION tele_ofertas_onda_guarda()
    `)

    // ---------------------------------------------------- 4. convite em massa
    this.schema.alterTable('tele_convites', (table) => {
      table.timestamp('recusado_em', { useTz: true }).nullable()
    })
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION tele_convites_recusa_guarda() RETURNS trigger AS $$
      BEGIN
        IF OLD.recusado_em IS NOT NULL AND NEW.recusado_em IS DISTINCT FROM OLD.recusado_em THEN
          RAISE EXCEPTION 'tele_convites: a recusa do convite não é desfeita';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_convites_recusa_guarda BEFORE UPDATE ON tele_convites
        FOR EACH ROW EXECUTE FUNCTION tele_convites_recusa_guarda()
    `)
    this.schema.raw(`CREATE INDEX tele_convites_celular_idx ON tele_convites (celular) WHERE celular IS NOT NULL`)

    this.schema.createTable('tele_convite_envios', (table) => {
      table.bigIncrements('id')
      table.integer('convite_id').notNullable().references('id').inTable('tele_convites').onDelete('RESTRICT')
      table.integer('enviado_por').notNullable().references('id').inTable('users').onDelete('RESTRICT')
      table.string('telefone', 13).notNullable()
      table.string('template', 100).notNullable()
      table.string('idioma', 10).notNullable()
      table.string('status', 20).notNullable().defaultTo('criado')
      table.string('wamid', 200).nullable()
      table.integer('erro_codigo').nullable()
      table.string('erro_titulo', 300).nullable()
      table.timestamp('criado_em', { useTz: true }).notNullable().defaultTo(this.now())
      table.timestamp('aceito_em', { useTz: true }).nullable()
      table.timestamp('enviado_em', { useTz: true }).nullable()
      table.timestamp('entregue_em', { useTz: true }).nullable()
      table.timestamp('lido_em', { useTz: true }).nullable()
      table.timestamp('falhou_em', { useTz: true }).nullable()
      table.timestamp('atualizado_em', { useTz: true }).notNullable().defaultTo(this.now())
      table.index(['convite_id', 'criado_em'])
      table.index(['status', 'criado_em'])
    })
    this.schema.raw(`
      ALTER TABLE tele_convite_envios
        ADD CONSTRAINT tele_convite_envios_status_chk CHECK (
          status IN ('criado', 'incerto', 'aceito', 'enviado', 'entregue', 'lido', 'erro_envio', 'falhou')
        ),
        ADD CONSTRAINT tele_convite_envios_telefone_chk CHECK (telefone ~ '^55[1-9][0-9]9[0-9]{8}$'),
        ADD CONSTRAINT tele_convite_envios_aceito_chk CHECK (status <> 'aceito' OR wamid IS NOT NULL),
        ADD CONSTRAINT tele_convite_envios_erro_chk CHECK (status NOT IN ('erro_envio', 'falhou') OR erro_titulo IS NOT NULL)
    `)
    this.schema.raw(`CREATE UNIQUE INDEX tele_convite_envios_wamid_unico ON tele_convite_envios (wamid) WHERE wamid IS NOT NULL`)
    this.schema.raw(`CREATE UNIQUE INDEX tele_convite_envios_um_em_andamento ON tele_convite_envios (convite_id) WHERE status = 'criado'`)
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION tele_convite_envios_guarda() RETURNS trigger AS $$
      DECLARE
        ordem_old int;
        ordem_new int;
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'tele_convite_envios: envio não é apagado';
        END IF;
        IF TG_OP = 'INSERT' THEN
          IF EXISTS (SELECT 1 FROM tele_convites WHERE id = NEW.convite_id AND (recusado_em IS NOT NULL OR user_id IS NOT NULL)) THEN
            RAISE EXCEPTION 'tele_convite_envios: convite recusado ou já usado não recebe mensagem';
          END IF;
          IF (SELECT count(*) FROM tele_convite_envios WHERE convite_id = NEW.convite_id AND status <> 'erro_envio') >= 2 THEN
            RAISE EXCEPTION 'tele_convite_envios: limite de 2 mensagens por convite';
          END IF;
          RETURN NEW;
        END IF;
        IF NEW.convite_id IS DISTINCT FROM OLD.convite_id
           OR NEW.enviado_por IS DISTINCT FROM OLD.enviado_por
           OR NEW.telefone IS DISTINCT FROM OLD.telefone
           OR NEW.template IS DISTINCT FROM OLD.template
           OR NEW.idioma IS DISTINCT FROM OLD.idioma
           OR NEW.criado_em IS DISTINCT FROM OLD.criado_em THEN
          RAISE EXCEPTION 'tele_convite_envios: dados do envio não mudam';
        END IF;
        IF OLD.wamid IS NOT NULL AND NEW.wamid IS DISTINCT FROM OLD.wamid THEN
          RAISE EXCEPTION 'tele_convite_envios: wamid não troca';
        END IF;
        IF NEW.status <> OLD.status THEN
          IF OLD.status IN ('erro_envio', 'falhou', 'lido') THEN
            RAISE EXCEPTION 'tele_convite_envios: envio encerrado (%) não muda', OLD.status;
          END IF;
          IF NEW.status = 'criado' THEN
            RAISE EXCEPTION 'tele_convite_envios: não volta para criado';
          END IF;
          IF NEW.status = 'erro_envio' AND OLD.status <> 'criado' THEN
            RAISE EXCEPTION 'tele_convite_envios: erro_envio só a partir de criado';
          END IF;
          IF NEW.status = 'falhou' AND OLD.status = 'entregue' THEN
            RAISE EXCEPTION 'tele_convite_envios: entregue não vira falhou';
          END IF;
          IF NEW.status NOT IN ('erro_envio', 'falhou') THEN
            ordem_old := array_position(ARRAY['criado','incerto','aceito','enviado','entregue','lido'], OLD.status);
            ordem_new := array_position(ARRAY['criado','incerto','aceito','enviado','entregue','lido'], NEW.status);
            IF ordem_new <= ordem_old THEN
              RAISE EXCEPTION 'tele_convite_envios: status não volta (% -> %)', OLD.status, NEW.status;
            END IF;
          END IF;
        END IF;
        NEW.atualizado_em := now();
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_convite_envios_guarda BEFORE INSERT OR UPDATE OR DELETE ON tele_convite_envios
        FOR EACH ROW EXECUTE FUNCTION tele_convite_envios_guarda()
    `)
  }

  async down() {
    this.schema.raw('DROP TRIGGER IF EXISTS tele_convite_envios_guarda ON tele_convite_envios')
    this.schema.raw('DROP FUNCTION IF EXISTS tele_convite_envios_guarda()')
    this.schema.dropTableIfExists('tele_convite_envios')
    this.schema.raw('DROP INDEX IF EXISTS tele_convites_celular_idx')
    this.schema.raw('DROP TRIGGER IF EXISTS tele_convites_recusa_guarda ON tele_convites')
    this.schema.raw('DROP FUNCTION IF EXISTS tele_convites_recusa_guarda()')
    this.schema.alterTable('tele_convites', (table) => table.dropColumn('recusado_em'))
    this.schema.raw('DROP TRIGGER IF EXISTS tele_ofertas_onda_guarda ON tele_ofertas')
    this.schema.raw('DROP FUNCTION IF EXISTS tele_ofertas_onda_guarda()')
    this.schema.raw('ALTER TABLE tele_ofertas DROP CONSTRAINT IF EXISTS tele_ofertas_onda_chk')
    this.schema.alterTable('tele_ofertas', (table) => table.dropColumn('onda'))
    this.schema.raw('DROP TRIGGER IF EXISTS tele_pedidos_triagem_guarda ON tele_pedidos')
    this.schema.raw('DROP FUNCTION IF EXISTS tele_pedidos_triagem_guarda()')
    this.schema.raw('ALTER TABLE tele_pedidos DROP CONSTRAINT IF EXISTS tele_pedidos_triagem_chk')
    this.schema.alterTable('tele_pedidos', (table) => {
      table.dropColumn('triagem_origem')
      table.dropColumn('triagem_modelo')
      table.dropColumn('triagem_em')
      table.dropColumn('oferta_geral_em')
    })
    this.schema.raw('ALTER TABLE tele_medicos DROP CONSTRAINT IF EXISTS tele_medicos_areas_chk')
    this.schema.alterTable('tele_medicos', (table) => table.dropColumn('atende_geral'))
  }
}
