import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Consulta avulsa, etapa 3 (19/12/2026): o dinheiro.
 *
 *   paciente ──Pix──► tele_cobrancas ──► pedido pago ──► tele_repasses (previsto)
 *                          │                                   │ pedido concluído
 *                          │ pedido não atendido / pagou       ▼
 *                          │ fora do prazo                  liberado ──► tele_pagamentos ──► Pix ao médico
 *                          ▼                                                 ▲
 *                    tele_devolucoes ──► Pix de volta              tele_ajustes (admin)
 *
 * Regras que ficam no banco (a aplicação não consegue furar):
 *  1. Pedido só vira 'pago' com cobrança 'paga' dele, no valor do total congelado.
 *     'sem_pagamento' e 'cancelado' são recusados se o paciente já pagou.
 *  2. O repasse segue o pedido: pago cria o crédito 'previsto' (honorário
 *     congelado); concluído libera; não atendido cancela e enfileira a devolução.
 *  3. Cobrança que fica paga com o pedido já encerrado (pagou depois do prazo
 *     ou depois de cancelar) enfileira a devolução sozinha.
 *  4. Um envio vivo por médico; soma dos créditos do envio = valor do envio
 *     (conferida no fim da transação); envio só para a chave vigente; crédito
 *     só sai de um envio que falhou de vez.
 *  5. txid, id_devolucao, id_envio, e2e e rtr_id únicos e imutáveis; valores
 *     imutáveis; nada se apaga; efi_eventos e tele_conciliacoes só crescem.
 *
 * "Pago" é sempre o que a CONSULTA à Efí devolveu (cob CONCLUIDA, envio
 * REALIZADO, devolução DEVOLVIDO). O webhook só grava o evento e dispara a
 * consulta (mesma regra do envio do cashback no bula).
 */
