import { useApi } from '~/composables/useApi'
import { useAuthStore } from '~/stores/auth'

/**
 * Assinatura do dia: o médico aprova uma vez no aplicativo do certificado,
 * marca "Manter a assinatura ativa hoje", e os próximos documentos saem
 * assinados sem novo QR code. O token fica no servidor; a tela só sabe se está
 * ativa e até quando.
 *
 *   const assinatura = useAssinaturaAtiva()
 *   const r = await assinatura.assinar(ids)
 *   // r.assinados saíram agora; r.pendentes precisam do QR code
 */
export interface EstadoAssinatura {
  ativa: boolean
  expiraEm: string | null
  provider: string | null
  assinaturas: number
  inatividadeMin: number
  /** Falso em acesso do suporte (personificado). */
  podeManter: boolean
}

export interface ResultadoAssinar {
  assinados: string[]
  pendentes: string[]
  falhas: { id: string; error: string }[]
  /** Por que os pendentes precisam do QR code. */
  motivoPendente: 'exige_aprovacao' | 'sessao_encerrada' | null
}

const VAZIO: EstadoAssinatura = {
  ativa: false,
  expiraEm: null,
  provider: null,
  assinaturas: 0,
  inatividadeMin: 30,
  podeManter: false,
}

// Estado de módulo: o app é SPA e a assinatura do dia é uma só por login.
const estado = ref<EstadoAssinatura>({ ...VAZIO })
const carregada = ref(false)
const assinando = ref(false)
let dono: number | null = null

export function useAssinaturaAtiva() {
  const api = useApi()
  const auth = useAuthStore()

  function limpar() {
    estado.value = { ...VAZIO }
    carregada.value = false
    dono = null
  }

  async function atualizar(): Promise<EstadoAssinatura> {
    if (import.meta.server || !auth.isDoctor || !auth.token) {
      limpar()
      return estado.value
    }
    try {
      const res = await api.get<{ data: EstadoAssinatura }>('/api/signature/authorization')
      estado.value = res.data
      carregada.value = true
      dono = auth.user?.id ?? null
    } catch {
      // Sem resposta do servidor: trata como não ativa. A assinatura segue pelo QR code.
      estado.value = { ...VAZIO }
    }
    return estado.value
  }

  /** Garante que o estado é deste usuário (troca de login, personificação). */
  async function garantir() {
    if (!carregada.value || dono !== (auth.user?.id ?? null)) await atualizar()
  }

  async function encerrar() {
    const res = await api.delete<{ data: EstadoAssinatura }>('/api/signature/authorization')
    estado.value = res.data
  }

  /**
   * Tenta assinar pela assinatura do dia. Sem ela, devolve tudo como pendente
   * (a tela abre o QR code). Nunca lança: falha vira pendente ou entra em falhas.
   */
  async function assinar(ids: string[]): Promise<ResultadoAssinar> {
    const tudoPendente: ResultadoAssinar = {
      assinados: [],
      pendentes: [...ids],
      falhas: [],
      motivoPendente: null,
    }
    if (!ids.length) return tudoPendente
    await garantir()
    if (!estado.value.ativa) return tudoPendente

    assinando.value = true
    try {
      const res = await api.post<{ data: ResultadoAssinar; autorizacao: EstadoAssinatura }>(
        '/api/signature/sign',
        { documentIds: ids }
      )
      estado.value = res.autorizacao
      return res.data
    } catch (e: any) {
      if (e?.data?.code === 'SESSAO_ENCERRADA') {
        await atualizar()
        return { ...tudoPendente, motivoPendente: 'sessao_encerrada' }
      }
      // Documento que não pode ser assinado (cancelado, de outro dia): o QR code
      // mostra o motivo exato.
      return tudoPendente
    } finally {
      assinando.value = false
    }
  }

  /** "18:00" no horário do navegador. */
  const ate = computed(() => {
    if (!estado.value.ativa || !estado.value.expiraEm) return ''
    return new Date(estado.value.expiraEm).toLocaleTimeString('pt-BR', {
      hour: '2-digit',
      minute: '2-digit',
    })
  })

  return {
    estado: readonly(estado),
    ativa: computed(() => estado.value.ativa),
    podeManter: computed(() => estado.value.podeManter),
    assinando: readonly(assinando),
    ate,
    atualizar,
    garantir,
    encerrar,
    assinar,
    limpar,
  }
}

/** Texto do aviso depois de assinar pela assinatura do dia. */
export function textoAssinados(n: number): string {
  return n === 1 ? 'Documento assinado.' : `${n} documentos assinados.`
}

/** Texto do aviso depois de assinar com o QR code; `ate` vem preenchido se a assinatura do dia ficou ativa. */
export function textoAposQr(n: number, ate: string): string {
  const base = textoAssinados(Math.max(1, n))
  return ate ? `${base} Assinatura ativa até ${ate}: os próximos saem sem QR code.` : base
}
