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
  /** `duvida`: ponto que a IA não conseguiu atribuir com segurança; o médico confere com o paciente. */
  tipo: 'texto' | 'cid' | 'orientacao' | 'vitais' | 'duvida'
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
  ia: { ativa: boolean; restanteHoje: number; escutaRestanteMin?: number }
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
    /** `parcial`: a consulta ainda está sendo ouvida (SOAP se formando). */
    transcricao: (consultaId: number, texto: string, origem: 'ditado' | 'colado' | 'microfone' | 'telefone' = 'colado', parcial = false) =>
      api.post<{ data: { sugestoes: SugestaoIa[]; novas: number } }>(`${base(consultaId)}/transcricao`, parcial ? { texto, origem, parcial: true } : { texto, origem }),
    perguntar: (consultaId: number, pergunta: string) =>
      api.post<{ data: PerguntaIa }>(`${base(consultaId)}/perguntar`, { pergunta }),
    /** `automatica`: a tela escreveu no bloco sozinha (SOAP automático). Fica separado na trilha. */
    decidir: (sugestaoId: number, decisao: 'aceita' | 'ignorada', automatica = false) =>
      api.post<{ data: SugestaoIa }>(`/api/ia/sugestoes/${sugestaoId}/decidir`, automatica ? { decisao, automatica: true } : { decisao }),
    status: () => api.get<{ data: { ativa: boolean; restanteHoje: number } }>('/api/ia/status'),
  }
}
