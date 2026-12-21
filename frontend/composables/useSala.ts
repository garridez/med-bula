import type { EnvioWhatsApp } from '~/composables/useDocuments'
import type { CanalSala, IceDaSala, LeituraSinais } from '~/composables/useConexaoSala'

/** Sala de vídeo da teleconsulta: o que o médico vê. */
export interface SalaMedico {
  id: number
  link: string | null
  expiraEm: string | null
  encerrada: boolean
  pacienteEntrouEm: string | null
  pacienteOnline: boolean
  pacienteConsentiu: boolean
  escutaConsentida: boolean
  conectadaEm: string | null
  segundosConectada: number
  paciente?: { nome: string; fone: string | null }
  /** Envio do link pelo WhatsApp do bula. disponivel=false: modelo ainda não ativado. */
  whatsapp?: { disponivel: boolean; ultimo: EnvioSala | null }
}

/** Último envio do link; linkTrocado: o médico gerou outro link depois. */
export type EnvioSala = EnvioWhatsApp & { linkTrocado: boolean }

/** O que o paciente vê antes de entrar. */
export interface SalaPaciente {
  encerrada: boolean
  medico: { nome: string; crm: string | null; crmUf: string | null; especialidade: string | null }
  paciente: string
  agendadaPara: string | null
  consentiu: boolean
  escutaConsentida: boolean
  termo: { versao: string; telemedicina: string }
}

/**
 * Recados da chamada com tempo limite e sem repetição automática: em rede
 * morta o pedido ficaria preso por minutos e travaria o giro que reconecta.
 * Quem repete é o giro (useConexaoSala), no ritmo dele.
 */
const CURTO = { timeout: 6000, retry: 0 } as const
const LENTO = { timeout: 15_000, retry: 0 } as const

/** Médico: abre a sala da consulta e conversa com o servidor. */
export function useSalaMedico(consultaId: () => number) {
  const api = useApi()
  const base = () => `/api/consultas/${consultaId()}/sala`
  const canal: CanalSala = {
    entrar: async () => (await api.post<{ data: IceDaSala & { sala: number } }>(`${base()}/entrar`, {}, LENTO)).data,
    ice: async () => (await api.post<{ data: IceDaSala }>(`${base()}/ice`, {}, CURTO)).data,
    ler: async (depois) => (await api.get<{ data: LeituraSinais }>(`${base()}/sinais?depois=${depois}`, CURTO)).data,
    enviar: (tipo, corpo) => api.post(`${base()}/sinais`, { tipo, corpo }, CURTO),
  }
  return {
    canal,
    mostrar: () => api.get<{ data: SalaMedico | null }>(base()),
    abrir: () => api.post<{ data: SalaMedico }>(base(), {}),
    novoLink: () => api.post<{ data: SalaMedico }>(`${base()}/novo-link`, {}),
    enviarWhatsapp: () => api.post<{ data: EnvioSala }>(`${base()}/whatsapp`, {}),
    encerrar: () => api.post(`${base()}/encerrar`, {}),
    conexao: (segundos: number) => api.post(`${base()}/conexao`, { segundos }),
  }
}

/** Paciente: entra pelo link (token), sem login. */
export function useSalaPaciente(token: () => string) {
  const { apiBase } = useRuntimeConfig().public
  const base = () => `${apiBase}/api/public/salas/${token()}`
  let consentimento = { consentimento: false, versao: '' }
  const canal: CanalSala = {
    entrar: async () => (await $fetch<{ data: IceDaSala & { sala: number } }>(`${base()}/entrar`, { method: 'POST', body: consentimento, ...LENTO })).data,
    ice: async () => (await $fetch<{ data: IceDaSala }>(`${base()}/ice`, { method: 'POST', body: {}, ...CURTO })).data,
    ler: async (depois) => (await $fetch<{ data: LeituraSinais }>(`${base()}/sinais?depois=${depois}`, CURTO)).data,
    enviar: (tipo, corpo) => $fetch(`${base()}/sinais`, { method: 'POST', body: { tipo, corpo }, ...CURTO }),
  }
  return {
    canal,
    mostrar: () => $fetch<{ data: SalaPaciente }>(base()),
    /** O termo é um só e já informa a transcrição por IA (versão 2026-12-21). */
    definirConsentimento(c: { consentimento: boolean; versao: string }) {
      consentimento = c
    },
  }
}
