import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Consulta avulsa, etapa 2 (19/12/2026): entrada do médico na rede.
 *
 * 1. tele_chave_validacoes: o Pix de R$ 0,01 que prova que a chave do médico
 *    está no CPF dele. Mesmas regras do envio do cashback no bula
 *    (Services/Saques/EnvioPix):
 *     - a linha é gravada ANTES de chamar a Efí ('enviando');
 *     - 2xx = 'em_processamento' (ainda não vale nada);
 *     - 4xx (menos 409/429) = 'recusado' (não saiu);
 *     - 409, 429, 5xx, rede = 'incerto' (só a consulta decide);
 *     - só a CONSULTA com REALIZADO valida a chave;
 *     - consulta 404 depois de 2 min = 'nao_encontrado' (não saiu).
 *    Uma validação em andamento por chave; até 3 tentativas por chave. A
 *    validação 'realizado' não muda mais, e a chave só é validada com o e2e
 *    de uma validação realizada (gatilho).
 *
 * 2. tele_medicos.pausa_origem / pausa_motivo: quem pausou. Pausa do médico
 *    ele mesmo desfaz; pausa do admin só o admin; pausa do sistema (CRM que
 *    mudou, usuário desativado) volta pela análise do admin.
 *
 * 3. Passagens de estado do médico na rede (gatilho):
 *      convidado → cadastro → em_analise → ativo ⇄ pausado
 *                     ↑           │
 *                     └───────────┘ (devolvido com motivo)
 *    qualquer um → removido; removido → em_analise.
 *    em_analise exige termos, modalidade e chave Pix vigente; ativo já exigia
 *    aprovação, CRM verificado e chave (0040).
 *
 * 4. tele_medico_eventos: trilha de cada mudança de estado do médico, com
 *    quem fez e o motivo (variáveis tele.ator_tipo / tele.ator_id /
 *    tele.motivo, as mesmas do pedido). Só recebe linha nova.
 *
 * 5. Pausa automática (users_pausa_tele_medico, da 0040) sempre como
 *    "sistema" e com a causa escrita; passa a pausar também quando o CPF muda.
 */
