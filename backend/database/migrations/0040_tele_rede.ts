import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Consulta avulsa, etapa 1 (19/12/2026): a rede de médicos que atende a
 * demanda do bula, o preço e o plano `portal`.
 *
 * 1. Plano `portal` em clinics.plan: a clínica-casca do médico avulso (quem
 *    não assina o med.bula). Ele só usa o sistema para a demanda do bula.
 *    Isso é trava de BANCO, não de menu:
 *     - consulta em clínica portal só com origin = 'bula', external_ref e
 *       modalidade sob demanda;
 *     - paciente em clínica portal só com plat_pessoa_id;
 *     - clínica portal tem um usuário só, e ele é médico;
 *     - uma clínica só vira portal se já couber nessas regras.
 *    Sair do portal (assinar o Consultório) é só trocar o plano: o histórico
 *    já está na clínica dele.
 *
 * 2. patients.plat_pessoa_id: liga o paciente da clínica à pessoa da conta da
 *    plataforma (0039). Nulo para paciente do consultório.
 *
 * 3. tele_convites: convite e funil de entrada do médico.
 *
 * 4. tele_medicos: a participação do médico na rede (1:1 com users). Só fica
 *    `ativo` com aprovação manual, termos aceitos, ao menos uma modalidade,
 *    CRM verificado (0030) e chave Pix vigente. Se o CRM perder a
 *    verificação, o médico é pausado sozinho.
 *
 * 5. tele_medico_chaves: chave Pix de recebimento, com histórico. Chave
 *    nunca é editada: troca é linha nova. A PRIMEIRA chave vale assim que é
 *    validada; uma TROCA só passa a valer 24 h depois da validação. Esse
 *    freio (o ponto clássico de fraude por conta invadida) é calculado pelo
 *    gatilho, não pela aplicação.
 *
 * 6. tele_medico_links: link assinado do médico avulso (cadastro, aceitar,
 *    atender, painel). Só o hash é guardado.
 *
 * 7. tele_precos: honorário e taxa de serviço por modalidade, em centavos,
 *    DOIS VALORES FIXOS (nunca percentual: percentual sobre a consulta é o
 *    que se lê como retenção de honorário). Só recebe linha nova; o preço
 *    vigente é o de maior vigente_desde já alcançado. O pedido congela os
 *    valores na criação (0041).
 */
