/**
 * "Instalar o med.bula": ícone na área de trabalho e janela própria (PWA).
 * O navegador avisa que dá para instalar com o `beforeinstallprompt`, que
 * chega cedo: o plugin da contingência chama `escutarInstalacao` no início.
 * Chrome e Edge oferecem; Safari e Firefox não, e o botão não aparece.
 */
const evento = ref<any>(null)
const instalado = ref(false)
let escutando = false

function rodandoInstalado(): boolean {
  if (import.meta.server) return false
  return window.matchMedia?.('(display-mode: standalone)').matches || (navigator as any).standalone === true
}

export function escutarInstalacao() {
  if (escutando || import.meta.server) return
  escutando = true
  instalado.value = rodandoInstalado()
  window.addEventListener('beforeinstallprompt', (e) => {
    // Sem a barra automática do navegador: o botão do menu oferece na hora certa.
    e.preventDefault()
    evento.value = e
  })
  window.addEventListener('appinstalled', () => {
    instalado.value = true
    evento.value = null
  })
}

export function useInstalarApp() {
  const podeInstalar = computed(() => !!evento.value && !instalado.value)
  async function instalar(): Promise<boolean> {
    const e = evento.value
    if (!e) return false
    e.prompt()
    const escolha = await e.userChoice.catch(() => null)
    evento.value = null
    if (escolha?.outcome === 'accepted') {
      instalado.value = true
      return true
    }
    return false
  }
  return { podeInstalar, instalado: readonly(instalado), instalar }
}
