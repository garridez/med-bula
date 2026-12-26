/**
 * Receita simples e atestado em papel, sem conexão, para assinar à mão
 * (claude/medbula-contingencia-modelo.md, seção 7; decisão 1 do Diego).
 *
 * O desenho é o mesmo do servidor (compartilhado/pdf_documentos.ts), sem o QR
 * code e com o campo de assinatura e carimbo. Item controlado bloqueia: a
 * classificação é a do servidor (compartilhado/classificacao_sncr.ts), com o
 * catálogo de medicamentos guardado neste computador.
 */
import { gerarPdfDocumento, type DadosPdf } from '~/utils/compartilhado/pdf_documentos'
import { LOGO_PNG_BASE64 } from '~/utils/compartilhado/logo_pdf'
import {
  classificarCatalogo,
  classificarItens,
  montarIndicePalavras,
  type TipoSncr,
} from '~/utils/compartilhado/classificacao_sncr'

export interface CatalogoColunar {
  colunas: string[]
  linhas: unknown[][]
}

let indice: { versao: unknown; porId: Map<string, TipoSncr | null>; palavras: Map<string, TipoSncr> } | null = null

function indiceDoCatalogo(cat: CatalogoColunar & { versao?: unknown }) {
  if (indice && indice.versao === cat.versao) return indice
  const ix = (c: string) => cat.colunas.indexOf(c)
  const [iId, iTitle, iDesc, iLista, iTipo] = [ix('id'), ix('title'), ix('description'), ix('list_type'), ix('prescription_type')]
  const porId = new Map<string, TipoSncr | null>()
  const linhas: Array<{ title: string | null; description: string | null; list_type: string | null; prescription_type: string | null }> = []
  for (const l of cat.linhas) {
    const r = {
      title: (l[iTitle] as string) ?? null,
      description: (l[iDesc] as string) ?? null,
      list_type: (l[iLista] as string) ?? null,
      prescription_type: (l[iTipo] as string) ?? null,
    }
    porId.set(String(l[iId]), classificarCatalogo(r.list_type, r.prescription_type, r.description))
    if (r.list_type != null || r.prescription_type != null) linhas.push(r)
  }
  indice = { versao: cat.versao, porId, palavras: montarIndicePalavras(linhas) }
  return indice
}

/**
 * Itens que exigem receita controlada. Sem o catálogo neste computador não dá
 * para classificar, e a receita não sai (devolve null).
 */
export function controladosDaReceita(itens: any[], catalogo: (CatalogoColunar & { versao?: unknown }) | null): string[] | null {
  if (!catalogo?.linhas?.length) return null
  const { porId, palavras } = indiceDoCatalogo(catalogo)
  // Item do catálogo que não está no catálogo guardado: não dá para saber.
  if (itens.some((i) => i.medicationId && !porId.has(String(i.medicationId)))) return null
  return classificarItens(itens, porId, palavras).map((c) => c.nome)
}

export async function desenharPapel(dados: DadosPdf): Promise<Uint8Array> {
  // O PDFKit do navegador só baixa quando alguém imprime (fica no service worker).
  // @ts-expect-error o build standalone do PDFKit não traz tipos
  const mod: any = await import('pdfkit/js/pdfkit.standalone.js')
  const PDFDocument = mod.default ?? mod
  return gerarPdfDocumento(dados, { PDFDocument, logo: `data:image/png;base64,${LOGO_PNG_BASE64}` })
}

export function base64DeBytes(b: Uint8Array): string {
  let s = ''
  const passo = 0x8000
  for (let i = 0; i < b.length; i += passo) s += String.fromCharCode(...b.subarray(i, i + passo))
  return btoa(s)
}

/** URL local do PDF, para mostrar na tela e imprimir (revogue ao fechar). */
export function urlDoPdf(bytes: Uint8Array): string {
  return URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/pdf' }))
}
