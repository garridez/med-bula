/**
 * Media query reativa (matchMedia). O app logado é SPA, então no servidor
 * devolve o valor inicial e só passa a acompanhar a tela no navegador.
 *
 *   const telaLarga = useMidia('(min-width: 1024px)')
 *
 * Os cortes seguem o Tailwind: sm 640, md 768, lg 1024.
 */
export function useMidia(consulta: string, inicial = false) {
  const casa = ref(inicial)
  if (import.meta.client) {
    const mq = window.matchMedia(consulta)
    casa.value = mq.matches
    const aoMudar = (e: MediaQueryListEvent) => {
      casa.value = e.matches
    }
    onMounted(() => mq.addEventListener('change', aoMudar))
    onBeforeUnmount(() => mq.removeEventListener('change', aoMudar))
  }
  return casa
}
