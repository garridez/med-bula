import { useApi } from '~/composables/useApi'
import { useAuthStore } from '~/stores/auth'

/**
 * Atendimento em andamento.
 *
 * A consulta pode ser minimizada: o médico sai da tela da consulta, mexe no
 * resto do sistema e volta por uma barra que fica no rodapé. O que ele ainda
 * não emitiu (itens da receita, exames, atestado) fica guardado na memória
 * desta aba; o prontuário já é salvo no servidor.
 *
 * Consulta esquecida aberta: a tela manda sinais de uso. Sem sinal por um
 * tempo (ou virando o dia), o servidor marca a consulta como parada e a tela
 * PERGUNTA ao médico. Nada é finalizado sozinho.
 *
 *   const atendimento = useAtendimento()
 *   atendimento.emAndamento.value   // consultas abertas e em uso
 *   atendimento.paradas.value       // abertas e sem movimento
 */
export interface AtendimentoAberto {
  id: number
  patientId: number
  patientName: string
  iniciadoEm: string | null
  atividadeEm: string | null
  parado: boolean
  /** Marcada para hoje (aparece na agenda de hoje do Início). */
  agendadaHoje: boolean
  semAssinatura: number
}

interface Resposta {
  data: AtendimentoAberto[]
  paradoMin: number
  encerradoEm?: string
}

/** Com a consulta na tela, a presença conta como uso por até este tempo sem toque. */
const PRESENCA_SEM_TOQUE_MS = 80 * 60 * 1000
/** Voltou a tocar depois deste tempo parado: confere na hora como estão as consultas. */
const VOLTOU_MS = 5 * 60 * 1000
const BATIDA_MS = 60 * 1000
const ADIAR_MS = 30 * 60 * 1000

// Estado de módulo: o app é SPA e o atendimento é do médico logado.
const abertos = ref<AtendimentoAberto[]>([])
const paradoMin = ref(40)
/** "Decidir depois": id da consulta e até quando não perguntar de novo. */
const adiados = ref<Record<number, number>>({})
const agora = ref(Date.now())
/** Rascunho do que ainda não foi emitido, por consulta. Só na memória da aba. */
const rascunhos = new Map<number, unknown>()

let ultimoToque = Date.now()
let houveToque = false
let vigia: ReturnType<typeof setInterval> | null = null
let relogio: ReturnType<typeof setInterval> | null = null
let pedindo = false

