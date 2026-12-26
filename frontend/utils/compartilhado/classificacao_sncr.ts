// GERADO de backend/app/services/compartilhado/ por scripts/copiar_compartilhado.mjs. Não edite aqui.
/**
 * COMPARTILHADO COM O NAVEGADOR. A cópia em frontend/utils/compartilhado/ é
 * gerada por scripts/copiar_compartilhado.ts; edite só esta.
 * Sem import de Node nem de banco: roda igual no servidor e no navegador.
 *
 * Regra de classificação dos itens da receita pelo receituário do SNCR.
 * O servidor carrega o catálogo do banco (services/sncr/classificacao.ts); o
 * navegador, do catálogo baixado para a contingência. Com os mesmos dados, os
 * dois decidem igual: é isso que impede receita controlada de sair em papel
 * comum sem conexão.
 *
 * Na dúvida, o item é tratado como controlado. Errar para mais só manda o
 * médico para o caminho do controlado; errar para menos gera receita sem
 * validade.
 */

export type TipoSncr = 'NRA' | 'NRB' | 'NRB2' | 'NRR' | 'NRT' | 'RCE' | 'RET'

/** Agonistas de GLP-1 entram na Receita sujeita a retenção (RET). */
const GLP1 = ['semaglutida', 'liraglutida', 'dulaglutida', 'tirzepatida', 'exenatida', 'lixisenatida']

