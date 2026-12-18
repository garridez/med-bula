import vine from '@vinejs/vine'
import { TIPOS_SNCR } from '#services/sncr/tipos'

export const criarPedidoSncrValidator = vine.compile(
  vine.object({
    tipo: vine.enum(TIPOS_SNCR),
    quantidade: vine.number().withoutDecimals().min(10).max(50).optional().nullable(),
  })
)

/** O access_token do SNCR: só trafega, nunca é gravado. */
export const executarPedidoSncrValidator = vine.compile(
  vine.object({
    accessToken: vine.string().trim().minLength(20).maxLength(8000),
  })
)
