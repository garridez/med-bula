import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Modo contingência no navegador (23/12/2026). Modelo e travas:
 * claude/medbula-contingencia-modelo.md.
 *
 * Sem servidor, o app segue no aparelho e guarda uma fila de operações. Na
 * volta, cada operação passa por /api/contingencia/sincronizar.
 *
 * 1. `contingencia_aparelhos`: um por usuário e navegador, registrado sozinho
 *    no primeiro login (sem cadastro, decisão do Diego). Revogar é para sempre.
 * 2. `contingencia_operacoes`: a trilha. O id vem do aparelho e é a chave da
 *    idempotência: reenviar nunca aplica duas vezes. Guarda só o hash do
 *    conteúdo, a hora do aparelho, a hora em que chegou e o `retorno` (ids e
 *    versões, sem texto clínico). Não muda nem sai.
 * 3. `contingencia_pendencias`: o que precisa de alguém (conflito). Só as
 *    colunas da resolução mudam, uma vez.
 * 4. `prontuario_versoes_contingencia`: texto do médico que não entrou direto
 *    no registro (outro aparelho mexeu no mesmo bloco, ou o registro foi
 *    finalizado). Imutável, guarda de 20 anos, como o prontuário.
 * 5. Tabelas que existem: encaixe com origin `contingencia` (fora da trava de
 *    horário duplo), documento `papel` (assinado à mão, imutável) e escuta
 *    aberta tarde (o prazo de 3 h conta de quando chegou ao servidor).
 *
 * As chaves estrangeiras para a operação são adiadas para o fim da transação:
 * o serviço aplica a operação e só então grava a linha dela, com o resultado.
 */
