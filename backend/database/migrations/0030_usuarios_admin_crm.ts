import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Super admin edita usuários, redefine senha e verifica CRM (18/12/2026).
 *
 * users:
 *  - crm_verificado_em / crm_verificado_por / crm_verificacao_fonte /
 *    crm_verificacao_obs / crm_verificacao_dados: quem conferiu o CRM, quando,
 *    por onde ('manual' no portal do CFM, ou 'cfm' pelo web service) e o que a
 *    fonte devolveu. Pedido de números ao SNCR e receita controlada exigem CRM
 *    verificado.
 *  - senha_temporaria_ate: preenchido quando o super admin redefine a senha.
 *    Enquanto houver valor, o usuário só pode trocar a senha; depois da data,
 *    a senha temporária não entra mais.
 *
 * admin_auditoria: o que o super admin fez (editar usuário, redefinir senha,
 * verificar CRM, personificar). Nunca guarda senha.
 *
 * Travas no banco:
 *  - verificação completa ou ausente, e só com CRM e UF preenchidos;
 *  - trigger: mudar CRM ou UF apaga a verificação (vale para o próprio médico
 *    em Configurações e para o super admin);
 *  - admin_auditoria não aceita UPDATE nem DELETE.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('users', (table) => {
      table.timestamp('crm_verificado_em', { useTz: true }).nullable()
      table
        .integer('crm_verificado_por')
        .unsigned()
        .nullable()
        .references('id')
        .inTable('users')
        .onDelete('RESTRICT')
      table.string('crm_verificacao_fonte', 10).nullable()
      table.string('crm_verificacao_obs', 500).nullable()
      table.jsonb('crm_verificacao_dados').nullable()
      table.timestamp('senha_temporaria_ate', { useTz: true }).nullable()
    })

    // CHECKs em SQL puro: o knex não troca os ?? dentro de alterTable.
    this.schema.raw(`
      ALTER TABLE users
        ADD CONSTRAINT users_crm_verificacao_fonte
          CHECK (crm_verificacao_fonte IS NULL OR crm_verificacao_fonte IN ('manual','cfm')),
        ADD CONSTRAINT users_crm_verificacao_completa
          CHECK ((crm_verificado_em IS NULL) = (crm_verificacao_fonte IS NULL)
                 AND (crm_verificado_em IS NULL) = (crm_verificado_por IS NULL)),
        ADD CONSTRAINT users_crm_verificado_tem_crm
          CHECK (crm_verificado_em IS NULL OR (crm IS NOT NULL AND crm_uf IS NOT NULL))
    `)

    this.schema.raw(`
      CREATE OR REPLACE FUNCTION users_crm_verificacao_zera() RETURNS trigger AS $$
      BEGIN
        IF NEW.crm IS DISTINCT FROM OLD.crm OR NEW.crm_uf IS DISTINCT FROM OLD.crm_uf THEN
          NEW.crm_verificado_em := NULL;
          NEW.crm_verificado_por := NULL;
          NEW.crm_verificacao_fonte := NULL;
          NEW.crm_verificacao_obs := NULL;
          NEW.crm_verificacao_dados := NULL;
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
    `)
    this.schema.raw(`
      CREATE TRIGGER users_crm_verificacao_zera
        BEFORE UPDATE ON users
        FOR EACH ROW EXECUTE FUNCTION users_crm_verificacao_zera()
    `)

    this.schema.createTable('admin_auditoria', (table) => {
      table.bigIncrements('id')
      table
        .integer('admin_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('users')
        .onDelete('RESTRICT')
      table
        .integer('alvo_user_id')
        .unsigned()
        .nullable()
        .references('id')
        .inTable('users')
        .onDelete('RESTRICT')
      table.string('acao', 30).notNullable()
      table.jsonb('detalhes').notNullable().defaultTo('{}')
      table.string('ip', 45).nullable()
      table.timestamp('created_at', { useTz: true }).notNullable().defaultTo(this.now())
      table.index(['alvo_user_id', 'created_at'])
    })

    this.schema.raw(`
      ALTER TABLE admin_auditoria
        ADD CONSTRAINT admin_auditoria_acao
          CHECK (acao IN ('editar_usuario','redefinir_senha','verificar_crm',
                          'remover_verificacao_crm','personificar'))
    `)

    this.schema.raw(`
      CREATE OR REPLACE FUNCTION admin_auditoria_trava() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'admin_auditoria não aceita alteração nem exclusão';
      END;
      $$ LANGUAGE plpgsql;
    `)
    this.schema.raw(`
      CREATE TRIGGER admin_auditoria_trava
        BEFORE UPDATE OR DELETE ON admin_auditoria
        FOR EACH ROW EXECUTE FUNCTION admin_auditoria_trava()
    `)
  }

  async down() {
    this.schema.raw('DROP TRIGGER IF EXISTS admin_auditoria_trava ON admin_auditoria')
    this.schema.raw('DROP FUNCTION IF EXISTS admin_auditoria_trava()')
    this.schema.dropTableIfExists('admin_auditoria')

    this.schema.raw('DROP TRIGGER IF EXISTS users_crm_verificacao_zera ON users')
    this.schema.raw('DROP FUNCTION IF EXISTS users_crm_verificacao_zera()')
    this.schema.raw(`
      ALTER TABLE users
        DROP CONSTRAINT IF EXISTS users_crm_verificado_tem_crm,
        DROP CONSTRAINT IF EXISTS users_crm_verificacao_completa,
        DROP CONSTRAINT IF EXISTS users_crm_verificacao_fonte
    `)
    this.schema.alterTable('users', (table) => {
      table.dropColumn('senha_temporaria_ate')
      table.dropColumn('crm_verificacao_dados')
      table.dropColumn('crm_verificacao_obs')
      table.dropColumn('crm_verificacao_fonte')
      table.dropColumn('crm_verificado_por')
      table.dropColumn('crm_verificado_em')
    })
  }
}