export default class extends BaseSchema {
  async up() {
    // -------------------------------------------------------- tele_cobrancas
    this.schema.createTable('tele_cobrancas', (table) => {
      table.increments('id').notNullable()
      /** Nulo só na cobrança de teste do admin (centavos, sem pedido). */
      table.integer('pedido_id').unsigned().nullable().references('id').inTable('tele_pedidos').onDelete('RESTRICT')
      table.boolean('teste').notNullable().defaultTo(false)
      /** Nosso, [a-zA-Z0-9]{26,35}. */
      table.string('txid', 35).notNullable()
      table.integer('valor_centavos').notNullable()
      /** As duas linhas do recibo, congeladas do pedido. */
      table.integer('honorario_centavos').notNullable()
      table.integer('taxa_centavos').notNullable()
      table.string('status', 10).notNullable().defaultTo('criando')
      table.timestamp('expira_em', { useTz: true }).notNullable()
      table.integer('loc_id').nullable()
      table.text('copia_cola').nullable()
      table.string('devedor_doc_mascarado', 20).nullable()
      table.string('e2e', 40).nullable()
      table.integer('pago_valor_centavos').nullable()
      /** Horário do Pix na Efí. */
      table.timestamp('paga_em', { useTz: true }).nullable()
      table.string('pagador_nome', 200).nullable()
      table.string('pagador_doc_mascarado', 30).nullable()
      table.string('erro', 500).nullable()
      table.timestamp('ultima_consulta_em', { useTz: true }).nullable()
      table.timestamp('removida_em', { useTz: true }).nullable()
      table.integer('criado_por').unsigned().nullable().references('id').inTable('users').onDelete('RESTRICT')
      table.timestamp('criada_em', { useTz: true }).notNullable().defaultTo(this.now())
      table.timestamp('atualizada_em', { useTz: true }).nullable()
      table.unique(['txid'], { indexName: 'tele_cobrancas_txid_unq' })
      table.unique(['e2e'], { indexName: 'tele_cobrancas_e2e_unq' })
      table.index(['status', 'expira_em'], 'tele_cobrancas_status_idx')
      table.index(['pedido_id'], 'tele_cobrancas_pedido_idx')
    })
    this.schema.raw(`
      ALTER TABLE tele_cobrancas
        ADD CONSTRAINT tele_cobrancas_status_chk CHECK (status IN ('criando', 'ativa', 'paga', 'removida', 'falhou')),
        ADD CONSTRAINT tele_cobrancas_txid_chk CHECK (txid ~ '^[a-zA-Z0-9]{26,35}$'),
        ADD CONSTRAINT tele_cobrancas_valor_chk
          CHECK (valor_centavos > 0 AND honorario_centavos >= 0 AND taxa_centavos >= 0
                 AND valor_centavos = honorario_centavos + taxa_centavos),
        ADD CONSTRAINT tele_cobrancas_teste_chk CHECK (teste = (pedido_id IS NULL)),
        ADD CONSTRAINT tele_cobrancas_paga_chk
          CHECK (status <> 'paga' OR (e2e IS NOT NULL AND pago_valor_centavos IS NOT NULL AND paga_em IS NOT NULL)),
        ADD CONSTRAINT tele_cobrancas_pago_valor_chk CHECK (pago_valor_centavos IS NULL OR pago_valor_centavos > 0)
    `)
    // Uma cobrança viva (ou paga) por pedido. Falhou/removida não contam.
    this.schema.raw(`
      CREATE UNIQUE INDEX tele_cobrancas_uma_por_pedido ON tele_cobrancas (pedido_id)
        WHERE status IN ('criando', 'ativa', 'paga')
    `)
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION tele_cobrancas_guarda() RETURNS trigger AS $$
      DECLARE
        p record;
        permitido boolean;
      BEGIN
        IF TG_OP = 'INSERT' THEN
          IF NEW.status <> 'criando' THEN
            RAISE EXCEPTION 'tele_cobrancas: a cobrança nasce em criando';
          END IF;
          IF NEW.pedido_id IS NOT NULL THEN
            SELECT * INTO p FROM tele_pedidos WHERE id = NEW.pedido_id;
            IF p.status IS DISTINCT FROM 'aceito' THEN
              RAISE EXCEPTION 'tele_cobrancas: só se cobra pedido aceito';
            END IF;
            IF NEW.valor_centavos <> p.total_centavos
               OR NEW.honorario_centavos <> p.honorario_centavos
               OR NEW.taxa_centavos <> p.taxa_centavos THEN
              RAISE EXCEPTION 'tele_cobrancas: o valor tem de ser o congelado no pedido';
            END IF;
          ELSIF NEW.valor_centavos > 100 THEN
            RAISE EXCEPTION 'tele_cobrancas: cobrança de teste é de no máximo R$ 1,00';
          END IF;
          NEW.criada_em := now();
          RETURN NEW;
        END IF;

        IF NEW.pedido_id IS DISTINCT FROM OLD.pedido_id OR NEW.teste IS DISTINCT FROM OLD.teste
           OR NEW.txid IS DISTINCT FROM OLD.txid OR NEW.valor_centavos IS DISTINCT FROM OLD.valor_centavos
           OR NEW.honorario_centavos IS DISTINCT FROM OLD.honorario_centavos
           OR NEW.taxa_centavos IS DISTINCT FROM OLD.taxa_centavos
           OR NEW.expira_em IS DISTINCT FROM OLD.expira_em
           OR NEW.criada_em IS DISTINCT FROM OLD.criada_em
           OR NEW.criado_por IS DISTINCT FROM OLD.criado_por THEN
          RAISE EXCEPTION 'tele_cobrancas: pedido, txid, valores e prazo não mudam';
        END IF;
        IF (OLD.e2e IS NOT NULL AND NEW.e2e IS DISTINCT FROM OLD.e2e)
           OR (OLD.pago_valor_centavos IS NOT NULL AND NEW.pago_valor_centavos IS DISTINCT FROM OLD.pago_valor_centavos)
           OR (OLD.paga_em IS NOT NULL AND NEW.paga_em IS DISTINCT FROM OLD.paga_em) THEN
          RAISE EXCEPTION 'tele_cobrancas: o pagamento registrado não muda';
        END IF;
        IF OLD.copia_cola IS NOT NULL AND NEW.copia_cola IS DISTINCT FROM OLD.copia_cola THEN
          RAISE EXCEPTION 'tele_cobrancas: o copia-e-cola não muda';
        END IF;

        IF NEW.status IS DISTINCT FROM OLD.status THEN
          -- removida -> paga: o Pix chegou no último segundo. O dinheiro existe;
          -- com o pedido encerrado, a devolução sai sozinha.
          permitido := CASE OLD.status
            WHEN 'criando' THEN NEW.status IN ('ativa', 'falhou')
            WHEN 'ativa' THEN NEW.status IN ('paga', 'removida')
            WHEN 'removida' THEN NEW.status = 'paga'
            ELSE false
          END;
          IF NOT permitido THEN
            RAISE EXCEPTION 'tele_cobrancas: passagem proibida (% -> %)', OLD.status, NEW.status;
          END IF;
          IF NEW.status = 'ativa' AND NEW.copia_cola IS NULL THEN
            RAISE EXCEPTION 'tele_cobrancas: cobrança ativa exige o copia-e-cola';
          END IF;
          IF NEW.status = 'removida' THEN
            NEW.removida_em := now();
          END IF;
        END IF;
        NEW.atualizada_em := now();
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_cobrancas_guarda BEFORE INSERT OR UPDATE ON tele_cobrancas
        FOR EACH ROW EXECUTE FUNCTION tele_cobrancas_guarda()
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_cobrancas_nao_apaga BEFORE DELETE ON tele_cobrancas
        FOR EACH ROW EXECUTE FUNCTION plat_nao_apaga()
    `)

    // ------------------------------------------------------- tele_devolucoes
    this.schema.createTable('tele_devolucoes', (table) => {
      table.increments('id').notNullable()
      table.integer('cobranca_id').unsigned().notNullable().references('id').inTable('tele_cobrancas').onDelete('RESTRICT')
      table.integer('pedido_id').unsigned().nullable().references('id').inTable('tele_pedidos').onDelete('RESTRICT')
      /** Nosso, [a-zA-Z0-9]{1,35}. Repetir o mesmo id não devolve duas vezes. */
      table.string('id_devolucao', 35).notNullable()
      table.integer('valor_centavos').notNullable()
      table.string('motivo', 16).notNullable()
      table.string('detalhe', 300).nullable()
      table.string('status', 16).notNullable().defaultTo('pendente')
      table.string('rtr_id', 40).nullable()
      table.string('erro', 500).nullable()
      table.smallint('tentativas').notNullable().defaultTo(0)
      table.integer('criada_por').unsigned().nullable().references('id').inTable('users').onDelete('RESTRICT')
      table.timestamp('criada_em', { useTz: true }).notNullable().defaultTo(this.now())
      table.timestamp('enviada_em', { useTz: true }).nullable()
      table.timestamp('ultima_consulta_em', { useTz: true }).nullable()
      table.timestamp('concluida_em', { useTz: true }).nullable()
      table.timestamp('atualizada_em', { useTz: true }).nullable()
      table.unique(['id_devolucao'], { indexName: 'tele_devolucoes_id_unq' })
      table.unique(['rtr_id'], { indexName: 'tele_devolucoes_rtr_unq' })
      table.index(['status', 'criada_em'], 'tele_devolucoes_status_idx')
      table.index(['cobranca_id'], 'tele_devolucoes_cobranca_idx')
    })
    this.schema.raw(`
      ALTER TABLE tele_devolucoes
        ADD CONSTRAINT tele_devolucoes_status_chk CHECK (status IN (
          'pendente', 'enviando', 'em_processamento', 'incerto', 'recusado', 'nao_realizado', 'devolvido')),
        ADD CONSTRAINT tele_devolucoes_motivo_chk CHECK (motivo IN ('nao_atendido', 'fora_do_prazo', 'admin', 'teste')),
        ADD CONSTRAINT tele_devolucoes_id_chk CHECK (id_devolucao ~ '^[a-zA-Z0-9]{1,35}$'),
        ADD CONSTRAINT tele_devolucoes_valor_chk CHECK (valor_centavos > 0),
        ADD CONSTRAINT tele_devolucoes_devolvido_chk
          CHECK (status <> 'devolvido' OR (rtr_id IS NOT NULL AND concluida_em IS NOT NULL)),
        ADD CONSTRAINT tele_devolucoes_admin_chk
          CHECK (motivo NOT IN ('admin', 'teste') OR (criada_por IS NOT NULL AND length(btrim(coalesce(detalhe, ''))) >= 5)),
        ADD CONSTRAINT tele_devolucoes_tentativas_chk CHECK (tentativas BETWEEN 0 AND 10)
    `)
    // Uma devolução viva (ou feita) por cobrança.
    this.schema.raw(`
      CREATE UNIQUE INDEX tele_devolucoes_uma_por_cobranca ON tele_devolucoes (cobranca_id)
        WHERE status NOT IN ('recusado', 'nao_realizado')
    `)
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION tele_devolucoes_guarda() RETURNS trigger AS $$
      DECLARE
        c record;
        pst text;
        permitido boolean;
      BEGIN
        IF TG_OP = 'INSERT' THEN
          IF NEW.status <> 'pendente' THEN
            RAISE EXCEPTION 'tele_devolucoes: a devolução nasce pendente';
          END IF;
          SELECT * INTO c FROM tele_cobrancas WHERE id = NEW.cobranca_id;
          IF c.status IS DISTINCT FROM 'paga' THEN
            RAISE EXCEPTION 'tele_devolucoes: só se devolve cobrança paga';
          END IF;
          IF NEW.valor_centavos <> c.pago_valor_centavos THEN
            RAISE EXCEPTION 'tele_devolucoes: a devolução é do valor pago inteiro';
          END IF;
          IF NEW.pedido_id IS DISTINCT FROM c.pedido_id THEN
            RAISE EXCEPTION 'tele_devolucoes: o pedido é o da cobrança';
          END IF;
          IF c.pedido_id IS NOT NULL THEN
            SELECT status INTO pst FROM tele_pedidos WHERE id = c.pedido_id;
            -- Pedido pago, em atendimento, em averiguação ou concluído não se
            -- devolve: o admin primeiro decide o pedido (não atendido).
            IF pst NOT IN ('sem_pagamento', 'cancelado', 'nao_atendido') THEN
              RAISE EXCEPTION 'tele_devolucoes: o pedido (%) não permite devolução', pst;
            END IF;
            IF EXISTS (SELECT 1 FROM tele_repasses WHERE pedido_id = c.pedido_id AND status IN ('em_pagamento', 'pago')) THEN
              RAISE EXCEPTION 'tele_devolucoes: o honorário deste pedido já foi para o médico';
            END IF;
          END IF;
          IF (SELECT count(*) FROM tele_devolucoes WHERE cobranca_id = NEW.cobranca_id) >= 3 THEN
            RAISE EXCEPTION 'tele_devolucoes: limite de tentativas desta cobrança';
          END IF;
          NEW.criada_em := now();
          RETURN NEW;
        END IF;

        IF NEW.cobranca_id IS DISTINCT FROM OLD.cobranca_id OR NEW.pedido_id IS DISTINCT FROM OLD.pedido_id
           OR NEW.id_devolucao IS DISTINCT FROM OLD.id_devolucao OR NEW.valor_centavos IS DISTINCT FROM OLD.valor_centavos
           OR NEW.motivo IS DISTINCT FROM OLD.motivo OR NEW.detalhe IS DISTINCT FROM OLD.detalhe
           OR NEW.criada_por IS DISTINCT FROM OLD.criada_por OR NEW.criada_em IS DISTINCT FROM OLD.criada_em THEN
          RAISE EXCEPTION 'tele_devolucoes: cobrança, id, valor e motivo não mudam';
        END IF;
        IF OLD.rtr_id IS NOT NULL AND NEW.rtr_id IS DISTINCT FROM OLD.rtr_id THEN
          RAISE EXCEPTION 'tele_devolucoes: o identificador da devolução não muda';
        END IF;
        IF NEW.status IS DISTINCT FROM OLD.status THEN
          permitido := CASE OLD.status
            WHEN 'pendente' THEN NEW.status = 'enviando'
            WHEN 'enviando' THEN NEW.status IN ('em_processamento', 'incerto', 'recusado', 'devolvido', 'nao_realizado')
            WHEN 'em_processamento' THEN NEW.status IN ('devolvido', 'nao_realizado', 'incerto')
            WHEN 'incerto' THEN NEW.status IN ('enviando', 'em_processamento', 'devolvido', 'nao_realizado')
            ELSE false
          END;
          IF NOT permitido THEN
            RAISE EXCEPTION 'tele_devolucoes: passagem proibida (% -> %)', OLD.status, NEW.status;
          END IF;
          IF NEW.status = 'enviando' THEN
            NEW.tentativas := OLD.tentativas + 1;
            NEW.enviada_em := now();
          END IF;
          IF NEW.status IN ('devolvido', 'nao_realizado', 'recusado') THEN
            NEW.concluida_em := now();
          END IF;
        END IF;
        NEW.atualizada_em := now();
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_devolucoes_guarda BEFORE INSERT OR UPDATE ON tele_devolucoes
        FOR EACH ROW EXECUTE FUNCTION tele_devolucoes_guarda()
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_devolucoes_nao_apaga BEFORE DELETE ON tele_devolucoes
        FOR EACH ROW EXECUTE FUNCTION plat_nao_apaga()
    `)

