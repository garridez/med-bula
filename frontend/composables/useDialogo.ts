/**
 * Confirmação e avisos no padrão visual do med.bula, no lugar de confirm() e
 * alert() do navegador. O componente DialogosGlobais (em app.vue) desenha.
 *
 *   const confirmar = useConfirmar()
 *   if (!(await confirmar({ titulo: 'Cancelar o documento?', perigo: true }))) return
 *
 *   const aviso = useAviso()
 *   aviso.sucesso('Link copiado.')
 */
export interface PedidoConfirmacao {
  titulo: string
  mensagem?: string
  /** Texto do botão que confirma. Padrão: "Confirmar". */
  confirmar?: string
  /** Texto do botão que desiste. Padrão: "Voltar". */
  cancelar?: string
  /** Ação que apaga, cancela ou encerra: botão vermelho. */
  perigo?: boolean
}

export interface Aviso {
  id: number
  tipo: 'sucesso' | 'erro' | 'info'
  texto: string
}

// Estado de módulo: o app é SPA e estes diálogos só existem no navegador.
const pedido = ref<(PedidoConfirmacao & { resolver: (v: boolean) => void }) | null>(null)
const avisos = ref<Aviso[]>([])
let proximoId = 1

export function useConfirmar() {
  return (opcoes: PedidoConfirmacao): Promise<boolean> => {
    if (import.meta.server) return Promise.resolve(false)
    // Um pedido por vez: o anterior, se houver, conta como "não".
    pedido.value?.resolver(false)
    return new Promise<boolean>((resolve) => {
      pedido.value = { ...opcoes, resolver: resolve }
    })
  }
}

export function useAviso() {
  function mostrar(tipo: Aviso['tipo'], texto: string, ms: number) {
    if (import.meta.server) return
    const id = proximoId++
    avisos.value = [...avisos.value.slice(-3), { id, tipo, texto }]
    setTimeout(() => fechar(id), ms)
  }
  function fechar(id: number) {
    avisos.value = avisos.value.filter((a) => a.id !== id)
  }
  return {
    sucesso: (texto: string) => mostrar('sucesso', texto, 4000),
    info: (texto: string) => mostrar('info', texto, 5000),
    erro: (texto: string) => mostrar('erro', texto, 8000),
    fechar,
  }
}

/** Uso interno do componente DialogosGlobais. */
export function useEstadoDialogos() {
  function responder(valor: boolean) {
    pedido.value?.resolver(valor)
    pedido.value = null
  }
  return { pedido, avisos, responder }
}
