import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Índices que faltavam nas consultas mais frequentes (revisão de 21/12/2026).
 * O Postgres não cria índice sozinho em chave estrangeira: hoje a agenda da
 * clínica, os documentos da consulta, o histórico do paciente e a busca de
 * pacientes por nome varrem a tabela inteira.
 *
 * Só índices (nada muda nos dados). As tabelas ainda são pequenas, então o
 * CREATE INDEX comum (que trava escrita durante a criação) leva instantes.
 */
const INDICES: Array<[string, string]> = [
  // Agenda e listas da clínica: WHERE clinic_id = ? AND scheduled_at BETWEEN ...
  ['appointments_clinica_data_idx', 'ON appointments (clinic_id, scheduled_at)'],
  // Consultas do paciente (ficha, histórico, "consulta de hoje").
  ['appointments_paciente_data_idx', 'ON appointments (patient_id, scheduled_at)'],
  // Documentos da consulta (tela de atendimento) e do paciente (ficha).
  ['documents_consulta_idx', 'ON documents (appointment_id) WHERE appointment_id IS NOT NULL'],
  ['documents_paciente_data_idx', 'ON documents (patient_id, created_at)'],
  ['documents_clinica_data_idx', 'ON documents (clinic_id, created_at)'],
  // Lista e busca de pacientes da clínica.
  ['patients_clinica_nome_idx', 'ON patients (clinic_id, full_name)'],
  ['patients_nome_trgm_idx', 'ON patients USING gin (full_name gin_trgm_ops)'],
  // Freio de tíquetes do TURN por sala (iceDaSala).
  ['tele_turn_tiquetes_sala_idx', 'ON tele_turn_tiquetes (sala_id, expira_em)'],
  // Limpeza de 10 em 10 min (limparSalas) apaga os vencidos por data.
  ['tele_turn_tiquetes_expira_idx', 'ON tele_turn_tiquetes (expira_em)'],
]

export default class extends BaseSchema {
  async up() {
    for (const [nome, def] of INDICES) this.schema.raw(`CREATE INDEX IF NOT EXISTS ${nome} ${def}`)
  }

  async down() {
    for (const [nome] of [...INDICES].reverse()) this.schema.raw(`DROP INDEX IF EXISTS ${nome}`)
  }
}
