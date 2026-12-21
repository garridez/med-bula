import { useApi } from '~/composables/useApi'
import type { ExamItem } from '~/composables/useDocuments'

/** Código e termo oficial da TUSS 22 (ANS). */
export interface ItemTuss {
  codigo: string
  termo: string
  ativo: boolean
}

/** Bateria de exames do médico. Só ele vê e usa. */
export interface ModeloExames {
  id: number
  nome: string
  itens: ExamItem[]
  atualizadoEm: string
}

export function useExames() {
  const api = useApi()
  return {
    buscar: (q: string, limite = 12) =>
      api.get<{ data: ItemTuss[] }>(`/api/exames/tuss?q=${encodeURIComponent(q)}&limite=${limite}`),
    modelos: () => api.get<{ data: ModeloExames[]; limite: number }>('/api/exames/modelos'),
    criarModelo: (nome: string, itens: ExamItem[]) => api.post<{ data: ModeloExames }>('/api/exames/modelos', { nome, itens }),
    atualizarModelo: (id: number, nome: string, itens: ExamItem[]) =>
      api.put<{ data: ModeloExames }>(`/api/exames/modelos/${id}`, { nome, itens }),
    apagarModelo: (id: number) => api.delete(`/api/exames/modelos/${id}`),
  }
}

/** "40304361" vira "4.03.04.36-1", como a TUSS aparece nas guias. */
export function formatarTuss(c: string | null | undefined): string {
  const d = String(c ?? '').replace(/\D/g, '')
  return d.length === 8 ? `${d[0]}.${d.slice(1, 3)}.${d.slice(3, 5)}.${d.slice(5, 7)}-${d[7]}` : d
}
