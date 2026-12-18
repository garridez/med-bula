import db from '@adonisjs/lucid/services/db'
import { ROTULO_TIPO, type TipoSncr } from '#services/sncr/tipos'

/**
 * Classifica um medicamento pelo receituário do SNCR que ele exige.
 *
 * O catálogo (Cliquerx) traz `list_type` (lista da Portaria 344: A1, A2, A3,
 * B1, B2, C1, C2, C3, C5 ou "Antibiótico") e `prescription_type` (a cor:
 * "Azul", "Amarela", "Branca (Controle Especial)"...). A cor sozinha não
 * separa B1 de B2, e o dado tem erros conferidos em 17/12/2026 (oxicodona,
 * lista A1, marcada como "Branca"). Por isso a regra é conservadora: na
 * dúvida, o item é tratado como controlado. Errar para mais só manda o médico
 * para o papel; errar para menos gera receita sem validade.
 *
 * O frontend tem a mesma regra em frontend/utils/sncr.ts (só para o aviso na
 * tela). Mudou aqui, mude lá.
 */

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

// ---------------------------------------------------------------------------
// Texto livre: o médico pode digitar "Rivotril 2 mg" sem escolher do catálogo.
// Monta um índice de palavras (marca e princípio ativo) dos medicamentos
// controlados do catálogo e procura essas palavras no texto.
// ---------------------------------------------------------------------------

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
])

function palavraPrincipal(texto: string | null | undefined): string | null {
  const palavras = normalizar(texto).split(/[^a-z0-9]+/)
  for (const p of palavras) {
    if (p.length < 5) continue
    if (/^\d+$/.test(p)) continue
    if (PALAVRAS_NEUTRAS.has(p)) continue
    return p
  }
  return null
}

interface IndicePalavras {
  carregadoEm: number
  palavras: Map<string, TipoSncr>
}

let indice: IndicePalavras | null = null
const VALIDADE_INDICE_MS = 6 * 60 * 60 * 1000

/** Ordem de rigor, para quando a mesma palavra cai em dois tipos. */
const RIGOR: TipoSncr[] = ['NRA', 'NRT', 'NRR', 'NRB2', 'NRB', 'RCE', 'RET']

function maisRigoroso(a: TipoSncr, b: TipoSncr): TipoSncr {
  return RIGOR.indexOf(a) <= RIGOR.indexOf(b) ? a : b
}

async function carregarIndice(): Promise<IndicePalavras> {
  if (indice && Date.now() - indice.carregadoEm < VALIDADE_INDICE_MS) return indice

  const rows: Array<{
    title: string | null
    description: string | null
    list_type: string | null
    prescription_type: string | null
  }> = await db
    .from('medications')
    .select('title', 'description', 'list_type', 'prescription_type')
    .where((q) => {
      q.whereNotNull('list_type').orWhereNotNull('prescription_type')
    })

  const palavras = new Map<string, TipoSncr>()
  for (const r of rows) {
    const tipo = classificarCatalogo(r.list_type, r.prescription_type, r.description)
    if (!tipo) continue
    for (const p of [palavraPrincipal(r.title), palavraPrincipal(r.description)]) {
      if (!p) continue
      const atual = palavras.get(p)
      palavras.set(p, atual ? maisRigoroso(atual, tipo) : tipo)
    }
  }
  indice = { carregadoEm: Date.now(), palavras }
  return indice
}

async function classificarTextoLivre(texto: string): Promise<TipoSncr | null> {
  const { palavras } = await carregarIndice()
  let achado: TipoSncr | null = null
  for (const p of normalizar(texto).split(/[^a-z0-9]+/)) {
    const tipo = palavras.get(p)
    if (tipo) achado = achado ? maisRigoroso(achado, tipo) : tipo
  }
  return achado
}

// ---------------------------------------------------------------------------
// Itens da prescrição
// ---------------------------------------------------------------------------

export interface ItemParaClassificar {
  medicationId?: string | null
  medicationTitle?: string | null
  freeText?: string | null
  name?: string | null
  prescriptionType?: string | null
  controlled?: boolean
}

export interface ItemControlado {
  indice: number
  nome: string
  tipo: TipoSncr
  rotulo: string
}

/**
 * Devolve os itens que exigem receituário do SNCR. Considera, nesta ordem e
 * ficando com o mais rigoroso: o catálogo (quando o item veio dele), o tipo
 * que o médico escolheu na tela e, para texto livre, o índice de palavras.
 */
export async function itensControlados(itens: ItemParaClassificar[]): Promise<ItemControlado[]> {
  const ids = itens.map((i) => i.medicationId).filter((id): id is string => !!id)
  const catalogo = new Map<string, TipoSncr | null>()
  if (ids.length) {
    const meds: Array<{
      id: string
      description: string | null
      list_type: string | null
      prescription_type: string | null
    }> = await db
      .from('medications')
      .select('id', 'description', 'list_type', 'prescription_type')
      .whereIn('id', ids)
    for (const m of meds) {
      catalogo.set(m.id, classificarCatalogo(m.list_type, m.prescription_type, m.description))
    }
  }

  const saida: ItemControlado[] = []
  for (const [i, item] of itens.entries()) {
    const candidatos: TipoSncr[] = []
    if (item.medicationId) {
      const t = catalogo.get(item.medicationId)
      if (t) candidatos.push(t)
    }
    if (item.prescriptionType === 'controle_especial' || item.controlled) candidatos.push('RCE')
    if (item.prescriptionType === 'controle_antimicrobiano') candidatos.push('RET')

    const texto = [item.freeText, item.medicationId ? null : item.name].filter(Boolean).join(' ')
    if (texto) {
      const t = await classificarTextoLivre(texto)
      if (t) candidatos.push(t)
    }

    if (!candidatos.length) continue
    const tipo = candidatos.reduce(maisRigoroso)
    const nome = (item.medicationTitle || item.freeText || item.name || `Item ${i + 1}`).trim()
    saida.push({ indice: i, nome: nome.slice(0, 80), tipo, rotulo: ROTULO_TIPO[tipo] })
  }
  return saida
}