export default class extends BaseSchema {
  async up() {
    // ------------------------------------------------------------------ 1
    this.schema.createTable('contingencia_aparelhos', (table) => {
      table.uuid('id').primary()
      table.integer('clinic_id').unsigned().notNullable().references('id').inTable('clinics').onDelete('RESTRICT')
      table.integer('user_id').unsigned().notNullable().references('id').inTable('users').onDelete('RESTRICT')
      table.string('nome', 60).notNullable()
      table.text('segredo_cifrado').notNullable()
      table.timestamp('criado_em', { useTz: true }).notNullable().defaultTo(this.now())
      table.timestamp('ultimo_contato_em', { useTz: true }).notNullable().defaultTo(this.now())
      table.integer('fila_pendente').notNullable().defaultTo(0)
      table.timestamp('mais_antiga_pendente_em', { useTz: true }).nullable()
      table.string('versao_app', 20).nullable()
      table.timestamp('revogado_em', { useTz: true }).nullable()
      table.integer('revogado_por').unsigned().nullable().references('id').inTable('users').onDelete('RESTRICT')
      table.index(['user_id'], 'contingencia_aparelhos_usuario_idx')
      table.index(['clinic_id'], 'contingencia_aparelhos_clinica_idx')
    })
    this.schema.raw(`
      ALTER TABLE contingencia_aparelhos
        ADD CONSTRAINT contingencia_aparelhos_fila_chk CHECK (fila_pendente >= 0),
        ADD CONSTRAINT contingencia_aparelhos_nome_chk CHECK (char_length(btrim(nome)) >= 1),
        ADD CONSTRAINT contingencia_aparelhos_revogado_chk CHECK ((revogado_em IS NULL) = (revogado_por IS NULL)),
        ADD CONSTRAINT contingencia_aparelhos_pendente_chk CHECK (fila_pendente > 0 OR mais_antiga_pendente_em IS NULL)
    `)
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION contingencia_aparelhos_trava() RETURNS trigger AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'contingencia_aparelhos: aparelho não sai (é a origem da trilha); revogue.'
            USING ERRCODE = 'P0001';
        END IF;
        IF NEW.id IS DISTINCT FROM OLD.id OR NEW.clinic_id IS DISTINCT FROM OLD.clinic_id
           OR NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.criado_em IS DISTINCT FROM OLD.criado_em THEN
          RAISE EXCEPTION 'contingencia_aparelhos: dono e criação não mudam.' USING ERRCODE = 'P0001';
        END IF;
        IF OLD.revogado_em IS NOT NULL AND (NEW.revogado_em IS DISTINCT FROM OLD.revogado_em
           OR NEW.revogado_por IS DISTINCT FROM OLD.revogado_por
           OR NEW.segredo_cifrado IS DISTINCT FROM OLD.segredo_cifrado) THEN
          RAISE EXCEPTION 'contingencia_aparelhos: aparelho revogado não volta.' USING ERRCODE = 'P0001';
        END IF;
        RETURN NEW;
      END
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER contingencia_aparelhos_trava
        BEFORE UPDATE OR DELETE ON contingencia_aparelhos
        FOR EACH ROW EXECUTE FUNCTION contingencia_aparelhos_trava()
    `)

    // ------------------------------------------------------------------ 2
    this.schema.createTable('contingencia_operacoes', (table) => {
      table.uuid('id').primary()
      table.uuid('aparelho_id').notNullable().references('id').inTable('contingencia_aparelhos').onDelete('RESTRICT')
      table.integer('clinic_id').unsigned().notNullable().references('id').inTable('clinics').onDelete('RESTRICT')
      table.integer('user_id').unsigned().notNullable().references('id').inTable('users').onDelete('RESTRICT')
      table.bigInteger('seq').notNullable()
      table.string('tipo', 30).notNullable()
      table.string('alvo_tipo', 20).nullable()
      table.string('alvo_id', 40).nullable()
      table.timestamp('criada_no_aparelho_em', { useTz: true }).notNullable()
      table.integer('desvio_relogio_s').notNullable().defaultTo(0)
      table.timestamp('recebida_em', { useTz: true }).notNullable().defaultTo(this.now())
      table.string('resultado', 12).notNullable()
      table.string('motivo', 40).nullable()
      table.string('payload_sha256', 64).notNullable()
      table.string('versao_app', 20).notNullable()
      // Só ids e versões que a operação deixou (paciente criado, hash do bloco
      // gravado). Nunca texto clínico. Volta igual a cada reenvio.
      table.jsonb('retorno').notNullable().defaultTo('{}')
      table.unique(['aparelho_id', 'seq'], { indexName: 'contingencia_operacoes_seq_uniq' })
      table.index(['clinic_id', 'recebida_em'], 'contingencia_operacoes_clinica_idx')
      table.index(['alvo_tipo', 'alvo_id'], 'contingencia_operacoes_alvo_idx')
    })
    this.schema.raw(`
      ALTER TABLE contingencia_operacoes
        ADD CONSTRAINT contingencia_operacoes_tipo_chk CHECK (tipo IN (
          'paciente.criar', 'consulta.encaixe', 'consulta.status', 'prontuario.bloco',
          'documento.papel', 'consulta.finalizar', 'escuta.abrir', 'acesso.ficha')),
        ADD CONSTRAINT contingencia_operacoes_alvo_chk CHECK (
          (alvo_tipo IS NULL) = (alvo_id IS NULL)
          AND (alvo_tipo IS NULL OR alvo_tipo IN ('consulta', 'paciente', 'registro', 'documento', 'escuta'))),
        ADD CONSTRAINT contingencia_operacoes_resultado_chk CHECK (resultado IN ('aplicada', 'conflito', 'recusada')),
        ADD CONSTRAINT contingencia_operacoes_motivo_chk CHECK (motivo IS NULL OR motivo ~ '^[A-Z][A-Z0-9_]{1,39}$'),
        ADD CONSTRAINT contingencia_operacoes_recusa_chk CHECK (resultado = 'aplicada' OR motivo IS NOT NULL),
        ADD CONSTRAINT contingencia_operacoes_hash_chk CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
        ADD CONSTRAINT contingencia_operacoes_seq_chk CHECK (seq >= 1),
        ADD CONSTRAINT contingencia_operacoes_retorno_chk CHECK (
          jsonb_typeof(retorno) = 'object' AND pg_column_size(retorno) < 2000)
    `)
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION contingencia_imutavel() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION '%: trilha da contingência não muda nem sai.', TG_TABLE_NAME
          USING ERRCODE = 'P0001';
      END
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER contingencia_operacoes_trava
        BEFORE UPDATE OR DELETE ON contingencia_operacoes
        FOR EACH ROW EXECUTE FUNCTION contingencia_imutavel()
    `)

