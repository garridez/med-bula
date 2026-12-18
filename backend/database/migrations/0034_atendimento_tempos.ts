import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Tempos do atendimento, para o médico poder minimizar a consulta, voltar a
 * ela e para o sistema perceber uma consulta esquecida aberta.
 *
 *  - atendimento_iniciado_em: quando a consulta entrou "em atendimento";
 *  - atendimento_atividade_em: último sinal de uso do médico com a consulta
 *    aberta (a tela manda enquanto ele mexe no sistema);
 *  - atendimento_encerrado_em e atendimento_encerramento: quando e como
 *    terminou. 'medico' = finalizou na hora; 'retomado' = ficou aberta, o
 *    sistema perguntou depois e o médico mandou finalizar com o horário da
 *    última atividade.
 *
 * O sistema nunca finaliza consulta sozinho: só marca os tempos. Os gatilhos
 * mantêm início e fim coerentes com o status, venha a mudança de onde vier.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('appointments', (table) => {
      table.timestamp('atendimento_iniciado_em').nullable()
      table.timestamp('atendimento_atividade_em').nullable()
      table.timestamp('atendimento_encerrado_em').nullable()
      table.string('atendimento_encerramento', 12).nullable()
    })
    this.schema.raw(`
      ALTER TABLE appointments
        ADD CONSTRAINT appointments_atendimento_encerramento_chk
          CHECK (atendimento_encerramento IS NULL OR atendimento_encerramento IN ('medico', 'retomado')),
        ADD CONSTRAINT appointments_atendimento_ordem_chk
          CHECK (atendimento_encerrado_em IS NULL OR atendimento_iniciado_em IS NULL
                 OR atendimento_encerrado_em >= atendimento_iniciado_em)
    `)
    this.schema.raw(`
      CREATE INDEX appointments_em_atendimento
        ON appointments (doctor_id) WHERE status = 'in_progress'
    `)
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION appointments_atendimento_tempos() RETURNS trigger AS $$
      BEGIN
        IF NEW.status = 'in_progress' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'in_progress') THEN
          NEW.atendimento_iniciado_em := COALESCE(NEW.atendimento_iniciado_em, now());
          NEW.atendimento_atividade_em := now();
          NEW.atendimento_encerrado_em := NULL;
          NEW.atendimento_encerramento := NULL;
        ELSIF TG_OP = 'UPDATE' AND NEW.status = 'completed' AND OLD.status = 'in_progress' THEN
          IF NEW.atendimento_encerrado_em IS NULL THEN
            NEW.atendimento_encerrado_em := now();
            NEW.atendimento_encerramento := 'medico';
          END IF;
          IF NEW.atendimento_iniciado_em IS NOT NULL
             AND NEW.atendimento_encerrado_em < NEW.atendimento_iniciado_em THEN
            NEW.atendimento_encerrado_em := NEW.atendimento_iniciado_em;
          END IF;
        END IF;
        RETURN NEW;
      END
      $$ LANGUAGE plpgsql
    `)
    this.schema.raw(`
      CREATE TRIGGER appointments_atendimento_tempos
        BEFORE INSERT OR UPDATE ON appointments
        FOR EACH ROW EXECUTE FUNCTION appointments_atendimento_tempos()
    `)
  }

  async down() {
    this.schema.raw('DROP TRIGGER IF EXISTS appointments_atendimento_tempos ON appointments')
    this.schema.raw('DROP FUNCTION IF EXISTS appointments_atendimento_tempos()')
    this.schema.raw('DROP INDEX IF EXISTS appointments_em_atendimento')
    this.schema.alterTable('appointments', (table) => {
      table.dropColumn('atendimento_iniciado_em')
      table.dropColumn('atendimento_atividade_em')
      table.dropColumn('atendimento_encerrado_em')
      table.dropColumn('atendimento_encerramento')
    })
  }
}
