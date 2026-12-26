// GERADO de backend/app/services/compartilhado/ por scripts/copiar_compartilhado.mjs. Não edite aqui.
/**
 * Quantidade por extenso, para receituário controlado ("30 (trinta)
 * comprimidos"). Concorda o gênero com a unidade: um/uma, dois/duas,
 * duzentos/duzentas.
 */

export type Genero = 'm' | 'f'

const UNIDADES_M = ['zero', 'um', 'dois', 'três', 'quatro', 'cinco', 'seis', 'sete', 'oito', 'nove']
const UNIDADES_F = ['zero', 'uma', 'duas', 'três', 'quatro', 'cinco', 'seis', 'sete', 'oito', 'nove']
const DEZ_A_DEZENOVE = [
  'dez', 'onze', 'doze', 'treze', 'catorze', 'quinze', 'dezesseis', 'dezessete', 'dezoito', 'dezenove',
]
const DEZENAS = ['', '', 'vinte', 'trinta', 'quarenta', 'cinquenta', 'sessenta', 'setenta', 'oitenta', 'noventa']
const CENTENAS_M = [
  '', 'cento', 'duzentos', 'trezentos', 'quatrocentos', 'quinhentos', 'seiscentos', 'setecentos', 'oitocentos', 'novecentos',
]
const CENTENAS_F = [
  '', 'cento', 'duzentas', 'trezentas', 'quatrocentas', 'quinhentas', 'seiscentas', 'setecentas', 'oitocentas', 'novecentas',
]

function ate999(n: number, g: Genero): string {
  if (n === 100) return 'cem'
  const c = Math.floor(n / 100)
  const resto = n % 100
  const partes: string[] = []
  if (c) partes.push((g === 'f' ? CENTENAS_F : CENTENAS_M)[c])
  if (resto >= 10 && resto < 20) partes.push(DEZ_A_DEZENOVE[resto - 10])
  else {
    const d = Math.floor(resto / 10)
    const u = resto % 10
    if (d) partes.push(DEZENAS[d])
    if (u) partes.push((g === 'f' ? UNIDADES_F : UNIDADES_M)[u])
  }
  return partes.join(' e ')
}

/** 0 a 999.999. Acima disso devolve só o número. */
export function porExtenso(n: number, g: Genero = 'm'): string {
  if (!Number.isInteger(n) || n < 0 || n > 999_999) return String(n)
  if (n === 0) return 'zero'
  const milhares = Math.floor(n / 1000)
  const resto = n % 1000
  const partes: string[] = []
  if (milhares) partes.push(milhares === 1 ? 'mil' : `${ate999(milhares, 'm')} mil`)
  if (resto) {
    // "mil e cem", "mil e vinte"; mas "mil duzentos e trinta".
    const junta = milhares && (resto < 100 || resto % 100 === 0) ? ' e ' : ' '
    partes.push((partes.length ? junta.trim() + ' ' : '') + ate999(resto, g))
  }
  return partes.join(' ').replace(/\s+/g, ' ').trim()
}

/** Gênero gramatical aproximado de uma unidade ("caixa" f, "frasco" m). */
export function generoDaUnidade(unidade: string): Genero {
  const u = unidade.trim().toLowerCase().split(/\s+/)[0] ?? ''
  if (/(ns|m)$/.test(u)) return 'f' // embalagem/embalagens
  return /as?$/.test(u) || /dades?$/.test(u) || /ções?$/.test(u) ? 'f' : 'm'
}
