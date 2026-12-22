import { useApi } from '~/composables/useApi'

export type EstadoConexao = 'ok' | 'aviso' | 'erro' | 'desligado'
export type Nivel = 'erro' | 'aviso' | 'info'

export interface VariavelVista {
  nome: string
  grupo: string
  descricao: string
  preenchida: boolean
  origem: 'segredo' | 'painel' | 'ambiente' | 'padrao' | 'vazia'
  segredo: string | null
  segredoFalhou: string | null
  valor: string | null
  padrao: string | null
  sensivel: boolean
}

export interface Achado {
  nivel: Nivel
  grupo: string
  titulo: string
  detalhe?: string
  vars: string[]
}

export interface GrupoAmbiente {
  id: string
  titulo: string
  estado: 'ok' | 'aviso' | 'erro'
  achados: Achado[]
  variaveis: VariavelVista[]
}

export interface Verificacao {
  id: string
  servico: string
  nome: string
  estado: EstadoConexao
  ms: number | null
  mensagem: string
  detalhes: string[]
}

export interface Rodada {
  id: number | null
  origem: 'manual' | 'automatica'
  iniciadaEm: string
  terminadaEm: string
  erros: number
  avisos: number
  resultado: Verificacao[]
}

export interface Pendencia {
  id: string
  area: string
  nivel: Nivel
  titulo: string
  quantidade: number
  detalhe?: string
  link?: string
}

export interface FalhaRegistrada {
  id: number
  servico: string
  servicoNome: string
  operacao: string
  httpStatus: number | null
  codigo: string | null
  mensagem: string
  ref: string | null
  primeiraEm: string
  ultimaEm: string
  repeticoes: number
}

export interface ListaFalhas {
  dias: number
  servico: string | null
  ultimas24h: number
  totais: { servico: string; servicoNome: string; vezes: number; linhas: number; ultimaEm: string }[]
  falhas: FalhaRegistrada[]
}

export interface Integridade {
  geradoEm: string
  servidor: { iniciadoEm: string; node: string; verificacaoAutomaticaMin: number }
  ambiente: { producao: boolean; erros: number; avisos: number; segredosLidos: boolean; grupos: GrupoAmbiente[] }
  conexoes: { ultima: Rodada | null; ultimaAutomatica: string | null }
  pendencias: Pendencia[]
  falhas: ListaFalhas
}

export function useIntegridade() {
  const api = useApi()
  return {
    carregar: () => api.get<{ data: Integridade }>('/api/admin/integridade'),
    verificar: () => api.post<{ data: Rodada }>('/api/admin/integridade/verificar'),
    falhas: (servico: string | null, dias: number) => {
      const qs = new URLSearchParams({ dias: String(dias) })
      if (servico) qs.set('servico', servico)
      return api.get<{ data: ListaFalhas }>(`/api/admin/integridade/falhas?${qs.toString()}`)
    },
  }
}
