import { useApi } from '~/composables/useApi'
import type { TipoSncr } from '~/utils/sncr'

export type StatusLoteSncr =
  | 'criado'
  | 'enviado'
  | 'concluido'
  | 'sem_saldo'
  | 'erro'
  | 'incerto'
  | 'expirado'

export interface ConfigSncr {
  ambiente: 'hmg' | 'prd'
  apiUrl: string
  retornoPath: string
  cnpjConfigurado: boolean
  prescritor: { conselho: string; uf: string; documento: string } | null
  limites: {
    nrMinPorPedido: number
    nrMaxPorPedido: number
    nrMaxPorDia: number
    brancaPorPedido: number
    brancaPedidosPorMes: number
  }
  tipos: Array<{ tipo: TipoSncr; rotulo: string; notificacao: boolean }>
  /** Receita controlada: desligada | treinamento (hmg) | ativa (prd) */
  emissao: 'desligada' | 'treinamento' | 'ativa'
  /** Último dia em que RCE e RET saem sem número do SNCR (AAAA-MM-DD) */
  transicaoAte: string
  emTransicao: boolean
}

export interface LoteSncr {
  id: string
  ambiente: 'hmg' | 'prd'
  tipo: TipoSncr
  rotulo: string
  status: StatusLoteSncr
  quantidadePedida: number | null
  quantidadeRecebida: number | null
  saldoSncr: number | null
  /** O que o SNCR respondeu, quando o pedido não trouxe número (para o suporte). */
  respostaCrua?: string | null
  /** Números lidos depois, da resposta gravada, sem novo pedido. */
  recuperadoEm?: string | null
  inicio: string | null
  fim: string | null
  mensagem: string | null
  httpStatus: number | null
  criadoEm: string | null
  respondidoEm: string | null
}

export interface ResumoSncr {
  ambiente: 'hmg' | 'prd'
  /** disponivel: só o que serve ao CRM atual; outroCrm: pedido com CRM ou UF antigos. */
  saldo: Record<TipoSncr, { disponivel: number; usado: number; inutilizado: number; outroCrm: number }>
  /** Saldo da cota na vigilância que o SNCR informou no último pedido de cada tipo. */
  naVigilancia?: Partial<Record<TipoSncr, { saldo: number; em: string }>>
  lotes: LoteSncr[]
  crmVerificado: boolean
}

/**
 * Config do SNCR carregada uma vez por sessão do app (o editor da receita
 * usa para dizer como cada controlado vai sair). Só médico tem acesso.
 */
export function useSncrConfig() {
  const cfg = useState<ConfigSncr | null>('mb_sncr_config', () => null)
  const carregando = useState<boolean>('mb_sncr_config_carregando', () => false)
  if (import.meta.client && !cfg.value && !carregando.value) {
    carregando.value = true
    useSncr()
      .config()
      .then((r) => (cfg.value = r.data))
      .catch(() => {})
      .finally(() => (carregando.value = false))
  }
  return cfg
}

/** Onde o pedido em curso fica guardado durante a ida ao gov.br. */
export const CHAVE_PEDIDO_SNCR = 'mb_sncr_pedido'

export function useSncr() {
  const api = useApi()
  return {
    config: () => api.get<{ data: ConfigSncr }>('/api/sncr/config'),
    resumo: () => api.get<{ data: ResumoSncr }>('/api/sncr/resumo'),
    criarPedido: (tipo: TipoSncr, quantidade: number | null) =>
      api.post<{ data: LoteSncr }>('/api/sncr/lotes', { tipo, quantidade }),
    executarPedido: (id: string, accessToken: string) =>
      api.post<{ data: { lote: LoteSncr; recebidos: number } }>(
        `/api/sncr/lotes/${id}/executar`,
        { accessToken }
      ),
  }
}

/** URL de login do SNCR (gov.br). O retorno volta com ?session_id=... */
export function urlLoginSncr(apiUrl: string, retornoUrl: string, loteId: string): string {
  const u = new URL(`${apiUrl.replace(/\/+$/, '')}/api/v1/auth/login`)
  u.searchParams.set('client_url', retornoUrl)
  u.searchParams.set('state', loteId)
  return u.toString()
}

/**
 * Troca o session_id pelo access_token. Tem que sair do navegador: o SNCR
 * amarra o session_id ao Origin que iniciou o login. O session_id vale 30 s
 * e serve uma vez só; o token também vale 30 s.
 */
export async function trocarSessaoSncr(apiUrl: string, sessionId: string): Promise<string> {
  const r = await fetch(
    `${apiUrl.replace(/\/+$/, '')}/api/v1/auth/token?session_id=${encodeURIComponent(sessionId)}`,
    { method: 'GET', headers: { Accept: 'application/json' } }
  )
  let corpo: any = null
  try {
    corpo = await r.json()
  } catch {
    corpo = null
  }
  if (!r.ok || !corpo?.access_token) {
    throw new Error(
      corpo?.error ||
        (r.status === 401
          ? 'Sessão do gov.br inválida ou expirada.'
          : `O SNCR não devolveu o acesso (HTTP ${r.status}).`)
    )
  }
  return String(corpo.access_token)
}
