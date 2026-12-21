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
    // Uma hora de conversa passa de 50 mil caracteres.
    texto: vine.string().trim().minLength(20).maxLength(150000),
    /** De onde veio o texto. 'microfone' é a escuta da consulta; 'telefone' fica reservado. */
    origem: vine.enum(['ditado', 'colado', 'microfone', 'telefone']).optional(),
    /** A consulta ainda está sendo ouvida: organiza o que já deu, sem gastar o teto de pedidos do dia. */
    parcial: vine.boolean().optional(),
  })
)

export const perguntaIaValidator = vine.compile(
  vine.object({ pergunta: vine.string().trim().minLength(3).maxLength(600) })
)

/** `automatica`: a tela escreveu no bloco sozinha (SOAP automático da escuta). Só com `aceita`. */
export const decisaoIaValidator = vine.compile(
  vine.object({ decisao: vine.enum(['aceita', 'ignorada']), automatica: vine.boolean().optional() })
)

/**
 * Ligar a escuta: o médico declara que o paciente foi informado e autorizou.
 * Sem `consentimento: true` a escuta não começa.
 */
export const escutaIaValidator = vine.compile(
  vine.object({
    consentimento: vine.boolean(),
    /** A tela caiu do modo ao vivo e pede a transcrição por trechos. */
    reserva: vine.boolean().optional(),
    /** A escuta foi ligada pela preferência do médico (presencial), não pelo botão. */
    automatica: vine.boolean().optional(),
  })
)

/** Interruptores da escuta, no admin. */
export const configEscutaValidator = vine.compile(
  vine.object({
    modo: vine.enum(['vivo', 'trechos']).optional(),
    soapAoVivo: vine.boolean().optional(),
    ganchos: vine.boolean().optional(),
  })
)

/** Preferências do médico para a IA (valem em qualquer aparelho). */
export const preferenciasIaValidator = vine.compile(
  vine.object({
    /** Ligar a escuta sozinha ao iniciar o atendimento presencial. */
    escutaAutomatica: vine.boolean().optional(),
    /** A escuta sugere assuntos pessoais para retomar a conversa. */
    ganchos: vine.boolean().optional(),
  })
)

export const ganchoValidator = vine.compile(
  vine.object({
    texto: vine.string().trim().minLength(3).maxLength(140),
    categoria: vine.enum(['time', 'hobby', 'trabalho', 'familia', 'pet', 'viagem', 'interesse']),
  })
)
export const ganchoAjusteValidator = vine.compile(
  vine.object({
    texto: vine.string().trim().minLength(3).maxLength(140).optional(),
    categoria: vine.enum(['time', 'hobby', 'trabalho', 'familia', 'pet', 'viagem', 'interesse']).optional(),
  })
)
