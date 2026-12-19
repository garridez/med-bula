import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Consulta avulsa, etapa 1 (19/12/2026): o pedido, a oferta aos médicos e a
 * trilha.
 *
 * tele_pedidos é a máquina de estados da consulta avulsa:
 *
 *   rascunho ─► aberto ─► aceito ─► pago ─► em_atendimento ─► concluido
 *      │          │         │        │            │
 *      ▼          ▼         ▼        ▼            ├─► paciente_ausente ─► pago (remarcado)
 *    alarme   sem_medico  sem_     nao_           │                    ├─► concluido
 *             cancelado   pagamento atendido      ▼                    └─► nao_atendido
 *                         cancelado            nao_atendido
 *
 * O QUE O GATILHO GARANTE (venha a mudança de onde vier):
 *  - só as passagens acima; estado final não muda mais;
 *  - ACEITE: só com a oferta ainda no prazo (comparado com o relógio do
 *    banco), só por médico ativo, que recebeu a oferta, não recusou, aceita a
 *    modalidade e tem chave Pix vigente;
 *  - PREÇO CONGELADO: valores, modalidade, pessoa e queixa não mudam depois
 *    que o pedido sai do rascunho. Mudar o preço no admin só vale para pedido
 *    novo;
 *  - expiração não pode ser antecipada: sem_medico e sem_pagamento só com o
 *    prazo vencido;
 *  - PAGO exige consulta e paciente criados na clínica do médico que aceitou,
 *    ligados à mesma pessoa do pedido;
 *  - CONCLUÍDO exige prontuário finalizado (é o que libera o repasse);
 *  - PACIENTE AUSENTE (decisão do Diego, 19/12): o dinheiro fica retido e só
 *    admin resolve, com motivo: remarca, libera ao médico ou devolve;
 *  - toda mudança de estado grava uma linha em tele_eventos.
 *
 * Quem fez a mudança chega por variáveis da transação, que a aplicação define
 * antes do UPDATE:
 *   SET LOCAL tele.ator_tipo = 'medico';   -- paciente | medico | sistema | admin | efi
 *   SET LOCAL tele.ator_id   = '12';
 *   SET LOCAL tele.motivo    = '...';      -- obrigatório nas decisões de admin
 *
 * Índices que são travas:
 *  - um pedido vivo por conta;
 *  - um vídeo por vez por médico;
 *  - um aceite por pedido.
 *
 * Conteúdo clínico: a queixa é o único dado clínico fora do prontuário. Em
 * pedido que terminou sem médico ela (e os anexos) é apagada depois de 30
 * dias; é a única alteração que um pedido encerrado aceita.
 *
 * Também aqui: appointments_slot_unico deixa de valer para as modalidades sob
 * demanda, que não ocupam horário de agenda.
 */
