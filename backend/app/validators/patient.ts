import vine from '@vinejs/vine'
import { campoCpf, campoTelefone, campoCep, campoUf } from '#validators/campos'

const diagnosisSchema = vine.object({
  code: vine.string().trim().maxLength(20),
  description: vine.string().trim().maxLength(200),
  recordedAt: vine.string().trim().optional(),
  recordedBy: vine.number().optional(),
})

const baseSchema = {
  fullName: vine.string().trim().minLength(2).maxLength(200),
  cpf: campoCpf(),
  rg: vine.string().trim().maxLength(30).optional().nullable(),
  birthDate: vine.date({ formats: ['YYYY-MM-DD'] }).optional().nullable(),
  gender: vine.enum(['M', 'F', 'O']).optional().nullable(),
  weightKg: vine.number().min(0).max(500).optional().nullable(),
  heightCm: vine.number().min(0).max(300).optional().nullable(),
  phone: campoTelefone(),
  email: vine.string().trim().email().optional().nullable(),
  address: vine.string().trim().maxLength(300).optional().nullable(),
  city: vine.string().trim().maxLength(120).optional().nullable(),
  state: campoUf(),
  zipcode: campoCep(),
  notes: vine.string().trim().optional().nullable(),
  extra: vine.record(vine.any()).optional().nullable(),

  // Drop P — Dados clínicos independentes de consulta
  clinicalHistory: vine.string().trim().maxLength(5000).optional().nullable(),
  surgicalHistory: vine.string().trim().maxLength(5000).optional().nullable(),
  familyHistory: vine.string().trim().maxLength(5000).optional().nullable(),
  habits: vine.string().trim().maxLength(5000).optional().nullable(),
  allergies: vine.string().trim().maxLength(5000).optional().nullable(),
  medicationsInUse: vine.string().trim().maxLength(5000).optional().nullable(),
  diagnoses: vine.array(diagnosisSchema).optional().nullable(),
}

export const createPatientValidator = vine.compile(vine.object(baseSchema))
// Edição parcial: a ficha do paciente salva um campo por vez (alergias,
// histórico…). Com o nome obrigatório aqui, toda edição dessas dava 422.
export const updatePatientValidator = vine.compile(
  vine.object({
    ...baseSchema,
    fullName: vine.string().trim().minLength(2).maxLength(200).optional(),
  })
)
