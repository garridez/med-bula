import vine from '@vinejs/vine'
import { campoCpf, campoTelefone, campoUf, campoCrm } from '#validators/campos'

/**
 * Validadores da rede (consulta avulsa): convite, entrada do médico e admin.
 * Mensagens em português: o frontend mostra errors[0].message.
 */

const especialidades = () =>
  vine
    .array(
      vine.object({
        codigo: vine.string().trim().maxLength(60),
        rqe: vine.string().trim().maxLength(20).optional().nullable(),
        principal: vine.boolean(),
      })
    )
    .maxLength(5)
    .optional()

/** Cadastro do médico avulso pelo link do convite (público). */
export const cadastroConviteValidator = vine.compile(
  vine.object({
    nome: vine.string().trim().minLength(5).maxLength(200),
    cpf: campoCpf(),
    crm: campoCrm(),
    crmUf: campoUf(),
    celular: campoTelefone(),
    email: vine.string().trim().email().normalizeEmail().maxLength(254),
    senha: vine.string().minLength(8).maxLength(72),
    especialidades: especialidades(),
    generalista: vine.boolean().optional(),
  })
)

export const entrarValidator = vine.compile(
  vine.object({
    convite: vine.string().trim().maxLength(100).optional().nullable(),
  })
)

export const termosValidator = vine.compile(
  vine.object({
    versao: vine.string().trim().maxLength(20),
  })
)

export const modalidadesValidator = vine.compile(
  vine.object({
    aceitaVideo: vine.boolean(),
    aceitaEscrita: vine.boolean(),
  })
)

export const chaveValidator = vine.compile(
  vine.object({
    tipo: vine.enum(['cpf', 'cnpj', 'email', 'celular', 'aleatoria']),
    chave: vine.string().trim().minLength(3).maxLength(140),
  })
)

/** Quando o médico recebe pedido (migration 0052). Tudo opcional: manda só o que mudou. */
export const recebimentoValidator = vine.compile(
  vine.object({
    ligado: vine.boolean().optional(),
    modo: vine.enum(['sempre', 'horarios'] as const).optional(),
    horarios: vine
      .array(
        vine.object({
          dia: vine.number().withoutDecimals().min(0).max(6),
          de: vine.number().withoutDecimals().min(0).max(1439),
          ate: vine.number().withoutDecimals().min(1).max(1440),
        })
      )
      .maxLength(200)
      .optional(),
    fuso: vine.string().trim().maxLength(40).optional(),
  })
)

export const pausaValidator = vine.compile(
  vine.object({
    motivo: vine.string().trim().maxLength(300).optional().nullable(),
  })
)

// --------------------------------------------------------------- admin

export const conviteValidator = vine.compile(
  vine.object({
    nome: vine.string().trim().minLength(5).maxLength(200),
    crm: campoCrm(),
    crmUf: campoUf(),
    celular: campoTelefone(),
    email: vine.string().trim().email().normalizeEmail().maxLength(254).optional().nullable(),
    onda: vine.number().withoutDecimals().min(0).max(99).optional(),
    validadeDias: vine.number().withoutDecimals().min(1).max(60).optional(),
  })
)

export const decisaoValidator = vine.compile(
  vine.object({
    acao: vine.enum(['aprovar', 'devolver', 'pausar', 'reativar', 'remover', 'reanalisar']),
    motivo: vine.string().trim().maxLength(300).optional().nullable(),
  })
)

export const precoValidator = vine.compile(
  vine.object({
    modalidade: vine.enum(['video', 'escrita']),
    honorarioCentavos: vine.number().withoutDecimals().min(100).max(500000),
    taxaCentavos: vine.number().withoutDecimals().min(0).max(100000),
    /** Vazio = agora. */
    vigenteDesde: vine.date({ formats: { utc: true } }).optional().nullable(),
  })
)

export const configRedeValidator = vine.compile(
  vine.object({
    pixValidacaoAtiva: vine.boolean().optional(),
    disponibilidadeMaxHoras: vine.number().withoutDecimals().optional(),
    escritasAbertasMax: vine.number().withoutDecimals().optional(),
    modoRepassePadrao: vine.enum(['imediato', 'semanal', 'mensal']).optional(),
    minutosOferta: vine.number().withoutDecimals().optional(),
    minutosPagamento: vine.number().withoutDecimals().optional(),
    prazoEscritaHoras: vine.number().withoutDecimals().optional(),
    toleranciaFaltaMin: vine.number().withoutDecimals().optional(),
    remarcacoesMax: vine.number().withoutDecimals().optional(),
    averiguacaoDiasAlerta: vine.number().withoutDecimals().optional(),
    minutosOfertaArea: vine.number().withoutDecimals().optional(),
    medicoEntraEmMin: vine.number().withoutDecimals().optional(),
    videoAberto: vine.boolean().optional(),
    escritaAberta: vine.boolean().optional(),
  })
)

// --------------------------------------------------------- dinheiro (etapa 3)

export const ajusteValidator = vine.compile(
  vine.object({
    medicoId: vine.number().withoutDecimals().positive(),
    valorCentavos: vine.number().withoutDecimals().min(-1_000_000).max(1_000_000),
    motivo: vine.string().trim().minLength(5).maxLength(300),
  })
)

export const envioAdminValidator = vine.compile(
  vine.object({
    medicoId: vine.number().withoutDecimals().positive(),
    motivo: vine.string().trim().minLength(5).maxLength(300),
  })
)

export const motivoAdminValidator = vine.compile(
  vine.object({
    detalhe: vine.string().trim().minLength(5).maxLength(300),
  })
)

export const configDinheiroValidator = vine.compile(
  vine.object({
    envioAutomatico: vine.boolean().optional(),
    tetoEnvioCentavos: vine.number().withoutDecimals().optional(),
    tetoMedicoDiaCentavos: vine.number().withoutDecimals().optional(),
    tetoDiaCentavos: vine.number().withoutDecimals().optional(),
    diaSemana: vine.number().withoutDecimals().optional(),
    diaMes: vine.number().withoutDecimals().optional(),
    horaEnvio: vine.number().withoutDecimals().optional(),
    horaConferencia: vine.number().withoutDecimals().optional(),
  })
)

export const modoRepasseValidator = vine.compile(
  vine.object({
    modo: vine.enum(['imediato', 'semanal', 'mensal']).nullable(),
  })
)

export const testeCobrancaValidator = vine.compile(
  vine.object({
    valorCentavos: vine.number().withoutDecimals().min(1).max(100).optional(),
  })
)

export const testeCreditoValidator = vine.compile(
  vine.object({
    medicoId: vine.number().withoutDecimals().positive(),
  })
)

/** Áreas em que o médico quer receber pedido (códigos da lista do CFM) e se atende clínica geral. */
export const areasValidator = vine.compile(
  vine.object({
    areas: vine.array(vine.string().trim().maxLength(60)).maxLength(10),
    atendeGeral: vine.boolean(),
  })
)

export const concluirPedidoValidator = vine.compile(vine.object({ desfecho: vine.enum(['resolvido', 'presencial']) }))

export const decidirAusenciaValidator = vine.compile(
  vine.object({
    decisao: vine.enum(['liberar', 'devolver', 'remarcar']),
    motivo: vine.string().trim().minLength(5).maxLength(300),
    quando: vine.date({ formats: { utc: true } }).optional(),
  })
)

/** Lista de médicos para o convite em massa (CSV exportado do bula). */
export const importarConvitesValidator = vine.compile(
  vine.object({
    csv: vine.string().minLength(10).maxLength(600_000),
    validadeDias: vine.number().withoutDecimals().min(7).max(60).optional(),
  })
)
