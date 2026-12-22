import vine from '@vinejs/vine'

export const buscaCidValidator = vine.compile(
  vine.object({
    q: vine.string().trim().minLength(1).maxLength(120),
    limite: vine.number().min(1).max(30).optional(),
  })
)
