import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Envio do documento ao paciente pelo WhatsApp (Cloud API, número do bula).
 *
 * A linha nasce ANTES de chamar a Meta (status 'criado'): se a chamada cair no
 * meio, o envio existe e fica 'incerto', nunca some. A resposta síncrona da
 * Meta ("accepted") não é entrega: o veredito chega depois, pelo webhook do
 * bula, que repassa ao med.bula só os status marcados com
 * biz_opaque_callback_data = 'medbula:<id>'.
 *
 * Travas no banco:
 *  - um envio em andamento ('criado') por documento (duplo clique vira um);
 *  - o status só anda para a frente; 'erro_envio', 'falhou' e 'lido' encerram;
 *  - documento, clínica, quem enviou, telefone, template e criação não mudam;
 *    o wamid é gravado uma vez e não troca;
 *  - nenhuma linha é apagada.
 *
 * Nada clínico aqui: a mensagem leva nome, médico, tipo do documento, data e
 * o link (/r/:token), que pede os 4 últimos dígitos do telefone.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('document_envios', (table) => {
      table.uuid('id').primary().defaultTo(this.raw('gen_random_uuid()'))
      table
        .uuid('document_id')
        .notNullable()
        .references('id')
        .inTable('documents')
        .onDelete('RESTRICT')
      table
        .integer('clinic_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('clinics')
        .onDelete('RESTRICT')
      table
        .integer('enviado_por')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('users')
        .onDelete('RESTRICT')
      table.string('canal', 20).notNullable().defaultTo('whatsapp')
      // E.164 sem o '+': 55 + DDD + 9 dígitos.
      table.string('telefone', 15).notNullable()
      table.string('template', 80).notNullable()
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

      table.index(['document_id', 'criado_em'])
      table.index(['clinic_id', 'criado_em'])
    })

    this.schema.raw(`
      ALTER TABLE document_envios
        ADD CONSTRAINT document_envios_status_chk CHECK (
          status IN ('criado', 'incerto', 'aceito', 'enviado', 'entregue', 'lido', 'erro_envio', 'falhou')
        ),
        ADD CONSTRAINT document_envios_canal_chk CHECK (canal IN ('whatsapp')),
        ADD CONSTRAINT document_envios_telefone_chk CHECK (telefone ~ '^55[1-9][0-9]9[0-9]{8}$'),
        ADD CONSTRAINT document_envios_aceito_chk CHECK (
          status NOT IN ('aceito') OR wamid IS NOT NULL
        ),
        ADD CONSTRAINT document_envios_erro_chk CHECK (
          status NOT IN ('erro_envio', 'falhou') OR erro_titulo IS NOT NULL
        )
    `)

    // wamid único quando existe.
    this.schema.raw(`
      CREATE UNIQUE INDEX document_envios_wamid_unico
        ON document_envios (wamid) WHERE wamid IS NOT NULL
    `)

    // Um envio em andamento por documento.
    this.schema.raw(`
      CREATE UNIQUE INDEX document_envios_um_em_andamento
        ON document_envios (document_id) WHERE status = 'criado'
    `)

    this.schema.raw(`
      CREATE OR REPLACE FUNCTION document_envios_guarda() RETURNS trigger AS $$
      DECLARE
        ordem_old int;
        ordem_new int;
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'document_envios: envio não é apagado';
        END IF;

        IF NEW.document_id IS DISTINCT FROM OLD.document_id
           OR NEW.clinic_id IS DISTINCT FROM OLD.clinic_id
           OR NEW.enviado_por IS DISTINCT FROM OLD.enviado_por
           OR NEW.canal IS DISTINCT FROM OLD.canal
           OR NEW.telefone IS DISTINCT FROM OLD.telefone
           OR NEW.template IS DISTINCT FROM OLD.template
           OR NEW.idioma IS DISTINCT FROM OLD.idioma
           OR NEW.criado_em IS DISTINCT FROM OLD.criado_em THEN
          RAISE EXCEPTION 'document_envios: dados do envio não mudam';
        END IF;

        IF OLD.wamid IS NOT NULL AND NEW.wamid IS DISTINCT FROM OLD.wamid THEN
          RAISE EXCEPTION 'document_envios: wamid não troca';
        END IF;

        IF NEW.status <> OLD.status THEN
          IF OLD.status IN ('erro_envio', 'falhou', 'lido') THEN
            RAISE EXCEPTION 'document_envios: envio encerrado (%) não muda', OLD.status;
          END IF;
          IF NEW.status = 'criado' THEN
            RAISE EXCEPTION 'document_envios: não volta para criado';
          END IF;
          IF NEW.status = 'erro_envio' AND OLD.status <> 'criado' THEN
            RAISE EXCEPTION 'document_envios: erro_envio só a partir de criado';
          END IF;
          IF NEW.status = 'falhou' AND OLD.status = 'entregue' THEN
            RAISE EXCEPTION 'document_envios: entregue não vira falhou';
          END IF;
          IF NEW.status NOT IN ('erro_envio', 'falhou') THEN
            ordem_old := array_position(ARRAY['criado','incerto','aceito','enviado','entregue','lido'], OLD.status);
            ordem_new := array_position(ARRAY['criado','incerto','aceito','enviado','entregue','lido'], NEW.status);
            IF ordem_new <= ordem_old THEN
              RAISE EXCEPTION 'document_envios: status não volta (% -> %)', OLD.status, NEW.status;
            END IF;
          END IF;
        END IF;

        NEW.atualizado_em := now();
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `)

    this.schema.raw(`
      CREATE TRIGGER document_envios_guarda_upd
        BEFORE UPDATE ON document_envios
        FOR EACH ROW EXECUTE FUNCTION document_envios_guarda()
    `)
    this.schema.raw(`
      CREATE TRIGGER document_envios_guarda_del
        BEFORE DELETE ON document_envios
        FOR EACH ROW EXECUTE FUNCTION document_envios_guarda()
    `)
  }

  async down() {
    this.schema.raw('DROP TRIGGER IF EXISTS document_envios_guarda_del ON document_envios')
    this.schema.raw('DROP TRIGGER IF EXISTS document_envios_guarda_upd ON document_envios')
    this.schema.raw('DROP FUNCTION IF EXISTS document_envios_guarda()')
    this.schema.dropTable('document_envios')
  }
}
