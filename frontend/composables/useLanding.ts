import { useApi } from '~/composables/useApi'

/**
 * Landing pública (/) e o que o super_admin edita para ela:
 * catálogo de planos (/admin/planos) e contatos recebidos (/admin/contatos).
 *
 * O catálogo só alimenta a landing. Quem cobra é clinics.monthly_fee.
 */

export interface Plano {
  id: number
  name: string
  description: string | null
  /** inteiro em centavos */
  priceCents: number
  period: 'mensal' | 'anual'
  priceNote: string | null
  features: string[]
  highlighted: boolean
  isActive?: boolean
  sortOrder?: number
}

export type PlanoForm = Omit<Plano, 'id'>

export type LeadStatus = 'novo' | 'em_contato' | 'cliente' | 'descartado'

export interface Lead {
  id: number
  name: string
  phone: string
  email: string | null
  specialty: string | null
  city: string | null
  message: string | null
  source: string | null
  status: LeadStatus
  consentVersion: string
  createdAt: string
}

export const LEAD_STATUS: Record<LeadStatus, string> = {
  novo: 'Novo',
  em_contato: 'Em contato',
  cliente: 'Virou cliente',
  descartado: 'Descartado',
}

export const PERIODO_CURTO: Record<Plano['period'], string> = { mensal: '/mês', anual: '/ano' }

/** 19990 -> { reais: '199', centavos: '90' } */
export function precoPartes(cents: number) {
  const reais = Math.floor(cents / 100)
  return {
    reais: reais.toLocaleString('pt-BR'),
    centavos: String(cents % 100).padStart(2, '0'),
  }
}

export function usePlanosAdmin() {
  const api = useApi()
  return {
    list: () => api.get<{ data: Plano[] }>('/api/admin/plans'),
    create: (body: PlanoForm) => api.post<{ data: Plano }>('/api/admin/plans', body),
    update: (id: number, body: PlanoForm) => api.patch<{ data: Plano }>(`/api/admin/plans/${id}`, body),
    remove: (id: number) => api.delete<{ ok: true }>(`/api/admin/plans/${id}`),
  }
}

export function useLeadsAdmin() {
  const api = useApi()
  return {
    list: (status?: LeadStatus | '') =>
      api.get<{ data: Lead[] }>(`/api/admin/leads${status ? '?status=' + status : ''}`),
    setStatus: (id: number, status: LeadStatus) =>
      api.patch<{ data: Lead }>(`/api/admin/leads/${id}`, { status }),
    remove: (id: number) => api.delete<{ ok: true }>(`/api/admin/leads/${id}`),
  }
}
