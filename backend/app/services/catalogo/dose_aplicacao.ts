/**
 * Dose por aplicação de canetas e afins, e limpeza das sugestões de posologia
 * (26/12/2026, claude/catalogo-cmed-e-fora-do-catalogo.md, seção 10).
 *
 * A caneta de semaglutida de 1,5 mL libera 0,25 e 0,5 mg; a de 3 mL, 1 mg.
 * O catálogo do Cliquerx diz isso no título ("(0,25 e 0,5 mg/dose)"), e é
 * por ele que a sugestão de posologia deixa de oferecer dose que a caneta
 * não aplica.
 */
import { normalizar } from '#services/compartilhado/classificacao_sncr'

const numero = (s: string) => Number(s.replace(/\./g, '').replace(',', '.'))

/** "Ozempic 1,34 mg/mL (0,25 e 0,5 mg/dose)" → { texto: "0,25 e 0,5 mg/dose", doses: [0.25, 0.5] }. */
export function dosesDoTitulo(titulo: string | null | undefined): { texto: string; doses: number[] } | null {
  const m = /\(([^()]*?\d[^()]*?)\s*(mg|mcg|ui)\s*\/\s*dose\)/i.exec(String(titulo ?? ''))
  if (!m) return null
  const doses = [...m[1].matchAll(/\d+(?:,\d+)?/g)].map((x) => numero(x[0])).filter((n) => n > 0)
  if (!doses.length) return null
  return { texto: `${m[1].trim()} ${m[2].toLowerCase()}/dose`, doses }
}

/** Volume de cada unidade: "1 un de 1,5 mL (caneta)" → "1,5"; "2 × 3 mL" → "3". */
export function volumeDoSubtitulo(subtitulo: string | null | undefined): string | null {
  const m = /(\d+(?:[.,]\d+)?)\s*ml\b/i.exec(String(subtitulo ?? ''))
  return m ? m[1].replace('.', ',') : null
}

/** "Aplicar 0,25 mg, via subcutânea..." → 0.25. Sem dose explícita, null. */
export function doseDaPosologia(texto: string | null | undefined): number | null {
  const m = /\b(?:aplicar|injetar|administrar)\s+(\d+(?:,\d+)?)\s*(?:mg|mcg|ui)\b/i.exec(String(texto ?? ''))
  return m ? numero(m[1]) : null
}

/** Chave para tirar sugestão repetida: "1 vez" e "uma vez", "por via" e "via", espaços e ponto final. */
export function chavePosologia(texto: string | null | undefined): string {
  return normalizar(texto)
    .replace(/\b1 vez\b/g, 'uma vez')
    .replace(/\b2 vezes\b/g, 'duas vezes')
    .replace(/\b3 vezes\b/g, 'tres vezes')
    .replace(/\bpor via\b/g, 'via')
    .replace(/\s+/g, ' ')
    .replace(/[.;,\s]+$/, '')
}

/**
 * Sugestões de posologia sem repetição e, quando a apresentação tem dose por
 * aplicação conhecida, só as que usam uma dose que ela aplica. Se o filtro de
 * dose esvaziar a lista, fica a lista sem esse filtro (melhor sugerir algo
 * para o médico conferir do que nada).
 */
/** "Diabetes mellitus tipo 2" e "Diabetes tipo 2" são o mesmo rótulo. */
const chaveRotulo = (s: string) => normalizar(s).replace(/\bmellitus\b/g, '').replace(/[^a-z0-9]+/g, ' ').trim()

type Sugestao = { content: string | null; indication?: string | null; population?: string | null; age_range?: string | null }
const ROTULOS = ['indication', 'population', 'age_range'] as const

export function limparSugestoes<T extends Sugestao>(itens: T[], doses: number[] | null, limite: number): T[] {
  const porChave = new Map<string, T>()
  const unicos: T[] = []
  for (const p of itens) {
    const k = chavePosologia(p.content)
    if (!k) continue
    const ja = porChave.get(k)
    if (!ja) {
      const copia = { ...p }
      porChave.set(k, copia)
      unicos.push(copia)
      continue
    }
    // Mesmo texto para outra indicação ou população: uma sugestão só, com os
    // rótulos juntos ("Diabetes tipo 2 / Obesidade").
    for (const r of ROTULOS) {
      const novo = (p[r] ?? '').trim()
      if (!novo) continue
      const atuais = String(ja[r] ?? '').split(' / ').filter(Boolean)
      if (!atuais.some((x) => chaveRotulo(x) === chaveRotulo(novo))) (ja as any)[r] = [...atuais, novo].join(' / ')
    }
  }
  if (doses?.length) {
    const cabem = unicos.filter((p) => {
      const d = doseDaPosologia(p.content)
      return d === null || doses.some((x) => Math.abs(x - d) < 1e-9)
    })
    // Caneta: na ordem do escalonamento (0,25 mg antes de 0,5 mg).
    const dose = (p: T) => doseDaPosologia(p.content) ?? Number.POSITIVE_INFINITY
    if (cabem.length) return cabem.map((p, i) => ({ p, i })).sort((a, b) => dose(a.p) - dose(b.p) || a.i - b.i).map((x) => x.p).slice(0, limite)
  }
  return unicos.slice(0, limite)
}
