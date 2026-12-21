import db from '@adonisjs/lucid/services/db'

/**
 * Interruptores da plataforma, guardados no banco para o dono mudar no admin
 * sem deploy. Cada chave tem um padrão no código: tabela vazia = tudo no padrão.
 *
 * A leitura fica alguns segundos em memória, porque a escuta consulta isto a
 * cada trecho de áudio. Gravar limpa a memória deste processo na hora.
 */
export interface ConfigEscuta {
  /** `vivo`: texto palavra a palavra (gpt-live-transcribe). `trechos`: a cada pausa (gpt-transcribe). */
  modo: 'vivo' | 'trechos'
  /** Organizar o SOAP durante a consulta, sem esperar o médico encerrar. */
  soapAoVivo: boolean
  /** A escuta sugere ganchos de conversa (assunto pessoal que o paciente contou). O médico ainda pode desligar os dele. */
  ganchos: boolean
}

/**
 * Rede de médicos que atende a demanda do bula (consulta avulsa). Valores de
 * operação; dinheiro (preço, honorário, taxa) mora em tele_precos.
 */
export interface ConfigRede {
  /** Liga o Pix de R$ 0,01 que valida a chave do médico (precisa da Efí configurada). */
  pixValidacaoAtiva: boolean
  /** Por quanto tempo, no máximo, um toque em "Disponível" vale. */
  disponibilidadeMaxHoras: number
  /** Atendimentos escritos em aberto por médico ao mesmo tempo. */
  escritasAbertasMax: number
  /** Quando o honorário vai para a chave do médico. */
  modoRepassePadrao: 'imediato' | 'semanal' | 'mensal'
  /** Minutos que a oferta fica aberta aos médicos (vale quando o CTA abrir). */
  minutosOferta: number
  /** Minutos para o paciente pagar o Pix depois do aceite. */
  minutosPagamento: number
  /** Horas para o médico responder um atendimento escrito. */
  prazoEscritaHoras: number
  /** Minutos de tolerância na sala de vídeo antes de marcar a falta. */
  toleranciaFaltaMin: number
  /** Remarcações permitidas por pedido com paciente ausente. */
  remarcacoesMax: number
  /** Dias com dinheiro retido em averiguação antes do alerta ao admin. */
  averiguacaoDiasAlerta: number
  /** Minutos em que a oferta fica só com os médicos da área, antes de abrir para todos. */
  minutosOfertaArea: number
  /** Minutos que o médico tem para entrar na sala depois do Pix; passou, o paciente é reembolsado. */
  medicoEntraEmMin: number
  /** Modalidades que o paciente pode pedir (o CTA lança só com vídeo). */
  videoAberto: boolean
  escritaAberta: boolean
}

const PADRAO_REDE: ConfigRede = {
  pixValidacaoAtiva: false,
  disponibilidadeMaxHoras: 4,
  escritasAbertasMax: 5,
  modoRepassePadrao: 'imediato',
  minutosOferta: 10,
  minutosPagamento: 15,
  prazoEscritaHoras: 2,
  toleranciaFaltaMin: 10,
  remarcacoesMax: 1,
  averiguacaoDiasAlerta: 3,
  minutosOfertaArea: 3,
  medicoEntraEmMin: 10,
  videoAberto: true,
  escritaAberta: false,
}

/** Limites de cada número da rede (o admin não grava fora deles). */
export const LIMITES_REDE: Record<
  Exclude<keyof ConfigRede, 'pixValidacaoAtiva' | 'modoRepassePadrao' | 'videoAberto' | 'escritaAberta'>,
  [number, number]
> = {
  disponibilidadeMaxHoras: [1, 12],
  escritasAbertasMax: [1, 20],
  minutosOferta: [2, 60],
  minutosPagamento: [5, 60],
  prazoEscritaHoras: [1, 48],
  toleranciaFaltaMin: [3, 30],
  remarcacoesMax: [0, 3],
  averiguacaoDiasAlerta: [1, 30],
  minutosOfertaArea: [1, 30],
  medicoEntraEmMin: [3, 60],
}

/**
 * Dinheiro da rede (etapa 3). Valores em centavos. O envio automático ao
 * médico nasce desligado: liga no admin depois do teste com centavos.
 */
