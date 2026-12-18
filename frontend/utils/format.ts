/**
 * Helpers de formatação BR: datas, telefone, CPF, dinheiro.
 */
import { aplicarMascara } from './mascaras'

export function formatDateBR(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(d)
}

export function formatTimeBR(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  return new Intl.DateTimeFormat('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
  }).format(d)
}

export function formatDateTimeBR(iso: string | null | undefined): string {
  if (!iso) return ''
  return `${formatDateBR(iso)} ${formatTimeBR(iso)}`
}

export function ageFromBirthDate(iso: string | null | undefined): number | null {
  if (!iso) return null
  const d = new Date(iso)
  if (isNaN(d.getTime())) return null
  const now = new Date()
  let age = now.getFullYear() - d.getFullYear()
  const m = now.getMonth() - d.getMonth()
  if (m < 0 || (m === 0 && now.getDate() < d.getDate())) age--
  return age
}

export function maskCPF(value: string | null | undefined): string {
  if (!value) return ''
  const d = value.replace(/\D/g, '').slice(0, 11)
  return d
    .replace(/^(\d{3})(\d)/, '$1.$2')
    .replace(/^(\d{3})\.(\d{3})(\d)/, '$1.$2.$3')
    .replace(/\.(\d{3})(\d)/, '.$1-$2')
}

export function maskPhone(value: string | null | undefined): string {
  if (!value) return ''
  const d = value.replace(/\D/g, '').slice(0, 11)
  if (d.length <= 10) {
    return d
      .replace(/^(\d{2})(\d)/, '($1) $2')
      .replace(/(\d{4})(\d)/, '$1-$2')
  }
  return d
    .replace(/^(\d{2})(\d)/, '($1) $2')
    .replace(/(\d{5})(\d)/, '$1-$2')
}

export function formatBRL(value: number | null | undefined): string {
  if (value === null || value === undefined) return ''
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  }).format(Number(value))
}

/** Iniciais do primeiro e do último nome: "Ana Beatriz Carvalho" vira "AC". */
export function initials(name: string | null | undefined): string {
  const partes = (name ?? '')
    .trim()
    .split(/\s+/)
    .filter((p) => p && !/^(dr|dra|de|da|do|das|dos|e)\.?$/i.test(p))
  if (partes.length === 0) return '?'
  const primeira = partes[0][0] ?? ''
  const ultima = partes.length > 1 ? (partes[partes.length - 1][0] ?? '') : ''
  return (primeira + ultima).toUpperCase()
}

/** "hoje", "ontem", "amanhã", "há 3 dias", "em 12 dias" a partir de uma data ISO. */
export function diaRelativo(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const meiaNoite = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const dias = Math.round((meiaNoite(d) - meiaNoite(new Date())) / 86400000)
  if (dias === 0) return 'hoje'
  if (dias === 1) return 'amanhã'
  if (dias === -1) return 'ontem'
  return dias > 0 ? `em ${dias} dias` : `há ${-dias} dias`
}

/** "1 consulta", "3 consultas". */
export function plural(n: number, um: string, varios: string): string {
  return `${n.toLocaleString('pt-BR')} ${n === 1 ? um : varios}`
}

/** CNPJ numérico ou alfanumérico formatado: 12.ABC.345/01DE-35. */
export function maskCNPJ(value: string | null | undefined): string {
  if (!value) return ''
  return aplicarMascara('cnpj', value)
}
