import { useApi } from '~/composables/useApi'
import type { EnvioWhatsApp } from '~/composables/useDocuments'

export type SignatureSessionStatus =
  | 'pending'
  | 'authenticated'
  | 'signing'
  | 'signed'
  | 'failed'
  | 'expired'

export interface SignatureProviderMeta {
  id: string
  name: string
  type: string
  available: boolean
}

export interface SignatureSession {
  id: string
  status: SignatureSessionStatus
  provider: string
  documentIds: string[]
  error: string | null
  expiresAt: string
}

export interface CreateSessionResult {
  sessionId: string
  authorizeUrl: string
  qrDataUrl: string
  provider: { id: string; name: string }
  expiresAt: string
  /** O médico pediu para manter a assinatura ativa hoje. */
  manter?: boolean
}

export function useSignature() {
  const api = useApi()
  return {
    providers: () =>
      api.get<{ data: SignatureProviderMeta[] }>('/api/signature/providers'),
    createSession: (body: {
      provider: string
      cpf?: string | null
      documentIds: string[]
      manter?: boolean
    }) =>
      api.post<{ data: CreateSessionResult }>(
        '/api/signature/sessions',
        body
      ),
    getSession: (id: string) =>
      api.get<{ data: SignatureSession }>(`/api/signature/sessions/${id}`),
    sendToWhatsApp: (documentId: string) =>
      api.post<{
        data: {
          ok: true
          /** Só true com wamid da Meta (ou já enviado/entregue). */
          enviado: boolean
          /** O servidor mandou pela Cloud API (false = o médico manda pelo WhatsApp dele). */
          automatico?: boolean
          envio?: EnvioWhatsApp
          url: string
          telefone: string
          mensagem: string
        }
      }>(
        `/api/documents/${documentId}/send-whatsapp`
      ),
    envios: (documentId: string) =>
      api.get<{ data: EnvioWhatsApp[] }>(`/api/documents/${documentId}/envios`),
  }
}
