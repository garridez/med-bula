import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Envio do link da sala de vídeo ao paciente pelo WhatsApp do bula
 * (template `medbula_link_teleconsulta`, categoria utilidade).
 *
 *   Olá, {{1}}. Sua teleconsulta com {{2}} está pronta. Toque no botão para
 *   entrar na sala pelo celular ou computador, com câmera e microfone.
 *   [Entrar na consulta → https://med.bula.com.br/sala/{{1}}]
 *
 * Mesmo desenho de document_envios (0035): a linha nasce ANTES de chamar a
 * Meta ('criado'); "accepted" não é entrega, o veredito chega pelo repasse do
 * webhook do bula (biz_opaque_callback_data = 'medbula:sala:<id>').
 *
 * Travas no banco:
 *  - um envio em andamento por sala (duplo clique vira um);
 *  - o status só anda para a frente; 'erro_envio', 'falhou' e 'lido' encerram;
 *  - sala, clínica, quem enviou, telefone, template, hash do token e criação
 *    não mudam; o wamid é gravado uma vez;
 *  - nenhuma linha é apagada.
 *
 * token_hash: o hash do token que foi no botão. Se o médico trocar o link
 * depois, a tela sabe que a mensagem enviada aponta para um link morto.
 * Nada clínico: só primeiro nome, nome do médico e o link.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('tele_sala_envios', (table) => {
      table.bigIncrements('id')
      table.integer('sala_id').notNullable().references('id').inTable('tele_salas').onDelete('RESTRICT')
      table.integer('clinic_id').notNullable().references('id').inTable('clinics').onDelete('RESTRICT')
      table.integer('enviado_por').notNullable().references('id').inTable('users').onDelete('RESTRICT')
      table.string('telefone', 13).notNullable()
      table.string('template', 100).notNullable()
      table.string('idioma', 10).notNullable()
      table.string('token_hash', 64).notNullable()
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

      table.index(['sala_id', 'criado_em'])
      table.index(['clinic_id', 'criado_em'])
    })

    this.schema.raw(`
      ALTER TABLE tele_sala_envios
        ADD CONSTRAINT tele_sala_envios_status_chk CHECK (
          status IN ('criado', 'incerto', 'aceito', 'enviado', 'entregue', 'lido', 'erro_envio', 'falhou')
        ),
        ADD CONSTRAINT tele_sala_envios_telefone_chk CHECK (telefone ~ '^55[1-9][0-9]9[0-9]{8}$'),
        ADD CONSTRAINT tele_sala_envios_token_chk CHECK (token_hash ~ '^[0-9a-f]{64}$'),
        ADD CONSTRAINT tele_sala_envios_aceito_chk CHECK (status <> 'aceito' OR wamid IS NOT NULL),
        ADD CONSTRAINT tele_sala_envios_erro_chk CHECK (
          status NOT IN ('erro_envio', 'falhou') OR erro_titulo IS NOT NULL
        )
    `)
    this.schema.raw(`CREATE UNIQUE INDEX tele_sala_envios_wamid_unico ON tele_sala_envios (wamid) WHERE wamid IS NOT NULL`)
    this.schema.raw(`CREATE UNIQUE INDEX tele_sala_envios_um_em_andamento ON tele_sala_envios (sala_id) WHERE status = 'criado'`)

    this.schema.raw(`
      CREATE OR REPLACE FUNCTION tele_sala_envios_guarda() RETURNS trigger AS $$
      DECLARE
        ordem_old int;
        ordem_new int;
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'tele_sala_envios: envio não é apagado';
        END IF;
        IF NEW.sala_id IS DISTINCT FROM OLD.sala_id
           OR NEW.clinic_id IS DISTINCT FROM OLD.clinic_id
           OR NEW.enviado_por IS DISTINCT FROM OLD.enviado_por
           OR NEW.telefone IS DISTINCT FROM OLD.telefone
           OR NEW.template IS DISTINCT FROM OLD.template
           OR NEW.idioma IS DISTINCT FROM OLD.idioma
           OR NEW.token_hash IS DISTINCT FROM OLD.token_hash
           OR NEW.criado_em IS DISTINCT FROM OLD.criado_em THEN
          RAISE EXCEPTION 'tele_sala_envios: dados do envio não mudam';
        END IF;
        IF OLD.wamid IS NOT NULL AND NEW.wamid IS DISTINCT FROM OLD.wamid THEN
          RAISE EXCEPTION 'tele_sala_envios: wamid não troca';
        END IF;
        IF NEW.status <> OLD.status THEN
          IF OLD.status IN ('erro_envio', 'falhou', 'lido') THEN
            RAISE EXCEPTION 'tele_sala_envios: envio encerrado (%) não muda', OLD.status;
          END IF;
          IF NEW.status = 'criado' THEN
            RAISE EXCEPTION 'tele_sala_envios: não volta para criado';
          END IF;
          IF NEW.status = 'erro_envio' AND OLD.status <> 'criado' THEN
            RAISE EXCEPTION 'tele_sala_envios: erro_envio só a partir de criado';
          END IF;
          IF NEW.status = 'falhou' AND OLD.status = 'entregue' THEN
            RAISE EXCEPTION 'tele_sala_envios: entregue não vira falhou';
          END IF;
          IF NEW.status NOT IN ('erro_envio', 'falhou') THEN
            ordem_old := array_position(ARRAY['criado','incerto','aceito','enviado','entregue','lido'], OLD.status);
            ordem_new := array_position(ARRAY['criado','incerto','aceito','enviado','entregue','lido'], NEW.status);
            IF ordem_new <= ordem_old THEN
              RAISE EXCEPTION 'tele_sala_envios: status não volta (% -> %)', OLD.status, NEW.status;
            END IF;
          END IF;
        END IF;
        NEW.atualizado_em := now();
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_sala_envios_guarda_upd BEFORE UPDATE ON tele_sala_envios
        FOR EACH ROW EXECUTE FUNCTION tele_sala_envios_guarda()
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_sala_envios_guarda_del BEFORE DELETE ON tele_sala_envios
        FOR EACH ROW EXECUTE FUNCTION tele_sala_envios_guarda()
    `)
  }

  async down() {
    this.schema.raw('DROP TRIGGER IF EXISTS tele_sala_envios_guarda_del ON tele_sala_envios')
    this.schema.raw('DROP TRIGGER IF EXISTS tele_sala_envios_guarda_upd ON tele_sala_envios')
    this.schema.raw('DROP FUNCTION IF EXISTS tele_sala_envios_guarda()')
    this.schema.dropTableIfExists('tele_sala_envios')
  }
}
