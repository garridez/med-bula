/**
 * Números do SNCR.
 *
 * O manual e o Swagger mostram "2411.1-00.0000001" (ano e mês, tipo, UF e um
 * sequencial de 7 dígitos). Em produção o sequencial vem com 9: as receitas
 * reais trazem, por exemplo, "2611.2-31.010136425". Por isso o que identifica
 * o número é o prefixo de 7 dígitos (ano e mês, tipo, UF) seguido de um
 * sequencial de 7 a 12 dígitos. Guardamos o texto como veio (`numero`) e só
 * os dígitos (`numero_digitos`), que é a chave única.
 */

/** Dígitos do prefixo: ano e mês (4), tipo (1) e UF (2). */
export const DIGITOS_PREFIXO = 7
const SEQ = '\\d{7,12}'
const PADRAO_FORMATADO = new RegExp(`\\d{4}\\.\\d-\\d{2}\\.${SEQ}`, 'g')
const PADRAO_DIGITOS = /^\d{14,19}$/

export interface NumeroSncr {
  numero: string
  digitos: string
}

export function soDigitos(s: string): string {
  return s.replace(/\D+/g, '')
}

export function numeroValido(s: string): boolean {
  return PADRAO_DIGITOS.test(soDigitos(s))
}

function paraNumero(s: string): NumeroSncr | null {
  const numero = s.trim()
  const digitos = soDigitos(numero)
  return PADRAO_DIGITOS.test(digitos) ? { numero, digitos } : null
}

/**
 * Lê a lista de números da resposta de Notificação de Receita.
 *
 * O schema do Swagger diz `numeracoesReceita: string[]`, mas o exemplo do
 * próprio Swagger e o do manual mandam uma string "[a, b]", e a tabela do
 * manual chama o campo de `numeroReceita`. Aceita as três formas.
 */
export function lerNumerosNotificacao(corpo: unknown): NumeroSncr[] {
  if (!corpo || typeof corpo !== 'object') return []
  const c = corpo as Record<string, unknown>
  const bruto = c.numeracoesReceita ?? c.numeroReceita ?? c.numeracoes ?? null

  const textos: string[] = []
  if (Array.isArray(bruto)) {
    for (const x of bruto) if (typeof x === 'string') textos.push(x)
  } else if (typeof bruto === 'string') {
    const formatados = bruto.match(PADRAO_FORMATADO)
    if (formatados?.length) textos.push(...formatados)
    else textos.push(...bruto.split(/[\s,;\[\]"]+/).filter(Boolean))
  }

  const vistos = new Set<string>()
  const saida: NumeroSncr[] = []
  for (const t of textos) {
    const n = paraNumero(t)
    if (n && !vistos.has(n.digitos)) {
      vistos.add(n.digitos)
      saida.push(n)
    }
  }
  return saida
}

export class FaixaInvalida extends Error {}

/** Teto de segurança: um bloco legítimo tem 1.000 números. */
const MAX_FAIXA = 5000

/**
 * Expande a faixa de RCE/RET ("inicio" e "fim", inclusive).
 *
 * Os dígitos finais são o sequencial; o resto (ano/mês, tipo e UF) tem que
 * ser igual nas duas pontas. O exemplo do Swagger traz fim 0000999 com
 * quantidade 1000, e o do manual fim 0001000: vale a faixa que veio, e a
 * diferença para `quantidade` fica registrada pelo chamador.
 */
export function expandirFaixa(inicio: string, fim: string): NumeroSncr[] {
  const a = paraNumero(inicio)
  const b = paraNumero(fim)
  if (!a || !b) throw new FaixaInvalida(`Faixa com número fora do formato: ${inicio} a ${fim}`)

  const prefixoA = a.digitos.slice(0, DIGITOS_PREFIXO)
  const prefixoB = b.digitos.slice(0, DIGITOS_PREFIXO)
  if (prefixoA !== prefixoB) {
    throw new FaixaInvalida(`Início e fim de prefixos diferentes: ${inicio} a ${fim}`)
  }
  // O sequencial tem o mesmo tamanho nas duas pontas (7 no manual, 9 em produção).
  const tamanho = a.digitos.length - DIGITOS_PREFIXO
  if (b.digitos.length - DIGITOS_PREFIXO !== tamanho) {
    throw new FaixaInvalida(`Início e fim com tamanhos diferentes: ${inicio} a ${fim}`)
  }
  const seqA = Number(a.digitos.slice(DIGITOS_PREFIXO))
  const seqB = Number(b.digitos.slice(DIGITOS_PREFIXO))
  const total = seqB - seqA + 1
  if (total < 1 || total > MAX_FAIXA) {
    throw new FaixaInvalida(`Faixa com ${total} números: ${inicio} a ${fim}`)
  }

  // Mantém a pontuação do texto original: troca só o sequencial do final.
  const usaPontuacao = new RegExp(`\\.\\d{${tamanho}}$`).test(a.numero)
  const cabeca = usaPontuacao ? a.numero.slice(0, -tamanho) : prefixoA
  const saida: NumeroSncr[] = []
  for (let s = seqA; s <= seqB; s++) {
    const seq = String(s).padStart(tamanho, '0')
    saida.push({ numero: `${cabeca}${seq}`, digitos: `${prefixoA}${seq}` })
  }
  return saida
}
