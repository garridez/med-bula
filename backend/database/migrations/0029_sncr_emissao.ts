import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * SNCR, emissão (17/12/2026): o documento passa a carregar o tipo de
 * receituário controlado e, quando houver, o número do SNCR.
 *
 * documents:
 *  - sncr_tipo: NRA, NRB, NRB2, RCE ou RET (NRR e NRT ainda não saem);
 *  - sncr_modo: 'numerado' (com número do SNCR) ou 'transicao' (RCE e RET
 *    sem número, permitido até 03/03/2027 pelo art. 18 da RDC 1.000/2025,
 *    redação da RDC 1.046/2026);
 *  - sncr_numero e sncr_ambiente: o número usado e de qual ambiente veio.
 *
 * Travas no banco:
 *  - modo e tipo andam juntos; numerado exige número e ambiente; transição só
 *    para RCE e RET e nunca com número;
 *  - um número aparece em um documento só, por ambiente;
 *  - trigger: tipo, modo, número e ambiente nunca mudam depois de gravados.
 *
 * sncr_numeros: o trigger passa a aceitar 'usado' → 'inutilizado' (documento
 * cancelado antes da assinatura), mantendo o documento. Disponível de novo,
 * nunca.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('documents', (table) => {
      table.string('sncr_tipo', 4).nullable()
      table.string('sncr_modo', 10).nullable()
      table.string('sncr_numero', 20).nullable()
      table.string('sncr_ambiente', 3).nullable()
    })

    // CHECKs em SQL puro: o knex não troca os ?? dentro de alterTable.
    this.schema.raw(`
      ALTER TABLE documents
        ADD CONSTRAINT documents_sncr_tipo
          CHECK (sncr_tipo IS NULL OR sncr_tipo IN ('NRA','NRB','NRB2','NRR','NRT','RCE','RET')),
        ADD CONSTRAINT documents_sncr_modo
          CHECK (sncr_modo IS NULL OR sncr_modo IN ('numerado','transicao')),
        ADD CONSTRAINT documents_sncr_modo_tipo
          CHECK ((sncr_modo IS NULL) = (sncr_tipo IS NULL)),
        ADD CONSTRAINT documents_sncr_numerado
          CHECK (sncr_modo IS DISTINCT FROM 'numerado'
                 OR (sncr_numero IS NOT NULL AND sncr_ambiente IN ('hmg','prd'))),
        ADD CONSTRAINT documents_sncr_transicao
          CHECK (sncr_modo IS DISTINCT FROM 'transicao'
                 OR (sncr_numero IS NULL AND sncr_ambiente IS NULL AND sncr_tipo IN ('RCE','RET')))
    `)

    this.schema.raw(`
      CREATE UNIQUE INDEX documents_sncr_numero_unico
        ON documents (sncr_ambiente, sncr_numero)
        WHERE sncr_numero IS NOT NULL
    `)

    this.schema.raw(`
      CREATE OR REPLACE FUNCTION documents_sncr_trava() RETURNS trigger AS $$
      BEGIN
        IF NEW.sncr_tipo IS DISTINCT FROM OLD.sncr_tipo
           OR NEW.sncr_modo IS DISTINCT FROM OLD.sncr_modo
           OR NEW.sncr_numero IS DISTINCT FROM OLD.sncr_numero
           OR NEW.sncr_ambiente IS DISTINCT FROM OLD.sncr_ambiente THEN
          RAISE EXCEPTION 'documents: tipo, modo, número e ambiente do SNCR não mudam (%).', OLD.id;
        END IF;
        RETURN NEW;
      END
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER documents_sncr_trava
        BEFORE UPDATE ON documents
        FOR EACH ROW EXECUTE FUNCTION documents_sncr_trava()
    `)

    // Mesma função da 0028, agora aceitando usado → inutilizado.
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
        IF OLD.status = 'usado' AND NEW.status = 'inutilizado'
           AND NEW.document_id IS NOT DISTINCT FROM OLD.document_id THEN
          RETURN NEW;
        END IF;
        IF OLD.status IN ('usado','inutilizado')
           AND (NEW.status <> OLD.status OR NEW.document_id IS DISTINCT FROM OLD.document_id) THEN
          RAISE EXCEPTION 'sncr_numeros: número % já está %, não muda mais.', OLD.numero, OLD.status;
        END IF;
        RETURN NEW;
      END
      $$ LANGUAGE plpgsql
    `)
  }

  async down() {
    // Volta a função da 0028 (sem usado → inutilizado).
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
    this.schema.raw('DROP TRIGGER IF EXISTS documents_sncr_trava ON documents')
    this.schema.raw('DROP FUNCTION IF EXISTS documents_sncr_trava()')
    this.schema.raw('DROP INDEX IF EXISTS documents_sncr_numero_unico')
    this.schema.raw(`
      ALTER TABLE documents
        DROP CONSTRAINT IF EXISTS documents_sncr_tipo,
        DROP CONSTRAINT IF EXISTS documents_sncr_modo,
        DROP CONSTRAINT IF EXISTS documents_sncr_modo_tipo,
        DROP CONSTRAINT IF EXISTS documents_sncr_numerado,
        DROP CONSTRAINT IF EXISTS documents_sncr_transicao
    `)
    this.schema.alterTable('documents', (table) => {
      table.dropColumns('sncr_tipo', 'sncr_modo', 'sncr_numero', 'sncr_ambiente')
    })
  }
}
