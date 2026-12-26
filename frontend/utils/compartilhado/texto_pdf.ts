// GERADO de backend/app/services/compartilhado/ por scripts/copiar_compartilhado.mjs. Não edite aqui.
/**
 * Texto que vai para PDF com as fontes padrão (Helvetica, codificação
 * WinAnsi). O que a fonte não sabe desenhar sai como lixo ("!'" no lugar de
 * uma seta), então é trocado por equivalente ou removido.
 */
const TROCAS: Array<[RegExp, string]> = [
  [/[\u2190-\u21FF\u27A1\u2794]/g, '>'], // setas
  [/\u2265/g, '>='],
  [/\u2264/g, '<='],
  [/\u2260/g, '!='],
  [/\u00A0/g, ' '],
  [/[\u2010-\u2012]/g, '-'],
  [/\u2022|\u25CF|\u25E6|\u2023/g, '\u00B7'], // marcadores viram ponto médio
  [/\u2713|\u2714/g, 'ok'],
]

/** Caracteres que a codificação WinAnsi tem além do Latin-1. */
const WINANSI_EXTRA = '\u20AC\u201A\u0192\u201E\u2026\u2020\u2021\u02C6\u2030\u0160\u2039\u0152\u017D\u2018\u2019\u201C\u201D\u2022\u2013\u2014\u02DC\u2122\u0161\u203A\u0153\u017E\u0178'

export function paraPdf(texto: string | null | undefined): string {
  let s = (texto ?? '').normalize('NFC')
  for (const [de, por] of TROCAS) s = s.replace(de, por)
  let out = ''
  for (const ch of s) {
    const c = ch.codePointAt(0)!
    if (ch === '\n' || (c >= 0x20 && c <= 0x7e) || (c >= 0xa1 && c <= 0xff) || WINANSI_EXTRA.includes(ch)) {
      out += ch
    }
  }
  return out.replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').trim()
}

export function formatarTelefone(valor: string | null | undefined): string {
  const d = (valor ?? '').replace(/\D+/g, '')
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`
  return (valor ?? '').trim()
}

export function formatarCep(valor: string | null | undefined): string {
  const d = (valor ?? '').replace(/\D+/g, '')
  return d.length === 8 ? `${d.slice(0, 5)}-${d.slice(5)}` : (valor ?? '').trim()
}

/** "529.982.247-25" (o mesmo formato de sncr/campos_receita.ts). */
export function formatarCpf(cpf: string | null | undefined): string {
  const d = (cpf ?? '').replace(/\D+/g, '')
  return d.length === 11 ? `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}` : (cpf ?? '').trim()
}

/** "23.681.861/0001-88", numérico ou alfanumérico (o mesmo formato de utils/cnpj.ts). */
export function formatarCnpj(input: unknown): string {
  const c = String(input ?? '')
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
  if (c.length !== 14) return String(input ?? '')
  return `${c.slice(0, 2)}.${c.slice(2, 5)}.${c.slice(5, 8)}/${c.slice(8, 12)}-${c.slice(12)}`
}
