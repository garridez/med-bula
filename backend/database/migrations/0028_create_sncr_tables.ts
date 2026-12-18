import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * SNCR (17/12/2026): números de receituário controlado pedidos à Anvisa.
 *
 * sncr_lotes, cada pedido de números feito pelo médico. Grava ANTES de chamar
 * a API (status 'enviado') e guarda a resposta crua, porque número entregue
 * pelo SNCR já é número gasto: se a gravação falhar depois, a resposta crua
 * é o que permite recuperar o lote.
 *
 * sncr_numeros, um registro por número recebido. Ligado ao documento quando
 * for usado numa receita. Número usado ou inutilizado nunca volta a ficar
 * disponível, e nenhum número é apagado (o SNCR não tem devolução).
 *
 * Travas no banco, não só no código:
 *  - um pedido em aberto por médico, ambiente e tipo (índice único parcial);
 *  - número único por ambiente;
 *  - 'usado' exige documento; 'disponivel' não pode ter documento;
 *  - trigger que impede apagar e impede mudar número usado ou inutilizado;
 *  - trigger que impede apagar lote e mudar lote já encerrado.
 */
const TIPOS = "'NRA','NRB','NRB2','NRR','NRT','RCE','RET'"

export default class extends BaseSchema {
  async up() {
    this.schema.createTable('sncr_lotes', (table) => {
      table.uuid('id').primary().defaultTo(this.raw('gen_random_uuid()'))
      table
        .integer('clinic_id')
        .unsigned()
        .nullable()
        .references('id')
        .inTable('clinics')
        .onDelete('RESTRICT')
      table
        .integer('doctor_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('users')
        .onDelete('RESTRICT')
      table.string('ambiente', 3).notNullable()
      table.string('tipo', 4).notNullable()
      table.string('conselho', 5).notNullable()
      table.string('uf', 2).notNullable()
      table.string('documento', 20).notNullable()
      table.string('cnpj', 14).nullable()
      table.integer('quantidade_pedida').nullable()
      table.string('status', 10).notNullable().defaultTo('criado')
      table.smallint('http_status').nullable()
      table.jsonb('resposta').nullable()
      table.string('mensagem', 500).nullable()
      table.integer('saldo_sncr').nullable()
      table.string('inicio', 20).nullable()
      table.string('fim', 20).nullable()
      table.integer('quantidade_informada').nullable()
      table.integer('quantidade_recebida').nullable()
      table.timestamp('enviado_em').nullable()
      table.timestamp('respondido_em').nullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()

      table.check(`?? IN ('hmg','prd')`, ['ambiente'], 'sncr_lotes_ambiente')
      table.check(`?? IN (${TIPOS})`, ['tipo'], 'sncr_lotes_tipo')
      table.check(
        `?? IN ('criado','enviado','concluido','sem_saldo','erro','incerto','expirado')`,
        ['status'],
        'sncr_lotes_status'
      )
      table.index(['doctor_id', 'ambiente', 'tipo', 'created_at'])
    })

    this.schema.createTable('sncr_numeros', (table) => {
      table.bigIncrements('id')
      table
        .uuid('lote_id')
        .notNullable()
        .references('id')
        .inTable('sncr_lotes')
        .onDelete('RESTRICT')
      table
        .integer('clinic_id')
        .unsigned()
        .nullable()
        .references('id')
        .inTable('clinics')
        .onDelete('RESTRICT')
      table
        .integer('doctor_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('users')
        .onDelete('RESTRICT')
      table.string('ambiente', 3).notNullable()
      table.string('tipo', 4).notNullable()
      table.string('numero', 20).notNullable()
      table.string('numero_digitos', 14).notNullable()
      table.string('status', 12).notNullable().defaultTo('disponivel')
      table
        .uuid('document_id')
        .nullable()
        .references('id')
        .inTable('documents')
        .onDelete('RESTRICT')
      table.timestamp('usado_em').nullable()
      table.timestamp('inutilizado_em').nullable()
      table.string('motivo', 300).nullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').nullable()

      table.unique(['ambiente', 'numero_digitos'], { indexName: 'sncr_numeros_numero_unico' })
      table.check(`?? IN ('hmg','prd')`, ['ambiente'], 'sncr_numeros_ambiente')
      table.check(`?? IN (${TIPOS})`, ['tipo'], 'sncr_numeros_tipo')
      table.check(`?? ~ '^[0-9]{14}$'`, ['numero_digitos'], 'sncr_numeros_digitos')
      table.check(
        `?? IN ('disponivel','usado','inutilizado')`,
        ['status'],
        'sncr_numeros_status'
      )
      table.check(
        `?? <> 'usado' OR ?? IS NOT NULL`,
        ['status', 'document_id'],
        'sncr_numeros_usado_tem_documento'
      )
      table.check(
        `?? <> 'disponivel' OR ?? IS NULL`,
        ['status', 'document_id'],
        'sncr_numeros_disponivel_sem_documento'
      )
      table.index(['doctor_id', 'ambiente', 'tipo', 'status', 'id'], 'sncr_numeros_estoque')
      table.index(['lote_id'])
    })

    // Um pedido em aberto por médico, ambiente e tipo: evita dois pedidos
    // simultâneos gastando a cota mensal (RCE/RET) ou diária (NR).
    this.schema.raw(`
      CREATE UNIQUE INDEX sncr_lotes_um_em_aberto
        ON sncr_lotes (doctor_id, ambiente, tipo)
        WHERE status IN ('criado','enviado')
    `)
    this.schema.raw(`
      CREATE UNIQUE INDEX sncr_numeros_um_por_documento
        ON sncr_numeros (document_id)
        WHERE document_id IS NOT NULL
    `)

    this.schema.raw(`
      CREATE OR REPLACE FUNCTION sncr_numeros_trava() RETURNS trigger AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'sncr_numeros: número do SNCR não pode ser apagado (%).', OLD.numero;
        END IF;
        IF NEW.numero_digitos <> OLD.numero_digitos OR NEW.numero <> OLD.numero
           OR NEW.tipo <> OLD.tipo OR NEW.ambiente <> OLD.ambiente
           OR NEW.doctor_id <> OLD.doctor_id OR NEW.lote_id <> OLD.lote_id THEN
          RAISE EXCEPTION 'sncr_numeros: número, tipo, ambiente, médico e lote não mudam (%).', OLD.numero;
        END IF;
        IF OLD.status IN ('usado','inutilizado')
           AND (NEW.status <> OLD.status OR NEW.document_id IS DISTINCT FROM OLD.document_id) THEN
          RAISE EXCEPTION 'sncr_numeros: número % já está %, não muda mais.', OLD.numero, OLD.status;
        END IF;
        RETURN NEW;
      END
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER sncr_numeros_trava
        BEFORE UPDATE OR DELETE ON sncr_numeros
        FOR EACH ROW EXECUTE FUNCTION sncr_numeros_trava()
    `)

    this.schema.raw(`
      CREATE OR REPLACE FUNCTION sncr_lotes_trava() RETURNS trigger AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'sncr_lotes: pedido ao SNCR não pode ser apagado (%).', OLD.id;
        END IF;
        IF OLD.status IN ('concluido','sem_saldo','erro','expirado') THEN
          RAISE EXCEPTION 'sncr_lotes: pedido % já encerrado (%), não muda mais.', OLD.id, OLD.status;
        END IF;
        IF NEW.doctor_id <> OLD.doctor_id OR NEW.tipo <> OLD.tipo OR NEW.ambiente <> OLD.ambiente THEN
          RAISE EXCEPTION 'sncr_lotes: médico, tipo e ambiente do pedido não mudam (%).', OLD.id;
        END IF;
        RETURN NEW;
      END
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER sncr_lotes_trava
        BEFORE UPDATE OR DELETE ON sncr_lotes
        FOR EACH ROW EXECUTE FUNCTION sncr_lotes_trava()
    `)
  }

  async down() {
    this.schema.raw('DROP TRIGGER IF EXISTS sncr_numeros_trava ON sncr_numeros')
    this.schema.raw('DROP TRIGGER IF EXISTS sncr_lotes_trava ON sncr_lotes')
    this.schema.dropTableIfExists('sncr_numeros')
    this.schema.dropTableIfExists('sncr_lotes')
    this.schema.raw('DROP FUNCTION IF EXISTS sncr_numeros_trava()')
    this.schema.raw('DROP FUNCTION IF EXISTS sncr_lotes_trava()')
  }
}