export default class extends BaseSchema {
  async up() {
    // ----------------------------------------------------------- tele_pedidos
    this.schema.createTable('tele_pedidos', (table) => {
      table.increments('id').notNullable()
      /** Identificador curto e não sequencial, usado na URL do paciente. */
      table.string('codigo', 16).notNullable()
      table.integer('conta_id').unsigned().notNullable().references('id').inTable('plat_contas').onDelete('RESTRICT')
      table.integer('pessoa_id').unsigned().notNullable().references('id').inTable('plat_pessoas').onDelete('RESTRICT')

      table.string('modalidade', 8).notNullable()
      /** Código da especialidade (lista do CFM). Nulo = generalista. */
      table.string('especialidade', 10).nullable()
      /** Relato do paciente. Dado de saúde: só o paciente e o médico que aceitou leem. */
      table.text('queixa').nullable()
      table.timestamp('queixa_apagada_em', { useTz: true }).nullable()
      table.string('alarme_motivo', 200).nullable()

      // Preço congelado na criação.
      table.integer('preco_id').unsigned().nullable().references('id').inTable('tele_precos').onDelete('RESTRICT')
      table.integer('honorario_centavos').nullable()
      table.integer('taxa_centavos').nullable()
      table.integer('total_centavos').nullable()

      table.string('status', 16).notNullable().defaultTo('rascunho')
      table.string('desfecho', 20).nullable()
      table.timestamp('enviado_em', { useTz: true }).nullable()
      table.timestamp('aceito_em', { useTz: true }).nullable()
      table.timestamp('pago_em', { useTz: true }).nullable()
      table.timestamp('iniciado_em', { useTz: true }).nullable()
      table.timestamp('encerrado_em', { useTz: true }).nullable()

      table.timestamp('oferta_expira_em', { useTz: true }).nullable()
      table.timestamp('pagamento_expira_em', { useTz: true }).nullable()
      /** Atendimento escrito: até quando o médico responde. */
      table.timestamp('prazo_resposta_em', { useTz: true }).nullable()

      table.integer('medico_id').unsigned().nullable().references('id').inTable('tele_medicos').onDelete('RESTRICT')
      table.integer('clinic_id').unsigned().nullable().references('id').inTable('clinics').onDelete('RESTRICT')
      table.integer('patient_id').unsigned().nullable().references('id').inTable('patients').onDelete('RESTRICT')
      table.integer('appointment_id').unsigned().nullable().references('id').inTable('appointments').onDelete('RESTRICT')

      // Sala de vídeo e remarcação.
      table.timestamp('medico_entrou_em', { useTz: true }).nullable()
      table.timestamp('paciente_entrou_em', { useTz: true }).nullable()
      table.timestamp('remarcado_para', { useTz: true }).nullable()
      table.smallint('remarcacoes').notNullable().defaultTo(0)

      // De onde o paciente veio. Métrica do CTA, nada clínico.
      table.string('origem_tipo', 10).nullable()
      table.string('origem_ref', 120).nullable()
      table.string('origem_url', 500).nullable()
      table.string('cidade', 120).nullable()
      table.string('uf', 2).nullable()

      table.timestamp('criado_em', { useTz: true }).notNullable().defaultTo(this.now())
      table.timestamp('atualizado_em', { useTz: true }).nullable()

      table.unique(['codigo'], { indexName: 'tele_pedidos_codigo_unq' })
      table.unique(['appointment_id'], { indexName: 'tele_pedidos_appointment_unq' })
      table.index(['status', 'oferta_expira_em'], 'tele_pedidos_oferta_idx')
      table.index(['status', 'pagamento_expira_em'], 'tele_pedidos_pagamento_idx')
      table.index(['medico_id', 'status'], 'tele_pedidos_medico_idx')
      table.index(['conta_id', 'criado_em'], 'tele_pedidos_conta_idx')
    })

    this.schema.raw(`
      ALTER TABLE tele_pedidos
        ADD CONSTRAINT tele_pedidos_modalidade_chk CHECK (modalidade IN ('video', 'escrita')),
        ADD CONSTRAINT tele_pedidos_status_chk CHECK (status IN (
          'rascunho', 'aberto', 'aceito', 'pago', 'em_atendimento', 'paciente_ausente',
          'concluido', 'alarme', 'sem_medico', 'sem_pagamento', 'cancelado', 'nao_atendido')),
        ADD CONSTRAINT tele_pedidos_desfecho_chk
          CHECK (desfecho IS NULL OR desfecho IN ('resolvido', 'presencial', 'ausencia_paciente')),
        ADD CONSTRAINT tele_pedidos_desfecho_so_concluido_chk
          CHECK ((desfecho IS NOT NULL) = (status = 'concluido')),
        ADD CONSTRAINT tele_pedidos_origem_chk
          CHECK (origem_tipo IS NULL OR origem_tipo IN ('bula', 'doenca', 'pergunta', 'medico', 'direto', 'outro')),
        ADD CONSTRAINT tele_pedidos_valores_chk CHECK (
          (preco_id IS NULL AND honorario_centavos IS NULL AND taxa_centavos IS NULL AND total_centavos IS NULL)
          OR (preco_id IS NOT NULL AND honorario_centavos > 0 AND taxa_centavos >= 0
              AND total_centavos = honorario_centavos + taxa_centavos)),
        ADD CONSTRAINT tele_pedidos_enviado_tem_preco_chk
          CHECK (status IN ('rascunho', 'alarme', 'cancelado') OR preco_id IS NOT NULL),
        ADD CONSTRAINT tele_pedidos_sem_medico_chk
          CHECK (status NOT IN ('rascunho', 'aberto', 'alarme', 'sem_medico') OR medico_id IS NULL),
        ADD CONSTRAINT tele_pedidos_com_medico_chk
          CHECK (status NOT IN ('aceito', 'pago', 'em_atendimento', 'paciente_ausente',
                                'concluido', 'nao_atendido', 'sem_pagamento')
                 OR (medico_id IS NOT NULL AND clinic_id IS NOT NULL)),
        ADD CONSTRAINT tele_pedidos_com_consulta_chk
          CHECK (status NOT IN ('pago', 'em_atendimento', 'paciente_ausente', 'concluido', 'nao_atendido')
                 OR (appointment_id IS NOT NULL AND patient_id IS NOT NULL)),
        ADD CONSTRAINT tele_pedidos_remarcacoes_chk CHECK (remarcacoes >= 0),
        ADD CONSTRAINT tele_pedidos_queixa_apagada_chk
          CHECK (queixa_apagada_em IS NULL OR queixa IS NULL)
    `)

    // Um pedido vivo por conta. paciente_ausente fica de fora de propósito:
    // a averiguação pode levar dias e não deve impedir o paciente de pedir
    // outra consulta.
    this.schema.raw(`
      CREATE UNIQUE INDEX tele_pedidos_um_vivo_por_conta
        ON tele_pedidos (conta_id)
        WHERE status IN ('aberto', 'aceito', 'pago', 'em_atendimento')
    `)
    // Um vídeo por vez por médico.
    this.schema.raw(`
      CREATE UNIQUE INDEX tele_pedidos_um_video_por_medico
        ON tele_pedidos (medico_id)
        WHERE modalidade = 'video' AND status IN ('aceito', 'pago', 'em_atendimento')
    `)

    // ------------------------------------------------------ tele_consentimentos
    this.schema.createTable('tele_consentimentos', (table) => {
      table.bigIncrements('id')
      table.integer('pedido_id').unsigned().notNullable().references('id').inTable('tele_pedidos').onDelete('RESTRICT')
      table.string('tipo', 14).notNullable()
      table.string('versao', 20).notNullable()
      table.timestamp('aceito_em', { useTz: true }).notNullable().defaultTo(this.now())
      table.string('ip_hash', 64).nullable()
      table.unique(['pedido_id', 'tipo'], { indexName: 'tele_consentimentos_unq' })
    })
    this.schema.raw(`
      ALTER TABLE tele_consentimentos
        ADD CONSTRAINT tele_consentimentos_tipo_chk
          CHECK (tipo IN ('telemedicina', 'dados_saude', 'ausencia', 'escuta_ia'))
    `)
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION tele_consentimentos_guarda() RETURNS trigger AS $$
      BEGIN
        NEW.aceito_em := now();
        IF EXISTS (SELECT 1 FROM tele_pedidos
                    WHERE id = NEW.pedido_id
                      AND status IN ('concluido', 'alarme', 'sem_medico', 'sem_pagamento',
                                     'cancelado', 'nao_atendido')) THEN
          RAISE EXCEPTION 'tele_consentimentos: pedido encerrado não recebe consentimento';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_consentimentos_guarda BEFORE INSERT ON tele_consentimentos
        FOR EACH ROW EXECUTE FUNCTION tele_consentimentos_guarda()
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_consentimentos_so_insere BEFORE UPDATE OR DELETE ON tele_consentimentos
        FOR EACH ROW EXECUTE FUNCTION plat_so_insere()
    `)

    // ------------------------------------------------------------ tele_ofertas
    this.schema.createTable('tele_ofertas', (table) => {
      table.bigIncrements('id')
      table.integer('pedido_id').unsigned().notNullable().references('id').inTable('tele_pedidos').onDelete('RESTRICT')
      table.integer('medico_id').unsigned().notNullable().references('id').inTable('tele_medicos').onDelete('RESTRICT')
      table.timestamp('criada_em', { useTz: true }).notNullable().defaultTo(this.now())
      /** WhatsApp: mesmos estados do document_envios (0035). Nulo = só painel. */
      table.string('wamid', 120).nullable()
      table.string('envio_status', 12).nullable()
      table.timestamp('painel_entregue_em', { useTz: true }).nullable()
      table.timestamp('vista_em', { useTz: true }).nullable()
      table.string('resposta', 8).nullable()
      table.timestamp('respondida_em', { useTz: true }).nullable()
      table.unique(['pedido_id', 'medico_id'], { indexName: 'tele_ofertas_pedido_medico_unq' })
      table.unique(['wamid'], { indexName: 'tele_ofertas_wamid_unq' })
      table.index(['medico_id', 'criada_em'], 'tele_ofertas_medico_idx')
    })
    this.schema.raw(`
      ALTER TABLE tele_ofertas
        ADD CONSTRAINT tele_ofertas_envio_chk CHECK (envio_status IS NULL OR envio_status IN (
          'criado', 'incerto', 'aceito', 'enviado', 'entregue', 'lido', 'erro_envio', 'falhou')),
        ADD CONSTRAINT tele_ofertas_resposta_chk
          CHECK (resposta IS NULL OR resposta IN ('aceitou', 'recusou', 'perdeu', 'expirou')),
        ADD CONSTRAINT tele_ofertas_respondida_chk
          CHECK ((resposta IS NULL) = (respondida_em IS NULL))
    `)
    // Um aceite por pedido.
    this.schema.raw(`
      CREATE UNIQUE INDEX tele_ofertas_um_aceite
        ON tele_ofertas (pedido_id) WHERE resposta = 'aceitou'
    `)
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION tele_ofertas_guarda() RETURNS trigger AS $$
      BEGIN
        IF TG_OP = 'INSERT' THEN
          IF NEW.resposta IS NOT NULL THEN
            RAISE EXCEPTION 'tele_ofertas: a oferta nasce sem resposta';
          END IF;
          IF NOT EXISTS (SELECT 1 FROM tele_pedidos WHERE id = NEW.pedido_id AND status = 'aberto') THEN
            RAISE EXCEPTION 'tele_ofertas: só pedido aberto é ofertado';
          END IF;
          IF NOT EXISTS (SELECT 1 FROM tele_medicos WHERE id = NEW.medico_id AND status = 'ativo') THEN
            RAISE EXCEPTION 'tele_ofertas: só médico ativo recebe oferta';
          END IF;
          RETURN NEW;
        END IF;
        IF NEW.pedido_id IS DISTINCT FROM OLD.pedido_id
           OR NEW.medico_id IS DISTINCT FROM OLD.medico_id
           OR NEW.criada_em IS DISTINCT FROM OLD.criada_em THEN
          RAISE EXCEPTION 'tele_ofertas: pedido e médico da oferta não mudam';
        END IF;
        IF OLD.resposta IS NOT NULL AND NEW.resposta IS DISTINCT FROM OLD.resposta THEN
          RAISE EXCEPTION 'tele_ofertas: a resposta (%) não muda', OLD.resposta;
        END IF;
        IF OLD.resposta IS NULL AND NEW.resposta IS NOT NULL THEN
          NEW.respondida_em := now();
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_ofertas_guarda BEFORE INSERT OR UPDATE ON tele_ofertas
        FOR EACH ROW EXECUTE FUNCTION tele_ofertas_guarda()
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_ofertas_nao_apaga BEFORE DELETE ON tele_ofertas
        FOR EACH ROW EXECUTE FUNCTION plat_nao_apaga()
    `)