    // ------------------------------------------------------------------ 3
    this.schema.createTable('contingencia_pendencias', (table) => {
      table.bigIncrements('id')
      table.integer('clinic_id').unsigned().notNullable().references('id').inTable('clinics').onDelete('RESTRICT')
      table.uuid('operacao_id').notNullable()
      table.string('para', 12).notNullable()
      table.integer('user_id').unsigned().nullable().references('id').inTable('users').onDelete('RESTRICT')
      table.string('tipo', 30).notNullable()
      table.string('alvo_tipo', 20).notNullable()
      table.string('alvo_id', 40).notNullable()
      table.jsonb('detalhe').notNullable().defaultTo('{}')
      table.timestamp('criada_em', { useTz: true }).notNullable().defaultTo(this.now())
      table.timestamp('resolvida_em', { useTz: true }).nullable()
      table.integer('resolvida_por').unsigned().nullable().references('id').inTable('users').onDelete('RESTRICT')
      table.string('resolucao', 20).nullable()
      table.index(['clinic_id', 'para'], 'contingencia_pendencias_clinica_idx')
      table.index(['alvo_tipo', 'alvo_id'], 'contingencia_pendencias_alvo_idx')
    })
    this.schema.raw(`
      ALTER TABLE contingencia_pendencias
        ADD CONSTRAINT contingencia_pendencias_operacao_fk FOREIGN KEY (operacao_id)
          REFERENCES contingencia_operacoes (id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
        ADD CONSTRAINT contingencia_pendencias_para_chk CHECK (para IN ('medico', 'secretaria')),
        ADD CONSTRAINT contingencia_pendencias_tipo_chk CHECK (tipo IN (
          'bloco_editado_nos_dois', 'prontuario_finalizado', 'horario_ocupado', 'consulta_mudou',
          'paciente_cpf_existe', 'paciente_possivel_duplicado', 'finalizar_pendente')),
        ADD CONSTRAINT contingencia_pendencias_alvo_chk CHECK (alvo_tipo IN ('consulta', 'paciente', 'registro', 'documento', 'escuta')),
        ADD CONSTRAINT contingencia_pendencias_resolucao_chk CHECK (
          (resolvida_em IS NULL) = (resolucao IS NULL) AND (resolvida_em IS NULL) = (resolvida_por IS NULL)),
        ADD CONSTRAINT contingencia_pendencias_resolucao_valor_chk CHECK (resolucao IS NULL OR resolucao IN (
          'aplicada', 'adendo', 'mantida', 'conferido', 'remarcada', 'unificado', 'separado', 'finalizada', 'descartada'))
    `)
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION contingencia_pendencias_trava() RETURNS trigger AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'contingencia_pendencias: pendência não sai; resolva.' USING ERRCODE = 'P0001';
        END IF;
        IF OLD.resolvida_em IS NOT NULL THEN
          RAISE EXCEPTION 'contingencia_pendencias: pendência resolvida não muda.' USING ERRCODE = 'P0001';
        END IF;
        IF NEW.id IS DISTINCT FROM OLD.id OR NEW.clinic_id IS DISTINCT FROM OLD.clinic_id
           OR NEW.operacao_id IS DISTINCT FROM OLD.operacao_id OR NEW.para IS DISTINCT FROM OLD.para
           OR NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.tipo IS DISTINCT FROM OLD.tipo
           OR NEW.alvo_tipo IS DISTINCT FROM OLD.alvo_tipo OR NEW.alvo_id IS DISTINCT FROM OLD.alvo_id
           OR NEW.detalhe IS DISTINCT FROM OLD.detalhe OR NEW.criada_em IS DISTINCT FROM OLD.criada_em THEN
          RAISE EXCEPTION 'contingencia_pendencias: só a resolução muda.' USING ERRCODE = 'P0001';
        END IF;
        RETURN NEW;
      END
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER contingencia_pendencias_trava
        BEFORE UPDATE OR DELETE ON contingencia_pendencias
        FOR EACH ROW EXECUTE FUNCTION contingencia_pendencias_trava()
    `)
    // Uma pendência aberta por operação e tipo: reprocessar não duplica.
    this.schema.raw(`
      CREATE UNIQUE INDEX contingencia_pendencias_uma_por_operacao
        ON contingencia_pendencias (operacao_id, tipo)
    `)

    // ------------------------------------------------------------------ 4
    this.schema.createTable('prontuario_versoes_contingencia', (table) => {
      table.bigIncrements('id')
      table.integer('medical_record_id').unsigned().nullable().references('id').inTable('medical_records').onDelete('RESTRICT')
      table.integer('appointment_id').unsigned().notNullable().references('id').inTable('appointments').onDelete('RESTRICT')
      table.integer('clinic_id').unsigned().notNullable().references('id').inTable('clinics').onDelete('RESTRICT')
      table.integer('doctor_id').unsigned().notNullable().references('id').inTable('users').onDelete('RESTRICT')
      table.uuid('operacao_id').notNullable()
      table.string('bloco_id', 60).notNullable()
      table.jsonb('valor').nullable()
      table.timestamp('escrito_no_aparelho_em', { useTz: true }).notNullable()
      table.timestamp('criado_em', { useTz: true }).notNullable().defaultTo(this.now())
      table.index(['appointment_id'], 'prontuario_versoes_contingencia_consulta_idx')
    })
    this.schema.raw(`
      ALTER TABLE prontuario_versoes_contingencia
        ADD CONSTRAINT prontuario_versoes_contingencia_operacao_fk FOREIGN KEY (operacao_id)
          REFERENCES contingencia_operacoes (id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
        ADD CONSTRAINT prontuario_versoes_contingencia_bloco_chk CHECK (bloco_id ~ '^[A-Za-z0-9_:.-]{1,60}$')
    `)
    this.schema.raw(`
      CREATE TRIGGER prontuario_versoes_contingencia_trava
        BEFORE UPDATE OR DELETE ON prontuario_versoes_contingencia
        FOR EACH ROW EXECUTE FUNCTION contingencia_imutavel()
    `)

    // ------------------------------------------------------------------ 5
    // Encaixe feito sem conexão: origin própria, fora da trava de horário duplo.
    this.schema.raw(`ALTER TABLE appointments DROP CONSTRAINT IF EXISTS appointments_origin_check`)
    this.schema.raw(`
      ALTER TABLE appointments ADD CONSTRAINT appointments_origin_check
        CHECK (origin IN ('consultorio', 'bula', 'outro', 'contingencia'))
    `)
    this.schema.raw(`DROP INDEX IF EXISTS appointments_slot_unico`)
    this.schema.raw(`
      CREATE UNIQUE INDEX appointments_slot_unico
      ON appointments (doctor_id, scheduled_at)
      WHERE status NOT IN ('cancelled', 'expired', 'no_show') AND origin <> 'contingencia'
    `)
    this.schema.alterTable('appointments', (table) => {
      table.uuid('contingencia_operacao_id').nullable()
    })
    this.schema.alterTable('patients', (table) => {
      table.uuid('contingencia_operacao_id').nullable()
    })
    this.schema.raw(`
      ALTER TABLE appointments
        ADD CONSTRAINT appointments_contingencia_operacao_fk FOREIGN KEY (contingencia_operacao_id)
          REFERENCES contingencia_operacoes (id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
        ADD CONSTRAINT appointments_contingencia_origem_chk CHECK (
          origin <> 'contingencia' OR contingencia_operacao_id IS NOT NULL)
    `)
    this.schema.raw(`
      ALTER TABLE patients
        ADD CONSTRAINT patients_contingencia_operacao_fk FOREIGN KEY (contingencia_operacao_id)
          REFERENCES contingencia_operacoes (id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED
    `)

    // Documento em papel, assinado à mão, impresso sem conexão.
    this.schema.raw(`ALTER TABLE documents DROP CONSTRAINT IF EXISTS documents_status_check`)
    this.schema.raw(`
      ALTER TABLE documents ADD CONSTRAINT documents_status_check
        CHECK (status IN ('draft', 'awaiting_signature', 'signed', 'delivered', 'cancelled', 'papel'))
    `)
    this.schema.alterTable('documents', (table) => {
      table.uuid('contingencia_operacao_id').nullable()
      table.timestamp('impresso_no_aparelho_em', { useTz: true }).nullable()
    })
    this.schema.raw(`
      ALTER TABLE documents
        ADD CONSTRAINT documents_contingencia_operacao_fk FOREIGN KEY (contingencia_operacao_id)
          REFERENCES contingencia_operacoes (id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
        ADD CONSTRAINT documents_papel_chk CHECK (
          status <> 'papel' OR (contingencia_operacao_id IS NOT NULL AND impresso_no_aparelho_em IS NOT NULL
            AND pdf_unsigned_base64 IS NOT NULL AND pdf_unsigned_sha256 IS NOT NULL
            AND pdf_signed_base64 IS NULL AND sncr_tipo IS NULL
            AND type IN ('prescription', 'medical_certificate')))
    `)
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION documents_papel_trava() RETURNS trigger AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          IF OLD.status = 'papel' THEN
            RAISE EXCEPTION 'documents: documento em papel não sai (%).', OLD.id USING ERRCODE = 'P0001';
          END IF;
          RETURN OLD;
        END IF;
        IF OLD.status = 'papel' AND (
             NEW.status IS DISTINCT FROM OLD.status
          OR NEW.type IS DISTINCT FROM OLD.type
          OR NEW.payload::text IS DISTINCT FROM OLD.payload::text
          OR NEW.pdf_unsigned_base64 IS DISTINCT FROM OLD.pdf_unsigned_base64
          OR NEW.pdf_unsigned_sha256 IS DISTINCT FROM OLD.pdf_unsigned_sha256
          OR NEW.pdf_signed_base64 IS DISTINCT FROM OLD.pdf_signed_base64
          OR NEW.patient_id IS DISTINCT FROM OLD.patient_id
          OR NEW.doctor_id IS DISTINCT FROM OLD.doctor_id
          OR NEW.appointment_id IS DISTINCT FROM OLD.appointment_id
          OR NEW.impresso_no_aparelho_em IS DISTINCT FROM OLD.impresso_no_aparelho_em
          OR NEW.contingencia_operacao_id IS DISTINCT FROM OLD.contingencia_operacao_id
        ) THEN
          RAISE EXCEPTION 'documents: documento em papel não muda (%).', OLD.id USING ERRCODE = 'P0001';
        END IF;
        IF TG_OP = 'UPDATE' AND NEW.status = 'papel' AND OLD.status IS DISTINCT FROM 'papel' THEN
          RAISE EXCEPTION 'documents: só nasce em papel, não vira papel (%).', OLD.id USING ERRCODE = 'P0001';
        END IF;
        RETURN NEW;
      END
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER documents_papel_trava
        BEFORE UPDATE OR DELETE ON documents
        FOR EACH ROW EXECUTE FUNCTION documents_papel_trava()
    `)

    // Escuta aberta tarde (gravada sem conexão): o prazo conta de quando chegou.
    this.schema.alterTable('ia_escutas', (table) => {
      table.uuid('contingencia_operacao_id').nullable()
      table.timestamp('aberta_no_servidor_em', { useTz: true }).nullable()
    })
    this.schema.raw(`
      ALTER TABLE ia_escutas
        ADD CONSTRAINT ia_escutas_contingencia_operacao_fk FOREIGN KEY (contingencia_operacao_id)
          REFERENCES contingencia_operacoes (id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
        ADD CONSTRAINT ia_escutas_contingencia_chk CHECK (
          (contingencia_operacao_id IS NULL) = (aberta_no_servidor_em IS NULL))
    `)
    this.schema.raw(`
      CREATE UNIQUE INDEX ia_escutas_contingencia_uniq ON ia_escutas (contingencia_operacao_id)
        WHERE contingencia_operacao_id IS NOT NULL
    `)
  }

  async down() {
    this.schema.raw(`DROP INDEX IF EXISTS ia_escutas_contingencia_uniq`)
    this.schema.raw(`ALTER TABLE ia_escutas DROP CONSTRAINT IF EXISTS ia_escutas_contingencia_chk`)
    this.schema.raw(`ALTER TABLE ia_escutas DROP CONSTRAINT IF EXISTS ia_escutas_contingencia_operacao_fk`)
    this.schema.alterTable('ia_escutas', (table) => {
      table.dropColumn('contingencia_operacao_id')
      table.dropColumn('aberta_no_servidor_em')
    })

    this.schema.raw(`DROP TRIGGER IF EXISTS documents_papel_trava ON documents`)
    this.schema.raw(`DROP FUNCTION IF EXISTS documents_papel_trava()`)
    // Documento em papel não pode sumir em silêncio: o down para se houver algum.
    this.schema.raw(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM documents WHERE status = 'papel') THEN
          RAISE EXCEPTION 'há documento em papel; o down da 0057 não apaga';
        END IF;
      END $$
    `)
    this.schema.raw(`ALTER TABLE documents DROP CONSTRAINT IF EXISTS documents_papel_chk`)
    this.schema.raw(`ALTER TABLE documents DROP CONSTRAINT IF EXISTS documents_contingencia_operacao_fk`)
    this.schema.alterTable('documents', (table) => {
      table.dropColumn('contingencia_operacao_id')
      table.dropColumn('impresso_no_aparelho_em')
    })
    this.schema.raw(`ALTER TABLE documents DROP CONSTRAINT IF EXISTS documents_status_check`)
    this.schema.raw(`
      ALTER TABLE documents ADD CONSTRAINT documents_status_check
        CHECK (status IN ('draft', 'awaiting_signature', 'signed', 'delivered', 'cancelled'))
    `)

    this.schema.raw(`ALTER TABLE patients DROP CONSTRAINT IF EXISTS patients_contingencia_operacao_fk`)
    this.schema.alterTable('patients', (table) => {
      table.dropColumn('contingencia_operacao_id')
    })
    this.schema.raw(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM appointments WHERE origin = 'contingencia') THEN
          RAISE EXCEPTION 'há consulta de contingência; o down da 0057 não apaga';
        END IF;
      END $$
    `)
    this.schema.raw(`ALTER TABLE appointments DROP CONSTRAINT IF EXISTS appointments_contingencia_origem_chk`)
    this.schema.raw(`ALTER TABLE appointments DROP CONSTRAINT IF EXISTS appointments_contingencia_operacao_fk`)
    this.schema.alterTable('appointments', (table) => {
      table.dropColumn('contingencia_operacao_id')
    })
    this.schema.raw(`DROP INDEX IF EXISTS appointments_slot_unico`)
    this.schema.raw(`
      CREATE UNIQUE INDEX appointments_slot_unico
      ON appointments (doctor_id, scheduled_at)
      WHERE status NOT IN ('cancelled', 'expired', 'no_show')
    `)
    this.schema.raw(`ALTER TABLE appointments DROP CONSTRAINT IF EXISTS appointments_origin_check`)
    this.schema.raw(`
      ALTER TABLE appointments ADD CONSTRAINT appointments_origin_check
        CHECK (origin IN ('consultorio', 'bula', 'outro'))
    `)

    this.schema.raw(`DROP TABLE IF EXISTS prontuario_versoes_contingencia`)
    this.schema.raw(`DROP TABLE IF EXISTS contingencia_pendencias`)
    this.schema.raw(`DROP FUNCTION IF EXISTS contingencia_pendencias_trava()`)
    this.schema.raw(`DROP TABLE IF EXISTS contingencia_operacoes`)
    this.schema.raw(`DROP FUNCTION IF EXISTS contingencia_imutavel()`)
    this.schema.raw(`DROP TABLE IF EXISTS contingencia_aparelhos`)
    this.schema.raw(`DROP FUNCTION IF EXISTS contingencia_aparelhos_trava()`)
  }
}
