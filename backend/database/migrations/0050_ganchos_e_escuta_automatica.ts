import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Ganchos de conversa e escuta automática no presencial (21/12/2026).
 * Modelo e travas: claude/medbula-ganchos-e-escuta-automatica.md.
 *
 * 1. `patient_ganchos`: assunto pessoal, não clínico, que o PACIENTE contou
 *    ("torce para o Cruzeiro") e que o médico quer lembrar na próxima consulta.
 *    - É do médico que anotou (`doctor_id`): ninguém mais lê.
 *    - A IA só sugere (`sugerido`); a tela mostra o que o médico aceitou.
 *    - Fica FORA do prontuário assinado de propósito: pode ser editado e
 *      apagado de verdade (não há histórico), inclusive a pedido do paciente.
 *    - Categoria fechada. O filtro de assunto proibido (saúde, religião,
 *      política, vida sexual, dinheiro, Justiça) é do serviço, que conhece
 *      as palavras; o banco garante o formato.
 * 2. `users.preferencias`: preferências do médico que valem em qualquer
 *    aparelho (escuta automática, ganchos).
 * 3. `ia_escutas.automatica`: a escuta foi ligada pela preferência do médico,
 *    não pelo botão. Trilha de quem declarou o quê.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('patient_ganchos', (table) => {
      table.bigIncrements('id')
      table.integer('clinic_id').unsigned().notNullable().references('id').inTable('clinics').onDelete('CASCADE')
      table.integer('patient_id').unsigned().notNullable().references('id').inTable('patients').onDelete('CASCADE')
      table.integer('doctor_id').unsigned().notNullable().references('id').inTable('users').onDelete('CASCADE')
      table.string('texto', 140).notNullable()
      table.string('categoria', 12).notNullable()
      table.string('origem', 8).notNullable()
      table.string('status', 10).notNullable()
      table.integer('appointment_id').unsigned().nullable().references('id').inTable('appointments').onDelete('SET NULL')
      table.string('modelo', 80).nullable()
      table.timestamp('criado_em', { useTz: true }).notNullable().defaultTo(this.now())
      table.timestamp('aceito_em', { useTz: true }).nullable()
      table.index(['doctor_id', 'patient_id', 'status'], 'patient_ganchos_medico_paciente_idx')
      table.index(['status', 'criado_em'], 'patient_ganchos_limpeza_idx')
    })
    this.schema.raw(`
      ALTER TABLE patient_ganchos
        ADD CONSTRAINT patient_ganchos_categoria_chk CHECK (categoria IN ('time', 'hobby', 'trabalho', 'familia', 'pet', 'viagem', 'interesse')),
        ADD CONSTRAINT patient_ganchos_origem_chk CHECK (origem IN ('ia', 'medico')),
        ADD CONSTRAINT patient_ganchos_status_chk CHECK (status IN ('sugerido', 'aceito')),
        ADD CONSTRAINT patient_ganchos_texto_chk CHECK (char_length(btrim(texto)) BETWEEN 3 AND 140 AND texto !~ E'[\\n\\r]'),
        ADD CONSTRAINT patient_ganchos_aceito_chk CHECK ((status = 'aceito') = (aceito_em IS NOT NULL)),
        ADD CONSTRAINT patient_ganchos_medico_chk CHECK (origem = 'ia' OR status = 'aceito')
    `)
    // O mesmo assunto não aparece duas vezes para o mesmo médico e paciente.
    this.schema.raw(
      `CREATE UNIQUE INDEX patient_ganchos_sem_repetir ON patient_ganchos (doctor_id, patient_id, lower(btrim(texto)))`
    )

    this.schema.alterTable('users', (table) => {
      table.jsonb('preferencias').nullable()
    })
    this.schema.alterTable('ia_escutas', (table) => {
      table.boolean('automatica').notNullable().defaultTo(false)
    })
  }

  async down() {
    this.schema.alterTable('ia_escutas', (table) => table.dropColumn('automatica'))
    this.schema.alterTable('users', (table) => table.dropColumn('preferencias'))
    this.schema.dropTableIfExists('patient_ganchos')
  }
}
