import { useApi } from '~/composables/useApi'
import type { LayoutSnapshot } from '~/utils/prontuario'

export interface Vitals {
  bp?: string | null
  hr?: number | null
  rr?: number | null
  temp?: number | null
  spo2?: number | null
  weight?: number | null
  height?: number | null
  glucose?: number | null
  waist?: number | null
  headCirc?: number | null
}

export interface Cid {
  code: string
  description: string
}

export interface Adendo {
  id: number
  texto: string
  createdAt: string
  doctor?: { id: number; fullName: string; crm?: string | null; crmUf?: string | null } | null
}

export interface MedicalRecord {
  id: number
  clinicId: number
  patientId: number
  doctorId: number
  appointmentId: number | null
  subjective: string | null
  objective: string | null
  assessment: string | null
  plan: string | null
  notes: string | null
  vitals: Vitals | null
  /** Valores dos blocos extras do modelo: { [idDoBloco]: valor }. */
  blocks: Record<string, unknown> | null
  cids: Cid[] | null
  /** Nome, letra e tipo de cada bloco como o registro foi escrito. */
  layoutSnapshot: LayoutSnapshot | null
  templateRef: string | null
  /** Preenchido quando a consulta é finalizada: o registro não muda mais. */
  finalizadoEm: string | null
  adendos?: Adendo[]
  createdAt: string
  updatedAt: string | null
  doctor?: { id: number; fullName: string; crm?: string | null; crmUf?: string | null }
}

export type CampoSoap = 'subjective' | 'objective' | 'assessment' | 'plan' | 'notes'

/** Salvamento por bloco: só o que vem muda. */
export interface PatchRegistro {
  modelo?: string
  campos?: Partial<Record<CampoSoap, string | null>>
  vitals?: Vitals
  blocks?: Record<string, unknown>
  cids?: Array<{ code: string; description?: string | null }> | null
}

export function useMedicalRecords() {
  const api = useApi()
  return {
    listByPatient: (patientId: number) =>
      api.get<{ data: MedicalRecord[] }>(`/api/medical-records?patientId=${patientId}`),
    listByAppointment: (appointmentId: number) =>
      api.get<{ data: MedicalRecord[] }>(`/api/medical-records?appointmentId=${appointmentId}`),
    patch: (appointmentId: number, body: PatchRegistro) =>
      api.patch<{ data: MedicalRecord }>(`/api/medical-records/consulta/${appointmentId}`, body),
    adendo: (appointmentId: number, texto: string) =>
      api.post<{ data: MedicalRecord }>(`/api/medical-records/consulta/${appointmentId}/adendos`, { texto }),
  }
}
