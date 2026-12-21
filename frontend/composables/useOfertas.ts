import { useAuthStore } from '~/stores/auth'
import { reais, ROTULO_MODALIDADE_REDE, useRede, type OfertaMedico, type PedidoAceito } from '~/composables/useRede'

/**
 * Ofertas de pedido do bula para o médico, em qualquer tela do painel.
 * Um laço só (5 s com a aba à vista, 15 s escondida) para o app inteiro;
 * pedido novo toca um aviso curto e, se o médico deixou, mostra a
 * notificação do navegador. O WhatsApp continua sendo o aviso principal.
 */

let laco: ReturnType<typeof setTimeout> | null = null
let ligado = false
const conhecidas = new Set<number>()
let tituloOriginal = ''
let piscando: ReturnType<typeof setInterval> | null = null

function tocar() {
  try {
    const Ctx = (window as any).AudioContext || (window as any).webkitAudioContext
    if (!Ctx) return
    const ctx = new Ctx()
    const nota = (freq: number, inicio: number) => {
      const o = ctx.createOscillator()
      const g = ctx.createGain()
      o.type = 'sine'
      o.frequency.value = freq
      g.gain.setValueAtTime(0.0001, ctx.currentTime + inicio)
      g.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + inicio + 0.02)
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + inicio + 0.25)
      o.connect(g).connect(ctx.destination)
      o.start(ctx.currentTime + inicio)
      o.stop(ctx.currentTime + inicio + 0.3)
    }
    nota(880, 0)
    nota(1175, 0.18)
    setTimeout(() => ctx.close().catch(() => {}), 1000)
  } catch {}
}

function piscarTitulo(n: number) {
  if (piscando || document.visibilityState === 'visible') return
  tituloOriginal = document.title
  let alterna = false
  piscando = setInterval(() => {
    alterna = !alterna
    document.title = alterna ? `(${n}) Pedido do bula` : tituloOriginal
  }, 1000)
  const parar = () => {
    if (piscando) clearInterval(piscando)
    piscando = null
    document.title = tituloOriginal
    document.removeEventListener('visibilitychange', parar)
  }
  document.addEventListener('visibilitychange', parar)
}

export function useOfertas() {
  const auth = useAuthStore()
  const rede = useRede()
  const lista = useState<OfertaMedico[]>('rede-ofertas', () => [])
  const permissao = useState<string>('rede-notificacao', () => (import.meta.client && 'Notification' in window ? Notification.permission : 'unsupported'))

  async function carregar() {
    if (!auth.token || !auth.podeAtenderRede) {
      lista.value = []
      return
    }
    try {
      const r = await rede.ofertas()
      naRede = r.ativo !== false
      const novas = r.data.filter((o) => !conhecidas.has(o.ofertaId))
      for (const o of r.data) conhecidas.add(o.ofertaId)
      lista.value = r.data
      if (novas.length) avisar(novas)
    } catch {
      // Sem rede ou sessão vencida: o próximo giro tenta de novo.
    }
  }

  function avisar(novas: OfertaMedico[]) {
    tocar()
    piscarTitulo(lista.value.length)
    if (permissao.value === 'granted') {
      for (const o of novas.slice(0, 3)) {
        try {
          const n = new Notification('Pedido de consulta do bula', {
            body: `${ROTULO_MODALIDADE_REDE[o.modalidade]} · honorário ${reais(o.honorarioCentavos)}. Toque para ver.`,
            tag: `oferta-${o.ofertaId}`,
            icon: '/medbula-simbolo.svg',
          })
          n.onclick = () => {
            window.focus()
            navigateTo('/rede')
            n.close()
          }
        } catch {}
      }
    }
  }

  let naRede = true
  function agendar() {
    if (!ligado) return
    // Fora da rede: uma vez por minuto (basta para notar quando o admin aprovar ou o médico ficar disponível).
    const espera = !naRede ? 60_000 : document.visibilityState === 'visible' ? 5000 : 15000
    laco = setTimeout(async () => {
      await carregar()
      agendar()
    }, espera)
  }

  function ligar() {
    if (!import.meta.client || ligado) return
    ligado = true
    carregar().finally(agendar)
  }
  function desligar() {
    ligado = false
    if (laco) clearTimeout(laco)
    laco = null
  }

  async function pedirPermissao() {
    if (!('Notification' in window)) return
    permissao.value = await Notification.requestPermission()
  }

  async function aceitar(o: OfertaMedico): Promise<PedidoAceito> {
    const r = await rede.aceitarOferta(o.ofertaId)
    lista.value = lista.value.filter((x) => x.ofertaId !== o.ofertaId)
    return r.data
  }
  async function recusar(o: OfertaMedico) {
    try {
      await rede.recusarOferta(o.ofertaId)
    } finally {
      lista.value = lista.value.filter((x) => x.ofertaId !== o.ofertaId)
    }
  }
  function tirar(o: OfertaMedico) {
    lista.value = lista.value.filter((x) => x.ofertaId !== o.ofertaId)
  }

  return { lista, permissao, carregar, ligar, desligar, pedirPermissao, aceitar, recusar, tirar }
}
