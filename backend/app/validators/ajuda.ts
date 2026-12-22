import vine from '@vinejs/vine'

export const buscaAjudaValidator = vine.compile(
  vine.object({
    q: vine.string().trim().maxLength(200).optional(),
    /** A tela pede o registro só quando a pessoa termina de digitar e não achou nada. */
    registrar: vine.boolean().optional(),
    tela: vine.string().trim().maxLength(200).optional(),
  })
)

export const perguntarAjudaValidator = vine.compile(
  vine.object({
    pergunta: vine.string().trim().minLength(2).maxLength(600),
    tela: vine.string().trim().maxLength(200).optional(),
    historico: vine
      .array(
        vine.object({
          pergunta: vine.string().trim().maxLength(600),
          resposta: vine.string().trim().maxLength(2500),
        })
      )
      .maxLength(3)
      .optional(),
  })
)

export const avaliarAjudaValidator = vine.compile(
  vine.object({
    util: vine.boolean(),
    comentario: vine.string().trim().maxLength(600).optional(),
    tela: vine.string().trim().maxLength(200).optional(),
  })
)

export const tratarLacunaValidator = vine.compile(
  vine.object({
    nota: vine.string().trim().maxLength(300).optional(),
  })
)

export const listarLacunasValidator = vine.compile(
  vine.object({
    tratadas: vine.boolean().optional(),
    pagina: vine.number().min(1).max(1000).optional(),
  })
)

export const suporteAjudaValidator = vine.compile(
  vine.object({
    /** O que a pessoa escreveu no "Falar com a equipe". Só vai para o e-mail; não fica guardado. */
    relato: vine.string().trim().maxLength(1200).optional(),
  })
)
