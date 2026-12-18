import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Assinatura do dia: o médico aprova uma vez no aplicativo do certificado e as
 * assinaturas seguintes saem sem novo QR code (escopo signature_session do
 * padrão ICP-Brasil, DOC-ICP-17.01).
 *
 * O token guardado aqui assina documento em nome do médico. Por isso as travas
 * ficam no banco, e não só no código:
 *  - uma autorização ativa por médico;
 *  - ativa tem token cifrado, encerrada não tem (o token é apagado ao encerrar);
 *  - encerrada não volta, não muda e não é apagada; o prazo nunca aumenta;
 *  - sair do sistema, trocar a senha, desativar o usuário ou mexer em CRM, CPF
 *    ou papel encerra na hora, por gatilho, qualquer que seja o caminho;
 *  - cada assinatura (com ou sem a autorização do dia) vai para signature_log,
 *    que não aceita alteração nem exclusão.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('signature_authorizations', (table) => {
      table.uuid('id').primary().defaultTo(this.raw('gen_random_uuid()'))
      table
        .integer('user_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('users')
        .onDelete('RESTRICT')
      table.string('provider', 30).notNullable()
      // Cifrado com a APP_KEY. Nunca sai do servidor e some ao encerrar.
      table.text('token_cifrado').nullable()
      // Login (auth_access_tokens.id) em que o médico aprovou. Só esse login usa.
      table.integer('login_token_id').notNullable()
      table.timestamp('expira_em').notNullable()
      table.timestamp('ultima_atividade_em').notNullable()
      table.timestamp('ultimo_uso_em').nullable()
      table.integer('assinaturas').notNullable().defaultTo(0)
      table.string('ip', 45).nullable()
      table.string('user_agent', 255).nullable()
      table.timestamp('encerrada_em').nullable()
      table.string('motivo_encerramento', 30).nullable()
      table.timestamp('created_at').notNullable().defaultTo(this.now())
      table.index(['user_id', 'created_at'])
    })

    this.schema.raw(`
      ALTER TABLE signature_authorizations
        ADD CONSTRAINT signature_authorizations_motivo_chk CHECK (
          motivo_encerramento IS NULL OR motivo_encerramento IN (
            'medico', 'logout', 'expirada', 'inatividade', 'substituida',
            'senha_alterada', 'usuario_desativado', 'cadastro_alterado', 'recusada_provedor'
          )
        ),
        ADD CONSTRAINT signature_authorizations_encerrada_chk CHECK (
          (encerrada_em IS NULL) = (motivo_encerramento IS NULL)
        ),
        ADD CONSTRAINT signature_authorizations_token_chk CHECK (
          (encerrada_em IS NULL) = (token_cifrado IS NOT NULL)
        ),
        ADD CONSTRAINT signature_authorizations_assinaturas_chk CHECK (assinaturas >= 0)
    `)
    this.schema.raw(`
      CREATE UNIQUE INDEX signature_authorizations_uma_ativa
        ON signature_authorizations (user_id) WHERE encerrada_em IS NULL
    `)
    this.schema.raw(`
      CREATE INDEX signature_authorizations_login
        ON signature_authorizations (login_token_id) WHERE encerrada_em IS NULL
    `)

    this.schema.raw(`
      CREATE OR REPLACE FUNCTION signature_authorizations_trava() RETURNS trigger AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'signature_authorizations não aceita exclusão';
        END IF;
        IF OLD.encerrada_em IS NOT NULL THEN
          RAISE EXCEPTION 'autorização de assinatura encerrada não pode ser alterada';
        END IF;
        IF NEW.user_id IS DISTINCT FROM OLD.user_id
           OR NEW.provider IS DISTINCT FROM OLD.provider
           OR NEW.login_token_id IS DISTINCT FROM OLD.login_token_id
           OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
          RAISE EXCEPTION 'autorização de assinatura: dono, provedor, login e data de criação não mudam';
        END IF;
        IF NEW.expira_em > OLD.expira_em THEN
          RAISE EXCEPTION 'autorização de assinatura: o prazo não pode ser estendido';
        END IF;
        IF NEW.token_cifrado IS NOT NULL AND NEW.token_cifrado IS DISTINCT FROM OLD.token_cifrado THEN
          RAISE EXCEPTION 'autorização de assinatura: o token não pode ser trocado';
        END IF;
        RETURN NEW;
      END
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER signature_authorizations_trava
        BEFORE UPDATE OR DELETE ON signature_authorizations
        FOR EACH ROW EXECUTE FUNCTION signature_authorizations_trava()
    `)

    // Mudou senha, CRM, CPF, papel ou clínica, ou o usuário foi desativado:
    // a assinatura do dia cai, venha a mudança de onde vier.
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION users_encerra_assinatura() RETURNS trigger AS $$
      DECLARE
        motivo text;
      BEGIN
        IF NEW.is_active IS DISTINCT FROM OLD.is_active AND NEW.is_active = false THEN
          motivo := 'usuario_desativado';
        ELSIF NEW.password IS DISTINCT FROM OLD.password THEN
          motivo := 'senha_alterada';
        ELSIF NEW.crm IS DISTINCT FROM OLD.crm
           OR NEW.crm_uf IS DISTINCT FROM OLD.crm_uf
           OR NEW.cpf IS DISTINCT FROM OLD.cpf
           OR NEW.role IS DISTINCT FROM OLD.role
           OR NEW.clinic_id IS DISTINCT FROM OLD.clinic_id THEN
          motivo := 'cadastro_alterado';
        ELSE
          RETURN NEW;
        END IF;
        UPDATE signature_authorizations
           SET encerrada_em = now(), motivo_encerramento = motivo, token_cifrado = NULL
         WHERE user_id = NEW.id AND encerrada_em IS NULL;
        RETURN NEW;
      END
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER users_encerra_assinatura
        AFTER UPDATE ON users
        FOR EACH ROW EXECUTE FUNCTION users_encerra_assinatura()
    `)

    // Saiu do sistema (ou o login foi derrubado pelo suporte): cai junto.
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION auth_access_tokens_encerra_assinatura() RETURNS trigger AS $$
      BEGIN
        UPDATE signature_authorizations
           SET encerrada_em = now(), motivo_encerramento = 'logout', token_cifrado = NULL
         WHERE login_token_id = OLD.id AND encerrada_em IS NULL;
        RETURN OLD;
      END
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER auth_access_tokens_encerra_assinatura
        AFTER DELETE ON auth_access_tokens
        FOR EACH ROW EXECUTE FUNCTION auth_access_tokens_encerra_assinatura()
    `)

    // Registro de cada assinatura feita pelo med.bula.
    this.schema.createTable('signature_log', (table) => {
      table.bigIncrements('id')
      table.uuid('document_id').notNullable().references('id').inTable('documents').onDelete('RESTRICT')
      table.integer('user_id').unsigned().notNullable().references('id').inTable('users').onDelete('RESTRICT')
      table.string('provider', 30).notNullable()
      // 'qr': o médico aprovou este lote no aplicativo. 'sessao': saiu pela assinatura do dia.
      table.string('modo', 10).notNullable()
      table
        .uuid('authorization_id')
        .nullable()
        .references('id')
        .inTable('signature_authorizations')
        .onDelete('RESTRICT')
      table.uuid('signature_session_id').nullable()
      table.string('pdf_sha256', 64).nullable()
      table.string('ip', 45).nullable()
      table.string('user_agent', 255).nullable()
      table.timestamp('created_at').notNullable().defaultTo(this.now())
      table.index(['document_id'])
      table.index(['user_id', 'created_at'])
    })
    this.schema.raw(`
      ALTER TABLE signature_log
        ADD CONSTRAINT signature_log_modo_chk CHECK (modo IN ('qr', 'sessao')),
        ADD CONSTRAINT signature_log_sessao_chk CHECK (modo <> 'sessao' OR authorization_id IS NOT NULL)
    `)
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION signature_log_trava() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'signature_log não aceita alteração nem exclusão';
      END
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER signature_log_trava
        BEFORE UPDATE OR DELETE ON signature_log
        FOR EACH ROW EXECUTE FUNCTION signature_log_trava()
    `)

    // O pedido de assinatura (QR code) passa a guardar de onde veio e se o
    // médico pediu para manter a assinatura ativa.
    this.schema.alterTable('signature_sessions', (table) => {
      table.boolean('manter').notNullable().defaultTo(false)
      table.integer('login_token_id').nullable()
      table.string('ip', 45).nullable()
      table.string('user_agent', 255).nullable()
    })
  }

  async down() {
    this.schema.alterTable('signature_sessions', (table) => {
      table.dropColumn('manter')
      table.dropColumn('login_token_id')
      table.dropColumn('ip')
      table.dropColumn('user_agent')
    })
    this.schema.raw('DROP TRIGGER IF EXISTS signature_log_trava ON signature_log')
    this.schema.raw('DROP FUNCTION IF EXISTS signature_log_trava()')
    this.schema.dropTableIfExists('signature_log')
    this.schema.raw('DROP TRIGGER IF EXISTS auth_access_tokens_encerra_assinatura ON auth_access_tokens')
    this.schema.raw('DROP FUNCTION IF EXISTS auth_access_tokens_encerra_assinatura()')
    this.schema.raw('DROP TRIGGER IF EXISTS users_encerra_assinatura ON users')
    this.schema.raw('DROP FUNCTION IF EXISTS users_encerra_assinatura()')
    this.schema.raw('DROP TRIGGER IF EXISTS signature_authorizations_trava ON signature_authorizations')
    this.schema.raw('DROP FUNCTION IF EXISTS signature_authorizations_trava()')
    this.schema.dropTableIfExists('signature_authorizations')
  }
}
