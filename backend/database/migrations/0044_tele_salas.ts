import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Sala de vídeo da teleconsulta (19/12/2026). Liga-se à CONSULTA
 * (appointments), não ao pedido do bula: serve para a teleconsulta do próprio
 * consultório e, depois, para o pedido pago do bula, que já cria a consulta.
 *
 *  - tele_salas: uma sala aberta por consulta. O paciente entra por um link
 *    com token (guardado em hash para achar e cifrado com o APP_KEY para o
 *    médico copiar de novo). O consentimento do paciente (telemedicina e,
 *    à parte, escuta por IA) fica gravado com versão e hora: é parte do
 *    registro da teleconsulta (CFM 2.314/2022). Sala não é apagada.
 *  - tele_sala_sinais: recados da conexão WebRTC (oferta, resposta,
 *    candidatos ICE). Não é dado clínico; sai um dia depois de a sala fechar.
 *  - tele_turn_tiquetes: tíquete de uso curto que o Worker `medbula-turn` da
 *    Cloudflare confere aqui antes de entregar credenciais de TURN.
 *
 * O vídeo e o áudio vão de aparelho a aparelho (ou pelo TURN, cifrados):
 * nada da chamada passa pelo servidor nem é gravado.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('tele_salas', (table) => {
      table.increments('id').notNullable()
      table.integer('appointment_id').unsigned().notNullable().references('id').inTable('appointments').onDelete('RESTRICT')
      table.integer('clinic_id').unsigned().notNullable().references('id').inTable('clinics').onDelete('RESTRICT')
      table.integer('doctor_id').unsigned().notNullable().references('id').inTable('users').onDelete('RESTRICT')
      table.string('token_hash', 64).notNullable()
      table.text('token_cifrado').notNullable()
      table.timestamp('expira_em', { useTz: true }).notNullable()
      table.timestamp('criada_em', { useTz: true }).notNullable().defaultTo(this.now())
      table.timestamp('encerrada_em', { useTz: true }).nullable()
      table.timestamp('medico_entrou_em', { useTz: true }).nullable()
      table.timestamp('paciente_entrou_em', { useTz: true }).nullable()
      table.timestamp('medico_visto_em', { useTz: true }).nullable()
      table.timestamp('paciente_visto_em', { useTz: true }).nullable()
      /** Primeira vez que os dois ficaram conectados (o médico informa). */
      table.timestamp('conectada_em', { useTz: true }).nullable()
      table.integer('segundos_conectada').notNullable().defaultTo(0)
      table.timestamp('paciente_consentiu_em', { useTz: true }).nullable()
      table.string('consentimento_versao', 20).nullable()
      table.timestamp('escuta_consentida_em', { useTz: true }).nullable()
      table.string('paciente_ip_hash', 64).nullable()
      table.unique(['token_hash'], { indexName: 'tele_salas_token_unq' })
      table.index(['appointment_id'], 'tele_salas_consulta_idx')
    })
    this.schema.raw(`
      ALTER TABLE tele_salas
        ADD CONSTRAINT tele_salas_consentimento_chk
          CHECK ((paciente_consentiu_em IS NULL) = (consentimento_versao IS NULL)),
        ADD CONSTRAINT tele_salas_escuta_chk
          CHECK (escuta_consentida_em IS NULL OR paciente_consentiu_em IS NOT NULL),
        ADD CONSTRAINT tele_salas_segundos_chk CHECK (segundos_conectada >= 0)
    `)
    // Uma sala aberta por consulta.
    this.schema.raw(`
      CREATE UNIQUE INDEX tele_salas_uma_aberta
        ON tele_salas (appointment_id) WHERE encerrada_em IS NULL
    `)
    // Registro da teleconsulta: o que já aconteceu não muda nem some.
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION tele_salas_guarda() RETURNS trigger AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'tele_salas: a sala é registro da teleconsulta e não é apagada';
        END IF;
        IF NEW.appointment_id IS DISTINCT FROM OLD.appointment_id
           OR NEW.clinic_id IS DISTINCT FROM OLD.clinic_id
           OR NEW.doctor_id IS DISTINCT FROM OLD.doctor_id
           OR NEW.criada_em IS DISTINCT FROM OLD.criada_em THEN
          RAISE EXCEPTION 'tele_salas: consulta, clínica, médico e criação não mudam';
        END IF;
        IF OLD.encerrada_em IS NOT NULL AND (
             NEW.encerrada_em IS DISTINCT FROM OLD.encerrada_em
          OR NEW.token_hash IS DISTINCT FROM OLD.token_hash
          OR NEW.paciente_consentiu_em IS DISTINCT FROM OLD.paciente_consentiu_em
          OR NEW.escuta_consentida_em IS DISTINCT FROM OLD.escuta_consentida_em) THEN
          RAISE EXCEPTION 'tele_salas: sala encerrada não reabre';
        END IF;
        IF (OLD.medico_entrou_em IS NOT NULL AND NEW.medico_entrou_em IS DISTINCT FROM OLD.medico_entrou_em)
           OR (OLD.paciente_entrou_em IS NOT NULL AND NEW.paciente_entrou_em IS DISTINCT FROM OLD.paciente_entrou_em)
           OR (OLD.conectada_em IS NOT NULL AND NEW.conectada_em IS DISTINCT FROM OLD.conectada_em)
           OR (OLD.paciente_consentiu_em IS NOT NULL AND NEW.paciente_consentiu_em IS DISTINCT FROM OLD.paciente_consentiu_em)
           OR (OLD.escuta_consentida_em IS NOT NULL AND NEW.escuta_consentida_em IS DISTINCT FROM OLD.escuta_consentida_em)
           OR NEW.consentimento_versao IS DISTINCT FROM OLD.consentimento_versao AND OLD.consentimento_versao IS NOT NULL THEN
          RAISE EXCEPTION 'tele_salas: entrada, conexão e consentimento ficam com a primeira hora';
        END IF;
        IF NEW.segundos_conectada < OLD.segundos_conectada THEN
          RAISE EXCEPTION 'tele_salas: o tempo conectado só cresce';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_salas_guarda BEFORE UPDATE OR DELETE ON tele_salas
        FOR EACH ROW EXECUTE FUNCTION tele_salas_guarda()
    `)

    this.schema.createTable('tele_sala_sinais', (table) => {
      table.bigIncrements('id')
      table.integer('sala_id').unsigned().notNullable().references('id').inTable('tele_salas').onDelete('CASCADE')
      table.string('de', 8).notNullable()
      table.string('tipo', 8).notNullable()
      table.jsonb('corpo').nullable()
      table.timestamp('criado_em', { useTz: true }).notNullable().defaultTo(this.now())
      table.index(['sala_id', 'id'], 'tele_sala_sinais_sala_idx')
    })
    this.schema.raw(`
      ALTER TABLE tele_sala_sinais
        ADD CONSTRAINT tele_sala_sinais_de_chk CHECK (de IN ('medico', 'paciente')),
        ADD CONSTRAINT tele_sala_sinais_tipo_chk CHECK (tipo IN ('oi', 'offer', 'answer', 'ice', 'tchau')),
        ADD CONSTRAINT tele_sala_sinais_tamanho_chk CHECK (corpo IS NULL OR octet_length(corpo::text) <= 20000)
    `)

    this.schema.createTable('tele_turn_tiquetes', (table) => {
      table.bigIncrements('id')
      table.integer('sala_id').unsigned().notNullable().references('id').inTable('tele_salas').onDelete('CASCADE')
      table.string('quem', 8).notNullable()
      table.string('tiquete_hash', 64).notNullable()
      table.timestamp('expira_em', { useTz: true }).notNullable()
      table.timestamp('usado_em', { useTz: true }).nullable()
      table.timestamp('criado_em', { useTz: true }).notNullable().defaultTo(this.now())
      table.unique(['tiquete_hash'], { indexName: 'tele_turn_tiquetes_unq' })
    })
    this.schema.raw(`
      ALTER TABLE tele_turn_tiquetes
        ADD CONSTRAINT tele_turn_tiquetes_quem_chk CHECK (quem IN ('medico', 'paciente'))
    `)
  }

  async down() {
    this.schema.dropTableIfExists('tele_turn_tiquetes')
    this.schema.dropTableIfExists('tele_sala_sinais')
    this.schema.raw('DROP TRIGGER IF EXISTS tele_salas_guarda ON tele_salas')
    this.schema.dropTableIfExists('tele_salas')
    this.schema.raw('DROP FUNCTION IF EXISTS tele_salas_guarda()')
  }
}
