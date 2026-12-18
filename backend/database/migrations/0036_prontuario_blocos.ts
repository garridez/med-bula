import { BaseSchema } from '@adonisjs/lucid/schema'
import { lerEspecialidadeLivre } from '#utils/especialidades_cfm'

/**
 * Prontuário em blocos (18/12/2026).
 *
 * 1. Modelos de prontuário do médico (record_templates): só configuração de
 *    tela, nenhum dado clínico. Todo bloco pertence a uma letra do SOAP.
 * 2. medical_records ganha:
 *    - blocks: valores dos blocos extras (listas de marcação, exame por
 *      sistemas, textos além do S, O, A e P);
 *    - cids: CID-10 ligados à avaliação;
 *    - layout_snapshot: nome, letra e tipo de cada bloco como o registro foi
 *      escrito. Mudar ou apagar um modelo não muda prontuário antigo;
 *    - template_ref: de qual modelo veio ('m:12' do médico, 'p:soap' pronto);
 *    - finalizado_em: a trava. Consulta finalizada fecha o registro, e daí em
 *      diante ele não aceita alteração nem exclusão (CFM 1.821/2007).
 *      Correção entra como adendo.
 * 3. medical_record_addenda: adendos. Não aceitam UPDATE nem DELETE.
 * 4. Especialidade estruturada do médico (users.especialidades, lista do
 *    CFM com RQE opcional e uma principal) e o modelo padrão dele.
 * 5. IA: ia_sugestoes (o que a IA propôs e o que o médico fez com cada
 *    proposta) e ia_interacoes (resumos, perguntas e consumo). Sugestão que
 *    o médico não aceita nunca entra no prontuário.
 *
 * Nada aqui apaga ou reescreve dado clínico existente.
 */
export default class extends BaseSchema {
  async up() {
    // ---------------------------------------------------------------- 1
    this.schema.createTable('record_templates', (table) => {
      table.increments('id').notNullable()
      table.integer('clinic_id').unsigned().notNullable().references('id').inTable('clinics').onDelete('CASCADE')
      table.integer('doctor_id').unsigned().notNullable().references('id').inTable('users').onDelete('CASCADE')
      table.string('nome', 80).notNullable()
      table.jsonb('estrutura').notNullable()
      table.timestamp('created_at').notNullable().defaultTo(this.now())
      table.timestamp('updated_at').nullable()
      table.index(['doctor_id'])
    })

    // ---------------------------------------------------------------- 2
    this.schema.alterTable('medical_records', (table) => {
      table.jsonb('blocks').nullable()
      table.jsonb('cids').nullable()
      table.jsonb('layout_snapshot').nullable()
      table.string('template_ref', 40).nullable()
      table.timestamp('finalizado_em').nullable()
    })

    // Um registro por consulta. A tela sempre trabalhou assim; o índice passa
    // a garantir. Se a base já tiver consulta com dois registros, o índice
    // não é criado (nada é apagado) e o aviso fica no log da migration.
    this.schema.raw(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM medical_records
           WHERE appointment_id IS NOT NULL
           GROUP BY appointment_id HAVING count(*) > 1
        ) THEN
          CREATE UNIQUE INDEX medical_records_consulta_unica
            ON medical_records (appointment_id) WHERE appointment_id IS NOT NULL;
        ELSE
          RAISE NOTICE 'medical_records: há consulta com mais de um registro; o índice único não foi criado';
        END IF;
      END $$
    `)

    // Registros de consultas já finalizadas entram fechados.
    this.schema.raw(`
      UPDATE medical_records r
         SET finalizado_em = COALESCE(a.atendimento_encerrado_em, a.updated_at, r.updated_at, r.created_at)
        FROM appointments a
       WHERE a.id = r.appointment_id AND a.status = 'completed' AND r.finalizado_em IS NULL
    `)

    // A trava. Fechado o registro, nenhuma coluna de conteúdo muda e a linha
    // não sai. ai_summary e updated_at ficam de fora de propósito.
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION medical_records_trava() RETURNS trigger AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          IF OLD.finalizado_em IS NOT NULL THEN
            RAISE EXCEPTION 'Prontuário finalizado não pode ser apagado'
              USING ERRCODE = 'P0001', HINT = 'PRONTUARIO_FINALIZADO';
          END IF;
          RETURN OLD;
        END IF;
        IF OLD.finalizado_em IS NOT NULL AND (
             NEW.finalizado_em IS DISTINCT FROM OLD.finalizado_em
          OR NEW.subjective IS DISTINCT FROM OLD.subjective
          OR NEW.objective IS DISTINCT FROM OLD.objective
          OR NEW.assessment IS DISTINCT FROM OLD.assessment
          OR NEW.plan IS DISTINCT FROM OLD.plan
          OR NEW.notes IS DISTINCT FROM OLD.notes
          OR NEW.vitals::text IS DISTINCT FROM OLD.vitals::text
          OR NEW.blocks IS DISTINCT FROM OLD.blocks
          OR NEW.cids IS DISTINCT FROM OLD.cids
          OR NEW.layout_snapshot IS DISTINCT FROM OLD.layout_snapshot
          OR NEW.template_ref IS DISTINCT FROM OLD.template_ref
          OR NEW.patient_id IS DISTINCT FROM OLD.patient_id
          OR NEW.doctor_id IS DISTINCT FROM OLD.doctor_id
          OR NEW.clinic_id IS DISTINCT FROM OLD.clinic_id
          OR NEW.appointment_id IS DISTINCT FROM OLD.appointment_id
        ) THEN
          RAISE EXCEPTION 'Prontuário finalizado não pode ser alterado. Use um adendo.'
            USING ERRCODE = 'P0001', HINT = 'PRONTUARIO_FINALIZADO';
        END IF;
        RETURN NEW;
      END
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER medical_records_trava
        BEFORE UPDATE OR DELETE ON medical_records
        FOR EACH ROW EXECUTE FUNCTION medical_records_trava()
    `)

