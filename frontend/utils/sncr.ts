/**
 * SNCR (Anvisa): qual receituário controlado um medicamento exige.
 *
 * Cópia da regra do backend (backend/app/services/sncr/classificacao.ts),
 * usada só para avisar na tela. Quem decide é o backend, que recusa a receita
 * eletrônica com item controlado enquanto o med.bula não emite o modelo
 * eletrônico oficial. Mudou lá, mude aqui.
 */

export type TipoSncr = 'NRA' | 'NRB' | 'NRB2' | 'NRR' | 'NRT' | 'RCE' | 'RET'

export const ROTULO_SNCR: Record<TipoSncr, string> = {
  NRA: 'Notificação de Receita A (amarela)',
  NRB: 'Notificação de Receita B (azul)',
  NRB2: 'Notificação de Receita B2 (azul)',
  NRR: 'Notificação de Receita de retinoides',
  NRT: 'Notificação de Receita de talidomida',
  RCE: 'Receita de Controle Especial',
  RET: 'Receita sujeita a retenção (antimicrobiano ou GLP-1)',
}

export const ROTULO_CURTO_SNCR: Record<TipoSncr, string> = {
  NRA: 'Amarela (A)',
  NRB: 'Azul (B)',
  NRB2: 'Azul (B2)',
  NRR: 'Retinoides',
  NRT: 'Talidomida',
  RCE: 'Controle especial',
  RET: 'Retenção',
}

const GLP1 = ['semaglutida', 'liraglutida', 'dulaglutida', 'tirzepatida', 'exenatida', 'lixisenatida']

function normalizar(s: string | null | undefined): string {
  return (s ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
}

export function classificarSncr(
  listType: string | null | undefined,
  prescriptionType: string | null | undefined,
  principioAtivo: string | null | undefined
): TipoSncr | null {
  const lista = normalizar(listType).toUpperCase()
  const cor = normalizar(prescriptionType)
  const principio = normalizar(principioAtivo)
  const especial = cor.includes('controle especial')

  if (GLP1.some((s) => principio.includes(s))) return 'RET'
  if (lista === 'C3' || cor.includes('talidomida')) return 'NRT'
  if (cor.includes('retinoide')) return 'NRR'
  // A2 tem adendo que permite RCE (tramadol, codeína em dose baixa). A1 e A3
  // sempre em NRA, mesmo que o catálogo diga "Branca" (oxicodona vem assim).
  if (lista === 'A2') return especial ? 'RCE' : 'NRA'
  if (lista === 'A1' || lista === 'A3') return 'NRA'
  if (lista === 'B1' || lista === 'B2') {
    if (especial) return 'RCE'
    return lista === 'B2' ? 'NRB2' : 'NRB'
  }
  if (lista === 'C2') return cor.startsWith('simples') ? null : 'RCE'
  if (lista === 'C1' || lista === 'C5') return cor.includes('amarela') ? 'NRA' : 'RCE'
  if (cor.includes('amarela')) return 'NRA'
  if (cor.includes('azul')) return 'NRB'
  if (especial) return 'RCE'
  if (cor.includes('antibiotico')) return 'RET'
  if (lista === 'ANTIBIOTICO') return cor.startsWith('simples') ? null : 'RET'
  return null
}
