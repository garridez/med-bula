import vine from '@vinejs/vine'

/** Recado da conexão (oferta, resposta, candidato ICE). O corpo é do WebRTC. */
export const sinalValidator = vine.compile(
  vine.object({
    tipo: vine.enum(['oi', 'offer', 'answer', 'ice', 'tchau']),
    corpo: vine.any().optional(),
  })
)

export const entrarSalaValidator = vine.compile(
  vine.object({
    consentimento: vine.boolean(),
    // Desde o termo 2026-12-21 a transcrição está no termo; o campo é aceito e ignorado.
    escuta: vine.boolean().optional(),
    versao: vine.string().trim().maxLength(20),
  })
)

export const conexaoValidator = vine.compile(
  vine.object({
    segundos: vine.number().min(0).max(86400),
  })
)

export const tiqueteValidator = vine.compile(
  vine.object({
    tiquete: vine.string().trim().maxLength(64),
  })
)
