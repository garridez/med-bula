import db from '@adonisjs/lucid/services/db'

/**
 * Busca na TUSS 22 para o pedido de exames.
 *
 * O nome oficial raramente é o que o médico digita ("TGO" é "Transaminase
 * oxalacética (amino transferase aspartato)"; "EAS" é "Rotina de urina").
 * Os apelidos abaixo levam ao código certo, que aparece primeiro; o resto
 * vem da busca por trigramas no código e no termo, sem acento.
 * Exames (grupo 4) e procedimentos clínicos ambulatoriais (grupo 2, onde
 * ficam Holter e MAPA) vêm antes das cirurgias.
 */
const APELIDOS: Array<[RegExp, string[]]> = [
  [/^hemograma/, ['40304361']],
  [/^glicemia|^glicose/, ['40302040']],
  [/^(hba1c|a1c|glicada|hemoglobina glicada)/, ['40302733']],
  [/^(tgo|ast)\b/, ['40302504']],
  [/^(tgp|alt)\b/, ['40302512']],
  [/^(ggt|gama ?gt)/, ['40301990']],
  [/^pcr\b/, ['40308391']],
  [/^vhs\b/, ['40304370']],
  [/^tsh\b/, ['40316521']],
  [/^t4 ?l(ivre)?\b/, ['40316491']],
  [/^t3\b/, ['40316556']],
  [/^(beta ?hcg|bhcg|hcg)/, ['40316327', '40317110']],
  [/^(eas|urina ?(tipo ?1|i|rotina)|sumario de urina|urina 1)/, ['40311210']],
  [/^(urocultura|cultura de urina)/, ['40310213']],
  [/^(epf|parasitologico)/, ['40303110']],
  [/^(ecg|eletrocardiograma)/, ['40101010']],
  [/^(rx|raio ?x|radiografia) (de )?torax/, ['40805026', '40805018']],
  [/^(usg|us|ultrassom|ultrassonografia|eco) (de )?abd/, ['40901122', '40901130']],
  [/^(lipidograma|perfil lipidico)/, ['40302750', '40301605', '40301583', '40301591', '40302547']],
  [/^colesterol/, ['40301605', '40301583', '40301591']],
  [/^triglicer/, ['40302547']],
  [/^(ttpa|ttpa?)\b/, ['40304639']],
  [/^(tap|tp|inr|tempo de protrombina)\b/, ['40304590']],
  [/^coagulograma/, ['40304922']],
  [/^vitamina d|^25 ?oh/, ['40302830']],
  [/^(b12|vitamina b12)/, ['40316572']],
  [/^ferritina/, ['40316270']],
  [/^ferro\b/, ['40301842']],
  [/^creatinina/, ['40301630']],
  [/^ureia/, ['40302580']],
  [/^acido urico/, ['40301150']],
  [/^(sodio|na)\b/, ['40302423']],
  [/^(potassio|k)\b/, ['40302318']],
  [/^psa\b/, ['40316149', '40316130']],
  [/^holter/, ['20102020']],
  [/^mapa\b/, ['20102038']],
  [/^vdrl|^sifilis/, ['40307760']],
  [/^hiv/, ['40307182']],
  [/^hbsag/, ['40307018']],
  [/^microalbumin/, ['40311171']],
  [/^(eda|endoscopia)/, ['40201120']],
  [/^colonoscopia/, ['40201082']],
  [/^mamografia/, ['40808041', '40808033']],
  [/^densitometria/, ['40808130']],
]

export interface ItemTuss {
  codigo: string
  termo: string
  ativo: boolean
}

export function normalizar(q: string): string {
  return q
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export async function buscarTuss(q: string, limite = 12): Promise<ItemTuss[]> {
  const n = normalizar(q)
  if (n.length < 2) return []
  const lim = Math.min(Math.max(limite, 1), 30)

  // Só dígitos (com ou sem pontos e traço): código.
  const digitos = q.replace(/[.\-\s]/g, '')
  if (/^\d{3,8}$/.test(digitos)) {
    const r = await db.rawQuery(
      `SELECT codigo, termo, ativo FROM tuss_procedimentos WHERE codigo LIKE ? ORDER BY ativo DESC, codigo LIMIT ?`,
      [`${digitos}%`, lim]
    )
    return r.rows
  }

  const fixos = APELIDOS.filter(([re]) => re.test(n)).flatMap(([, c]) => c)
  // A TUSS abrevia os métodos de imagem ("RM - Crânio", "TC - Tórax", "US - Abdome", "RX - Tórax").
  const PREFIXOS: Record<string, string> = {
    ressonancia: 'rm', ressonancias: 'rm', tomografia: 'tc', tomografias: 'tc', ultrassom: 'us', ultrassonografia: 'us',
    usg: 'us', ecografia: 'us', radiografia: 'rx', raiox: 'rx',
  }
  const palavras = n
    .replace(/\braio x\b/g, 'raiox')
    .split(' ')
    .map((p) => PREFIXOS[p] ?? p)
    .filter((p) => p.length >= 2 && !['de', 'do', 'da', 'dos', 'das', 'e'].includes(p))
    .slice(0, 6)
    .map((p) => (['rm', 'tc', 'us', 'rx'].includes(p) ? `${p} -` : p))
  const r = await db.rawQuery(
    `SELECT codigo, termo, ativo FROM tuss_procedimentos
      WHERE ativo AND (codigo = ANY(?::text[]) OR (${palavras.length ? palavras.map(() => 'busca LIKE ?').join(' AND ') : 'false'}) OR ? <% busca)
      ORDER BY coalesce(array_position(?::text[], codigo), 1000),
               (busca LIKE ?) DESC,
               CASE left(codigo, 1) WHEN '4' THEN 0 WHEN '2' THEN 1 ELSE 2 END,
               (codigo LIKE '404%') ASC,
               word_similarity(?, busca) DESC,
               length(termo)
      LIMIT ?`,
    [fixos, ...palavras.map((p) => `%${p}%`), n, fixos, `%${n}%`, n, lim]
  )
  return r.rows
}

/** Confere os códigos de uma lista (modelo ou pedido): devolve o termo oficial de cada um. */
export async function termosDosCodigos(codigos: string[]): Promise<Map<string, ItemTuss>> {
  const unicos = [...new Set(codigos.filter((c) => /^\d{8}$/.test(c)))]
  if (!unicos.length) return new Map()
  const r = await db.rawQuery(`SELECT codigo, termo, ativo FROM tuss_procedimentos WHERE codigo = ANY(?::text[])`, [unicos])
  return new Map(r.rows.map((x: ItemTuss) => [x.codigo, x]))
}
