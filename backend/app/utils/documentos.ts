/**
 * Documentos e contatos brasileiros: normalização e validação.
 *
 * Regra do sistema: o banco guarda só o essencial (CPF e telefone em dígitos,
 * CNPJ em maiúsculas sem pontuação, UF em maiúsculas). A máscara é só do
 * frontend. Assim busca, unicidade e OTP não dependem de como foi digitado.
 */

export const UFS = [
  'AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA',
  'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO',
] as const

export function somenteDigitos(valor: unknown): string {
  return String(valor ?? '').replace(/\D/g, '')
}

/** CPF: 11 dígitos, não repetidos, dois dígitos verificadores (módulo 11). */
export function cpfValido(valor: unknown): boolean {
  const cpf = somenteDigitos(valor)
  if (cpf.length !== 11 || /^(\d)\1{10}$/.test(cpf)) return false
  for (const tamanho of [9, 10]) {
    let soma = 0
    for (let i = 0; i < tamanho; i++) soma += Number(cpf[i]) * (tamanho + 1 - i)
    const dv = ((soma * 10) % 11) % 10
    if (dv !== Number(cpf[tamanho])) return false
  }
  return true
}

/** Celular (11 dígitos, 9 depois do DDD) ou fixo (10 dígitos), com DDD válido. */
export function telefoneValido(valor: unknown): boolean {
  const d = somenteDigitos(valor)
  if (d.length !== 10 && d.length !== 11) return false
  if (!/^[1-9][1-9]/.test(d)) return false // DDD vai de 11 a 99, sem zero
  if (d.length === 11 && d[2] !== '9') return false
  return true
}

export function cepValido(valor: unknown): boolean {
  return somenteDigitos(valor).length === 8
}

export function ufValida(valor: unknown): boolean {
  return (UFS as readonly string[]).includes(String(valor ?? '').trim().toUpperCase())
}
