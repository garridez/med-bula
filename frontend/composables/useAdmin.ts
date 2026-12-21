import { useApi } from '~/composables/useApi'
import type { UserRole } from '~/composables/useUsers'

export type SubscriptionStatus = 'active' | 'past_due' | 'cancelled' | 'trial'

export interface AdminClinic {
  id: number
  name: string
  cnpj: string | null
  phone: string | null
  address: string | null
  plan: 'consultorio' | 'clinica' | 'portal'
  isActive: boolean
  subscriptionStatus: SubscriptionStatus
  monthlyFee: number | null
  subscriptionStartedAt: string | null
  nextBillingAt: string | null
  trialEndsAt: string | null
  createdAt: string
  updatedAt: string
  counts?: Partial<Record<UserRole, number>>
}

export interface AdminClinicWithUsers extends AdminClinic {
  users: {
    id: number
    fullName: string
    email: string
    role: UserRole
    isActive: boolean
    lastLoginAt: string | null
  }[]
}

export interface AdminMetrics {
  totalClinics: number
  byStatus: Record<SubscriptionStatus, number>
  byPlan: Record<'consultorio' | 'clinica', number>
  mrr: number
  newThisMonth: number
  newLastMonth: number
  churnThisMonth: number
}

export interface CreateClinicBody {
  clinic: {
    name: string
    cnpj?: string | null
    phone?: string | null
    address?: string | null
    plan: 'consultorio' | 'clinica'
    monthlyFee?: number | null
    subscriptionStatus?: SubscriptionStatus
  }
  initialUser: {
    fullName: string
    email: string
    password: string
    phone?: string | null
    cpf?: string | null
    crm?: string | null
    crmUf?: string | null
    specialty?: string | null
    consultationPrice?: number | null
  }
}

export type UpdateClinicBody = Partial<CreateClinicBody['clinic']> & {
  isActive?: boolean
}

export interface AdminAuditoria {
  id: number
  acao: 'editar_usuario' | 'redefinir_senha' | 'verificar_crm' | 'remover_verificacao_crm' | 'personificar'
  detalhes: Record<string, any>
  adminNome: string | null
  createdAt: string
}

export interface DadosCfm {
  crm: string
  uf: string
  nome: string
  situacao: string
  situacaoTexto: string
  tipoInscricao: string | null
  tipoInscricaoTexto: string | null
  dataAtualizacao: string | null
  especialidades: string[]
}

export interface AdminUser {
  id: number
  clinicId: number | null
  fullName: string
  email: string
  phone: string | null
  cpf: string | null
  role: UserRole
  crm: string | null
  crmUf: string | null
  specialty: string | null
  address: string | null
  isActive: boolean
  lastLoginAt: string | null
  createdAt: string
  crmVerificadoEm: string | null
  crmVerificadoPor: number | null
  crmVerificadoPorNome: string | null
  crmVerificacaoFonte: 'manual' | 'cfm' | null
  crmVerificacaoObs: string | null
  crmVerificacaoDados: DadosCfm | null
  senhaTemporariaAte: string | null
  sessoesAbertas: number
  cfmConfigurado: boolean
  auditoria: AdminAuditoria[]
  clinic: { id: number; name: string; plan: 'consultorio' | 'clinica' | 'portal' } | null
}

export interface UpdateUserBody {
  fullName?: string
  email?: string
  phone?: string | null
  cpf?: string | null
  address?: string | null
  crm?: string | null
  crmUf?: string | null
  specialty?: string | null
  role?: Exclude<UserRole, 'super_admin'>
  isActive?: boolean
}

/** Painel do dono: interruptores da IA e consumo da escuta. */
export interface AdminIaUso {
  escutas: number
  minutos: number
  falhas: number
  parciais: number
  custoUsd: number
}
export interface AdminIa {
  escuta: { modo: 'vivo' | 'trechos'; soapAoVivo: boolean; ganchos: boolean }
  ia: { ativa: boolean; modelo: string; modeloTrechos: string; modeloVivo: string; escutaMinutosDia: number; parcialS: number }
  precoUsdPorMinuto: { vivo: number; trechos: number }
  uso: { hoje: Record<'vivo' | 'trechos', AdminIaUso>; dias30: Record<'vivo' | 'trechos', AdminIaUso> }
}

export function useAdmin() {
  const api = useApi()
  return {
    listClinics: (params: { q?: string; status?: string; plan?: string } = {}) => {
      const qs = new URLSearchParams()
      if (params.q) qs.set('q', params.q)
      if (params.status) qs.set('status', params.status)
      if (params.plan) qs.set('plan', params.plan)
      const q = qs.toString()
      return api.get<{ data: AdminClinic[] }>(
        `/api/admin/clinics${q ? '?' + q : ''}`
      )
    },
    showClinic: (id: number) =>
      api.get<{ data: AdminClinicWithUsers }>(`/api/admin/clinics/${id}`),
    createClinic: (body: CreateClinicBody) =>
      api.post<{ data: { clinic: AdminClinic; user: any } }>(
        '/api/admin/clinics',
        body
      ),
    updateClinic: (id: number, body: UpdateClinicBody) =>
      api.patch<{ data: AdminClinic }>(`/api/admin/clinics/${id}`, body),
    destroyClinic: (id: number) =>
      api.delete<{ ok: true }>(`/api/admin/clinics/${id}`),
    impersonate: (userId: number) =>
      api.post<{ token: string; user: any; impersonatedBy: any }>(
        '/api/admin/impersonate',
        { userId }
      ),
    metrics: () => api.get<AdminMetrics>('/api/admin/metrics'),
    ia: () => api.get<{ data: AdminIa }>('/api/admin/ia'),
    updateIa: (body: Partial<AdminIa['escuta']>) => api.patch<{ data: { escuta: AdminIa['escuta'] } }>('/api/admin/ia', body),
    showUser: (id: number) => api.get<{ data: AdminUser }>(`/api/admin/users/${id}`),
    updateUser: (id: number, body: UpdateUserBody) =>
      api.patch<{ data: AdminUser }>(`/api/admin/users/${id}`, body),
    resetPassword: (id: number) =>
      api.post<{ senhaTemporaria: string; validaAte: string }>(`/api/admin/users/${id}/password`),
    verifyCrm: (id: number, body: { fonte: 'manual' | 'cfm'; observacao?: string }) =>
      api.post<{ data: AdminUser }>(`/api/admin/users/${id}/crm/verificacao`, body),
    removeCrmVerification: (id: number, motivo?: string) =>
      api.delete<{ data: AdminUser }>(`/api/admin/users/${id}/crm/verificacao`, {
        body: { motivo },
      }),
  }
}
