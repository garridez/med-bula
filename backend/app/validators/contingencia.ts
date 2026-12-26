import vine from '@vinejs/vine'

/** Contingência (claude/medbula-contingencia-modelo.md). */
const uuid = () =>
  vine
    .string()
    .trim()
    .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)

export const aparelhoValidator = vine.compile(
  vine.object({
    id: uuid(),
    versaoApp: vine.string().trim().maxLength(20).optional().nullable(),
  })
)

export const contatoValidator = vine.compile(
  vine.object({
    aparelhoId: uuid(),
    fila: vine.number().min(0).max(1_000_000),
    maisAntiga: vine.string().trim().maxLength(40).optional().nullable(),
    versaoApp: vine.string().trim().maxLength(20).optional().nullable(),
  })
)

export const sincronizarValidator = vine.compile(
  vine.object({
    aparelhoId: uuid(),
    protocolo: vine.number().withoutDecimals(),
    versaoApp: vine.string().trim().minLength(1).maxLength(20),
    desvioRelogioS: vine.number().min(-31 * 24 * 3600).max(31 * 24 * 3600),
    fila: vine.number().min(0).max(1_000_000).optional(),
    maisAntiga: vine.string().trim().maxLength(40).optional().nullable(),
    ops: vine
      .array(
        vine.object({
          id: uuid(),
          seq: vine.number().withoutDecimals().min(1),
          tipo: vine.enum([
            'paciente.criar',
            'consulta.encaixe',
            'consulta.status',
            'prontuario.bloco',
            'documento.papel',
            'consulta.finalizar',
            'escuta.abrir',
            'acesso.ficha',
            'ia.local',
          ]),
          alvo: vine
            .object({
              tipo: vine.enum(['consulta', 'paciente']),
              id: vine.any(),
            })
            .optional()
            .nullable(),
          // Valor nulo é dado de verdade ("sem CPF", "sem motivo"): cada tipo confere o seu.
          dados: vine.record(vine.any().nullable().optional()).optional().nullable(),
          base: vine.string().trim().maxLength(80).optional().nullable(),
          criadaEm: vine.string().trim().maxLength(40),
        })
      )
      .minLength(1)
      .maxLength(50),
  })
)

export const resolverPendenciaValidator = vine.compile(
  vine.object({
    resolucao: vine.string().trim().maxLength(20),
  })
)