    // Cobrança paga com o pedido já encerrado: devolve sozinho.
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION tele_cobrancas_paga() RETURNS trigger AS $$
      DECLARE
        pst text;
      BEGIN
        IF NEW.status = 'paga' AND OLD.status IS DISTINCT FROM 'paga' AND NEW.pedido_id IS NOT NULL THEN
          SELECT status INTO pst FROM tele_pedidos WHERE id = NEW.pedido_id;
          IF pst IN ('sem_pagamento', 'cancelado') THEN
            INSERT INTO tele_devolucoes (cobranca_id, pedido_id, id_devolucao, valor_centavos, motivo)
            VALUES (NEW.id, NEW.pedido_id, 'dv' || NEW.id || 'x' || substr(md5(random()::text), 1, 12),
                    NEW.pago_valor_centavos, 'fora_do_prazo');
          END IF;
        END IF;
        RETURN NULL;
      END;
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_cobrancas_paga AFTER UPDATE ON tele_cobrancas
        FOR EACH ROW EXECUTE FUNCTION tele_cobrancas_paga()
    `)

    // ----------------------------------------------------------- efi_eventos
    this.schema.createTable('efi_eventos', (table) => {
      table.bigIncrements('id')
      table.string('chave_evento', 190).notNullable()
      table.string('tipo', 20).notNullable()
      table.jsonb('payload').notNullable()
      table.string('ip', 64).nullable()
      table.timestamp('recebido_em', { useTz: true }).notNullable().defaultTo(this.now())
      table.timestamp('processado_em', { useTz: true }).nullable()
      table.string('erro', 500).nullable()
      table.smallint('tentativas').notNullable().defaultTo(0)
      table.unique(['chave_evento'], { indexName: 'efi_eventos_chave_unq' })
      table.index(['processado_em', 'recebido_em'], 'efi_eventos_fila_idx')
    })
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION efi_eventos_guarda() RETURNS trigger AS $$
      BEGIN
        IF (to_jsonb(NEW) - 'processado_em' - 'erro' - 'tentativas')
           IS DISTINCT FROM (to_jsonb(OLD) - 'processado_em' - 'erro' - 'tentativas') THEN
          RAISE EXCEPTION 'efi_eventos: o evento recebido não muda (só o processamento)';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER efi_eventos_guarda BEFORE UPDATE ON efi_eventos
        FOR EACH ROW EXECUTE FUNCTION efi_eventos_guarda()
    `)
    this.schema.raw(`
      CREATE TRIGGER efi_eventos_nao_apaga BEFORE DELETE ON efi_eventos
        FOR EACH ROW EXECUTE FUNCTION plat_nao_apaga()
    `)

    // ------------------------------------------------------- tele_pagamentos
    this.schema.createTable('tele_pagamentos', (table) => {
      table.increments('id').notNullable()
      table.integer('medico_id').unsigned().notNullable().references('id').inTable('tele_medicos').onDelete('RESTRICT')
      table.integer('chave_id').unsigned().notNullable().references('id').inTable('tele_medico_chaves').onDelete('RESTRICT')
      /** Retrato da chave no momento do envio (para onde o dinheiro foi). */
      table.string('chave', 140).notNullable()
      table.string('chave_tipo', 10).notNullable()
      table.string('favorecido_doc_mascarado', 20).nullable()
      table.integer('valor_centavos').notNullable()
      /** Nosso, [a-zA-Z0-9]{1,35}, único para sempre na conta Efí. */
      table.string('id_envio', 35).notNullable()
      table.string('status', 16).notNullable().defaultTo('criado')
      table.string('origem', 12).notNullable()
      table.string('motivo', 300).nullable()
      table.integer('criado_por').unsigned().nullable().references('id').inTable('users').onDelete('RESTRICT')
      table.string('e2e', 40).nullable()
      table.string('erro', 500).nullable()
      table.jsonb('resposta').nullable()
      table.string('recebedor_nome', 200).nullable()
      table.string('recebedor_doc_mascarado', 30).nullable()
      table.boolean('nome_confere').nullable()
      table.smallint('tentativas').notNullable().defaultTo(0)
      table.timestamp('criado_em', { useTz: true }).notNullable().defaultTo(this.now())
      table.timestamp('enviado_em', { useTz: true }).nullable()
      table.timestamp('ultima_consulta_em', { useTz: true }).nullable()
      table.timestamp('concluido_em', { useTz: true }).nullable()
      table.timestamp('atualizado_em', { useTz: true }).nullable()
      table.unique(['id_envio'], { indexName: 'tele_pagamentos_id_envio_unq' })
      table.unique(['e2e'], { indexName: 'tele_pagamentos_e2e_unq' })
      table.index(['medico_id', 'criado_em'], 'tele_pagamentos_medico_idx')
      table.index(['status', 'enviado_em'], 'tele_pagamentos_status_idx')
    })
    this.schema.raw(`
      ALTER TABLE tele_pagamentos
        ADD CONSTRAINT tele_pagamentos_status_chk CHECK (status IN (
          'criado', 'enviando', 'em_processamento', 'incerto', 'recusado', 'nao_encontrado', 'nao_realizado', 'realizado')),
        ADD CONSTRAINT tele_pagamentos_id_envio_chk CHECK (id_envio ~ '^[a-zA-Z0-9]{1,35}$'),
        ADD CONSTRAINT tele_pagamentos_valor_chk CHECK (valor_centavos > 0),
        ADD CONSTRAINT tele_pagamentos_origem_chk CHECK (origem IN ('automatico', 'admin')),
        ADD CONSTRAINT tele_pagamentos_admin_chk
          CHECK (origem <> 'admin' OR (criado_por IS NOT NULL AND length(btrim(coalesce(motivo, ''))) >= 5)),
        ADD CONSTRAINT tele_pagamentos_realizado_chk
          CHECK (status <> 'realizado' OR (e2e IS NOT NULL AND concluido_em IS NOT NULL)),
        ADD CONSTRAINT tele_pagamentos_tentativas_chk CHECK (tentativas BETWEEN 0 AND 10)
    `)
    // Um envio vivo por médico: um segundo poderia pagar o mesmo crédito.
    this.schema.raw(`
      CREATE UNIQUE INDEX tele_pagamentos_um_vivo_por_medico ON tele_pagamentos (medico_id)
        WHERE status IN ('criado', 'enviando', 'em_processamento', 'incerto', 'nao_encontrado')
    `)
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION tele_pagamentos_guarda() RETURNS trigger AS $$
      DECLARE
        ch record;
        permitido boolean;
      BEGIN
        IF TG_OP = 'INSERT' THEN
          IF NEW.status <> 'criado' THEN
            RAISE EXCEPTION 'tele_pagamentos: o envio nasce criado';
          END IF;
          IF NEW.chave_id IS DISTINCT FROM tele_chave_vigente(NEW.medico_id) THEN
            RAISE EXCEPTION 'tele_pagamentos: o envio é para a chave vigente do médico';
          END IF;
          SELECT * INTO ch FROM tele_medico_chaves WHERE id = NEW.chave_id;
          IF ch.chave <> NEW.chave OR ch.tipo <> NEW.chave_tipo THEN
            RAISE EXCEPTION 'tele_pagamentos: a chave do envio é a cadastrada';
          END IF;
          NEW.criado_em := now();
          RETURN NEW;
        END IF;

        IF NEW.medico_id IS DISTINCT FROM OLD.medico_id OR NEW.chave_id IS DISTINCT FROM OLD.chave_id
           OR NEW.chave IS DISTINCT FROM OLD.chave OR NEW.chave_tipo IS DISTINCT FROM OLD.chave_tipo
           OR NEW.valor_centavos IS DISTINCT FROM OLD.valor_centavos OR NEW.id_envio IS DISTINCT FROM OLD.id_envio
           OR NEW.origem IS DISTINCT FROM OLD.origem OR NEW.motivo IS DISTINCT FROM OLD.motivo
           OR NEW.criado_por IS DISTINCT FROM OLD.criado_por OR NEW.criado_em IS DISTINCT FROM OLD.criado_em THEN
          RAISE EXCEPTION 'tele_pagamentos: médico, chave, valor e id do envio não mudam';
        END IF;
        IF OLD.e2e IS NOT NULL AND NEW.e2e IS DISTINCT FROM OLD.e2e THEN
          RAISE EXCEPTION 'tele_pagamentos: o e2e não muda';
        END IF;
        IF NEW.status IS DISTINCT FROM OLD.status THEN
          permitido := CASE OLD.status
            WHEN 'criado' THEN NEW.status = 'enviando'
            WHEN 'enviando' THEN NEW.status IN ('em_processamento', 'incerto', 'recusado', 'realizado', 'nao_realizado')
            WHEN 'em_processamento' THEN NEW.status IN ('realizado', 'nao_realizado', 'incerto')
            WHEN 'incerto' THEN NEW.status IN ('em_processamento', 'realizado', 'nao_realizado', 'nao_encontrado')
            WHEN 'nao_encontrado' THEN NEW.status = 'enviando'
            ELSE false
          END;
          IF NOT permitido THEN
            RAISE EXCEPTION 'tele_pagamentos: passagem proibida (% -> %)', OLD.status, NEW.status;
          END IF;
          IF NEW.status = 'enviando' THEN
            NEW.tentativas := OLD.tentativas + 1;
            NEW.enviado_em := now();
          END IF;
          IF NEW.status IN ('realizado', 'nao_realizado', 'recusado') THEN
            NEW.concluido_em := now();
          END IF;
        END IF;
        NEW.atualizado_em := now();
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_pagamentos_guarda BEFORE INSERT OR UPDATE ON tele_pagamentos
        FOR EACH ROW EXECUTE FUNCTION tele_pagamentos_guarda()
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_pagamentos_nao_apaga BEFORE DELETE ON tele_pagamentos
        FOR EACH ROW EXECUTE FUNCTION plat_nao_apaga()
    `)

    // --------------------------------------------------------- tele_repasses
    this.schema.createTable('tele_repasses', (table) => {
      table.increments('id').notNullable()
      table.integer('pedido_id').unsigned().notNullable().references('id').inTable('tele_pedidos').onDelete('RESTRICT')
      table.integer('medico_id').unsigned().notNullable().references('id').inTable('tele_medicos').onDelete('RESTRICT')
      table.integer('valor_centavos').notNullable()
      table.string('status', 12).notNullable().defaultTo('previsto')
      table.integer('pagamento_id').unsigned().nullable().references('id').inTable('tele_pagamentos').onDelete('RESTRICT')
      table.string('cancelado_motivo', 300).nullable()
      table.timestamp('criado_em', { useTz: true }).notNullable().defaultTo(this.now())
      table.timestamp('liberado_em', { useTz: true }).nullable()
      table.timestamp('pago_em', { useTz: true }).nullable()
      table.timestamp('cancelado_em', { useTz: true }).nullable()
      table.timestamp('atualizado_em', { useTz: true }).nullable()
      table.unique(['pedido_id'], { indexName: 'tele_repasses_pedido_unq' })
      table.index(['medico_id', 'status'], 'tele_repasses_medico_idx')
      table.index(['pagamento_id'], 'tele_repasses_pagamento_idx')
    })
    this.schema.raw(`
      ALTER TABLE tele_repasses
        ADD CONSTRAINT tele_repasses_status_chk CHECK (status IN ('previsto', 'liberado', 'em_pagamento', 'pago', 'cancelado')),
        ADD CONSTRAINT tele_repasses_valor_chk CHECK (valor_centavos > 0),
        ADD CONSTRAINT tele_repasses_pagamento_chk CHECK ((status IN ('em_pagamento', 'pago')) = (pagamento_id IS NOT NULL))
    `)
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION tele_repasses_guarda() RETURNS trigger AS $$
      DECLARE
        p record;
        pg record;
        permitido boolean;
      BEGIN
        IF TG_OP = 'INSERT' THEN
          SELECT * INTO p FROM tele_pedidos WHERE id = NEW.pedido_id;
          IF NEW.status <> 'previsto' OR NEW.pagamento_id IS NOT NULL THEN
            RAISE EXCEPTION 'tele_repasses: o crédito nasce previsto';
          END IF;
          IF p.status IS DISTINCT FROM 'pago' THEN
            RAISE EXCEPTION 'tele_repasses: crédito só de pedido pago';
          END IF;
          IF NEW.medico_id IS DISTINCT FROM p.medico_id OR NEW.valor_centavos <> p.honorario_centavos THEN
            RAISE EXCEPTION 'tele_repasses: o crédito é o honorário congelado, do médico que aceitou';
          END IF;
          NEW.criado_em := now();
          RETURN NEW;
        END IF;

        IF NEW.pedido_id IS DISTINCT FROM OLD.pedido_id OR NEW.medico_id IS DISTINCT FROM OLD.medico_id
           OR NEW.valor_centavos IS DISTINCT FROM OLD.valor_centavos OR NEW.criado_em IS DISTINCT FROM OLD.criado_em THEN
          RAISE EXCEPTION 'tele_repasses: pedido, médico e valor não mudam';
        END IF;
        IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
          IF NEW.pagamento_id IS DISTINCT FROM OLD.pagamento_id THEN
            RAISE EXCEPTION 'tele_repasses: o envio só muda numa passagem de estado';
          END IF;
          NEW.atualizado_em := now();
          RETURN NEW;
        END IF;

        permitido := CASE OLD.status
          WHEN 'previsto' THEN NEW.status IN ('liberado', 'cancelado')
          WHEN 'liberado' THEN NEW.status = 'em_pagamento'
          WHEN 'em_pagamento' THEN NEW.status IN ('pago', 'liberado')
          ELSE false
        END;
        IF NOT permitido THEN
          RAISE EXCEPTION 'tele_repasses: passagem proibida (% -> %)', OLD.status, NEW.status;
        END IF;

        SELECT status INTO p FROM tele_pedidos WHERE id = NEW.pedido_id;
        IF NEW.status = 'liberado' AND OLD.status = 'previsto' THEN
          IF p.status IS DISTINCT FROM 'concluido' THEN
            RAISE EXCEPTION 'tele_repasses: o crédito só é liberado com o pedido concluído';
          END IF;
          NEW.liberado_em := now();
        END IF;
        IF NEW.status = 'cancelado' THEN
          IF p.status IS DISTINCT FROM 'nao_atendido' THEN
            RAISE EXCEPTION 'tele_repasses: o crédito só é cancelado com o pedido não atendido';
          END IF;
          NEW.cancelado_em := now();
        END IF;
        IF NEW.status = 'em_pagamento' THEN
          SELECT * INTO pg FROM tele_pagamentos WHERE id = NEW.pagamento_id;
          IF pg.status IS DISTINCT FROM 'criado' OR pg.medico_id IS DISTINCT FROM NEW.medico_id THEN
            RAISE EXCEPTION 'tele_repasses: o crédito entra só em envio recém-criado do mesmo médico';
          END IF;
        END IF;
        IF NEW.status = 'pago' THEN
          IF NEW.pagamento_id IS DISTINCT FROM OLD.pagamento_id
             OR (SELECT status FROM tele_pagamentos WHERE id = NEW.pagamento_id) IS DISTINCT FROM 'realizado' THEN
            RAISE EXCEPTION 'tele_repasses: pago só com o envio realizado';
          END IF;
          NEW.pago_em := now();
        END IF;
        IF NEW.status = 'liberado' AND OLD.status = 'em_pagamento' THEN
          IF (SELECT status FROM tele_pagamentos WHERE id = OLD.pagamento_id) NOT IN ('recusado', 'nao_realizado') THEN
            RAISE EXCEPTION 'tele_repasses: o crédito só sai de um envio que falhou de vez';
          END IF;
        END IF;
        NEW.atualizado_em := now();
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_repasses_guarda BEFORE INSERT OR UPDATE ON tele_repasses
        FOR EACH ROW EXECUTE FUNCTION tele_repasses_guarda()
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_repasses_nao_apaga BEFORE DELETE ON tele_repasses
        FOR EACH ROW EXECUTE FUNCTION plat_nao_apaga()
    `)

    // ----------------------------------------------------------- tele_ajustes
    this.schema.createTable('tele_ajustes', (table) => {
      table.increments('id').notNullable()
      table.integer('medico_id').unsigned().notNullable().references('id').inTable('tele_medicos').onDelete('RESTRICT')
      /** Com sinal: crédito > 0, débito < 0. */
      table.integer('valor_centavos').notNullable()
      table.string('motivo', 300).notNullable()
      table.integer('pedido_id').unsigned().nullable().references('id').inTable('tele_pedidos').onDelete('RESTRICT')
      table.boolean('teste').notNullable().defaultTo(false)
      table.string('status', 12).notNullable().defaultTo('pendente')
      table.integer('pagamento_id').unsigned().nullable().references('id').inTable('tele_pagamentos').onDelete('RESTRICT')
      table.integer('criado_por').unsigned().notNullable().references('id').inTable('users').onDelete('RESTRICT')
      table.integer('cancelado_por').unsigned().nullable().references('id').inTable('users').onDelete('RESTRICT')
      table.timestamp('criado_em', { useTz: true }).notNullable().defaultTo(this.now())
      table.timestamp('pago_em', { useTz: true }).nullable()
      table.timestamp('cancelado_em', { useTz: true }).nullable()
      table.timestamp('atualizado_em', { useTz: true }).nullable()
      table.index(['medico_id', 'status'], 'tele_ajustes_medico_idx')
      table.index(['pagamento_id'], 'tele_ajustes_pagamento_idx')
    })
    this.schema.raw(`
      ALTER TABLE tele_ajustes
        ADD CONSTRAINT tele_ajustes_status_chk CHECK (status IN ('pendente', 'em_pagamento', 'pago', 'cancelado')),
        ADD CONSTRAINT tele_ajustes_valor_chk CHECK (valor_centavos <> 0 AND abs(valor_centavos) <= 1000000),
        ADD CONSTRAINT tele_ajustes_teste_chk CHECK (NOT teste OR valor_centavos BETWEEN 1 AND 100),
        ADD CONSTRAINT tele_ajustes_motivo_chk CHECK (length(btrim(motivo)) >= 5),
        ADD CONSTRAINT tele_ajustes_pagamento_chk CHECK ((status IN ('em_pagamento', 'pago')) = (pagamento_id IS NOT NULL))
    `)
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION tele_ajustes_guarda() RETURNS trigger AS $$
      DECLARE
        pg record;
        permitido boolean;
      BEGIN
        IF TG_OP = 'INSERT' THEN
          IF NEW.status <> 'pendente' OR NEW.pagamento_id IS NOT NULL THEN
            RAISE EXCEPTION 'tele_ajustes: o ajuste nasce pendente';
          END IF;
          IF NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.criado_por AND role = 'super_admin') THEN
            RAISE EXCEPTION 'tele_ajustes: ajuste é só de admin da plataforma';
          END IF;
          NEW.criado_em := now();
          RETURN NEW;
        END IF;
        IF NEW.medico_id IS DISTINCT FROM OLD.medico_id OR NEW.valor_centavos IS DISTINCT FROM OLD.valor_centavos
           OR NEW.motivo IS DISTINCT FROM OLD.motivo OR NEW.pedido_id IS DISTINCT FROM OLD.pedido_id
           OR NEW.teste IS DISTINCT FROM OLD.teste OR NEW.criado_por IS DISTINCT FROM OLD.criado_por
           OR NEW.criado_em IS DISTINCT FROM OLD.criado_em THEN
          RAISE EXCEPTION 'tele_ajustes: médico, valor e motivo não mudam';
        END IF;
        IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
          IF NEW.pagamento_id IS DISTINCT FROM OLD.pagamento_id THEN
            RAISE EXCEPTION 'tele_ajustes: o envio só muda numa passagem de estado';
          END IF;
          NEW.atualizado_em := now();
          RETURN NEW;
        END IF;
        permitido := CASE OLD.status
          WHEN 'pendente' THEN NEW.status IN ('em_pagamento', 'cancelado')
          WHEN 'em_pagamento' THEN NEW.status IN ('pago', 'pendente')
          ELSE false
        END;
        IF NOT permitido THEN
          RAISE EXCEPTION 'tele_ajustes: passagem proibida (% -> %)', OLD.status, NEW.status;
        END IF;
        IF NEW.status = 'cancelado' THEN
          IF NEW.cancelado_por IS NULL THEN
            RAISE EXCEPTION 'tele_ajustes: cancelar exige quem cancelou';
          END IF;
          NEW.cancelado_em := now();
        END IF;
        IF NEW.status = 'em_pagamento' THEN
          SELECT * INTO pg FROM tele_pagamentos WHERE id = NEW.pagamento_id;
          IF pg.status IS DISTINCT FROM 'criado' OR pg.medico_id IS DISTINCT FROM NEW.medico_id THEN
            RAISE EXCEPTION 'tele_ajustes: o ajuste entra só em envio recém-criado do mesmo médico';
          END IF;
        END IF;
        IF NEW.status = 'pago' THEN
          IF NEW.pagamento_id IS DISTINCT FROM OLD.pagamento_id
             OR (SELECT status FROM tele_pagamentos WHERE id = NEW.pagamento_id) IS DISTINCT FROM 'realizado' THEN
            RAISE EXCEPTION 'tele_ajustes: pago só com o envio realizado';
          END IF;
          NEW.pago_em := now();
        END IF;
        IF NEW.status = 'pendente' THEN
          IF (SELECT status FROM tele_pagamentos WHERE id = OLD.pagamento_id) NOT IN ('recusado', 'nao_realizado') THEN
            RAISE EXCEPTION 'tele_ajustes: o ajuste só sai de um envio que falhou de vez';
          END IF;
        END IF;
        NEW.atualizado_em := now();
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_ajustes_guarda BEFORE INSERT OR UPDATE ON tele_ajustes
        FOR EACH ROW EXECUTE FUNCTION tele_ajustes_guarda()
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_ajustes_nao_apaga BEFORE DELETE ON tele_ajustes
        FOR EACH ROW EXECUTE FUNCTION plat_nao_apaga()
    `)

    // Envio que termina leva os créditos junto: realizado = pago; falhou de vez
    // = os créditos voltam a esperar o próximo envio.
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION tele_pagamentos_fecha() RETURNS trigger AS $$
      BEGIN
        IF NEW.status IS DISTINCT FROM OLD.status THEN
          IF NEW.status = 'realizado' THEN
            UPDATE tele_repasses SET status = 'pago' WHERE pagamento_id = NEW.id AND status = 'em_pagamento';
            UPDATE tele_ajustes SET status = 'pago' WHERE pagamento_id = NEW.id AND status = 'em_pagamento';
          ELSIF NEW.status IN ('recusado', 'nao_realizado') THEN
            UPDATE tele_repasses SET status = 'liberado', pagamento_id = NULL WHERE pagamento_id = NEW.id AND status = 'em_pagamento';
            UPDATE tele_ajustes SET status = 'pendente', pagamento_id = NULL WHERE pagamento_id = NEW.id AND status = 'em_pagamento';
          END IF;
        END IF;
        RETURN NULL;
      END;
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_pagamentos_fecha AFTER UPDATE ON tele_pagamentos
        FOR EACH ROW EXECUTE FUNCTION tele_pagamentos_fecha()
    `)

    // Soma dos créditos = valor do envio, conferida no fim da transação (o
    // envio nasce antes de os créditos entrarem nele).
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION tele_pagamento_confere(pid integer) RETURNS void AS $$
      DECLARE
        pg record;
        soma bigint;
      BEGIN
        IF pid IS NULL THEN
          RETURN;
        END IF;
        SELECT * INTO pg FROM tele_pagamentos WHERE id = pid;
        IF pg.status IN ('recusado', 'nao_realizado') THEN
          RETURN;
        END IF;
        SELECT coalesce((SELECT sum(valor_centavos) FROM tele_repasses WHERE pagamento_id = pid), 0)
             + coalesce((SELECT sum(valor_centavos) FROM tele_ajustes WHERE pagamento_id = pid), 0)
          INTO soma;
        IF soma <> pg.valor_centavos THEN
          RAISE EXCEPTION 'tele_pagamentos: a soma dos créditos (%) não é o valor do envio % (%)', soma, pid, pg.valor_centavos;
        END IF;
      END;
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION tele_pagamentos_confere_soma() RETURNS trigger AS $$
      BEGIN
        IF TG_TABLE_NAME = 'tele_pagamentos' THEN
          PERFORM tele_pagamento_confere(NEW.id);
        ELSE
          PERFORM tele_pagamento_confere(NEW.pagamento_id);
          IF TG_OP = 'UPDATE' AND OLD.pagamento_id IS DISTINCT FROM NEW.pagamento_id THEN
            PERFORM tele_pagamento_confere(OLD.pagamento_id);
          END IF;
        END IF;
        RETURN NULL;
      END;
      $$ LANGUAGE plpgsql
    `)
    for (const t of ['tele_pagamentos', 'tele_repasses', 'tele_ajustes']) {
      this.schema.raw(`
        CREATE CONSTRAINT TRIGGER ${t}_soma AFTER INSERT OR UPDATE ON ${t}
          DEFERRABLE INITIALLY DEFERRED
          FOR EACH ROW EXECUTE FUNCTION tele_pagamentos_confere_soma()
      `)
    }

    // ------------------------------------------------------ tele_conciliacoes
    this.schema.createTable('tele_conciliacoes', (table) => {
      table.increments('id').notNullable()
      table.timestamp('rodada_em', { useTz: true }).notNullable().defaultTo(this.now())
      /** Nulo = automática. */
      table.integer('rodada_por').unsigned().nullable().references('id').inTable('users').onDelete('RESTRICT')
      /** Nulo quando a Efí não respondeu o saldo. */
      table.bigInteger('saldo_efi_centavos').nullable()
      table.bigInteger('a_repassar_centavos').notNullable()
      table.bigInteger('retido_centavos').notNullable()
      table.bigInteger('devolucoes_pendentes_centavos').notNullable()
      table.boolean('ok').notNullable()
      table.jsonb('detalhe').nullable()
      table.index(['rodada_em'], 'tele_conciliacoes_rodada_idx')
    })
    this.schema.raw(`
      CREATE TRIGGER tele_conciliacoes_so_insere BEFORE UPDATE OR DELETE ON tele_conciliacoes
        FOR EACH ROW EXECUTE FUNCTION plat_so_insere()
    `)

    // ------------------------------------------- o pedido amarrado ao dinheiro
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION tele_pedidos_dinheiro() RETURNS trigger AS $$
      BEGIN
        IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
          RETURN NEW;
        END IF;
        IF OLD.status = 'aceito' AND NEW.status = 'pago' THEN
          IF NOT EXISTS (SELECT 1 FROM tele_cobrancas
                          WHERE pedido_id = NEW.id AND status = 'paga'
                            AND pago_valor_centavos = NEW.total_centavos) THEN
            RAISE EXCEPTION 'tele_pedidos: pago só com a cobrança paga no valor do pedido';
          END IF;
        END IF;
        IF OLD.status = 'aceito' AND NEW.status IN ('sem_pagamento', 'cancelado') THEN
          IF EXISTS (SELECT 1 FROM tele_cobrancas WHERE pedido_id = NEW.id AND status = 'paga') THEN
            RAISE EXCEPTION 'tele_pedidos: o paciente já pagou; o pedido vai para pago';
          END IF;
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `)
    // "z": roda depois da guarda da 0041 (ordem alfabética), que valida a passagem.
    this.schema.raw(`
      CREATE TRIGGER tele_pedidos_z_dinheiro BEFORE UPDATE ON tele_pedidos
        FOR EACH ROW EXECUTE FUNCTION tele_pedidos_dinheiro()
    `)
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION tele_pedidos_repasse() RETURNS trigger AS $$
      DECLARE
        c record;
      BEGIN
        IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
          RETURN NULL;
        END IF;
        IF OLD.status = 'aceito' AND NEW.status = 'pago' THEN
          INSERT INTO tele_repasses (pedido_id, medico_id, valor_centavos)
          VALUES (NEW.id, NEW.medico_id, NEW.honorario_centavos);
        ELSIF NEW.status = 'concluido' THEN
          UPDATE tele_repasses SET status = 'liberado' WHERE pedido_id = NEW.id AND status = 'previsto';
        ELSIF NEW.status = 'nao_atendido' THEN
          UPDATE tele_repasses SET status = 'cancelado',
                 cancelado_motivo = left(coalesce(nullif(btrim(coalesce(current_setting('tele.motivo', true), '')), ''), 'Pedido não atendido'), 300)
           WHERE pedido_id = NEW.id AND status = 'previsto';
          SELECT * INTO c FROM tele_cobrancas WHERE pedido_id = NEW.id AND status = 'paga';
          IF FOUND AND NOT EXISTS (SELECT 1 FROM tele_devolucoes
                                    WHERE cobranca_id = c.id AND status NOT IN ('recusado', 'nao_realizado')) THEN
            INSERT INTO tele_devolucoes (cobranca_id, pedido_id, id_devolucao, valor_centavos, motivo)
            VALUES (c.id, NEW.id, 'dv' || c.id || 'x' || substr(md5(random()::text), 1, 12), c.pago_valor_centavos, 'nao_atendido');
          END IF;
        END IF;
        RETURN NULL;
      END;
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_pedidos_z_repasse AFTER UPDATE ON tele_pedidos
        FOR EACH ROW EXECUTE FUNCTION tele_pedidos_repasse()
    `)
  }

  async down() {
    this.schema.raw('DROP TRIGGER IF EXISTS tele_pedidos_z_repasse ON tele_pedidos')
    this.schema.raw('DROP FUNCTION IF EXISTS tele_pedidos_repasse()')
    this.schema.raw('DROP TRIGGER IF EXISTS tele_pedidos_z_dinheiro ON tele_pedidos')
    this.schema.raw('DROP FUNCTION IF EXISTS tele_pedidos_dinheiro()')
    this.schema.dropTableIfExists('tele_conciliacoes')
    this.schema.dropTableIfExists('tele_ajustes')
    this.schema.dropTableIfExists('tele_repasses')
    this.schema.dropTableIfExists('tele_pagamentos')
    this.schema.dropTableIfExists('efi_eventos')
    this.schema.dropTableIfExists('tele_devolucoes')
    this.schema.dropTableIfExists('tele_cobrancas')
    for (const f of [
      'tele_pagamentos_confere_soma()',
      'tele_pagamento_confere(integer)',
      'tele_pagamentos_fecha()',
      'tele_ajustes_guarda()',
      'tele_repasses_guarda()',
      'tele_pagamentos_guarda()',
      'efi_eventos_guarda()',
      'tele_cobrancas_paga()',
      'tele_devolucoes_guarda()',
      'tele_cobrancas_guarda()',
    ]) {
      this.schema.raw(`DROP FUNCTION IF EXISTS ${f}`)
    }
  }
}
