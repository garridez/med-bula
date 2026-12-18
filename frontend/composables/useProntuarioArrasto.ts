/** O que está sendo arrastado em "Personalizar": um bloco da grade ou um item da biblioteca. */
export type Arrasto = { tipo: 'bloco'; id: string } | { tipo: 'novo'; chave: string } | null

const arrasto = ref<Arrasto>(null)

export function useProntuarioArrasto() {
  return arrasto
}
