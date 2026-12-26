/**
 * Modo contingência: liga o vigia da conexão e abre o cofre deste computador
 * (claude/medbula-contingencia-modelo.md). O service worker guarda a casca do
 * app para ele abrir sem servidor; nunca guarda resposta da API.
 */
import { useAuthStore } from '~/stores/auth'
import { escutarInstalacao } from '~/composables/useInstalarApp'
import { iniciarIaLocal } from '~/composables/useIaLocal'

export default defineNuxtPlugin(() => {
  // O aviso de que dá para instalar chega cedo: escuta antes de tudo.
  escutarInstalacao()
  // Janela aberta pelo med.bula Local: guarda a porta e o token antes de qualquer redirecionamento.
  iniciarIaLocal()
  const auth = useAuthStore()
  if (!auth.token) auth.hydrateFromStorage()
  useContingencia().iniciar()

  // Service worker só no build de produção e em contexto seguro (https, ou localhost).
  if (import.meta.dev || !window.isSecureContext || !('serviceWorker' in navigator)) return
  const registrar = () => navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {})
  if (document.readyState === 'complete') void registrar()
  else window.addEventListener('load', () => void registrar(), { once: true })
})
