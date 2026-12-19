import { cpfValido, somenteDigitos } from '#utils/documentos'

/**
 * Chave Pix no formato do DICT, que é o que a API da Efí espera e o que a
 * tabela tele_medico_chaves aceita (CHECK da 0040):
 *
 *   cpf        11 dígitos                  12345678909
 *   cnpj       14 dígitos                  12345678000199
 *   email      minúsculo, até 77           fulano@gmail.com
 *   celular    +55 + DDD + 9 + 8 dígitos   +5531999998888
 *   aleatoria  UUID com hífens, minúsculo  123e4567-e89b-42d3-a456-426614174000
 *
 * Porte do Services/Saques/ChavePix.php do bula. Gente digita
 * "(31) 99999-8888", "123.456.789-09" e a aleatória sem hífen.
 */

export type TipoChave = 'cpf' | 'cnpj' | 'email' | 'celular' | 'aleatoria'

export const ROTULO_CHAVE: Record<TipoChave, string> = {
  cpf: 'CPF',
  cnpj: 'CNPJ',
  email: 'E-mail',
  celular: 'Celular',
  aleatoria: 'Aleatória',
}

export class ChaveInvalida extends Error {}

function tipoCanonico(tipo: unknown): TipoChave | null {
  const t = String(tipo ?? '')
    .trim()
    .toLowerCase()
  if (t === 'cpf') return 'cpf'
  if (t === 'cnpj') return 'cnpj'
  if (t === 'email' || t === 'e-mail') return 'email'
  if (['celular', 'phone', 'telefone', 'fone'].includes(t)) return 'celular'
  if (['aleatoria', 'aleatória', 'random', 'evp'].includes(t)) return 'aleatoria'
  return null
}

function inferir(bruta: string, cpfDoMedico: string | null): TipoChave {
  if (bruta.includes('@')) return 'email'
  const hex = bruta.replace(/[-\s]/g, '').toLowerCase()
  if (hex.length === 32 && /^[0-9a-f]+$/.test(hex) && /[a-f]/.test(hex)) return 'aleatoria'
  if (bruta.startsWith('+')) return 'celular'
  const d = somenteDigitos(bruta)
  if (d.length === 14) return 'cnpj'
  if (d.length === 13 && d.startsWith('55')) return 'celular'
  if (d.length === 11) {
    if (cpfDoMedico && d === somenteDigitos(cpfDoMedico)) return 'cpf'
    if (/^\d{3}\.\d{3}\.\d{3}-\d{2}$/.test(bruta)) return 'cpf'
    return d[2] === '9' ? 'celular' : 'cpf'
  }
  if (d.length === 32) return 'aleatoria'
  throw new ChaveInvalida('Não reconheci o tipo dessa chave Pix. Escolha o tipo e confira o que foi digitado.')
}

export function normalizarChave(
  tipo: unknown,
  chave: unknown,
  cpfDoMedico: string | null
): { tipo: TipoChave; chave: string } {
  const bruta = String(chave ?? '').trim()
  if (!bruta) throw new ChaveInvalida('Informe a chave Pix.')
  const t = tipoCanonico(tipo) ?? inferir(bruta, cpfDoMedico)

  if (t === 'cpf') {
    const d = somenteDigitos(bruta)
    if (!cpfValido(d)) throw new ChaveInvalida('Esse CPF não é válido. Confira os números.')
    return { tipo: t, chave: d }
  }
  if (t === 'cnpj') {
    const d = somenteDigitos(bruta)
    if (d.length !== 14) throw new ChaveInvalida('CNPJ tem 14 números.')
    return { tipo: t, chave: d }
  }
  if (t === 'email') {
    const e = bruta.toLowerCase()
    if (e.length > 77 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) {
      throw new ChaveInvalida('Esse e-mail não parece uma chave Pix válida. Confira o que foi digitado.')
    }
    return { tipo: t, chave: e }
  }
  if (t === 'celular') {
    let d = somenteDigitos(bruta)
    if (d.length === 13 && d.startsWith('55')) d = d.slice(2)
    if (d.length !== 11 || d[2] !== '9' || d[0] === '0') {
      throw new ChaveInvalida('Chave de celular: DDD + número com o 9 na frente, por exemplo (31) 99999-8888.')
    }
    return { tipo: t, chave: `+55${d}` }
  }
  const h = bruta.replace(/[^0-9a-fA-F]/g, '').toLowerCase()
  if (h.length !== 32) {
    throw new ChaveInvalida('A chave aleatória tem 32 letras e números (36 com os hífens). Copie e cole do app do banco.')
  }
  return {
    tipo: 'aleatoria',
    chave: `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`,
  }
}

/** ***.456.789-** : o mesmo desenho que a Efí devolve. */
export function mascararCpf(cpf: string | null | undefined): string {
  const d = somenteDigitos(cpf)
  return d.length === 11 ? `***.${d.slice(3, 6)}.${d.slice(6, 9)}-**` : ''
}

/** Chave para mostrar em lista sem expor tudo. */
export function mascararChave(tipo: TipoChave, chave: string): string {
  if (tipo === 'cpf') return mascararCpf(chave)
  if (tipo === 'cnpj') return `${chave.slice(0, 2)}.***.***/${chave.slice(8, 12)}-**`
  if (tipo === 'email') {
    const [u, d] = chave.split('@')
    return `${u.slice(0, Math.min(3, u.length))}***@${d}`
  }
  if (tipo === 'celular') return `(${chave.slice(3, 5)}) *****-${chave.slice(-4)}`
  return `${chave.slice(0, 8)}-****-****-****-${chave.slice(-4)}`
}

const LIGACOES = new Set(['DE', 'DA', 'DO', 'DAS', 'DOS', 'E'])
function tokens(nome: string): string[] {
  return nome
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z ]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t && !LIGACOES.has(t))
}

/**
 * Primeiro nome igual e o último sobrenome de um aparece no outro (sem acento,
 * sem de/da/dos). Mesma regra do bula. Nome diferente com CPF certo é sinal de
 * conta aberta com o CPF de outra pessoa: marca, não bloqueia.
 */
export function nomesConferem(cadastro: string, banco: string): boolean {
  const a = tokens(cadastro.replace(/^(dr|dra)\.?\s+/i, ''))
  const b = tokens(banco)
  if (!a.length || !b.length || a[0] !== b[0]) return false
  if (a.length === 1 || b.length === 1) return true
  return b.includes(a[a.length - 1]) || a.includes(b[b.length - 1])
}
