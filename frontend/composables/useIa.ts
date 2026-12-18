import { useApi } from '~/composables/useApi'
import type { LetraSoap } from '~/utils/prontuario'

export interface AlertaIa {
  tipo: 'alergia' | 'exames'
  gravidade: 'alta' | 'info'
  titulo: string
  texto: string
  acao?: 'receita' | 'exames'
  chave: string
}

export interface SugestaoIa {
  id: number
  origem: 'registro' | 'transcricao'
  bloco: LetraSoap | null
  tipo: 'texto' | 'cid' | 'orientacao' | 'vitais'
  titulo: string
  texto: string
  dados: Record<string, any> | null
  status: 'pendente' | 'aceita' | 'ignorada' | 'substituida'
  createdAt: string
}

export interface ResumoIa {
  resumo: string
  pontos: Array<{ texto: string; fonte: string }>
  geradoEm: string
}

export interface PerguntaIa {
  id?: number
  pergunta: string
  resposta: string
  fontes: string[]
  em: string
}

export interface PainelIa {
  ia: { ativa: boolean; restanteHoje: number }
  alertas: AlertaIa[]
  resumo: ResumoIa | null
  sugestoes: SugestaoIa[]
  perguntas: PerguntaIa[]
}

/** IA no atendimento. Ela só propõe: o que o médico não aceita não entra no prontuário. */
export function useIa() {
  const api = useApi()
  const base = (consultaId: number) => `/api/ia/consultas/${consultaId}`
  return {
    painel: (consultaId: number, rascunho: string[] = []) =>
      api.post<{ data: PainelIa }>(`${base(consultaId)}/painel`, { rascunho }),
    resumo: (consultaId: number, refazer = false) =>
      api.post<{ data: ResumoIa }>(`${base(consultaId)}/resumo`, { refazer }),
    sugestoes: (consultaId: number) =>
      api.post<{ data: { sugestoes: SugestaoIa[]; novas: number } }>(`${base(consultaId)}/sugestoes`, {}),
    transcricao: (consultaId: number, texto: string, origem: 'ditado' | 'colado' | 'telefone' = 'colado') =>
      api.post<{ data: { sugestoes: SugestaoIa[]; novas: number } }>(`${base(consultaId)}/transcricao`, { texto, origem }),
    perguntar: (consultaId: number, pergunta: string) =>
      api.post<{ data: PerguntaIa }>(`${base(consultaId)}/perguntar`, { pergunta }),
    decidir: (sugestaoId: number, decisao: 'aceita' | 'ignorada') =>
      api.post<{ data: SugestaoIa }>(`/api/ia/sugestoes/${sugestaoId}/decidir`, { decisao }),
  }
}
