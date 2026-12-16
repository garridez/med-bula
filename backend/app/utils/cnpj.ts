/**
 * CNPJ numérico e alfanumérico (IN RFB 2.229/2024, emitido desde 31/07/2026).
 *
 * Formato: 12 posições de 0 a 9 ou A a Z (raiz + ordem) e 2 dígitos verificadores
 * numéricos. O DV continua sendo módulo 11; cada caractere vale o código ASCII
 * menos 48 (então '0' a '9' valem 0 a 9 e 'A' a 'Z' valem 17 a 42). Para CNPJ só de
 * números o resultado é idêntico ao cálculo antigo.
 *
 * Valida a sintaxe. NÃO consulta a Receita Federal.
 */

const PESOS_DV1 = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]
const PESOS_DV2 = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]

/** Maiúsculas e só [0-9A-Z]: "12.abc.345/01de-35" -> "12ABC34501DE35". */
export function normalizarCnpj(input: unknown): string {
  return String(input ?? '')
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
}

function digitoVerificador(base: string, pesos: number[]): number {
  let soma = 0
  for (let i = 0; i < pesos.length; i++) soma += (base.charCodeAt(i) - 48) * pesos[i]
  const resto = soma % 11
  return resto < 2 ? 0 : 11 - resto
}

export function isValidCnpj(input: unknown): boolean {
  const cnpj = normalizarCnpj(input)
  if (!/^[0-9A-Z]{12}\d{2}$/.test(cnpj)) return false
  if (/^(\d)\1{13}$/.test(cnpj)) return false
  const dv1 = digitoVerificador(cnpj, PESOS_DV1)
  if (dv1 !== Number(cnpj[12])) return false
  const dv2 = digitoVerificador(cnpj, PESOS_DV2)
  return dv2 === Number(cnpj[13])
}

export function formatCnpj(input: unknown): string {
  const c = normalizarCnpj(input)
  if (c.length !== 14) return String(input ?? '')
  return `${c.slice(0, 2)}.${c.slice(2, 5)}.${c.slice(5, 8)}/${c.slice(8, 12)}-${c.slice(12)}`
}

/**
 * Nome antigo, mantido para quem já importa. Com o CNPJ alfanumérico não dá
 * mais para tirar as letras: devolve a forma normalizada.
 */
export function digitsOnlyCnpj(input: unknown): string {
  return normalizarCnpj(input)
}
