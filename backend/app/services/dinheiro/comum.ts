import { randomBytes } from 'node:crypto'
import { EfiErro } from '#services/efi/cliente'

/**
 * Peças comuns do dinheiro da consulta (etapa 3). As regras de verdade estão
 * na migration 0043; aqui só o que a Efí fala e como guardamos.
 */

/** "32.00" → 3200. A Efí manda valor como texto com ponto. */
export function centavosDe(valor: unknown): number | null {
  const s = String(valor ?? '').trim()
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null
  const [inteiro, frac = ''] = s.split('.')
  return Number(inteiro) * 100 + Number((frac + '00').slice(0, 2))
}

/** 3200 → "32.00". */
export const valorEfi = (centavos: number) => (centavos / 100).toFixed(2)

/** 3200 → "R$ 32,00" (recibo e infoAdicionais da cob). */
export const reais = (centavos: number) =>
  `R$ ${(centavos / 100).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`

/** Identificador nosso para a Efí: prefixo + número + aleatório, só [a-zA-Z0-9]. */
export function idNosso(prefixo: string, numero: number, tamanho: number): string {
  const base = `${prefixo}${numero}x`
  return (base + randomBytes(24).toString('hex')).slice(0, Math.max(tamanho, base.length + 6))
}

/** Resposta sem nada grande demais para a coluna. */
export function resumo(r: unknown) {
  const j = JSON.stringify(r ?? {})
  return j.length > 4000 ? JSON.stringify({ truncado: j.slice(0, 4000) }) : j
}

/**
 * Como tratar um erro da Efí num envio (cob, devolução, Pix ao médico):
 *  - 4xx (menos 409 e 429): a Efí recusou, nada saiu;
 *  - 409, 429, 5xx ou rede: ninguém sabe; só a consulta decide.
 */
export function efeitoDoErro(e: unknown): 'recusado' | 'incerto' {
  if (e instanceof EfiErro) {
    return e.status === 409 || e.status === 429 || e.status >= 500 ? 'incerto' : 'recusado'
  }
  return 'incerto'
}

export function mensagemEfi(e: unknown): string {
  if (e instanceof EfiErro) {
    const m = String(e.corpo?.mensagem ?? e.message ?? '')
    return m.slice(0, 480)
  }
  return 'Sem resposta da Efí.'
}

/** CPF como a Efí devolve nos dados do pagador: ***.456.789-** */
export function docMascarado(doc: unknown): string | null {
  const s = String(doc ?? '').replace(/\D+/g, '')
  if (s.length === 11) return `***.${s.slice(3, 6)}.${s.slice(6, 9)}-**`
  const bruto = String(doc ?? '').trim()
  return bruto ? bruto.slice(0, 30) : null
}

/** Data e hora de Brasília (dia da semana, dia do mês, hora) para as regras de calendário. */
export function agoraBrasilia(d = new Date()) {
  const partes = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Sao_Paulo',
    weekday: 'short',
    day: 'numeric',
    hour: 'numeric',
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(d)
  const p = Object.fromEntries(partes.map((x) => [x.type, x.value]))
  const dias = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  return {
    diaSemana: dias.indexOf(p.weekday),
    diaMes: Number(p.day),
    hora: Number(p.hour),
  }
}
