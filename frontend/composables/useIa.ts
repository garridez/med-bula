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
  /** 'computador': da IA deste computador, sem conexão. Nunca entra sozinha no registro. */
  onde?: 'servidor' | 'computador'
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

export const CATEGORIAS_GANCHO = [
  { valor: 'time', nome: 'Time' },
  { valor: 'hobby', nome: 'Lazer' },
  { valor: 'trabalho', nome: 'Trabalho' },
  { valor: 'familia', nome: 'Família' },
  { valor: 'pet', nome: 'Bicho de estimação' },
  { valor: 'viagem', nome: 'Viagem' },
  { valor: 'interesse', nome: 'Interesse' },
] as const
export type CategoriaGancho = (typeof CATEGORIAS_GANCHO)[number]['valor']

/** Assunto que o paciente contou, para o médico retomar a conversa. Não é dado clínico. */
export interface Gancho {
  id: number
  texto: string
  categoria: CategoriaGancho
  origem: 'ia' | 'medico'
  status: 'sugerido' | 'aceito'
  consultaId: number | null
  criadoEm: string
}

export interface GanchosDoPaciente {
  aceitos: Gancho[]
  /** O que a IA ouviu e espera o médico decidir. Some em 30 dias sem resposta. */
  sugeridos: Gancho[]
  maximo: number
}

/** Escolhas do médico. `escutaAutomatica` nula: ainda não foi perguntado. */
export interface PreferenciasIa {
  escutaAutomatica: boolean | null
  ganchos: boolean
}

export interface StatusIa {
  ativa: boolean
  restanteHoje: number
  /** O dono da plataforma mantém os ganchos ligados. */
  ganchosDisponiveis: boolean
  preferencias: PreferenciasIa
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
      api.post<{ data: { sugestoes: SugestaoIa[]; novas: number; ganchos?: number } }>(`${base(consultaId)}/transcricao`, parcial ? { texto, origem, parcial: true } : { texto, origem }),
    perguntar: (consultaId: number, pergunta: string) =>
      api.post<{ data: PerguntaIa }>(`${base(consultaId)}/perguntar`, { pergunta }),
    /** `automatica`: a tela escreveu no bloco sozinha (SOAP automático). Fica separado na trilha. */
    decidir: (sugestaoId: number, decisao: 'aceita' | 'ignorada', automatica = false) =>
      api.post<{ data: SugestaoIa }>(`/api/ia/sugestoes/${sugestaoId}/decidir`, automatica ? { decisao, automatica: true } : { decisao }),
    status: () => api.get<{ data: StatusIa }>('/api/ia/status'),
    salvarPreferencias: (p: Partial<{ escutaAutomatica: boolean; ganchos: boolean }>) =>
      api.patch<{ data: PreferenciasIa }>('/api/ia/preferencias', p),
    ganchos: {
      listar: (pacienteId: number) => api.get<{ data: GanchosDoPaciente }>(`/api/patients/${pacienteId}/ganchos`),
      criar: (pacienteId: number, texto: string, categoria: CategoriaGancho) =>
        api.post<{ data: Gancho }>(`/api/patients/${pacienteId}/ganchos`, { texto, categoria }),
      aceitar: (id: number, texto?: string) => api.post<{ data: Gancho }>(`/api/ganchos/${id}/aceitar`, texto ? { texto } : {}),
      editar: (id: number, dados: { texto?: string; categoria?: CategoriaGancho }) => api.patch<{ data: Gancho }>(`/api/ganchos/${id}`, dados),
      /** Serve para apagar um gancho e para recusar uma sugestão: nos dois casos a linha some. */
      apagar: (id: number) => api.delete<{ data: { ok: boolean } }>(`/api/ganchos/${id}`),
      apagarTodos: (pacienteId: number) => api.delete<{ data: { apagados: number } }>(`/api/patients/${pacienteId}/ganchos`),
    },
  }
}