export default class extends BaseSchema {
  async up() {
    // --------------------------------------------------------------------- 1
    this.schema.createTable('tele_chave_validacoes', (table) => {
      table.increments('id').notNullable()
      table.integer('chave_id').unsigned().notNullable().references('id').inTable('tele_medico_chaves').onDelete('RESTRICT')
      table.integer('medico_id').unsigned().notNullable().references('id').inTable('tele_medicos').onDelete('RESTRICT')
      /** [a-zA-Z0-9]{1,35}, único para sempre na conta Efí. */
      table.string('id_envio', 35).notNullable()
      table.integer('valor_centavos').notNullable().defaultTo(1)
      /** De onde o dinheiro saiu (para conferência no extrato). */
      table.string('chave_pagadora', 140).nullable()
      table.string('status', 16).notNullable().defaultTo('enviando')
      table.string('e2e', 40).nullable()
      table.string('erro', 1000).nullable()
      table.jsonb('resposta').nullable()
      table.string('recebedor_nome', 200).nullable()
      /** Como a Efí devolve: ***.123.456-** */
      table.string('recebedor_doc_mascarado', 30).nullable()
      table.boolean('nome_confere').nullable()
      table.smallint('tentativas').notNullable().defaultTo(1)
      table.timestamp('enviado_em', { useTz: true }).notNullable().defaultTo(this.now())
      table.timestamp('ultima_consulta_em', { useTz: true }).nullable()
      table.timestamp('concluido_em', { useTz: true }).nullable()
      table.timestamp('criado_em', { useTz: true }).notNullable().defaultTo(this.now())
      table.timestamp('atualizado_em', { useTz: true }).nullable()
      table.unique(['id_envio'], { indexName: 'tele_chave_validacoes_id_envio_unq' })
      table.unique(['e2e'], { indexName: 'tele_chave_validacoes_e2e_unq' })
      table.index(['chave_id'], 'tele_chave_validacoes_chave_idx')
      table.index(['medico_id', 'criado_em'], 'tele_chave_validacoes_medico_idx')
      table.index(['status', 'enviado_em'], 'tele_chave_validacoes_status_idx')
    })
    this.schema.raw(`
      ALTER TABLE tele_chave_validacoes
        ADD CONSTRAINT tele_chave_validacoes_status_chk CHECK (status IN (
          'enviando', 'em_processamento', 'incerto', 'recusado', 'nao_encontrado', 'nao_realizado', 'realizado')),
        ADD CONSTRAINT tele_chave_validacoes_id_envio_chk CHECK (id_envio ~ '^[a-zA-Z0-9]{1,35}$'),
        ADD CONSTRAINT tele_chave_validacoes_valor_chk CHECK (valor_centavos BETWEEN 1 AND 100),
        ADD CONSTRAINT tele_chave_validacoes_realizado_chk
          CHECK (status <> 'realizado' OR (e2e IS NOT NULL AND concluido_em IS NOT NULL)),
        ADD CONSTRAINT tele_chave_validacoes_tentativas_chk CHECK (tentativas BETWEEN 1 AND 10)
    `)
    // Uma validação em andamento por chave: enviar de novo agora poderia pagar duas vezes.
    this.schema.raw(`
      CREATE UNIQUE INDEX tele_chave_validacoes_uma_pendente
        ON tele_chave_validacoes (chave_id)
        WHERE status IN ('enviando', 'em_processamento', 'incerto')
    `)
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION tele_chave_validacoes_guarda() RETURNS trigger AS $$
      DECLARE
        ch record;
      BEGIN
        IF TG_OP = 'INSERT' THEN
          IF NEW.status <> 'enviando' THEN
            RAISE EXCEPTION 'tele_chave_validacoes: a validação nasce enviando';
          END IF;
          SELECT * INTO ch FROM tele_medico_chaves WHERE id = NEW.chave_id;
          IF ch.medico_id IS DISTINCT FROM NEW.medico_id THEN
            RAISE EXCEPTION 'tele_chave_validacoes: a chave não é deste médico';
          END IF;
          IF ch.validada_em IS NOT NULL OR ch.substituida_em IS NOT NULL THEN
            RAISE EXCEPTION 'tele_chave_validacoes: a chave já foi validada ou descartada';
          END IF;
          IF (SELECT count(*) FROM tele_chave_validacoes WHERE chave_id = NEW.chave_id) >= 3 THEN
            RAISE EXCEPTION 'tele_chave_validacoes: limite de 3 validações por chave (cadastre a chave de novo)';
          END IF;
          NEW.enviado_em := now();
          NEW.criado_em := now();
          RETURN NEW;
        END IF;

        IF NEW.chave_id IS DISTINCT FROM OLD.chave_id
           OR NEW.medico_id IS DISTINCT FROM OLD.medico_id
           OR NEW.id_envio IS DISTINCT FROM OLD.id_envio
           OR NEW.valor_centavos IS DISTINCT FROM OLD.valor_centavos
           OR NEW.criado_em IS DISTINCT FROM OLD.criado_em THEN
          RAISE EXCEPTION 'tele_chave_validacoes: chave, médico, id do envio e valor não mudam';
        END IF;
        IF OLD.status = 'realizado' AND NEW.status <> 'realizado' THEN
          RAISE EXCEPTION 'tele_chave_validacoes: validação realizada não muda';
        END IF;
        IF OLD.e2e IS NOT NULL AND NEW.e2e IS DISTINCT FROM OLD.e2e THEN
          RAISE EXCEPTION 'tele_chave_validacoes: e2e não troca';
        END IF;
        -- Repetir o mesmo idEnvio só a partir de nao_encontrado (regra da Efí).
        IF NEW.status = 'enviando' AND OLD.status <> 'enviando' AND OLD.status <> 'nao_encontrado' THEN
          RAISE EXCEPTION 'tele_chave_validacoes: só repete o envio quando a Efí não o encontrou';
        END IF;
        NEW.atualizado_em := now();
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_chave_validacoes_guarda BEFORE INSERT OR UPDATE ON tele_chave_validacoes
        FOR EACH ROW EXECUTE FUNCTION tele_chave_validacoes_guarda()
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_chave_validacoes_nao_apaga BEFORE DELETE ON tele_chave_validacoes
        FOR EACH ROW EXECUTE FUNCTION plat_nao_apaga()
    `)

    // A chave só é validada com o e2e de uma validação realizada dela mesma.
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION tele_medico_chaves_exige_validacao() RETURNS trigger AS $$
      BEGIN
        IF OLD.validada_em IS NULL AND NEW.validada_em IS NOT NULL THEN
          IF NOT EXISTS (SELECT 1 FROM tele_chave_validacoes
                          WHERE chave_id = NEW.id AND status = 'realizado' AND e2e = NEW.validacao_e2e) THEN
            RAISE EXCEPTION 'tele_medico_chaves: a chave só é validada por um Pix de teste realizado';
          END IF;
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_medico_chaves_exige_validacao BEFORE UPDATE ON tele_medico_chaves
        FOR EACH ROW EXECUTE FUNCTION tele_medico_chaves_exige_validacao()
    `)