export default class extends BaseSchema {
  async up() {
    // ------------------------------------------------------------------ 1, 2
    this.schema.raw(`ALTER TABLE clinics DROP CONSTRAINT IF EXISTS clinics_plan_check`)
    this.schema.raw(`
      ALTER TABLE clinics
        ADD CONSTRAINT clinics_plan_check CHECK (plan IN ('consultorio', 'clinica', 'portal'))
    `)

    this.schema.alterTable('patients', (table) => {
      table.integer('plat_pessoa_id').unsigned().nullable().references('id').inTable('plat_pessoas').onDelete('RESTRICT')
    })
    this.schema.raw(`
      CREATE UNIQUE INDEX patients_plat_pessoa_unq
        ON patients (clinic_id, plat_pessoa_id) WHERE plat_pessoa_id IS NOT NULL
    `)

    this.schema.raw(`
      CREATE OR REPLACE FUNCTION clinica_e_portal(cid integer) RETURNS boolean AS $$
        SELECT EXISTS (SELECT 1 FROM clinics WHERE id = cid AND plan = 'portal')
      $$ LANGUAGE sql STABLE
    `)

    this.schema.raw(`
      CREATE OR REPLACE FUNCTION appointments_escopo_portal() RETURNS trigger AS $$
      BEGIN
        IF clinica_e_portal(NEW.clinic_id) THEN
          IF NEW.origin <> 'bula' OR NEW.external_ref IS NULL
             OR NEW.modality NOT IN ('tele_on_demand', 'tele_assincrona') THEN
            RAISE EXCEPTION 'plano portal: esta clínica só atende consulta vinda do bula';
          END IF;
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER appointments_escopo_portal BEFORE INSERT OR UPDATE ON appointments
        FOR EACH ROW EXECUTE FUNCTION appointments_escopo_portal()
    `)

    this.schema.raw(`
      CREATE OR REPLACE FUNCTION patients_escopo_portal() RETURNS trigger AS $$
      BEGIN
        IF NEW.plat_pessoa_id IS NULL AND clinica_e_portal(NEW.clinic_id) THEN
          RAISE EXCEPTION 'plano portal: esta clínica só recebe paciente vindo do bula';
        END IF;
        IF TG_OP = 'UPDATE' AND OLD.plat_pessoa_id IS NOT NULL
           AND NEW.plat_pessoa_id IS DISTINCT FROM OLD.plat_pessoa_id THEN
          RAISE EXCEPTION 'patients: o vínculo com a pessoa da plataforma não muda';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER patients_escopo_portal BEFORE INSERT OR UPDATE ON patients
        FOR EACH ROW EXECUTE FUNCTION patients_escopo_portal()
    `)

    this.schema.raw(`
      CREATE OR REPLACE FUNCTION users_escopo_portal() RETURNS trigger AS $$
      BEGIN
        IF NEW.clinic_id IS NOT NULL AND clinica_e_portal(NEW.clinic_id) THEN
          IF NEW.role <> 'doctor' THEN
            RAISE EXCEPTION 'plano portal: a clínica do médico avulso só tem o próprio médico';
          END IF;
          IF EXISTS (SELECT 1 FROM users WHERE clinic_id = NEW.clinic_id AND id <> NEW.id) THEN
            RAISE EXCEPTION 'plano portal: a clínica do médico avulso tem um usuário só';
          END IF;
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER users_escopo_portal BEFORE INSERT OR UPDATE OF clinic_id, role ON users
        FOR EACH ROW EXECUTE FUNCTION users_escopo_portal()
    `)

    this.schema.raw(`
      CREATE OR REPLACE FUNCTION clinics_vira_portal() RETURNS trigger AS $$
      BEGIN
        IF NEW.plan = 'portal' AND OLD.plan <> 'portal' THEN
          IF EXISTS (SELECT 1 FROM appointments
                      WHERE clinic_id = NEW.id
                        AND (origin <> 'bula' OR external_ref IS NULL
                             OR modality NOT IN ('tele_on_demand', 'tele_assincrona'))) THEN
            RAISE EXCEPTION 'plano portal: a clínica tem consulta que não veio do bula';
          END IF;
          IF EXISTS (SELECT 1 FROM patients WHERE clinic_id = NEW.id AND plat_pessoa_id IS NULL) THEN
            RAISE EXCEPTION 'plano portal: a clínica tem paciente que não veio do bula';
          END IF;
          IF EXISTS (SELECT 1 FROM users WHERE clinic_id = NEW.id AND role <> 'doctor')
             OR (SELECT count(*) FROM users WHERE clinic_id = NEW.id) > 1 THEN
            RAISE EXCEPTION 'plano portal: a clínica precisa ter só o médico';
          END IF;
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER clinics_vira_portal BEFORE UPDATE OF plan ON clinics
        FOR EACH ROW EXECUTE FUNCTION clinics_vira_portal()
    `)

    // --------------------------------------------------------------------- 3
    this.schema.createTable('tele_convites', (table) => {
      table.increments('id').notNullable()
      table.string('token_hash', 64).notNullable()
      table.string('nome', 200).notNullable()
      table.string('crm', 30).notNullable()
      table.string('crm_uf', 2).notNullable()
      table.string('celular', 13).nullable()
      table.string('email', 254).nullable()
      /** De onde o nome veio (ex.: 'bula:perfil:123'). Só referência. */
      table.string('origem', 80).nullable()
      /** Onda do convite: 0 = piloto. */
      table.smallint('onda').notNullable().defaultTo(0)
      table.string('canal', 10).nullable()
      table.timestamp('enviado_em', { useTz: true }).nullable()
      table.timestamp('aberto_em', { useTz: true }).nullable()
      table.integer('user_id').unsigned().nullable().references('id').inTable('users').onDelete('RESTRICT')
      table.timestamp('expira_em', { useTz: true }).notNullable()
      table.integer('criado_por').unsigned().nullable().references('id').inTable('users').onDelete('RESTRICT')
      table.timestamp('criado_em', { useTz: true }).notNullable().defaultTo(this.now())
      table.unique(['token_hash'], { indexName: 'tele_convites_token_unq' })
      table.index(['crm_uf', 'crm'], 'tele_convites_crm_idx')
      table.index(['onda', 'enviado_em'], 'tele_convites_onda_idx')
    })
    this.schema.raw(`
      ALTER TABLE tele_convites
        ADD CONSTRAINT tele_convites_canal_chk
          CHECK (canal IS NULL OR canal IN ('whatsapp', 'email', 'pessoal')),
        ADD CONSTRAINT tele_convites_celular_chk
          CHECK (celular IS NULL OR celular ~ '^55[1-9][0-9]9[0-9]{8}$'),
        ADD CONSTRAINT tele_convites_onda_chk CHECK (onda >= 0)
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_convites_nao_apaga BEFORE DELETE ON tele_convites
        FOR EACH ROW EXECUTE FUNCTION plat_nao_apaga()
    `)

    // --------------------------------------------------------------------- 4
    this.schema.createTable('tele_medicos', (table) => {
      table.increments('id').notNullable()
      table.integer('user_id').unsigned().notNullable().references('id').inTable('users').onDelete('RESTRICT')
      table.integer('clinic_id').unsigned().notNullable().references('id').inTable('clinics').onDelete('RESTRICT')
      table.integer('convite_id').unsigned().nullable().references('id').inTable('tele_convites').onDelete('RESTRICT')
      table.string('status', 12).notNullable().defaultTo('cadastro')
      table.timestamp('aprovado_em', { useTz: true }).nullable()
      table.integer('aprovado_por').unsigned().nullable().references('id').inTable('users').onDelete('RESTRICT')
      table.timestamp('removido_em', { useTz: true }).nullable()
      table.string('removido_motivo', 300).nullable()
      table.boolean('aceita_video').notNullable().defaultTo(false)
      table.boolean('aceita_escrita').notNullable().defaultTo(false)
      /** Códigos de especialidade (lista do CFM) em que aceita pedido. Nulo = as de users.especialidades. */
      table.jsonb('atende_especialidades').nullable()
      table.string('termos_versao', 20).nullable()
      table.timestamp('termos_aceitos_em', { useTz: true }).nullable()
      /** Nulo = o padrão da plataforma (configuracoes). */
      table.string('modo_repasse', 10).nullable()
      /** Disponível para receber oferta até esta hora. O painel renova; o botão do WhatsApp dá um prazo. */
      table.timestamp('disponivel_ate', { useTz: true }).nullable()
      table.timestamp('presenca_em', { useTz: true }).nullable()
      table.timestamp('criado_em', { useTz: true }).notNullable().defaultTo(this.now())
      table.timestamp('atualizado_em', { useTz: true }).nullable()
      table.unique(['user_id'], { indexName: 'tele_medicos_user_unq' })
      table.index(['status', 'disponivel_ate'], 'tele_medicos_disponiveis_idx')
    })
    this.schema.raw(`
      ALTER TABLE tele_medicos
        ADD CONSTRAINT tele_medicos_status_chk
          CHECK (status IN ('convidado', 'cadastro', 'em_analise', 'ativo', 'pausado', 'removido')),
        ADD CONSTRAINT tele_medicos_modo_repasse_chk
          CHECK (modo_repasse IS NULL OR modo_repasse IN ('imediato', 'semanal', 'mensal')),
        ADD CONSTRAINT tele_medicos_aprovacao_chk
          CHECK ((aprovado_em IS NULL) = (aprovado_por IS NULL)),
        ADD CONSTRAINT tele_medicos_termos_chk
          CHECK ((termos_aceitos_em IS NULL) = (termos_versao IS NULL)),
        ADD CONSTRAINT tele_medicos_ativo_chk
          CHECK (status <> 'ativo'
                 OR (aprovado_em IS NOT NULL AND termos_aceitos_em IS NOT NULL
                     AND (aceita_video OR aceita_escrita))),
        ADD CONSTRAINT tele_medicos_removido_chk
          CHECK ((status = 'removido') = (removido_em IS NOT NULL)),
        ADD CONSTRAINT tele_medicos_disponivel_chk
          CHECK (disponivel_ate IS NULL OR status = 'ativo')
    `)

    // --------------------------------------------------------------------- 5
    this.schema.createTable('tele_medico_chaves', (table) => {
      table.increments('id').notNullable()
      table.integer('medico_id').unsigned().notNullable().references('id').inTable('tele_medicos').onDelete('RESTRICT')
      table.string('chave', 140).notNullable()
      table.string('tipo', 10).notNullable()
      /** O que o banco do recebedor devolveu no envio de teste, já mascarado (***.123.456-**). */
      table.string('titular_doc_mascarado', 20).nullable()
      table.timestamp('validada_em', { useTz: true }).nullable()
      /** End-to-end do envio de teste que validou a chave. */
      table.string('validacao_e2e', 40).nullable()
      /** A partir de quando esta chave recebe repasse. Calculado pelo gatilho. */
      table.timestamp('vigente_desde', { useTz: true }).nullable()
      /** Chave descartada ou revogada. Não volta. */
      table.timestamp('substituida_em', { useTz: true }).nullable()
      table.integer('criado_por').unsigned().nullable().references('id').inTable('users').onDelete('RESTRICT')
      table.timestamp('criado_em', { useTz: true }).notNullable().defaultTo(this.now())
      table.unique(['validacao_e2e'], { indexName: 'tele_medico_chaves_e2e_unq' })
      table.index(['medico_id', 'vigente_desde'], 'tele_medico_chaves_vigencia_idx')
    })
    this.schema.raw(`
      ALTER TABLE tele_medico_chaves
        ADD CONSTRAINT tele_medico_chaves_tipo_chk
          CHECK (tipo IN ('cpf', 'cnpj', 'email', 'celular', 'aleatoria')),
        ADD CONSTRAINT tele_medico_chaves_formato_chk CHECK (
          (tipo = 'cpf' AND chave ~ '^[0-9]{11}$')
          OR (tipo = 'cnpj' AND chave ~ '^[0-9]{14}$')
          OR (tipo = 'celular' AND chave ~ '^\\+55[1-9][0-9]9[0-9]{8}$')
          OR (tipo = 'email' AND chave ~ '^[^@[:space:]]+@[^@[:space:]]+\\.[^@[:space:]]+$' AND chave = lower(chave))
          OR (tipo = 'aleatoria' AND chave ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
        ),
        ADD CONSTRAINT tele_medico_chaves_validacao_chk
          CHECK ((validada_em IS NULL) = (vigente_desde IS NULL)
                 AND (validada_em IS NULL) = (validacao_e2e IS NULL)),
        ADD CONSTRAINT tele_medico_chaves_vigencia_chk
          CHECK (vigente_desde IS NULL OR vigente_desde >= validada_em)
    `)
    // Uma chave aguardando validação por médico.
    this.schema.raw(`
      CREATE UNIQUE INDEX tele_medico_chaves_uma_pendente
        ON tele_medico_chaves (medico_id) WHERE validada_em IS NULL AND substituida_em IS NULL
    `)

    this.schema.raw(`
      CREATE OR REPLACE FUNCTION tele_chave_vigente(mid integer) RETURNS integer AS $$
        SELECT id FROM tele_medico_chaves
         WHERE medico_id = mid
           AND validada_em IS NOT NULL
           AND substituida_em IS NULL
           AND vigente_desde <= now()
         ORDER BY vigente_desde DESC, id DESC
         LIMIT 1
      $$ LANGUAGE sql STABLE
    `)

    this.schema.raw(`
      CREATE OR REPLACE FUNCTION tele_medico_chaves_guarda() RETURNS trigger AS $$
      DECLARE
        cpf_medico text;
      BEGIN
        IF TG_OP = 'INSERT' THEN
          IF NEW.validada_em IS NOT NULL OR NEW.vigente_desde IS NOT NULL
             OR NEW.validacao_e2e IS NOT NULL OR NEW.substituida_em IS NOT NULL THEN
            RAISE EXCEPTION 'tele_medico_chaves: a chave nasce sem validação';
          END IF;
          IF NEW.tipo = 'cpf' THEN
            SELECT regexp_replace(coalesce(u.cpf, ''), '[^0-9]', '', 'g') INTO cpf_medico
              FROM tele_medicos m JOIN users u ON u.id = m.user_id
             WHERE m.id = NEW.medico_id;
            IF cpf_medico IS DISTINCT FROM NEW.chave THEN
              RAISE EXCEPTION 'tele_medico_chaves: chave CPF diferente do CPF do médico';
            END IF;
          END IF;
          RETURN NEW;
        END IF;

        IF NEW.medico_id IS DISTINCT FROM OLD.medico_id
           OR NEW.chave IS DISTINCT FROM OLD.chave
           OR NEW.tipo IS DISTINCT FROM OLD.tipo
           OR NEW.criado_por IS DISTINCT FROM OLD.criado_por
           OR NEW.criado_em IS DISTINCT FROM OLD.criado_em THEN
          RAISE EXCEPTION 'tele_medico_chaves: chave não é editada (troca é linha nova)';
        END IF;
        IF OLD.substituida_em IS NOT NULL THEN
          RAISE EXCEPTION 'tele_medico_chaves: chave substituída não muda mais';
        END IF;

        IF OLD.validada_em IS NOT NULL THEN
          IF NEW.validada_em IS DISTINCT FROM OLD.validada_em
             OR NEW.vigente_desde IS DISTINCT FROM OLD.vigente_desde
             OR NEW.validacao_e2e IS DISTINCT FROM OLD.validacao_e2e
             OR NEW.titular_doc_mascarado IS DISTINCT FROM OLD.titular_doc_mascarado THEN
            RAISE EXCEPTION 'tele_medico_chaves: a validação não muda';
          END IF;
        ELSIF NEW.validada_em IS NOT NULL THEN
          IF NEW.validacao_e2e IS NULL THEN
            RAISE EXCEPTION 'tele_medico_chaves: validação exige o e2e do envio de teste';
          END IF;
          -- A hora da validação é a do banco: não dá para datar para trás e
          -- escapar da espera.
          NEW.validada_em := now();
          IF EXISTS (SELECT 1 FROM tele_medico_chaves
                      WHERE medico_id = NEW.medico_id AND id <> NEW.id
                        AND validada_em IS NOT NULL AND substituida_em IS NULL) THEN
            NEW.vigente_desde := NEW.validada_em + interval '24 hours';
          ELSE
            NEW.vigente_desde := NEW.validada_em;
          END IF;
        ELSIF NEW.vigente_desde IS NOT NULL OR NEW.validacao_e2e IS NOT NULL THEN
          RAISE EXCEPTION 'tele_medico_chaves: vigência só com validação';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_medico_chaves_guarda BEFORE INSERT OR UPDATE ON tele_medico_chaves
        FOR EACH ROW EXECUTE FUNCTION tele_medico_chaves_guarda()
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_medico_chaves_nao_apaga BEFORE DELETE ON tele_medico_chaves
        FOR EACH ROW EXECUTE FUNCTION plat_nao_apaga()
    `)

    // Guarda do tele_medicos (depende de tele_chave_vigente).
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION tele_medicos_guarda() RETURNS trigger AS $$
      DECLARE
        u record;
      BEGIN
        IF TG_OP = 'UPDATE' THEN
          IF NEW.user_id IS DISTINCT FROM OLD.user_id
             OR NEW.clinic_id IS DISTINCT FROM OLD.clinic_id
             OR NEW.criado_em IS DISTINCT FROM OLD.criado_em THEN
            RAISE EXCEPTION 'tele_medicos: médico e clínica não mudam';
          END IF;
          IF OLD.status = 'removido' AND NEW.status NOT IN ('removido', 'em_analise') THEN
            RAISE EXCEPTION 'tele_medicos: médico removido só volta por nova análise';
          END IF;
          NEW.atualizado_em := now();
        END IF;

        SELECT role, clinic_id, crm_verificado_em, is_active INTO u FROM users WHERE id = NEW.user_id;
        IF u.role IS DISTINCT FROM 'doctor' THEN
          RAISE EXCEPTION 'tele_medicos: o usuário não é médico';
        END IF;
        IF u.clinic_id IS DISTINCT FROM NEW.clinic_id THEN
          RAISE EXCEPTION 'tele_medicos: a clínica não é a do médico';
        END IF;

        IF NEW.status = 'ativo' AND (TG_OP = 'INSERT' OR OLD.status <> 'ativo') THEN
          IF u.crm_verificado_em IS NULL THEN
            RAISE EXCEPTION 'tele_medicos: ativação exige CRM verificado';
          END IF;
          IF NOT u.is_active THEN
            RAISE EXCEPTION 'tele_medicos: ativação exige usuário ativo';
          END IF;
          IF tele_chave_vigente(NEW.id) IS NULL THEN
            RAISE EXCEPTION 'tele_medicos: ativação exige chave Pix validada e vigente';
          END IF;
        END IF;

        IF NEW.status = 'removido' AND NEW.removido_em IS NULL THEN
          NEW.removido_em := now();
        ELSIF NEW.status <> 'removido' THEN
          NEW.removido_em := NULL;
          NEW.removido_motivo := NULL;
        END IF;
        IF NEW.status <> 'ativo' THEN
          NEW.disponivel_ate := NULL;
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_medicos_guarda BEFORE INSERT OR UPDATE ON tele_medicos
        FOR EACH ROW EXECUTE FUNCTION tele_medicos_guarda()
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_medicos_nao_apaga BEFORE DELETE ON tele_medicos
        FOR EACH ROW EXECUTE FUNCTION plat_nao_apaga()
    `)

    // CRM perdeu a verificação (a 0030 zera quando o CRM muda) ou o usuário
    // foi desativado: o médico sai da fila de ofertas na hora.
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
    this.schema.raw(`
      CREATE TRIGGER users_pausa_tele_medico AFTER UPDATE ON users
        FOR EACH ROW EXECUTE FUNCTION users_pausa_tele_medico()
    `)

    // --------------------------------------------------------------------- 6
    this.schema.createTable('tele_medico_links', (table) => {
      table.bigIncrements('id')
      table.integer('medico_id').unsigned().notNullable().references('id').inTable('tele_medicos').onDelete('RESTRICT')
      table.string('token_hash', 64).notNullable()
      table.string('finalidade', 12).notNullable()
      /** Preenchido nos links de oferta e de atendimento. A chave estrangeira entra na 0041. */
      table.integer('pedido_id').unsigned().nullable()
      table.timestamp('expira_em', { useTz: true }).notNullable()
      table.timestamp('usado_em', { useTz: true }).nullable()
      table.timestamp('criado_em', { useTz: true }).notNullable().defaultTo(this.now())
      table.unique(['token_hash'], { indexName: 'tele_medico_links_token_unq' })
      table.index(['medico_id', 'finalidade'], 'tele_medico_links_medico_idx')
    })
    this.schema.raw(`
      ALTER TABLE tele_medico_links
        ADD CONSTRAINT tele_medico_links_finalidade_chk
          CHECK (finalidade IN ('cadastro', 'oferta', 'atendimento', 'painel')),
        ADD CONSTRAINT tele_medico_links_pedido_chk
          CHECK ((finalidade IN ('oferta', 'atendimento')) = (pedido_id IS NOT NULL)),
        ADD CONSTRAINT tele_medico_links_validade_chk CHECK (expira_em > criado_em)
    `)

    // --------------------------------------------------------------------- 7
    this.schema.createTable('tele_precos', (table) => {
      table.increments('id').notNullable()
      table.string('modalidade', 8).notNullable()
      table.integer('honorario_centavos').notNullable()
      table.integer('taxa_centavos').notNullable()
      table.timestamp('vigente_desde', { useTz: true }).notNullable().defaultTo(this.now())
      table.integer('criado_por').unsigned().notNullable().references('id').inTable('users').onDelete('RESTRICT')
      table.timestamp('criado_em', { useTz: true }).notNullable().defaultTo(this.now())
      table.index(['modalidade', 'vigente_desde'], 'tele_precos_vigencia_idx')
    })
    this.schema.raw(`
      ALTER TABLE tele_precos
        ADD CONSTRAINT tele_precos_modalidade_chk CHECK (modalidade IN ('video', 'escrita')),
        ADD CONSTRAINT tele_precos_honorario_chk CHECK (honorario_centavos > 0),
        ADD CONSTRAINT tele_precos_taxa_chk CHECK (taxa_centavos >= 0)
    `)
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION tele_precos_guarda() RETURNS trigger AS $$
      BEGIN
        NEW.criado_em := now();
        -- Preço não nasce valendo para trás.
        IF NEW.vigente_desde < now() - interval '1 minute' THEN
          RAISE EXCEPTION 'tele_precos: vigência não pode começar no passado';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_precos_guarda BEFORE INSERT ON tele_precos
        FOR EACH ROW EXECUTE FUNCTION tele_precos_guarda()
    `)
    this.schema.raw(`
      CREATE TRIGGER tele_precos_so_insere BEFORE UPDATE OR DELETE ON tele_precos
        FOR EACH ROW EXECUTE FUNCTION plat_so_insere()
    `)
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION tele_preco_vigente(mod text) RETURNS integer AS $$
        SELECT id FROM tele_precos
         WHERE modalidade = mod AND vigente_desde <= now()
         ORDER BY vigente_desde DESC, id DESC
         LIMIT 1
      $$ LANGUAGE sql STABLE
    `)
  }

  async down() {
    // Voltar exige que não exista clínica portal: nada é convertido em silêncio.
    this.schema.raw(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM clinics WHERE plan = 'portal') THEN
          RAISE EXCEPTION 'há clínica no plano portal: troque o plano antes de desfazer a 0040';
        END IF;
      END $$
    `)

    this.schema.raw('DROP FUNCTION IF EXISTS tele_preco_vigente(text)')
    this.schema.dropTableIfExists('tele_precos')
    this.schema.raw('DROP FUNCTION IF EXISTS tele_precos_guarda()')
    this.schema.dropTableIfExists('tele_medico_links')

    this.schema.raw('DROP TRIGGER IF EXISTS users_pausa_tele_medico ON users')
    this.schema.raw('DROP FUNCTION IF EXISTS users_pausa_tele_medico()')
    this.schema.dropTableIfExists('tele_medico_chaves')
    this.schema.dropTableIfExists('tele_medicos')
    this.schema.raw('DROP FUNCTION IF EXISTS tele_medicos_guarda()')
    this.schema.raw('DROP FUNCTION IF EXISTS tele_medico_chaves_guarda()')
    this.schema.raw('DROP FUNCTION IF EXISTS tele_chave_vigente(integer)')
    this.schema.dropTableIfExists('tele_convites')

    this.schema.raw('DROP TRIGGER IF EXISTS clinics_vira_portal ON clinics')
    this.schema.raw('DROP FUNCTION IF EXISTS clinics_vira_portal()')
    this.schema.raw('DROP TRIGGER IF EXISTS users_escopo_portal ON users')
    this.schema.raw('DROP FUNCTION IF EXISTS users_escopo_portal()')
    this.schema.raw('DROP TRIGGER IF EXISTS patients_escopo_portal ON patients')
    this.schema.raw('DROP FUNCTION IF EXISTS patients_escopo_portal()')
    this.schema.raw('DROP TRIGGER IF EXISTS appointments_escopo_portal ON appointments')
    this.schema.raw('DROP FUNCTION IF EXISTS appointments_escopo_portal()')
    this.schema.raw('DROP FUNCTION IF EXISTS clinica_e_portal(integer)')

    this.schema.raw('DROP INDEX IF EXISTS patients_plat_pessoa_unq')
    this.schema.alterTable('patients', (table) => {
      table.dropColumn('plat_pessoa_id')
    })

    this.schema.raw(`ALTER TABLE clinics DROP CONSTRAINT IF EXISTS clinics_plan_check`)
    this.schema.raw(`
      ALTER TABLE clinics
        ADD CONSTRAINT clinics_plan_check CHECK (plan IN ('consultorio', 'clinica'))
    `)
  }
}
