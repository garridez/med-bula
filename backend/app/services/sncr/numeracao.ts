/**
 * Números do SNCR.
 *
 * Formato visto no manual e no Swagger: "2411.1-00.0000001" (14 dígitos:
 * ano e mês, tipo, UF e sequencial de 7). Guardamos o texto como veio
 * (`numero`) e só os dígitos (`numero_digitos`), que é a chave única.
 */

const PADRAO_FORMATADO = /\d{4}\.\d-\d{2}\.\d{7}/g
const PADRAO_DIGITOS = /^\d{14}$/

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
 * Os 7 dígitos finais são o sequencial; o resto (ano/mês, tipo e UF) tem que
 * ser igual nas duas pontas. O exemplo do Swagger traz fim 0000999 com
 * quantidade 1000, e o do manual fim 0001000: vale a faixa que veio, e a
 * diferença para `quantidade` fica registrada pelo chamador.
 */
export function expandirFaixa(inicio: string, fim: string): NumeroSncr[] {
  const a = paraNumero(inicio)
  const b = paraNumero(fim)
  if (!a || !b) throw new FaixaInvalida(`Faixa com número fora do formato: ${inicio} a ${fim}`)

  const prefixoA = a.digitos.slice(0, 7)
  const prefixoB = b.digitos.slice(0, 7)
  if (prefixoA !== prefixoB) {
    throw new FaixaInvalida(`Início e fim de prefixos diferentes: ${inicio} a ${fim}`)
  }
  const seqA = Number(a.digitos.slice(7))
  const seqB = Number(b.digitos.slice(7))
  const total = seqB - seqA + 1
  if (total < 1 || total > MAX_FAIXA) {
    throw new FaixaInvalida(`Faixa com ${total} números: ${inicio} a ${fim}`)
  }

  // Mantém a pontuação do texto original: troca só os 7 dígitos finais.
  const usaPontuacao = /\.\d{7}$/.test(a.numero)
  const cabeca = usaPontuacao ? a.numero.slice(0, -7) : prefixoA
  const saida: NumeroSncr[] = []
  for (let s = seqA; s <= seqB; s++) {
    const seq = String(s).padStart(7, '0')
    saida.push({ numero: `${cabeca}${seq}`, digitos: `${prefixoA}${seq}` })
  }
  return saida
}
