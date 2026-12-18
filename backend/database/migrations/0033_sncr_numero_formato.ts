import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Número do SNCR com sequencial maior que 7 dígitos.
 *
 * O manual e o Swagger mostram "2411.1-00.0000001" (14 dígitos). Em produção
 * os números vêm com sequencial de 9 ("2611.2-31.010136425", 16 dígitos), e o
 * med.bula recusava: o pedido ficava como "sem números" com a cota já gasta.
 *
 *  - sncr_numeros.numero_digitos passa a aceitar de 14 a 19 dígitos;
 *  - as colunas de texto do número ganham folga;
 *  - sncr_lotes.recuperado_em: o lote 'sem_saldo' que tem resposta gravada pode
 *    ser lido de novo UMA vez (sem tocar na resposta), para recuperar os
 *    números que o SNCR entregou e não foram lidos. Fora isso, pedido
 *    encerrado continua sem poder mudar.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw('ALTER TABLE sncr_numeros DROP CONSTRAINT IF EXISTS sncr_numeros_digitos')
    this.schema.raw('ALTER TABLE sncr_numeros ALTER COLUMN numero_digitos TYPE varchar(20)')
    this.schema.raw('ALTER TABLE sncr_numeros ALTER COLUMN numero TYPE varchar(30)')
    this.schema.raw(`
      ALTER TABLE sncr_numeros
        ADD CONSTRAINT sncr_numeros_digitos CHECK (numero_digitos ~ '^[0-9]{14,19}$')
    `)
    this.schema.raw('ALTER TABLE sncr_lotes ALTER COLUMN inicio TYPE varchar(30)')
    this.schema.raw('ALTER TABLE sncr_lotes ALTER COLUMN fim TYPE varchar(30)')
    this.schema.raw('ALTER TABLE sncr_lotes ADD COLUMN recuperado_em timestamptz NULL')
    this.schema.raw('ALTER TABLE documents ALTER COLUMN sncr_numero TYPE varchar(30)')

    this.schema.raw(`
      CREATE OR REPLACE FUNCTION sncr_lotes_trava() RETURNS trigger AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'sncr_lotes: pedido ao SNCR não pode ser apagado (%).', OLD.id;
        END IF;
        IF OLD.status = 'sem_saldo'
           AND OLD.recuperado_em IS NULL AND NEW.recuperado_em IS NOT NULL
           AND OLD.resposta IS NOT NULL AND NEW.resposta IS NOT DISTINCT FROM OLD.resposta
           AND NEW.respondido_em IS NOT DISTINCT FROM OLD.respondido_em
           AND NEW.status IN ('concluido', 'incerto')
           AND NEW.doctor_id = OLD.doctor_id AND NEW.tipo = OLD.tipo AND NEW.ambiente = OLD.ambiente
           AND NEW.documento = OLD.documento AND NEW.uf = OLD.uf THEN
          -- Recuperação: os números já estavam na resposta gravada.
          RETURN NEW;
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
  }

  async down() {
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
    this.schema.raw('ALTER TABLE sncr_lotes DROP COLUMN IF EXISTS recuperado_em')
  }
}
