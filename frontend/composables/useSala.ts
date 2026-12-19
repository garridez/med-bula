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
}

/** O que o paciente vê antes de entrar. */
export interface SalaPaciente {
  encerrada: boolean
  medico: { nome: string; crm: string | null; crmUf: string | null; especialidade: string | null }
  paciente: string
  agendadaPara: string | null
  consentiu: boolean
  escutaConsentida: boolean
  termo: { versao: string; telemedicina: string; escuta: string }
}

/** Médico: abre a sala da consulta e conversa com o servidor. */
export function useSalaMedico(consultaId: () => number) {
  const api = useApi()
  const base = () => `/api/consultas/${consultaId()}/sala`
  const canal: CanalSala = {
    entrar: async () => (await api.post<{ data: IceDaSala & { sala: number } }>(`${base()}/entrar`, {})).data,
    ice: async () => (await api.post<{ data: IceDaSala }>(`${base()}/ice`, {})).data,
    ler: async (depois) => (await api.get<{ data: LeituraSinais }>(`${base()}/sinais?depois=${depois}`)).data,
    enviar: (tipo, corpo) => api.post(`${base()}/sinais`, { tipo, corpo }),
  }
  return {
    canal,
    mostrar: () => api.get<{ data: SalaMedico | null }>(base()),
    abrir: () => api.post<{ data: SalaMedico }>(base(), {}),
    novoLink: () => api.post<{ data: SalaMedico }>(`${base()}/novo-link`, {}),
    encerrar: () => api.post(`${base()}/encerrar`, {}),
    conexao: (segundos: number) => api.post(`${base()}/conexao`, { segundos }),
  }
}

/** Paciente: entra pelo link (token), sem login. */
export function useSalaPaciente(token: () => string) {
  const { apiBase } = useRuntimeConfig().public
  const base = () => `${apiBase}/api/public/salas/${token()}`
  let consentimento = { consentimento: false, escuta: false, versao: '' }
  const canal: CanalSala = {
    entrar: async () => (await $fetch<{ data: IceDaSala & { sala: number } }>(`${base()}/entrar`, { method: 'POST', body: consentimento })).data,
    ice: async () => (await $fetch<{ data: IceDaSala }>(`${base()}/ice`, { method: 'POST', body: {} })).data,
    ler: async (depois) => (await $fetch<{ data: LeituraSinais }>(`${base()}/sinais?depois=${depois}`)).data,
    enviar: (tipo, corpo) => $fetch(`${base()}/sinais`, { method: 'POST', body: { tipo, corpo } }),
  }
  return {
    canal,
    mostrar: () => $fetch<{ data: SalaPaciente }>(base()),
    definirConsentimento(c: { consentimento: boolean; escuta: boolean; versao: string }) {
      consentimento = c
    },
    /** Autorizar a escuta depois de já estar na sala. */
    autorizarEscuta: (versao: string) => $fetch(`${base()}/entrar`, { method: 'POST', body: { consentimento: true, escuta: true, versao } }),
  }
}
