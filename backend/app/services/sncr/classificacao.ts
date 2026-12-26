import db from '@adonisjs/lucid/services/db'
import { ROTULO_TIPO, type TipoSncr } from '#services/sncr/tipos'
import {
  normalizar,
  classificarCatalogo,
  montarIndicePalavras,
  classificarItens,
  type ItemParaClassificar,
} from '#services/compartilhado/classificacao_sncr'

export { normalizar, classificarCatalogo, type ItemParaClassificar }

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
 * A regra mora em services/compartilhado/classificacao_sncr.ts, que também
 * vai para o navegador (contingência). Aqui fica só o carregamento do banco.
 * O frontend/utils/sncr.ts tem a regra de catálogo para o aviso na tela.
 */

interface IndicePalavras {
  carregadoEm: number
  palavras: Map<string, TipoSncr>
}

let indice: IndicePalavras | null = null
const VALIDADE_INDICE_MS = 6 * 60 * 60 * 1000

/** O catálogo mudou (lista da CMED): a próxima classificação relê o banco. */
export function esquecerIndice() {
  indice = null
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

  indice = { carregadoEm: Date.now(), palavras: montarIndicePalavras(rows) }
  return indice
}

// ---------------------------------------------------------------------------
// Itens da prescrição
// ---------------------------------------------------------------------------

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
  const precisaIndice = itens.some((i) => i.freeText || (!i.medicationId && i.name))
  const palavras = precisaIndice ? (await carregarIndice()).palavras : new Map<string, TipoSncr>()
  return classificarItens(itens, catalogo, palavras).map((c) => ({ ...c, rotulo: ROTULO_TIPO[c.tipo] }))
}
