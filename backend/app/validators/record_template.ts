import vine from '@vinejs/vine'

/** A estrutura é conferida a fundo em normalizarEstrutura (services/prontuario/modelos). */
export const salvarModeloValidator = vine.compile(
  vine.object({
    nome: vine.string().trim().minLength(2).maxLength(80),
    estrutura: vine.object({ linhas: vine.array(vine.any()).minLength(1).maxLength(8) }).allowUnknownProperties(),
    padrao: vine.boolean().optional(),
  })
)

export const modeloPadraoValidator = vine.compile(
  vine.object({
    ref: vine
      .string()
      .trim()
      .regex(/^(m:\d{1,9}|p:[a-z_]{2,30})$/),
  })
)