export interface ConfigDinheiro {
  envioAutomatico: boolean
  tetoEnvioCentavos: number
  tetoMedicoDiaCentavos: number
  tetoDiaCentavos: number
  /** Repasse semanal: dia da semana (0 = domingo) e hora (Brasília). */
  diaSemana: number
  /** Repasse mensal: dia do mês. */
  diaMes: number
  horaEnvio: number
  /** Hora (Brasília) da conferência automática do dia. */
  horaConferencia: number
}
const PADRAO_DINHEIRO: ConfigDinheiro = {
  envioAutomatico: false,
  tetoEnvioCentavos: 50_000,
  tetoMedicoDiaCentavos: 100_000,
  tetoDiaCentavos: 300_000,
  diaSemana: 1,
  diaMes: 5,
  horaEnvio: 10,
  horaConferencia: 6,
}
export const LIMITES_DINHEIRO: Record<Exclude<keyof ConfigDinheiro, 'envioAutomatico'>, [number, number]> = {
  tetoEnvioCentavos: [100, 1_000_000],
  tetoMedicoDiaCentavos: [100, 2_000_000],
  tetoDiaCentavos: [100, 10_000_000],
  diaSemana: [0, 6],
  diaMes: [1, 28],
  horaEnvio: [0, 23],
  horaConferencia: [0, 23],
}

const PADROES = {
  'ia.escuta': { modo: 'vivo', soapAoVivo: true, ganchos: true } as ConfigEscuta,
  'tele.rede': PADRAO_REDE,
  'tele.dinheiro': PADRAO_DINHEIRO,
}
type Chave = keyof typeof PADROES

const VALIDADE_MS = 8000
const memoria = new Map<string, { valor: unknown; ate: number }>()

function normalizar<K extends Chave>(chave: K, bruto: any): (typeof PADROES)[K] {
  const padrao = PADROES[chave] as any
  if (chave === 'ia.escuta') {
    return {
      modo: bruto?.modo === 'trechos' ? 'trechos' : bruto?.modo === 'vivo' ? 'vivo' : padrao.modo,
      soapAoVivo: typeof bruto?.soapAoVivo === 'boolean' ? bruto.soapAoVivo : padrao.soapAoVivo,
      ganchos: typeof bruto?.ganchos === 'boolean' ? bruto.ganchos : padrao.ganchos,
    } as (typeof PADROES)[K]
  }
  if (chave === 'tele.rede') {
    const p = PADRAO_REDE
    const r: ConfigRede = {
      ...p,
      pixValidacaoAtiva: typeof bruto?.pixValidacaoAtiva === 'boolean' ? bruto.pixValidacaoAtiva : p.pixValidacaoAtiva,
      videoAberto: typeof bruto?.videoAberto === 'boolean' ? bruto.videoAberto : p.videoAberto,
      escritaAberta: typeof bruto?.escritaAberta === 'boolean' ? bruto.escritaAberta : p.escritaAberta,
      modoRepassePadrao: ['imediato', 'semanal', 'mensal'].includes(bruto?.modoRepassePadrao)
        ? bruto.modoRepassePadrao
        : p.modoRepassePadrao,
    }
    for (const [k, [min, max]] of Object.entries(LIMITES_REDE) as Array<[keyof typeof LIMITES_REDE, [number, number]]>) {
      const v = Number(bruto?.[k])
      r[k] = Number.isInteger(v) && v >= min && v <= max ? v : p[k]
    }
    return r as (typeof PADROES)[K]
  }
  if (chave === 'tele.dinheiro') {
    const p = PADRAO_DINHEIRO
    const r: ConfigDinheiro = {
      ...p,
      envioAutomatico: typeof bruto?.envioAutomatico === 'boolean' ? bruto.envioAutomatico : p.envioAutomatico,
    }
    for (const [k, [min, max]] of Object.entries(LIMITES_DINHEIRO) as Array<[keyof typeof LIMITES_DINHEIRO, [number, number]]>) {
      const v = Number(bruto?.[k])
      r[k] = Number.isInteger(v) && v >= min && v <= max ? v : p[k]
    }
    return r as (typeof PADROES)[K]
  }
  return padrao
}

export async function lerConfiguracao<K extends Chave>(chave: K): Promise<(typeof PADROES)[K]> {
  const guardado = memoria.get(chave)
  if (guardado && guardado.ate > Date.now()) return guardado.valor as (typeof PADROES)[K]
  let valor = PADROES[chave]
  try {
    const linha = await db.from('configuracoes').where('chave', chave).first()
    if (linha) valor = normalizar(chave, typeof linha.valor === 'string' ? JSON.parse(linha.valor) : linha.valor)
  } catch {
    // Sem a tabela (migration ainda não rodou) vale o padrão do código.
  }
  memoria.set(chave, { valor, ate: Date.now() + VALIDADE_MS })
  return valor
}

export async function gravarConfiguracao<K extends Chave>(chave: K, novo: Partial<(typeof PADROES)[K]>, userId: number) {
  const atual = await lerConfiguracao(chave)
  const valor = normalizar(chave, { ...atual, ...novo })
  await db.rawQuery(
    `INSERT INTO configuracoes (chave, valor, updated_by, updated_at) VALUES (?, ?::jsonb, ?, now())
     ON CONFLICT (chave) DO UPDATE SET valor = EXCLUDED.valor, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [chave, JSON.stringify(valor), userId]
  )
  memoria.delete(chave)
  return valor
}