    // ------------------------------------------------------------------ 2, 3
    this.schema.alterTable('tele_medicos', (table) => {
      table.string('pausa_origem', 8).nullable()
      table.string('pausa_motivo', 300).nullable()
    })
    // Quem já estava pausado antes desta migration fica como pausa do sistema
    // (volta pelo admin), para a regra abaixo valer desde a primeira linha.
    this.schema.raw(`
      UPDATE tele_medicos
         SET pausa_origem = 'sistema', pausa_motivo = 'Pausa anterior ao controle de origem'
       WHERE status = 'pausado' AND pausa_origem IS NULL
    `)
    this.schema.raw(`
      ALTER TABLE tele_medicos
        ADD CONSTRAINT tele_medicos_pausa_origem_chk
          CHECK (pausa_origem IS NULL OR pausa_origem IN ('medico', 'admin', 'sistema')),
        ADD CONSTRAINT tele_medicos_pausa_chk
          CHECK ((status = 'pausado') = (pausa_origem IS NOT NULL))
    `)
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION tele_medicos_passagem() RETURNS trigger AS $$
      DECLARE
        ator text := nullif(current_setting('tele.ator_tipo', true), '');
        motivo text := nullif(btrim(coalesce(current_setting('tele.motivo', true), '')), '');
        permitido boolean;
      BEGIN
        IF TG_OP = 'INSERT' THEN
          IF NEW.status NOT IN ('convidado', 'cadastro') THEN
            RAISE EXCEPTION 'tele_medicos: o médico entra na rede em cadastro';
          END IF;
          NEW.pausa_origem := NULL;
          NEW.pausa_motivo := NULL;
          RETURN NEW;
        END IF;

        IF NEW.status IS DISTINCT FROM OLD.status THEN
          permitido := CASE OLD.status
            WHEN 'convidado' THEN NEW.status IN ('cadastro', 'removido')
            WHEN 'cadastro' THEN NEW.status IN ('em_analise', 'removido')
            WHEN 'em_analise' THEN NEW.status IN ('cadastro', 'ativo', 'removido')
            WHEN 'ativo' THEN NEW.status IN ('pausado', 'removido')
            WHEN 'pausado' THEN NEW.status IN ('ativo', 'removido')
            WHEN 'removido' THEN NEW.status IN ('em_analise')
            ELSE false
          END;
          IF NOT permitido THEN
            RAISE EXCEPTION 'tele_medicos: passagem proibida (% -> %)', OLD.status, NEW.status;
          END IF;

          IF NEW.status = 'em_analise' THEN
            IF NEW.termos_aceitos_em IS NULL THEN
              RAISE EXCEPTION 'tele_medicos: enviar para análise exige os termos aceitos';
            END IF;
            IF NOT (NEW.aceita_video OR NEW.aceita_escrita) THEN
              RAISE EXCEPTION 'tele_medicos: enviar para análise exige ao menos uma modalidade';
            END IF;
            IF tele_chave_vigente(NEW.id) IS NULL THEN
              RAISE EXCEPTION 'tele_medicos: enviar para análise exige a chave Pix validada';
            END IF;
          END IF;

