/**
 * Markdown curto dos artigos de ajuda para HTML.
 *
 * Só o que os artigos usam, e tudo escapado antes: o HTML sai do importador
 * para o banco e a tela mostra com v-html, então nada do arquivo pode virar
 * tag por conta própria.
 *
 *   ## Título          → <h2>        ### Subtítulo → <h3>
 *   - item             → <ul><li>    1. passo      → <ol><li>
 *   > texto            → <p class="dica">
 *   **negrito**        → <strong>    `tecla`       → <kbd>
 *   [texto](/ajuda/x)  → link interno (só caminho começando com /, ou
 *                        mailto:contato@bula.com.br)
 */

const ESCAPE: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

export function escapar(t: string): string {
  return t.replace(/[&<>"']/g, (c) => ESCAPE[c])
}

const LINK_ACEITO = /^(\/[a-z0-9/_#-]*|mailto:contato@bula\.com\.br)$/

export class MarkdownInvalido extends Error {}

function inline(bruto: string): string {
  let t = escapar(bruto)
  t = t.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, texto: string, alvo: string) => {
    // O alvo já passou pelo escape: & vira &amp; e quebra a comparação (não há & em link aceito).
    if (!LINK_ACEITO.test(alvo)) throw new MarkdownInvalido(`Link não aceito: ${alvo}`)
    const externo = alvo.startsWith('mailto:')
    return `<a href="${alvo}"${externo ? '' : ' data-interno'}>${texto}</a>`
  })
  t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  t = t.replace(/`([^`]+)`/g, '<kbd>$1</kbd>')
  return t
}

export function mdParaHtml(md: string): string {
  const linhas = md.replace(/\r\n?/g, '\n').split('\n')
  const saida: string[] = []
  let lista: 'ul' | 'ol' | null = null
  let paragrafo: string[] = []

  const fecharParagrafo = () => {
    if (paragrafo.length) saida.push(`<p>${inline(paragrafo.join(' '))}</p>`)
    paragrafo = []
  }
  const fecharLista = () => {
    if (lista) saida.push(`</${lista}>`)
    lista = null
  }

  for (const crua of linhas) {
    const l = crua.trimEnd()
    if (!l.trim()) {
      fecharParagrafo()
      fecharLista()
      continue
    }
    let m: RegExpMatchArray | null
    if ((m = l.match(/^(#{2,3})\s+(.+)$/))) {
      fecharParagrafo()
      fecharLista()
      const n = m[1].length
      saida.push(`<h${n}>${inline(m[2].trim())}</h${n}>`)
    } else if ((m = l.match(/^\s*[-*]\s+(.+)$/))) {
      fecharParagrafo()
      if (lista !== 'ul') {
        fecharLista()
        saida.push('<ul>')
        lista = 'ul'
      }
      saida.push(`<li>${inline(m[1].trim())}</li>`)
    } else if ((m = l.match(/^\s*\d+[.)]\s+(.+)$/))) {
      fecharParagrafo()
      if (lista !== 'ol') {
        fecharLista()
        saida.push('<ol>')
        lista = 'ol'
      }
      saida.push(`<li>${inline(m[1].trim())}</li>`)
    } else if ((m = l.match(/^>\s?(.*)$/))) {
      fecharParagrafo()
      fecharLista()
      saida.push(`<p class="dica">${inline(m[1].trim())}</p>`)
    } else if (/^#\s/.test(l)) {
      throw new MarkdownInvalido('Use ## para títulos dentro do artigo (o título do artigo vem do cabeçalho).')
    } else {
      if (lista) fecharLista()
      paragrafo.push(l.trim())
    }
  }
  fecharParagrafo()
  fecharLista()
  return saida.join('\n')
}

/** Texto puro do markdown (para mandar à IA e para o trecho da busca). */
export function mdParaTexto(md: string): string {
  return md
    .replace(/\r\n?/g, '\n')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^#{2,3}\s+/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
