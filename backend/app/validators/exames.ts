import vine from '@vinejs/vine'

const itemDoModelo = vine.object({
  name: vine.string().trim().minLength(1).maxLength(200),
  tuss: vine.string().trim().regex(/^\d{8}$/).optional().nullable(),
  notes: vine.string().trim().maxLength(500).optional().nullable(),
})

/** Bateria de exames salva pelo médico. */
export const exameModeloValidator = vine.compile(
  vine.object({
    nome: vine.string().trim().minLength(1).maxLength(80),
    itens: vine.array(itemDoModelo).minLength(1).maxLength(60),
  })
)

export const buscaTussValidator = vine.compile(
  vine.object({
    q: vine.string().trim().minLength(1).maxLength(120),
    limite: vine.number().min(1).max(30).optional(),
  })
)
