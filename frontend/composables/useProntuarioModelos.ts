import { useApi } from '~/composables/useApi'
import type { Estrutura, ItemBiblioteca } from '~/utils/prontuario'

export interface ModeloProntuario {
  /** 'm:<id>' (do médico) ou 'p:<chave>' (pronto). */
  ref: string
  id?: number
  nome: string
  descricao?: string
  daEspecialidade?: boolean
  estrutura: Estrutura
}

export interface ListaDeModelos {
  padrao: string
  meus: ModeloProntuario[]
  prontos: ModeloProntuario[]
  biblioteca: ItemBiblioteca[]
}

export function useProntuarioModelos() {
  const api = useApi()
  return {
    listar: () => api.get<{ data: ListaDeModelos }>('/api/prontuario/modelos'),
    criar: (body: { nome: string; estrutura: Estrutura; padrao?: boolean }) =>
      api.post<{ data: ModeloProntuario; padrao: string }>('/api/prontuario/modelos', body),
    alterar: (id: number, body: { nome: string; estrutura: Estrutura; padrao?: boolean }) =>
      api.patch<{ data: ModeloProntuario; padrao: string }>(`/api/prontuario/modelos/${id}`, body),
    apagar: (id: number) => api.delete<{ ok: true; padrao: string }>(`/api/prontuario/modelos/${id}`),
    definirPadrao: (ref: string) => api.post<{ padrao: string }>('/api/prontuario/modelos/padrao', { ref }),
  }
}
