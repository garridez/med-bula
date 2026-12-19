import vine from '@vinejs/vine'

/**
 * Validadores da área do paciente (consulta avulsa, etapa 4). A regra de
 * negócio (titular adulto com CPF, um pedido por vez, alarme) fica no serviço
 * e no banco; aqui só a forma.
 */

export const pedirCodigoValidator = vine.compile(
  vine.object({
    celular: vine.string().trim().maxLength(30),
  })
)

export const entrarPacienteValidator = vine.compile(
  vine.object({
    celular: vine.string().trim().maxLength(30),
    codigo: vine.string().trim().maxLength(12),
    origem: vine.string().trim().maxLength(120).optional().nullable(),
  })
)

export const pessoaValidator = vine.compile(
  vine.object({
    nome: vine.string().trim().minLength(3).maxLength(200),
    nascimento: vine.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/),
    sexo: vine.enum(['M', 'F', 'O']).optional().nullable(),
    cpf: vine.string().trim().maxLength(20).optional().nullable(),
    parentesco: vine.enum(['filho', 'conjuge', 'pai_mae', 'outro']).optional().nullable(),
  })
)

export const comecarPedidoValidator = vine.compile(
  vine.object({
    pessoaId: vine.number().positive(),
    modalidade: vine.enum(['video', 'escrita']),
    alarmes: vine.array(vine.string().trim().maxLength(30)).maxLength(20),
    origem: vine
      .object({
        tipo: vine.string().trim().maxLength(10).optional().nullable(),
        ref: vine.string().trim().maxLength(120).optional().nullable(),
        url: vine.string().trim().maxLength(500).optional().nullable(),
      })
      .optional()
      .nullable(),
  })
)

export const queixaValidator = vine.compile(
  vine.object({
    queixa: vine.string().maxLength(4000),
  })
)

export const enviarPedidoValidator = vine.compile(
  vine.object({
    consentimentos: vine.array(vine.enum(['telemedicina', 'dados_saude', 'ausencia'])).maxLength(3),
    versao: vine.string().trim().maxLength(20),
  })
)