    // ------------------------------------------------------------ tele_eventos
    this.schema.createTable('tele_eventos', (table) => {
      table.bigIncrements('id')
      table.integer('pedido_id').unsigned().notNullable().references('id').inTable('tele_pedidos').onDelete('RESTRICT')
      table.string('de', 16).nullable()
      table.string('para', 16).notNullable()
      table.string('ator_tipo', 8).notNullable()
      table.integer('ator_id').nullable()
      table.string('motivo', 300).nullable()
      /** Nunca conteúdo clínico, telefone ou nome. */
      table.jsonb('dados').nullable()
      table.timestamp('em', { useTz: true }).notNullable().defaultTo(this.now())
      table.index(['pedido_id', 'em'], 'tele_eventos_pedido_idx')
    })
    this.schema.raw(`
      ALTER TABLE tele_eventos
        ADD CONSTRAINT tele_eventos_ator_chk
          CHECK (ator_tipo IN ('paciente', 'medico', 'sistema', 'admin', 'efi'))
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_eventos_so_insere BEFORE UPDATE OR DELETE ON tele_eventos
        FOR EACH ROW EXECUTE FUNCTION plat_so_insere()
    `)

    // ------------------------------------------------------ tele_pedido_anexos
    this.schema.createTable('tele_pedido_anexos', (table) => {
      table.increments('id').notNullable()
      table.integer('pedido_id').unsigned().notNullable().references('id').inTable('tele_pedidos').onDelete('RESTRICT')
      table.string('chave_s3', 300).notNullable()
      table.string('mime', 12).notNullable()
      table.integer('bytes').notNullable()
      table.smallint('largura').nullable()
      table.smallint('altura').nullable()
      table.timestamp('criado_em', { useTz: true }).notNullable().defaultTo(this.now())
      /** Marcado quando o objeto é removido do S3 (pedido que terminou sem médico). */
      table.timestamp('apagado_em', { useTz: true }).nullable()
      table.unique(['chave_s3'], { indexName: 'tele_pedido_anexos_chave_unq' })
      table.index(['pedido_id'], 'tele_pedido_anexos_pedido_idx')
    })
    this.schema.raw(`
      ALTER TABLE tele_pedido_anexos
        ADD CONSTRAINT tele_pedido_anexos_mime_chk CHECK (mime IN ('image/jpeg', 'image/png', 'image/webp')),
        ADD CONSTRAINT tele_pedido_anexos_bytes_chk CHECK (bytes > 0 AND bytes <= 10485760)
    `)
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION tele_pedido_anexos_guarda() RETURNS trigger AS $$
      BEGIN
        IF TG_OP = 'INSERT' THEN
          IF NEW.apagado_em IS NOT NULL THEN
            RAISE EXCEPTION 'tele_pedido_anexos: anexo nasce presente';
          END IF;
          IF NOT EXISTS (SELECT 1 FROM tele_pedidos
                          WHERE id = NEW.pedido_id
                            AND status IN ('rascunho', 'aberto', 'aceito', 'pago', 'em_atendimento')) THEN
            RAISE EXCEPTION 'tele_pedido_anexos: o pedido não aceita mais anexo';
          END IF;
          IF (SELECT count(*) FROM tele_pedido_anexos
               WHERE pedido_id = NEW.pedido_id AND apagado_em IS NULL) >= 8 THEN
            RAISE EXCEPTION 'tele_pedido_anexos: limite de 8 fotos por pedido';
          END IF;
          RETURN NEW;
        END IF;
        IF (to_jsonb(NEW) - 'apagado_em') IS DISTINCT FROM (to_jsonb(OLD) - 'apagado_em')
           OR OLD.apagado_em IS NOT NULL OR NEW.apagado_em IS NULL THEN
          RAISE EXCEPTION 'tele_pedido_anexos: o anexo não muda; só pode ser marcado como apagado';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_pedido_anexos_guarda BEFORE INSERT OR UPDATE ON tele_pedido_anexos
        FOR EACH ROW EXECUTE FUNCTION tele_pedido_anexos_guarda()
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_pedido_anexos_nao_apaga BEFORE DELETE ON tele_pedido_anexos
        FOR EACH ROW EXECUTE FUNCTION plat_nao_apaga()
    `)

    // ------------------------------------------------ guarda do tele_pedidos
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION tele_pedidos_guarda() RETURNS trigger AS $$
      DECLARE
        ator text := nullif(current_setting('tele.ator_tipo', true), '');
        motivo text := nullif(btrim(coalesce(current_setting('tele.motivo', true), '')), '');
        m record;
        permitido boolean;
        modalidade_consulta text;
      BEGIN
        -- ------------------------------------------------------------ INSERT
        IF TG_OP = 'INSERT' THEN
          IF NEW.status <> 'rascunho' THEN
            RAISE EXCEPTION 'tele_pedidos: o pedido nasce em rascunho';
          END IF;
          IF NOT EXISTS (SELECT 1 FROM plat_pessoas
                          WHERE id = NEW.pessoa_id AND conta_id = NEW.conta_id AND ativo) THEN
            RAISE EXCEPTION 'tele_pedidos: a pessoa atendida não é desta conta';
          END IF;
          IF EXISTS (SELECT 1 FROM plat_contas WHERE id = NEW.conta_id AND bloqueada_em IS NOT NULL) THEN
            RAISE EXCEPTION 'tele_pedidos: conta bloqueada';
          END IF;
          RETURN NEW;
        END IF;

        -- ------------------------------------------------------------ UPDATE
        IF NEW.conta_id IS DISTINCT FROM OLD.conta_id
           OR NEW.codigo IS DISTINCT FROM OLD.codigo
           OR NEW.criado_em IS DISTINCT FROM OLD.criado_em THEN
          RAISE EXCEPTION 'tele_pedidos: conta, código e criação não mudam';
        END IF;

        -- Estado final: só aceita o apagamento da queixa (pedido sem médico).
        IF OLD.status IN ('concluido', 'alarme', 'sem_medico', 'sem_pagamento', 'cancelado', 'nao_atendido') THEN
          IF OLD.status IN ('alarme', 'sem_medico', 'sem_pagamento', 'cancelado')
             AND OLD.queixa IS NOT NULL AND NEW.queixa IS NULL
             AND (to_jsonb(NEW) - 'queixa' - 'queixa_apagada_em' - 'atualizado_em')
               = (to_jsonb(OLD) - 'queixa' - 'queixa_apagada_em' - 'atualizado_em') THEN
            NEW.queixa_apagada_em := now();
            NEW.atualizado_em := now();
            RETURN NEW;
          END IF;
          RAISE EXCEPTION 'tele_pedidos: pedido encerrado (%) não muda', OLD.status;
        END IF;

        IF NEW.queixa_apagada_em IS DISTINCT FROM OLD.queixa_apagada_em THEN
          RAISE EXCEPTION 'tele_pedidos: a queixa só é apagada em pedido encerrado sem médico';
        END IF;

        -- Depois de enviado, o que o paciente pediu e o que vai pagar não mudam.
        IF OLD.status <> 'rascunho' THEN
          IF NEW.modalidade IS DISTINCT FROM OLD.modalidade
             OR NEW.pessoa_id IS DISTINCT FROM OLD.pessoa_id
             OR NEW.especialidade IS DISTINCT FROM OLD.especialidade
             OR NEW.queixa IS DISTINCT FROM OLD.queixa
             OR NEW.preco_id IS DISTINCT FROM OLD.preco_id
             OR NEW.honorario_centavos IS DISTINCT FROM OLD.honorario_centavos
             OR NEW.taxa_centavos IS DISTINCT FROM OLD.taxa_centavos
             OR NEW.total_centavos IS DISTINCT FROM OLD.total_centavos
             OR NEW.enviado_em IS DISTINCT FROM OLD.enviado_em
             OR NEW.oferta_expira_em IS DISTINCT FROM OLD.oferta_expira_em THEN
            RAISE EXCEPTION 'tele_pedidos: pedido enviado não muda de valor, modalidade, pessoa, queixa nem prazo de oferta';
          END IF;
        ELSIF NEW.pessoa_id IS DISTINCT FROM OLD.pessoa_id
              AND NOT EXISTS (SELECT 1 FROM plat_pessoas
                               WHERE id = NEW.pessoa_id AND conta_id = NEW.conta_id AND ativo) THEN
          RAISE EXCEPTION 'tele_pedidos: a pessoa atendida não é desta conta';
        END IF;

        -- ------------------------------------------ mesma situação, sem passagem
        IF NEW.status = OLD.status THEN
          IF NEW.medico_id IS DISTINCT FROM OLD.medico_id
             OR NEW.clinic_id IS DISTINCT FROM OLD.clinic_id
             OR NEW.patient_id IS DISTINCT FROM OLD.patient_id
             OR NEW.appointment_id IS DISTINCT FROM OLD.appointment_id
             OR NEW.aceito_em IS DISTINCT FROM OLD.aceito_em
             OR NEW.pago_em IS DISTINCT FROM OLD.pago_em
             OR NEW.iniciado_em IS DISTINCT FROM OLD.iniciado_em
             OR NEW.encerrado_em IS DISTINCT FROM OLD.encerrado_em
             OR NEW.desfecho IS DISTINCT FROM OLD.desfecho
             OR NEW.pagamento_expira_em IS DISTINCT FROM OLD.pagamento_expira_em
             OR NEW.remarcado_para IS DISTINCT FROM OLD.remarcado_para
             OR NEW.remarcacoes IS DISTINCT FROM OLD.remarcacoes THEN
            RAISE EXCEPTION 'tele_pedidos: médico, consulta, marcos e remarcação só mudam numa passagem de estado';
          END IF;
          IF NEW.medico_entrou_em IS DISTINCT FROM OLD.medico_entrou_em
             OR NEW.paciente_entrou_em IS DISTINCT FROM OLD.paciente_entrou_em THEN
            IF OLD.status NOT IN ('pago', 'em_atendimento') THEN
              RAISE EXCEPTION 'tele_pedidos: entrada na sala só com o pedido pago ou em atendimento';
            END IF;
            IF (OLD.medico_entrou_em IS NOT NULL AND NEW.medico_entrou_em IS DISTINCT FROM OLD.medico_entrou_em)
               OR (OLD.paciente_entrou_em IS NOT NULL AND NEW.paciente_entrou_em IS DISTINCT FROM OLD.paciente_entrou_em) THEN
              RAISE EXCEPTION 'tele_pedidos: a hora de entrada na sala não muda';
            END IF;
          END IF;
          NEW.atualizado_em := now();
          RETURN NEW;
        END IF;

        -- --------------------------------------------------------- passagem
        permitido := CASE OLD.status
          WHEN 'rascunho' THEN NEW.status IN ('aberto', 'alarme', 'cancelado')
          WHEN 'aberto' THEN NEW.status IN ('aceito', 'sem_medico', 'cancelado')
          WHEN 'aceito' THEN NEW.status IN ('pago', 'sem_pagamento', 'cancelado')
          WHEN 'pago' THEN NEW.status IN ('em_atendimento', 'nao_atendido')
          WHEN 'em_atendimento' THEN NEW.status IN ('concluido', 'paciente_ausente', 'nao_atendido')
          WHEN 'paciente_ausente' THEN NEW.status IN ('pago', 'concluido', 'nao_atendido')
          ELSE false
        END;
        IF NOT permitido THEN
          RAISE EXCEPTION 'tele_pedidos: passagem proibida (% -> %)', OLD.status, NEW.status;
        END IF;

        -- Sair da averiguação é decisão de admin, com motivo.
        IF OLD.status = 'paciente_ausente' OR (OLD.status = 'em_atendimento' AND NEW.status = 'nao_atendido') THEN
          IF ator IS DISTINCT FROM 'admin' THEN
            RAISE EXCEPTION 'tele_pedidos: esta decisão é só de admin';
          END IF;
          IF motivo IS NULL OR length(motivo) < 5 THEN
            RAISE EXCEPTION 'tele_pedidos: decisão de admin exige motivo';
          END IF;
        END IF;

        IF NEW.status <> 'aceito' AND NEW.medico_id IS DISTINCT FROM OLD.medico_id THEN
          RAISE EXCEPTION 'tele_pedidos: o médico só entra no aceite';
        END IF;
        IF NEW.status <> 'pago'
           AND (NEW.appointment_id IS DISTINCT FROM OLD.appointment_id
                OR NEW.patient_id IS DISTINCT FROM OLD.patient_id) THEN
          RAISE EXCEPTION 'tele_pedidos: consulta e paciente só entram no pagamento';
        END IF;

        CASE NEW.status
        WHEN 'aberto' THEN
          IF NEW.preco_id IS NULL THEN
            RAISE EXCEPTION 'tele_pedidos: enviar exige o preço congelado';
          END IF;
          IF NEW.queixa IS NULL OR length(btrim(NEW.queixa)) < 10 THEN
            RAISE EXCEPTION 'tele_pedidos: enviar exige a queixa';
          END IF;
          IF NEW.oferta_expira_em IS NULL OR NEW.oferta_expira_em <= now() THEN
            RAISE EXCEPTION 'tele_pedidos: enviar exige prazo de oferta no futuro';
          END IF;
          IF (SELECT count(*) FROM tele_consentimentos
               WHERE pedido_id = NEW.id AND tipo IN ('telemedicina', 'dados_saude', 'ausencia')) < 3 THEN
            RAISE EXCEPTION 'tele_pedidos: enviar exige os consentimentos (telemedicina, dados de saúde, regra de ausência)';
          END IF;
          -- CPF de quem paga, antes do Pix (decisão de 19/12).
          IF NOT EXISTS (SELECT 1 FROM plat_pessoas
                          WHERE conta_id = NEW.conta_id AND titular AND cpf IS NOT NULL) THEN
            RAISE EXCEPTION 'tele_pedidos: enviar exige o CPF do titular da conta';
          END IF;
          NEW.enviado_em := now();

        WHEN 'alarme' THEN
          IF NEW.alarme_motivo IS NULL THEN
            RAISE EXCEPTION 'tele_pedidos: alarme exige o motivo';
          END IF;

        WHEN 'aceito' THEN
          IF OLD.oferta_expira_em <= now() THEN
            RAISE EXCEPTION 'tele_pedidos: oferta expirada';
          END IF;
          IF NEW.medico_id IS NULL THEN
            RAISE EXCEPTION 'tele_pedidos: aceite exige o médico';
          END IF;
          SELECT * INTO m FROM tele_medicos WHERE id = NEW.medico_id;
          IF m.status IS DISTINCT FROM 'ativo' THEN
            RAISE EXCEPTION 'tele_pedidos: só médico ativo aceita';
          END IF;
          IF (NEW.modalidade = 'video' AND NOT m.aceita_video)
             OR (NEW.modalidade = 'escrita' AND NOT m.aceita_escrita) THEN
            RAISE EXCEPTION 'tele_pedidos: o médico não atende esta modalidade';
          END IF;
          IF tele_chave_vigente(m.id) IS NULL THEN
            RAISE EXCEPTION 'tele_pedidos: o médico não tem chave Pix vigente';
          END IF;
          IF NOT EXISTS (SELECT 1 FROM tele_ofertas
                          WHERE pedido_id = NEW.id AND medico_id = NEW.medico_id AND resposta IS NULL) THEN
            RAISE EXCEPTION 'tele_pedidos: só aceita quem recebeu a oferta e ainda não respondeu';
          END IF;
          IF NEW.pagamento_expira_em IS NULL OR NEW.pagamento_expira_em <= now() THEN
            RAISE EXCEPTION 'tele_pedidos: aceite exige prazo de pagamento no futuro';
          END IF;
          NEW.clinic_id := m.clinic_id;
          NEW.aceito_em := now();

        WHEN 'sem_medico' THEN
          IF OLD.oferta_expira_em > now() THEN
            RAISE EXCEPTION 'tele_pedidos: a oferta ainda está no prazo';
          END IF;

        WHEN 'sem_pagamento' THEN
          IF OLD.pagamento_expira_em > now() THEN
            RAISE EXCEPTION 'tele_pedidos: o pagamento ainda está no prazo';
          END IF;

        WHEN 'cancelado' THEN
          NULL;

        WHEN 'pago' THEN
          IF OLD.status = 'paciente_ausente' THEN
            IF NEW.remarcado_para IS NULL OR NEW.remarcado_para <= now() THEN
              RAISE EXCEPTION 'tele_pedidos: remarcar exige data no futuro';
            END IF;
            IF NEW.remarcacoes IS DISTINCT FROM OLD.remarcacoes + 1 THEN
              RAISE EXCEPTION 'tele_pedidos: remarcar soma uma remarcação';
            END IF;
            IF NEW.appointment_id IS NOT DISTINCT FROM OLD.appointment_id THEN
              RAISE EXCEPTION 'tele_pedidos: remarcar exige nova consulta (a anterior fica como falta)';
            END IF;
            -- A averiguação não impede o paciente de pedir outra consulta. Se
            -- ele pediu, este pedido não volta a ficar vivo ao mesmo tempo.
            IF EXISTS (SELECT 1 FROM tele_pedidos
                        WHERE conta_id = NEW.conta_id AND id <> NEW.id
                          AND status IN ('aberto', 'aceito', 'pago', 'em_atendimento')) THEN
              RAISE EXCEPTION 'tele_pedidos: a conta tem outro pedido em andamento; conclua ou cancele antes de remarcar';
            END IF;
            NEW.medico_entrou_em := NULL;
            NEW.paciente_entrou_em := NULL;
            NEW.iniciado_em := NULL;
          ELSE
            NEW.pago_em := now();
          END IF;
          IF NEW.appointment_id IS NULL OR NEW.patient_id IS NULL THEN
            RAISE EXCEPTION 'tele_pedidos: pagamento exige consulta e paciente criados';
          END IF;
          modalidade_consulta := CASE NEW.modalidade WHEN 'video' THEN 'tele_on_demand' ELSE 'tele_assincrona' END;
          IF NOT EXISTS (SELECT 1 FROM patients
                          WHERE id = NEW.patient_id AND clinic_id = NEW.clinic_id
                            AND plat_pessoa_id = NEW.pessoa_id) THEN
            RAISE EXCEPTION 'tele_pedidos: o paciente não é a pessoa do pedido na clínica do médico';
          END IF;
          IF NOT EXISTS (SELECT 1 FROM appointments a
                           JOIN tele_medicos tm ON tm.id = NEW.medico_id
                          WHERE a.id = NEW.appointment_id
                            AND a.clinic_id = NEW.clinic_id
                            AND a.doctor_id = tm.user_id
                            AND a.patient_id = NEW.patient_id
                            AND a.origin = 'bula'
                            AND a.external_ref IS NOT NULL
                            AND a.modality = modalidade_consulta) THEN
            RAISE EXCEPTION 'tele_pedidos: a consulta não é deste médico, paciente e modalidade';
          END IF;

        WHEN 'em_atendimento' THEN
          NEW.iniciado_em := now();
          IF NEW.modalidade = 'video' AND NEW.medico_entrou_em IS NULL THEN
            NEW.medico_entrou_em := now();
          END IF;

        WHEN 'paciente_ausente' THEN
          IF NEW.modalidade <> 'video' THEN
            RAISE EXCEPTION 'tele_pedidos: ausência só existe no vídeo';
          END IF;
          IF NEW.paciente_entrou_em IS NOT NULL THEN
            RAISE EXCEPTION 'tele_pedidos: o paciente entrou na sala; não é ausência';
          END IF;
          IF NEW.medico_entrou_em IS NULL THEN
            RAISE EXCEPTION 'tele_pedidos: ausência exige o médico na sala';
          END IF;

        WHEN 'concluido' THEN
          IF OLD.status = 'em_atendimento' THEN
            IF NEW.desfecho IS NULL OR NEW.desfecho NOT IN ('resolvido', 'presencial') THEN
              RAISE EXCEPTION 'tele_pedidos: concluir exige o desfecho';
            END IF;
            IF NOT EXISTS (SELECT 1 FROM medical_records
                            WHERE appointment_id = NEW.appointment_id AND finalizado_em IS NOT NULL) THEN
              RAISE EXCEPTION 'tele_pedidos: concluir exige o prontuário finalizado';
            END IF;
          ELSE
            IF NEW.desfecho IS DISTINCT FROM 'ausencia_paciente' THEN
              RAISE EXCEPTION 'tele_pedidos: liberar por ausência usa o desfecho ausencia_paciente';
            END IF;
          END IF;

        WHEN 'nao_atendido' THEN
          NULL;
        END CASE;

        IF NEW.status IN ('concluido', 'alarme', 'sem_medico', 'sem_pagamento', 'cancelado', 'nao_atendido') THEN
          NEW.encerrado_em := now();
        END IF;
        NEW.atualizado_em := now();
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_pedidos_guarda BEFORE INSERT OR UPDATE ON tele_pedidos
        FOR EACH ROW EXECUTE FUNCTION tele_pedidos_guarda()
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_pedidos_nao_apaga BEFORE DELETE ON tele_pedidos
        FOR EACH ROW EXECUTE FUNCTION plat_nao_apaga()
    `)

    // Trilha e fechamento das ofertas, a cada mudança de estado.
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION tele_pedidos_trilha() RETURNS trigger AS $$
      DECLARE
        ator text := nullif(current_setting('tele.ator_tipo', true), '');
        ator_num text := nullif(current_setting('tele.ator_id', true), '');
        motivo text := nullif(btrim(coalesce(current_setting('tele.motivo', true), '')), '');
      BEGIN
        IF TG_OP = 'UPDATE' AND NEW.status = OLD.status THEN
          RETURN NULL;
        END IF;
        IF ator IS NULL OR ator NOT IN ('paciente', 'medico', 'sistema', 'admin', 'efi') THEN
          ator := 'sistema';
        END IF;
        INSERT INTO tele_eventos (pedido_id, de, para, ator_tipo, ator_id, motivo)
        VALUES (NEW.id,
                CASE WHEN TG_OP = 'UPDATE' THEN OLD.status END,
                NEW.status,
                ator,
                CASE WHEN ator_num ~ '^[0-9]{1,9}$' THEN ator_num::integer END,
                left(motivo, 300));

        IF TG_OP = 'UPDATE' AND OLD.status = 'aberto' THEN
          IF NEW.status = 'aceito' THEN
            UPDATE tele_ofertas
               SET resposta = CASE WHEN medico_id = NEW.medico_id THEN 'aceitou' ELSE 'perdeu' END
             WHERE pedido_id = NEW.id AND resposta IS NULL;
          ELSE
            UPDATE tele_ofertas SET resposta = 'expirou'
             WHERE pedido_id = NEW.id AND resposta IS NULL;
          END IF;
        END IF;
        RETURN NULL;
      END;
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_pedidos_trilha AFTER INSERT OR UPDATE ON tele_pedidos
        FOR EACH ROW EXECUTE FUNCTION tele_pedidos_trilha()
    `)

    // ------------------------------------------------------ ligações e índice
    this.schema.raw(`
      ALTER TABLE tele_medico_links
        ADD CONSTRAINT tele_medico_links_pedido_fk
          FOREIGN KEY (pedido_id) REFERENCES tele_pedidos (id) ON DELETE RESTRICT
    `)

    // Sob demanda não ocupa horário de agenda.
    this.schema.raw(`DROP INDEX IF EXISTS appointments_slot_unico`)
    this.schema.raw(`
      CREATE UNIQUE INDEX appointments_slot_unico
        ON appointments (doctor_id, scheduled_at)
        WHERE status NOT IN ('cancelled', 'expired', 'no_show')
          AND modality NOT IN ('tele_on_demand', 'tele_assincrona')
    `)
  }

  async down() {
    // Só volta se nenhuma consulta sob demanda disputar horário com outra.
    this.schema.raw(`DROP INDEX IF EXISTS appointments_slot_unico`)
    this.schema.raw(`
      CREATE UNIQUE INDEX appointments_slot_unico
        ON appointments (doctor_id, scheduled_at)
        WHERE status NOT IN ('cancelled', 'expired', 'no_show')
    `)

    this.schema.raw(`ALTER TABLE tele_medico_links DROP CONSTRAINT IF EXISTS tele_medico_links_pedido_fk`)
    this.schema.dropTableIfExists('tele_pedido_anexos')
    this.schema.dropTableIfExists('tele_eventos')
    this.schema.dropTableIfExists('tele_ofertas')
    this.schema.dropTableIfExists('tele_consentimentos')
    this.schema.dropTableIfExists('tele_pedidos')
    this.schema.raw('DROP FUNCTION IF EXISTS tele_pedidos_trilha()')
    this.schema.raw('DROP FUNCTION IF EXISTS tele_pedidos_guarda()')
    this.schema.raw('DROP FUNCTION IF EXISTS tele_pedido_anexos_guarda()')
    this.schema.raw('DROP FUNCTION IF EXISTS tele_ofertas_guarda()')
    this.schema.raw('DROP FUNCTION IF EXISTS tele_consentimentos_guarda()')
  }
}