export function useAtendimento() {
  const api = useApi()
  const auth = useAuthStore()
  const route = useRoute()

  const ativo = () => import.meta.client && auth.isDoctor && !!auth.token

  function limpar() {
    abertos.value = []
    adiados.value = {}
    rascunhos.clear()
  }

  function receber(r: Resposta) {
    abertos.value = r.data
    paradoMin.value = r.paradoMin
    agora.value = Date.now()
  }

  async function carregar() {
    if (!ativo()) return limpar()
    if (pedindo) return
    pedindo = true
    try {
      receber(await api.get<Resposta>('/api/atendimentos/abertos'))
    } catch {
      /* sem rede: fica com o que já tinha */
    } finally {
      pedindo = false
    }
  }

  async function sinalizar() {
    if (!ativo() || pedindo) return
    pedindo = true
    try {
      receber(await api.post<Resposta>('/api/atendimentos/atividade', {}))
    } catch {
      /* tenta de novo na próxima batida */
    } finally {
      pedindo = false
    }
  }

  async function continuar(id: number) {
    receber(await api.post<Resposta>(`/api/atendimentos/${id}/continuar`, {}))
    const { [id]: _, ...resto } = adiados.value
    adiados.value = resto
  }

  async function finalizar(id: number) {
    const r = await api.post<Resposta>(`/api/atendimentos/${id}/finalizar`, {})
    receber(r)
    rascunhos.delete(id)
    return r.encerradoEm ?? null
  }

  function adiar(id: number) {
    adiados.value = { ...adiados.value, [id]: Date.now() + ADIAR_MS }
  }

  /** Consulta que está na tela agora (rota /consulta/:id), se houver. */
  const consultaNaTela = computed(() => {
    const m = /^\/consulta\/(\d+)/.exec(route.path)
    return m ? Number(m[1]) : null
  })

  const emAndamento = computed(() => abertos.value.filter((a) => !a.parado))
  const paradas = computed(() => abertos.value.filter((a) => a.parado))
  /** Parada sobre a qual a tela deve perguntar agora. */
  const paraPerguntar = computed(
    () => paradas.value.find((a) => (adiados.value[a.id] ?? 0) < agora.value) ?? null
  )

  function toque() {
    const t = Date.now()
    const voltou = t - ultimoToque > VOLTOU_MS
    ultimoToque = t
    houveToque = true
    if (voltou) carregar()
  }

  function visibilidade() {
    if (document.visibilityState === 'visible') carregar()
  }

  function batida() {
    agora.value = Date.now()
    if (!ativo()) {
      if (abertos.value.length) limpar()
      return
    }
    if (document.visibilityState !== 'visible') return
    if (!abertos.value.some((a) => !a.parado)) {
      houveToque = false
      return
    }
    const presente =
      consultaNaTela.value !== null &&
      emAndamento.value.some((a) => a.id === consultaNaTela.value) &&
      Date.now() - ultimoToque < PRESENCA_SEM_TOQUE_MS
    if (houveToque || presente) {
      houveToque = false
      sinalizar()
    }
  }

  /** Liga a vigia uma vez (quem chama é o AtendimentoVigia, em app.vue). */
  function ligarVigia() {
    if (!import.meta.client || vigia) return
    const op = { passive: true, capture: true } as const
    window.addEventListener('pointerdown', toque, op)
    window.addEventListener('keydown', toque, op)
    window.addEventListener('wheel', toque, op)
    document.addEventListener('visibilitychange', visibilidade)
    vigia = setInterval(batida, BATIDA_MS)
    relogio = setInterval(() => (agora.value = Date.now()), 1000)
    carregar()
  }

  function desligarVigia() {
    if (!vigia) return
    const op = { capture: true } as const
    window.removeEventListener('pointerdown', toque, op)
    window.removeEventListener('keydown', toque, op)
    window.removeEventListener('wheel', toque, op)
    document.removeEventListener('visibilitychange', visibilidade)
    clearInterval(vigia)
    if (relogio) clearInterval(relogio)
    vigia = null
    relogio = null
  }

  return {
    abertos,
    emAndamento,
    paradas,
    paraPerguntar,
    paradoMin,
    agora,
    consultaNaTela,
    carregar,
    continuar,
    finalizar,
    adiar,
    limpar,
    ligarVigia,
    desligarVigia,
    guardarRascunho: (id: number, dados: unknown) => rascunhos.set(id, dados),
    pegarRascunho: <T>(id: number) => (rascunhos.get(id) as T | undefined) ?? null,
    limparRascunho: (id: number) => rascunhos.delete(id),
  }
}

/** "12:34" ou "1:02:03" desde o início. */
export function tempoDecorrido(inicioIso: string | null, agoraMs: number): string {
  if (!inicioIso) return ''
  const ms = Math.max(0, agoraMs - new Date(inicioIso).getTime())
  const h = Math.floor(ms / 3600000)
  const min = Math.floor((ms % 3600000) / 60000)
  const sec = Math.floor((ms % 60000) / 1000)
  const mmss = `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
  return h > 0 ? `${h}:${mmss}` : mmss
}

/** "09:45", ou "17/12 às 18:05" quando não é de hoje. */
export function horaOuDia(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  const h = new Date()
  const hora = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
  const hoje =
    d.getFullYear() === h.getFullYear() && d.getMonth() === h.getMonth() && d.getDate() === h.getDate()
  if (hoje) return hora
  return `${d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} às ${hora}`
}
