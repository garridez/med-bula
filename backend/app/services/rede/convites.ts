import { createHash, randomBytes } from 'node:crypto'
import env from '#start/env'

/**
 * Link de convite do médico para a rede. Só o hash do token vai para o
 * banco (tele_convites.token_hash): o link aparece uma vez para o admin, que
 * pode gerar outro enquanto o convite não for usado.
 */

export function gerarToken(): string {
  return randomBytes(24).toString('base64url')
}

export function hashToken(token: string): string {
  return createHash('sha256').update(String(token)).digest('hex')
}

export function tokenComFormato(token: unknown): token is string {
  return typeof token === 'string' && /^[A-Za-z0-9_-]{20,64}$/.test(token)
}

export function linkDoConvite(token: string): string {
  // FRONTEND_URL aceita lista (CORS); o link usa o primeiro endereço.
  const base = String(env.get('FRONTEND_URL') ?? '').split(',')[0].trim().replace(/\/+$/, '')
  return `${base}/rede/convite/${token}`
}

/** wa.me com o texto pronto, para o admin mandar do próprio WhatsApp (piloto). */
export function linkWhatsapp(celular: string | null, nome: string, link: string): string | null {
  const d = String(celular ?? '').replace(/\D/g, '')
  if (d.length !== 11) return null
  const primeiro = nome.replace(/^(dr|dra)\.?\s+/i, '').split(/\s+/)[0] || ''
  const texto =
    `Olá, ${primeiro}! Este é o seu convite para atender pacientes do bula.com.br pelo med.bula, ` +
    `por vídeo ou por escrito, no seu tempo livre. O cadastro leva poucos minutos: ${link}`
  return `https://wa.me/55${d}?text=${encodeURIComponent(texto)}`
}

export type SituacaoConvite = 'pendente' | 'usado' | 'expirado'

export function situacaoDoConvite(c: { user_id: number | null; expira_em: Date | string }): SituacaoConvite {
  if (c.user_id) return 'usado'
  return new Date(c.expira_em).getTime() <= Date.now() ? 'expirado' : 'pendente'
}
