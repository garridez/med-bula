import vine from '@vinejs/vine'

const vitais = () =>
  vine
    .object({
      bp: vine.string().trim().maxLength(9).optional().nullable(),
      hr: vine.number().min(0).max(300).optional().nullable(),
      rr: vine.number().min(0).max(80).optional().nullable(),
      temp: vine.number().min(30).max(45).optional().nullable(),
      spo2: vine.number().min(0).max(100).optional().nullable(),
      weight: vine.number().min(0).max(500).optional().nullable(),
      height: vine.number().min(0).max(300).optional().nullable(),
      // Campos opcionais do bloco de sinais vitais (migration 0036)
      glucose: vine.number().min(0).max(1500).optional().nullable(),
      waist: vine.number().min(0).max(300).optional().nullable(),
      headCirc: vine.number().min(0).max(100).optional().nullable(),
    })
    .optional()
    .nullable()

const textoClinico = () => vine.string().maxLength(20000).optional().nullable()

/**
 * POST /api/medical-records (caminho antigo, mantido). Só os campos que
 * vierem são alterados: o que não vem na requisição fica como está.
 */
export const upsertMedicalRecordValidator = vine.compile(
  vine.object({
    patientId: vine.number().positive(),
    appointmentId: vine.number().positive().optional().nullable(),
    subjective: textoClinico(),
    objective: textoClinico(),
    assessment: textoClinico(),
    plan: textoClinico(),
    notes: textoClinico(),
    vitals: vitais(),
  })
)

/**
 * PATCH /api/medical-records/consulta/:appointmentId, salvamento por bloco.
 * `blocks` é conferido no controller contra o modelo em uso (o tipo do valor
 * depende do tipo do bloco).
 */
export const patchMedicalRecordValidator = vine.compile(
  vine.object({
    modelo: vine
      .string()
      .trim()
      .regex(/^(m:\d{1,9}|p:[a-z_]{2,30})$/)
      .optional(),
    campos: vine
      .object({
        subjective: textoClinico(),
        objective: textoClinico(),
        assessment: textoClinico(),
        plan: textoClinico(),
        notes: textoClinico(),
      })
      .optional(),
    vitals: vitais(),
    blocks: vine.record(vine.any().nullable()).optional(),
    cids: vine
      .array(
        vine.object({
          code: vine
            .string()
            .trim()
            .toUpperCase()
            .regex(/^[A-Z][0-9]{2}(\.?[0-9A-Z]{1,2})?$/),
          description: vine.string().trim().maxLength(160).optional().nullable(),
        })
      )
      .maxLength(20)
      .optional()
      .nullable(),
  })
)

export const adendoValidator = vine.compile(
  vine.object({
    texto: vine.string().trim().minLength(3).maxLength(10000),
  })
)
