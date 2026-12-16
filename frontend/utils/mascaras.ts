/**
 * Máscaras de campo (CPF, CNPJ, telefone, CEP, CRM, UF, CID, PA, TUSS, inteiros).
 *
 * Cada máscara recebe o que está no campo e devolve o texto formatado, já
 * cortado no tamanho máximo: o que passa do formato é descartado na hora.
 * Usadas pela diretiva v-mask (plugins/mascara.ts).
 */

export type TipoMascara =
  | 'cpf'
  | 'cnpj'
  | 'telefone'
  | 'cep'
  | 'crm'
  | 'uf'
  | 'cid'
  | 'pa'
  | 'tuss'
  | `inteiro:${number}`

const so = (v: string, re: RegExp) => (v.match(re) ?? []).join('')
const digitos = (v: string) => so(v, /\d/g)

function cpf(v: string) {
  const d = digitos(v).slice(0, 11)
  return d
    .replace(/^(\d{3})(\d)/, '$1.$2')
    .replace(/^(\d{3})\.(\d{3})(\d)/, '$1.$2.$3')
    .replace(/\.(\d{3})(\d)/, '.$1-$2')
}

/** CNPJ numérico ou alfanumérico: 12 posições [0-9A-Z] + 2 dígitos verificadores. */
function cnpj(v: string) {
  let c = ''
  for (const ch of v.toUpperCase()) {
    if (c.length >= 14) break
    if (c.length < 12 ? /[0-9A-Z]/.test(ch) : /\d/.test(ch)) c += ch
  }
  let out = c.slice(0, 2)
  if (c.length > 2) out += '.' + c.slice(2, 5)
  if (c.length > 5) out += '.' + c.slice(5, 8)
  if (c.length > 8) out += '/' + c.slice(8, 12)
  if (c.length > 12) out += '-' + c.slice(12, 14)
  return out
}

function telefone(v: string) {
  const d = digitos(v).slice(0, 11)
  if (d.length === 0) return ''
  if (d.length <= 2) return `(${d}`
  const ddd = d.slice(0, 2)
  const resto = d.slice(2)
  // Celular (9 depois do DDD) tem 5 antes do hífen; fixo tem 4.
  const corte = d.length === 11 || (resto[0] === '9' && d.length > 6) ? 5 : 4
  if (resto.length <= corte) return `(${ddd}) ${resto}`
  return `(${ddd}) ${resto.slice(0, corte)}-${resto.slice(corte, corte + 4)}`
}

function cep(v: string) {
  const d = digitos(v).slice(0, 8)
  return d.length > 5 ? `${d.slice(0, 5)}-${d.slice(5)}` : d
}

/** CID-10: letra + 2 dígitos + ponto + 1 dígito opcional (ex.: J11, E11.9). */
function cid(v: string) {
  const s = so(v.toUpperCase(), /[0-9A-Z]/g)
  let out = ''
  for (const ch of s) {
    if (out.length === 0) {
      if (/[A-Z]/.test(ch)) out = ch
    } else if (out.length < 3) {
      if (/\d/.test(ch)) out += ch
    } else if (out.length === 3) {
      if (/\d/.test(ch)) out += '.' + ch
    }
  }
  return out
}

/** Pressão arterial: sistólica/diastólica, até 3 dígitos cada (120/80). */
function pa(v: string) {
  const limpo = so(v, /[\d/]/g)
  const barra = limpo.indexOf('/')
  if (barra >= 0) {
    const sis = digitos(limpo.slice(0, barra)).slice(0, 3)
    const dia = digitos(limpo.slice(barra + 1)).slice(0, 3)
    return `${sis}/${dia}`
  }
  const d = digitos(limpo)
  return d.length > 3 ? `${d.slice(0, 3)}/${d.slice(3, 6)}` : d
}

export function aplicarMascara(tipo: string, valor: unknown): string {
  const v = String(valor ?? '')
  if (tipo.startsWith('inteiro:')) return digitos(v).slice(0, Number(tipo.split(':')[1]) || 0)
  switch (tipo) {
    case 'cpf':
      return cpf(v)
    case 'cnpj':
      return cnpj(v)
    case 'telefone':
      return telefone(v)
    case 'cep':
      return cep(v)
    case 'crm':
      return digitos(v).slice(0, 8)
    case 'uf':
      return so(v.toUpperCase(), /[A-Z]/g).slice(0, 2)
    case 'cid':
      return cid(v)
    case 'pa':
      return pa(v)
    case 'tuss':
      return digitos(v).slice(0, 8)
    default:
      return v
  }
}

/** Caracteres que o usuário digita (o resto é pontuação da máscara). */
export function regexSignificativo(tipo: string): RegExp {
  if (tipo === 'pa') return /[\d/]/
  if (tipo === 'cnpj' || tipo === 'cid') return /[0-9A-Za-z]/
  if (tipo === 'uf') return /[A-Za-z]/
  return /\d/
}

/** Teclado que o celular deve abrir. */
export function modoTeclado(tipo: string): string {
  if (tipo === 'cnpj' || tipo === 'uf' || tipo === 'cid') return 'text'
  if (tipo === 'telefone') return 'tel'
  return 'numeric'
}

// ---------------------------------------------------------------------------
// Validações (as mesmas regras do backend, para avisar antes de enviar)
// ---------------------------------------------------------------------------

export function cpfValido(valor: unknown): boolean {
  const c = digitos(String(valor ?? ''))
  if (c.length !== 11 || /^(\d)\1{10}$/.test(c)) return false
  for (const tam of [9, 10]) {
    let soma = 0
    for (let i = 0; i < tam; i++) soma += Number(c[i]) * (tam + 1 - i)
    if (((soma * 10) % 11) % 10 !== Number(c[tam])) return false
  }
  return true
}

export function telefoneValido(valor: unknown): boolean {
  const d = digitos(String(valor ?? ''))
  if (d.length !== 10 && d.length !== 11) return false
  if (!/^[1-9][1-9]/.test(d)) return false
  return d.length === 10 || d[2] === '9'
}

export function cnpjValido(valor: unknown): boolean {
  const c = String(valor ?? '')
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
  if (!/^[0-9A-Z]{12}\d{2}$/.test(c) || /^(\d)\1{13}$/.test(c)) return false
  const dv = (n: number) => {
    let soma = 0
    let peso = n - 7 // 5 para o 1º DV (12 posições), 6 para o 2º (13 posições)
    for (let i = 0; i < n; i++) {
      soma += (c.charCodeAt(i) - 48) * peso
      peso = peso === 2 ? 9 : peso - 1
    }
    const r = soma % 11
    return r < 2 ? 0 : 11 - r
  }
  return dv(12) === Number(c[12]) && dv(13) === Number(c[13])
}

/** "" / null / undefined / NaN viram null; o resto vira Number. */
export function numeroOuNulo(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = typeof v === 'number' ? v : Number(String(v).replace(',', '.'))
  return Number.isFinite(n) ? n : null
}

/** Nascimento entre 1900 e hoje (mesma regra do backend). Vazio é válido. */
export function nascimentoValido(iso: string | null | undefined): boolean {
  if (!iso) return true
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false
  return iso >= '1900-01-01' && iso <= dataLocalISO()
}

/** Data local no formato do <input type="date"> (sem passar por UTC). */
export function dataLocalISO(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

export function horaLocal(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}`
}
