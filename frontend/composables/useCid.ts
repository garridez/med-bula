import { useApi } from '~/composables/useApi'

/** Código e descrição oficial da CID-10 (DATASUS). */
export interface ItemCid {
  codigo: string
  descricao: string
  nivel: 'categoria' | 'subcategoria'
  ativo: boolean
}

export function useCid() {
  const api = useApi()
  return {
    buscar: (q: string, limite = 10) => api.get<{ data: ItemCid[] }>(`/api/cid?q=${encodeURIComponent(q)}&limite=${limite}`),
  }
}
