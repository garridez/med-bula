import type { Ref } from 'vue'

/**
 * O canto de baixo, à direita, é disputado: consulta minimizada, pedido do
 * bula, a chamada de vídeo e o botão do suporte. Quem ocupa o canto se
 * registra aqui e o botão do suporte sobe para não cobrir ninguém.
 *
 * Cada um informa quanto da tela ocupa a partir de baixo (do pé da janela até
 * o topo do elemento). Só conta o que está no canto direito ou na largura toda.
 */
export function useCantoDireito() {
  const alturas = useState<Record<string, number>>('canto-direito', () => ({}))
  const ocupado = computed(() => Math.max(0, ...Object.values(alturas.value)))
  return { alturas, ocupado }
}

export function ocuparCantoDireito(id: string, el: Ref<HTMLElement | null | undefined>) {
  const { alturas } = useCantoDireito()
  let ro: ResizeObserver | null = null

  function medir() {
    const e = el.value
    if (!e || !e.isConnected) {
      if (id in alturas.value) {
        const { [id]: _, ...resto } = alturas.value
        alturas.value = resto
      }
      return
    }
    const r = e.getBoundingClientRect()
    const noCanto = r.width > 0 && r.right >= window.innerWidth - 160
    const h = noCanto ? Math.max(0, Math.round(window.innerHeight - r.top)) : 0
    if (alturas.value[id] !== h) alturas.value = { ...alturas.value, [id]: h }
  }

  watch(
    el,
    (e, antes) => {
      if (antes && ro) ro.unobserve(antes)
      if (e) {
        ro ??= new ResizeObserver(() => medir())
        ro.observe(e)
      }
      nextTick(medir)
    },
    { flush: 'post' }
  )
  onMounted(() => {
    window.addEventListener('resize', medir)
    medir()
  })
  onBeforeUnmount(() => {
    window.removeEventListener('resize', medir)
    ro?.disconnect()
    const { [id]: _, ...resto } = alturas.value
    alturas.value = resto
  })
  return { medir }
}
