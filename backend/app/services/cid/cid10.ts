import db from '@adonisjs/lucid/services/db'

/**
 * Busca e conferência na CID-10 oficial (tabela `cid10`, migration 0053,
 * carregada do DATASUS por `node ace cid:importar`).
 */

export interface ItemCid {
  codigo: string
  descricao: string
  nivel: 'categoria' | 'subcategoria'
  ativo: boolean
}

export function normalizar(q: string): string {
  return String(q ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9. ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** "g470", "G47.0", "g47 0" → "G47.0"; "j11" → "J11". Devolve null se não tem cara de CID-10. */
export function normalizarCodigo(c: string | null | undefined): string | null {
  const s = String(c ?? '').toUpperCase().replace(/[\s.]+/g, '')
  if (!/^[A-Z][0-9]{2}[0-9A-Z]?$/.test(s)) return null
  return s.length === 4 ? `${s.slice(0, 3)}.${s[3]}` : s
}

/**
 * Siglas e nomes do dia a dia que a CID escreve de outro jeito. O código vem
 * primeiro na lista; a busca normal continua valendo junto.
 */
const APELIDOS: Array<[RegExp, string[]]> = [
  [/^(has|hipertensao( arterial)?( sistemica)?|pressao alta)$/, ['I10']],
  [/^(dm|dm2|dm 2|diabetes( tipo 2)?|diabete)$/, ['E11', 'E11.9', 'E14']],
  [/^(dm1|dm 1|diabetes tipo 1)$/, ['E10', 'E10.9']],
  [/^(ivas|resfriado|resfriado comum|nasofaringite)$/, ['J06.9', 'J00']],
  [/^(gripe|influenza)$/, ['J11', 'J11.1', 'J10']],
  [/^(covid|covid 19|covid19|coronavirus)$/, ['U07.1', 'U07.2', 'U09.9']],
  [/^(itu|infeccao urinaria|infeccao do trato urinario|cistite)$/, ['N39.0', 'N30.0', 'N30.9']],
  [/^dpoc$/, ['J44', 'J44.9']],
  [/^(asma|bronquite asmatica)$/, ['J45', 'J45.9']],
  [/^(icc|insuficiencia cardiaca)$/, ['I50', 'I50.0', 'I50.9']],
  [/^(avc|derrame)$/, ['I64', 'I63', 'I61']],
  [/^(iam|infarto)$/, ['I21', 'I21.9']],
  [/^(drge|refluxo|azia)$/, ['K21', 'K21.9', 'R12']],
  [/^tdah$/, ['F90', 'F90.0']],
  [/^(tag|ansiedade)$/, ['F41.1', 'F41.9', 'F41']],
  [/^(depressao|episodio depressivo)$/, ['F32', 'F32.9', 'F33']],
  [/^(insonia|insonias)$/, ['G47.0', 'F51.0']],
  [/^(enxaqueca|migranea)$/, ['G43', 'G43.9']],
  [/^(cefaleia|dor de cabeca)$/, ['R51', 'G44.2']],
  [/^(lombalgia|dor lombar|dor nas costas)$/, ['M54.5']],
  [/^sinusite$/, ['J01', 'J01.9', 'J32']],
  [/^(amigdalite|tonsilite)$/, ['J03', 'J03.9']],
  [/^faringite$/, ['J02', 'J02.9']],
  [/^otite$/, ['H66', 'H66.9', 'H65']],
  [/^conjuntivite$/, ['H10', 'H10.9']],
  [/^(gastroenterite|diarreia|geca)$/, ['A09', 'K52.9']],
  [/^dengue$/, ['A90', 'A91']],
  [/^febre$/, ['R50', 'R50.9']],
  [/^tosse$/, ['R05']],
  [/^obesidade$/, ['E66', 'E66.9']],
  [/^(dislipidemia|colesterol alto|hipercolesterolemia)$/, ['E78', 'E78.0', 'E78.5']],
  [/^hipotireoidismo$/, ['E03', 'E03.9']],
  [/^(pre natal|prenatal|gestacao|gravidez)$/, ['Z34', 'Z34.9', 'Z32.1']],
  [/^(check up|checkup|exame de rotina|rotina)$/, ['Z00.0', 'Z00']],
]

const PARADAS = new Set(['de', 'do', 'da', 'dos', 'das', 'e', 'a', 'o', 'em', 'com', 'sem', 'por', 'para', 'nao'])

/** `estrito`: só o que contém as palavras (sem a semelhança que pega erro de digitação). */
export async function buscarCid(q: string, limite = 10, estrito = false): Promise<ItemCid[]> {
  const n = normalizar(q)
  if (n.length < 2) return []
  const lim = Math.min(Math.max(limite, 1), 30)

  // Código: "G47", "g470", "G47.0".
  const cod = n.replace(/[\s.]+/g, '').toUpperCase()
  if (/^[A-Z][0-9]{1,2}[0-9A-Z]?$/.test(cod)) {
    const r = await db.rawQuery(
      `SELECT codigo, descricao, nivel, ativo FROM cid10
        WHERE replace(codigo, '.', '') LIKE ?
        ORDER BY ativo DESC, length(codigo), codigo LIMIT ?`,
      [`${cod}%`, lim]
    )
    return r.rows
  }

  const fixos = APELIDOS.filter(([re]) => re.test(n)).flatMap(([, c]) => c)
  // Cada palavra casa no começo de uma palavra da descrição ("insonia" não pega
  // "antiparkinsonianos"). Depois de normalizar só sobram letras e dígitos.
  const palavras = n
    .replace(/\./g, ' ')
    .split(' ')
    .filter((p) => p.length >= 2 && !PARADAS.has(p))
    .slice(0, 6)
  const consulta = async (parecidas: boolean): Promise<ItemCid[]> =>
    (
      await db.rawQuery(
        `SELECT codigo, descricao, nivel, ativo FROM cid10
          WHERE ativo AND (codigo = ANY(?::text[]) OR (${palavras.length ? palavras.map(() => `busca ~ ('\\m' || ?)`).join(' AND ') : 'false'}) OR (? AND ? <% busca))
          ORDER BY coalesce(array_position(?::text[], codigo), 1000),
                   (busca ~ ('\\m' || ?)) DESC,
                   word_similarity(?, busca) DESC,
                   length(codigo),
                   length(descricao),
                   codigo
          LIMIT ?`,
        [fixos, ...palavras, parecidas, n, fixos, n, n, lim]
      )
    ).rows
  // Primeiro só o que tem as palavras; as parecidas (erro de digitação) só
  // entram quando isso não acha nada.
  const exatos = await consulta(false)
  if (estrito || exatos.length > 0) return exatos
  const vistos = new Set(exatos.map((x) => x.codigo))
  return [...exatos, ...(await consulta(true)).filter((x) => !vistos.has(x.codigo))].slice(0, lim)
}

/** Confere uma lista de códigos: devolve o registro oficial de cada um que existe. */
export async function conferirCids(codigos: string[]): Promise<Map<string, ItemCid>> {
  const unicos = [...new Set(codigos.map((c) => normalizarCodigo(c)).filter((c): c is string => !!c))]
  if (!unicos.length) return new Map()
  const r = await db.rawQuery(`SELECT codigo, descricao, nivel, ativo FROM cid10 WHERE codigo = ANY(?::text[])`, [unicos])
  return new Map(r.rows.map((x: ItemCid) => [x.codigo, x]))
}

/**
 * Candidatos para a IA escolher o CID da consulta: o que a busca acha a partir
 * do texto da Avaliação (frases e termos), até `limite`. Sem Avaliação escrita,
 * nenhum candidato: a IA não sugere CID do que o médico não avaliou.
 */
export async function candidatosDaAvaliacao(avaliacao: string | null | undefined, limite = 25): Promise<ItemCid[]> {
  const texto = String(avaliacao ?? '').trim()
  if (texto.length < 3) return []
  const trechos = texto
    .split(/[\n.;,/]+| - | e (?=[a-záéíóúâêôãõç])/i)
    .map((t) => t.replace(/^(hipotese|hd|hipótese diagnóstica|diagnostico|diagnóstico)\s*[:\-]?\s*/i, '').trim())
    .filter((t) => t.length >= 3)
    .slice(0, 8)
  const vistos = new Map<string, ItemCid>()
  for (const t of trechos) {
    for (const item of await buscarCid(t, 6, true)) if (!vistos.has(item.codigo)) vistos.set(item.codigo, item)
    if (vistos.size >= limite) break
  }
  return [...vistos.values()].slice(0, limite)
}
