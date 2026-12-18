import vine from '@vinejs/vine'

export const painelIaValidator = vine.compile(
  vine.object({
    /** Itens da receita ainda não emitida (só na memória da aba do médico). */
    rascunho: vine.array(vine.string().trim().maxLength(400)).maxLength(40).optional(),
  })
)

export const resumoIaValidator = vine.compile(vine.object({ refazer: vine.boolean().optional() }))

export const transcricaoIaValidator = vine.compile(
  vine.object({
    texto: vine.string().trim().minLength(20).maxLength(30000),
    /** De onde veio o texto. 'telefone' fica reservado para a escuta pelo celular. */
    origem: vine.enum(['ditado', 'colado', 'telefone']).optional(),
  })
)

export const perguntaIaValidator = vine.compile(
  vine.object({ pergunta: vine.string().trim().minLength(3).maxLength(600) })
)

export const decisaoIaValidator = vine.compile(vine.object({ decisao: vine.enum(['aceita', 'ignorada']) }))