          -- Aprovar, devolver e remover são do admin; sair de pausa do admin
          -- ou do sistema também.
          IF (NEW.status = 'ativo' AND OLD.status = 'em_analise')
             OR (OLD.status = 'em_analise' AND NEW.status = 'cadastro')
             OR (NEW.status = 'removido')
             OR (OLD.status = 'pausado' AND OLD.pausa_origem IN ('admin', 'sistema')) THEN
            IF ator IS DISTINCT FROM 'admin' THEN
              RAISE EXCEPTION 'tele_medicos: esta decisão é só de admin';
            END IF;
          END IF;
          IF ator = 'admin' AND NEW.status IN ('cadastro', 'pausado', 'removido') AND OLD.status <> 'convidado'
             AND (motivo IS NULL OR length(motivo) < 5) THEN
            RAISE EXCEPTION 'tele_medicos: decisão de admin exige motivo';
          END IF;

          IF NEW.status = 'pausado' THEN
            NEW.pausa_origem := CASE WHEN ator IN ('medico', 'admin') THEN ator ELSE 'sistema' END;
            NEW.pausa_motivo := left(coalesce(motivo, CASE WHEN NEW.pausa_origem = 'sistema'
                                                         THEN 'CRM sem verificação ou usuário desativado' END), 300);
          ELSE
            NEW.pausa_origem := NULL;
            NEW.pausa_motivo := NULL;
          END IF;
          IF NEW.status = 'removido' THEN
            NEW.removido_motivo := left(motivo, 300);
          END IF;
          IF NEW.status = 'cadastro' AND OLD.status = 'em_analise' THEN
            NEW.aprovado_em := NULL;
            NEW.aprovado_por := NULL;
          END IF;
        ELSIF NEW.pausa_origem IS DISTINCT FROM OLD.pausa_origem
              OR NEW.pausa_motivo IS DISTINCT FROM OLD.pausa_motivo THEN
          RAISE EXCEPTION 'tele_medicos: a origem da pausa só muda com a passagem de estado';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `)
    // Roda antes da guarda da 0040 (ordem alfabética: a_passagem < guarda).
    this.schema.raw(`
      CREATE TRIGGER tele_medicos_a_passagem BEFORE INSERT OR UPDATE ON tele_medicos
        FOR EACH ROW EXECUTE FUNCTION tele_medicos_passagem()
    `)

    // --------------------------------------------------------------------- 4
    this.schema.createTable('tele_medico_eventos', (table) => {
      table.bigIncrements('id')
      table.integer('medico_id').unsigned().notNullable().references('id').inTable('tele_medicos').onDelete('RESTRICT')
      table.string('de', 12).nullable()
      table.string('para', 12).notNullable()
      table.string('ator_tipo', 8).notNullable()
      table.integer('ator_id').nullable()
      table.string('motivo', 300).nullable()
      table.timestamp('em', { useTz: true }).notNullable().defaultTo(this.now())
      table.index(['medico_id', 'em'], 'tele_medico_eventos_medico_idx')
    })
    this.schema.raw(`
      ALTER TABLE tele_medico_eventos
        ADD CONSTRAINT tele_medico_eventos_ator_chk
          CHECK (ator_tipo IN ('medico', 'sistema', 'admin'))
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_medico_eventos_so_insere BEFORE UPDATE OR DELETE ON tele_medico_eventos
        FOR EACH ROW EXECUTE FUNCTION plat_so_insere()
    `)
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION tele_medicos_trilha() RETURNS trigger AS $$
      DECLARE
        ator text := nullif(current_setting('tele.ator_tipo', true), '');
        ator_num text := nullif(current_setting('tele.ator_id', true), '');
        motivo text := nullif(btrim(coalesce(current_setting('tele.motivo', true), '')), '');
      BEGIN
        IF TG_OP = 'UPDATE' AND NEW.status = OLD.status THEN
          RETURN NULL;
        END IF;
        IF ator IS NULL OR ator NOT IN ('medico', 'sistema', 'admin') THEN
          ator := 'sistema';
        END IF;
        INSERT INTO tele_medico_eventos (medico_id, de, para, ator_tipo, ator_id, motivo)
        VALUES (NEW.id,
                CASE WHEN TG_OP = 'UPDATE' THEN OLD.status END,
                NEW.status,
                ator,
                CASE WHEN ator_num ~ '^[0-9]{1,9}$' THEN ator_num::integer END,
                left(coalesce(motivo, CASE WHEN NEW.status = 'pausado' THEN NEW.pausa_motivo END), 300));
        RETURN NULL;
      END;
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_medicos_trilha AFTER INSERT OR UPDATE ON tele_medicos
        FOR EACH ROW EXECUTE FUNCTION tele_medicos_trilha()
    `)

    // ----------------------------------------------------------------- 5
    // Pausa automática com a causa escrita e sempre como "sistema": quem
    // pausou não foi o médico, então ele não sai da pausa sozinho. Passa a
    // pausar também quando o CPF muda (a chave Pix foi conferida no CPF antigo).
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION users_pausa_tele_medico() RETURNS trigger AS $$
      DECLARE
        causa text;
        ator_antes text := coalesce(current_setting('tele.ator_tipo', true), '');
        motivo_antes text := coalesce(current_setting('tele.motivo', true), '');
      BEGIN
        IF OLD.crm_verificado_em IS NOT NULL AND NEW.crm_verificado_em IS NULL THEN
          causa := 'CRM alterado ou sem verificação';
        ELSIF OLD.is_active AND NOT NEW.is_active THEN
          causa := 'Usuário desativado';
        ELSIF OLD.cpf IS DISTINCT FROM NEW.cpf THEN
          causa := 'CPF alterado: a chave Pix precisa ser conferida de novo';
        END IF;
        IF causa IS NOT NULL AND EXISTS (SELECT 1 FROM tele_medicos WHERE user_id = NEW.id AND status = 'ativo') THEN
          PERFORM set_config('tele.ator_tipo', 'sistema', true);
          PERFORM set_config('tele.motivo', causa, true);
          UPDATE tele_medicos SET status = 'pausado' WHERE user_id = NEW.id AND status = 'ativo';
          PERFORM set_config('tele.ator_tipo', ator_antes, true);
          PERFORM set_config('tele.motivo', motivo_antes, true);
        END IF;
        RETURN NULL;
      END;
      $$ LANGUAGE plpgsql
    `)
  }

  async down() {
    // Volta a pausa automática da 0040.
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION users_pausa_tele_medico() RETURNS trigger AS $$
      BEGIN
        IF (OLD.crm_verificado_em IS NOT NULL AND NEW.crm_verificado_em IS NULL)
           OR (OLD.is_active AND NOT NEW.is_active) THEN
          UPDATE tele_medicos SET status = 'pausado'
           WHERE user_id = NEW.id AND status = 'ativo';
        END IF;
        RETURN NULL;
      END;
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw('DROP TRIGGER IF EXISTS tele_medicos_trilha ON tele_medicos')
    this.schema.raw('DROP FUNCTION IF EXISTS tele_medicos_trilha()')
    this.schema.dropTableIfExists('tele_medico_eventos')
    this.schema.raw('DROP TRIGGER IF EXISTS tele_medicos_a_passagem ON tele_medicos')
    this.schema.raw('DROP FUNCTION IF EXISTS tele_medicos_passagem()')
    this.schema.raw(`
      ALTER TABLE tele_medicos
        DROP CONSTRAINT IF EXISTS tele_medicos_pausa_chk,
        DROP CONSTRAINT IF EXISTS tele_medicos_pausa_origem_chk
    `)
    this.schema.alterTable('tele_medicos', (table) => {
      table.dropColumn('pausa_motivo')
      table.dropColumn('pausa_origem')
    })
    this.schema.raw('DROP TRIGGER IF EXISTS tele_medico_chaves_exige_validacao ON tele_medico_chaves')
    this.schema.raw('DROP FUNCTION IF EXISTS tele_medico_chaves_exige_validacao()')
    this.schema.dropTableIfExists('tele_chave_validacoes')
    this.schema.raw('DROP FUNCTION IF EXISTS tele_chave_validacoes_guarda()')
  }
}