    // Finalizar a consulta fecha o registro dela, venha a mudança de onde vier
    // (botão da consulta, aviso de consulta esquecida, agenda).
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION appointments_fecha_prontuario() RETURNS trigger AS $$
      BEGIN
        IF NEW.status = 'completed' AND OLD.status IS DISTINCT FROM 'completed' THEN
          UPDATE medical_records
             SET finalizado_em = COALESCE(NEW.atendimento_encerrado_em, now())
           WHERE appointment_id = NEW.id AND finalizado_em IS NULL;
        END IF;
        RETURN NULL;
      END
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER appointments_fecha_prontuario
        AFTER UPDATE ON appointments
        FOR EACH ROW EXECUTE FUNCTION appointments_fecha_prontuario()
    `)

    // ---------------------------------------------------------------- 3
    this.schema.createTable('medical_record_addenda', (table) => {
      table.increments('id').notNullable()
      table.integer('medical_record_id').unsigned().notNullable().references('id').inTable('medical_records').onDelete('RESTRICT')
      table.integer('clinic_id').unsigned().notNullable().references('id').inTable('clinics').onDelete('RESTRICT')
      table.integer('doctor_id').unsigned().notNullable().references('id').inTable('users').onDelete('RESTRICT')
      table.text('texto').notNullable()
      table.timestamp('created_at').notNullable().defaultTo(this.now())
      table.index(['medical_record_id', 'created_at'])
    })
    this.schema.raw(`
      ALTER TABLE medical_record_addenda
        ADD CONSTRAINT medical_record_addenda_texto_chk CHECK (length(btrim(texto)) > 0)
    `)
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION medical_record_addenda_trava() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'Adendo de prontuário não aceita alteração nem exclusão';
      END
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER medical_record_addenda_trava
        BEFORE UPDATE OR DELETE ON medical_record_addenda
        FOR EACH ROW EXECUTE FUNCTION medical_record_addenda_trava()
    `)

    // ---------------------------------------------------------------- 4
    this.schema.alterTable('users', (table) => {
      // [{ codigo, rqe, principal }], códigos de app/data/especialidades_cfm.ts
      table.jsonb('especialidades').nullable()
      table.boolean('generalista').notNullable().defaultTo(false)
      // 'm:<id>' (modelo do médico) ou 'p:<chave>' (modelo pronto)
      table.string('modelo_prontuario', 40).nullable()
    })

    // O texto livre antigo (users.specialty) vira especialidade da lista só
    // quando bate exatamente. No resto, quem escolhe é o médico, na tela.
    this.defer(async (db) => {
      const medicos = await db.from('users').where('role', 'doctor').whereNotNull('specialty').select('id', 'specialty')
      for (const m of medicos) {
        const lido = lerEspecialidadeLivre(m.specialty)
        if (!lido) continue
        if ('generalista' in lido) {
          await db.from('users').where('id', m.id).update({ generalista: true })
        } else {
          await db
            .from('users')
            .where('id', m.id)
            .update({ especialidades: JSON.stringify([{ codigo: lido.codigo, rqe: null, principal: true }]) })
        }
      }
    })

    // ---------------------------------------------------------------- 5
    this.schema.createTable('ia_sugestoes', (table) => {
      table.increments('id').notNullable()
      table.integer('clinic_id').unsigned().notNullable().references('id').inTable('clinics').onDelete('CASCADE')
      table.integer('doctor_id').unsigned().notNullable().references('id').inTable('users').onDelete('CASCADE')
      table.integer('appointment_id').unsigned().notNullable().references('id').inTable('appointments').onDelete('CASCADE')
      table.integer('medical_record_id').unsigned().nullable().references('id').inTable('medical_records').onDelete('SET NULL')
      // 'registro' (a partir do que está escrito) ou 'transcricao' (texto
      // ditado, colado ou, no futuro, vindo do telefone)
      table.string('origem', 12).notNullable()
      table.string('bloco', 1).nullable() // S, O, A, P
      table.string('tipo', 12).notNullable() // texto, cid, orientacao, vitais
      table.string('titulo', 120).notNullable()
      table.text('texto').notNullable()
      table.jsonb('dados').nullable()
      table.string('status', 12).notNullable().defaultTo('pendente')
      table.string('modelo_ia', 80).nullable()
      table.timestamp('created_at').notNullable().defaultTo(this.now())
      table.timestamp('decidida_em').nullable()
      table.index(['appointment_id', 'status'])
    })
    this.schema.raw(`
      ALTER TABLE ia_sugestoes
        ADD CONSTRAINT ia_sugestoes_status_chk CHECK (status IN ('pendente', 'aceita', 'ignorada', 'substituida')),
        ADD CONSTRAINT ia_sugestoes_origem_chk CHECK (origem IN ('registro', 'transcricao')),
        ADD CONSTRAINT ia_sugestoes_tipo_chk CHECK (tipo IN ('texto', 'cid', 'orientacao', 'vitais')),
        ADD CONSTRAINT ia_sugestoes_bloco_chk CHECK (bloco IS NULL OR bloco IN ('S', 'O', 'A', 'P'))
    `)

    this.schema.createTable('ia_interacoes', (table) => {
      table.increments('id').notNullable()
      table.integer('clinic_id').unsigned().notNullable().references('id').inTable('clinics').onDelete('CASCADE')
      table.integer('doctor_id').unsigned().notNullable().references('id').inTable('users').onDelete('CASCADE')
      table.integer('appointment_id').unsigned().nullable().references('id').inTable('appointments').onDelete('CASCADE')
      table.string('tipo', 14).notNullable() // resumo, sugestoes, transcricao, pergunta
      table.text('pergunta').nullable()
      table.jsonb('resposta').nullable()
      table.string('modelo_ia', 80).nullable()
      table.integer('tokens_entrada').nullable()
      table.integer('tokens_saida').nullable()
      table.boolean('ok').notNullable().defaultTo(true)
      table.timestamp('created_at').notNullable().defaultTo(this.now())
      table.index(['doctor_id', 'created_at'])
      table.index(['appointment_id', 'tipo', 'created_at'])
    })
    this.schema.raw(`
      ALTER TABLE ia_interacoes
        ADD CONSTRAINT ia_interacoes_tipo_chk CHECK (tipo IN ('resumo', 'sugestoes', 'transcricao', 'pergunta'))
    `)
  }

  async down() {
    this.schema.dropTableIfExists('ia_interacoes')
    this.schema.dropTableIfExists('ia_sugestoes')
    this.schema.alterTable('users', (table) => {
      table.dropColumn('especialidades')
      table.dropColumn('generalista')
      table.dropColumn('modelo_prontuario')
    })
    this.schema.raw('DROP TRIGGER IF EXISTS medical_record_addenda_trava ON medical_record_addenda')
    this.schema.raw('DROP FUNCTION IF EXISTS medical_record_addenda_trava()')
    this.schema.dropTableIfExists('medical_record_addenda')
    this.schema.raw('DROP TRIGGER IF EXISTS appointments_fecha_prontuario ON appointments')
    this.schema.raw('DROP FUNCTION IF EXISTS appointments_fecha_prontuario()')
    this.schema.raw('DROP TRIGGER IF EXISTS medical_records_trava ON medical_records')
    this.schema.raw('DROP FUNCTION IF EXISTS medical_records_trava()')
    this.schema.raw('DROP INDEX IF EXISTS medical_records_consulta_unica')
    this.schema.alterTable('medical_records', (table) => {
      table.dropColumn('blocks')
      table.dropColumn('cids')
      table.dropColumn('layout_snapshot')
      table.dropColumn('template_ref')
      table.dropColumn('finalizado_em')
    })
    this.schema.dropTableIfExists('record_templates')
  }
}