export function normalizar(s: string | null | undefined): string {
  return (s ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
}

export function classificarCatalogo(
  listType: string | null | undefined,
  prescriptionType: string | null | undefined,
  principioAtivo: string | null | undefined
): TipoSncr | null {
  const lista = normalizar(listType).toUpperCase()
  const cor = normalizar(prescriptionType)
  const principio = normalizar(principioAtivo)
  const especial = cor.includes('controle especial')

  if (GLP1.some((s) => principio.includes(s))) return 'RET'
  if (lista === 'C3' || cor.includes('talidomida')) return 'NRT'
  if (cor.includes('retinoide')) return 'NRR'

  // A2 tem adendo que permite RCE (tramadol, codeína em dose baixa). A1 e A3
  // sempre em NRA, mesmo que o catálogo diga "Branca" (oxicodona vem assim).
  if (lista === 'A2') return especial ? 'RCE' : 'NRA'
  if (lista === 'A1' || lista === 'A3') return 'NRA'
  if (lista === 'B1' || lista === 'B2') {
    if (especial) return 'RCE'
    return lista === 'B2' ? 'NRB2' : 'NRB'
  }
  // Retinoide de uso tópico sai em receita simples; o sistêmico já caiu acima.
  if (lista === 'C2') return cor.startsWith('simples') ? null : 'RCE'
  // Cannabis com THC acima de 0,2% vem como "Amarela" e exige NRA.
  if (lista === 'C1' || lista === 'C5') return cor.includes('amarela') ? 'NRA' : 'RCE'

  if (cor.includes('amarela')) return 'NRA'
  if (cor.includes('azul')) return 'NRB'
  if (especial) return 'RCE'
  if (cor.includes('antibiotico')) return 'RET'
  // Antimicrobiano de uso tópico vem como "Simples" no catálogo.
  if (lista === 'ANTIBIOTICO') return cor.startsWith('simples') ? null : 'RET'
  return null
}

/** Palavras que não identificam o fármaco (sal, forma, unidade). */
const PALAVRAS_NEUTRAS = new Set([
  'cloridrato', 'dicloridrato', 'bromidrato', 'sulfato', 'acetato', 'maleato', 'fosfato',
  'citrato', 'tartarato', 'hemitartarato', 'mesilato', 'succinato', 'fumarato', 'hemifumarato',
  'besilato', 'valerato', 'dipropionato', 'propionato', 'oxalato', 'lactato', 'gluconato',
  'cipionato', 'enantato', 'undecilato', 'decanoato', 'hidrato', 'monoidratado', 'diidratado',
  'sodico', 'sodio', 'potassico', 'potassio', 'calcico', 'calcio', 'magnesio', 'base',
  'extrato', 'solucao', 'comprimido', 'comprimidos', 'capsula', 'capsulas', 'oral', 'injetavel',
  'xarope', 'gotas', 'creme', 'pomada', 'gel', 'adesivo', 'liberacao', 'prolongada', 'revestido',
  'generico', 'similar', 'referencia', 'composto', 'associacao', 'retard', 'infantil', 'adulto',
  'horas', 'semana', 'semanal', 'diario', 'diaria',
])

export function palavraPrincipal(texto: string | null | undefined): string | null {
  const palavras = normalizar(texto).split(/[^a-z0-9]+/)
  for (const p of palavras) {
    if (p.length < 5) continue
    if (/^\d/.test(p)) continue
    if (PALAVRAS_NEUTRAS.has(p)) continue
    return p
  }
  return null
}

/** Ordem de rigor, para quando a mesma palavra cai em dois tipos. */
const RIGOR: TipoSncr[] = ['NRA', 'NRT', 'NRR', 'NRB2', 'NRB', 'RCE', 'RET']

export function maisRigoroso(a: TipoSncr, b: TipoSncr): TipoSncr {
  return RIGOR.indexOf(a) <= RIGOR.indexOf(b) ? a : b
}


/** Linha do catálogo com o que a classificação usa. */
export interface LinhaCatalogo {
  title: string | null
  description: string | null
  list_type: string | null
  prescription_type: string | null
}

/** Índice de palavras (marca e princípio ativo) dos medicamentos controlados. */
/**
 * Componentes de uma associação, quando o texto é uma:
 * "Paracetamol 500 mg + Fosfato de Codeína 30 mg" → ["paracetamol", "codeina"],
 * "Omeprazol 20 mg / Claritromicina 500 mg / Amoxicilina 500 mg" → os três.
 * Barra só com espaços dos dois lados, para não partir "mg/mL".
 */
function componentes(texto: string | null | undefined): string[] | null {
  if (!texto || !/\+| \/ /.test(texto)) return null
  const partes = [...new Set(texto.split(/\+| \/ /).map((t) => palavraPrincipal(t)).filter((p): p is string => !!p))]
  return partes.length >= 2 ? partes : null
}

/**
 * Palavra → tipo de receita, para classificar o texto livre.
 *
 * Numa associação, o componente só herda o tipo dela quando o catálogo não
 * mostra que ele é outra coisa: se o fármaco aparece sozinho (com o tipo
 * dele) ou numa associação comum, não é ele que torna a associação
 * controlada. Assim "Paracetamol 750 mg" e "Omeprazol 20 mg" em texto livre
 * não viram controlados por causa do Tylex e do kit de H. pylori; a codeína
 * e a claritromicina, que trazem o controle, continuam marcadas. O nome
 * comercial da associação ("Tylex") e a associação escrita inteira
 * ("paracetamol + codeína") ficam com o tipo dela.
 */
export function montarIndicePalavras(rows: Iterable<LinhaCatalogo>): Map<string, TipoSncr> {
  const palavras = new Map<string, TipoSncr>()
  const deAssociacao = new Map<string, TipoSncr>()
  const comTipoProprio = new Set<string>()
  const marcar = (m: Map<string, TipoSncr>, p: string | null, tipo: TipoSncr) => {
    if (!p) return
    const atual = m.get(p)
    m.set(p, atual ? maisRigoroso(atual, tipo) : tipo)
  }
  for (const r of rows) {
    const tipo = classificarCatalogo(r.list_type, r.prescription_type, r.description)
    // A descrição manda; o título só conta quando a linha não tem descrição
    // ("Neupro 4 mg / 24 horas" é rotigotina sozinha).
    const assoc = componentes(r.description) ?? (palavraPrincipal(r.description) ? null : componentes(r.title))
    if (!assoc) {
      for (const p of [palavraPrincipal(r.title), palavraPrincipal(r.description)]) {
        if (!p) continue
        comTipoProprio.add(p)
        if (tipo) marcar(palavras, p, tipo)
      }
      continue
    }
    if (!tipo) {
      for (const p of assoc) comTipoProprio.add(p)
      continue
    }
    const marca = componentes(r.title) ? null : palavraPrincipal(r.title)
    if (marca && !assoc.includes(marca)) marcar(palavras, marca, tipo)
    for (const p of assoc) marcar(deAssociacao, p, tipo)
    marcar(palavras, [...assoc].sort().join('+'), tipo)
  }
  for (const [p, tipo] of deAssociacao) if (!comTipoProprio.has(p)) marcar(palavras, p, tipo)
  return palavras
}

export function classificarTextoLivre(palavras: Map<string, TipoSncr>, texto: string): TipoSncr | null {
  let achado: TipoSncr | null = null
  const doTexto = new Set(normalizar(texto).split(/[^a-z0-9]+/).filter(Boolean))
  for (const p of doTexto) {
    const tipo = palavras.get(p)
    if (tipo) achado = achado ? maisRigoroso(achado, tipo) : tipo
  }
  if (doTexto.size > 1) {
    for (const [chave, tipo] of palavras) {
      if (!chave.includes('+')) continue
      if (chave.split('+').every((p) => doTexto.has(p))) achado = achado ? maisRigoroso(achado, tipo) : tipo
    }
  }
  return achado
}

/** Medicamento fora do catálogo, preenchido pelo médico na receita controlada. */
export interface ItemManual {
  nome?: string | null
  principio?: string | null
  concentracao?: string | null
  forma?: string | null
}

export interface ItemParaClassificar {
  medicationId?: string | null
  medicationTitle?: string | null
  freeText?: string | null
  name?: string | null
  prescriptionType?: string | null
  controlled?: boolean
  manual?: ItemManual | null
}

/** Os quatro campos do fora do catálogo preenchidos. */
export function manualCompleto(m: ItemManual | null | undefined): m is Required<{ [K in keyof ItemManual]: string }> {
  return !!m && [m.nome, m.principio, m.concentracao, m.forma].every((v) => typeof v === 'string' && v.trim() !== '')
}

export interface ItemClassificado {
  indice: number
  nome: string
  tipo: TipoSncr
}

/**
 * Os itens que exigem receituário do SNCR. Considera, ficando com o mais
 * rigoroso: o catálogo (quando o item veio dele), o tipo que o médico escolheu
 * na tela e, para texto livre, o índice de palavras.
 */
export function classificarItens(
  itens: ItemParaClassificar[],
  catalogo: Map<string, TipoSncr | null>,
  palavras: Map<string, TipoSncr>
): ItemClassificado[] {
  const saida: ItemClassificado[] = []
  for (const [i, item] of itens.entries()) {
    const candidatos: TipoSncr[] = []
    if (item.medicationId) {
      const t = catalogo.get(item.medicationId)
      if (t) candidatos.push(t)
    }
    if (item.prescriptionType === 'controle_especial' || item.controlled) candidatos.push('RCE')
    // "Receita em duas vias" é a escolha do médico de que o item retém receita:
    // sem isso, marca nova em texto livre saía como receituário comum.
    if (item.prescriptionType === 'controle_antimicrobiano' || item.prescriptionType === 'duas_vias') candidatos.push('RET')

    const manual = item.medicationId ? null : item.manual
    const texto = [item.freeText, item.medicationId ? null : item.name, manual?.nome, manual?.principio].filter(Boolean).join(' ')
    if (texto) {
      const t = classificarTextoLivre(palavras, texto)
      if (t) candidatos.push(t)
    }
    const porPrincipio = manual?.principio ? classificarCatalogo(null, null, manual.principio) : null
    if (porPrincipio) candidatos.push(porPrincipio)

    if (!candidatos.length) continue
    const tipo = candidatos.reduce(maisRigoroso)
    const nome = (item.medicationTitle || (manualCompleto(manual) ? manual.nome : null) || item.freeText || item.name || `Item ${i + 1}`).trim()
    saida.push({ indice: i, nome: nome.slice(0, 80), tipo })
  }
  return saida
}
