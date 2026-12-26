import zlib from 'node:zlib'
import { Readable } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'

/**
 * Leitor mínimo de planilha .xlsx, sem dependência: só o que a lista de preços
 * da CMED usa (claude/catalogo-cmed-e-fora-do-catalogo.md).
 *
 * O .xlsx é um zip com XML. A planilha da CMED tem 71 MB de XML para 13 MB de
 * arquivo: a planilha é lida em fluxo, linha a linha, e os textos repetidos
 * (sharedStrings, 9 MB) ficam numa lista. Sem zip64 e sem criptografia.
 */

export class XlsxErro extends Error {}

interface Entrada {
  nome: string
  metodo: number
  comprimido: number
  tamanho: number
  offsetLocal: number
}

/** Limite do que um arquivo pode virar depois de descomprimido (a planilha tem 71 MB). */
const MAX_DESCOMPRIMIDO = 400 * 1024 * 1024

function entradasDoZip(buf: Buffer): Map<string, Entrada> {
  // Fim do diretório central: assinatura 0x06054b50 nos últimos 64 KB.
  let fim = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      fim = i
      break
    }
  }
  if (fim < 0) throw new XlsxErro('arquivo não é um .xlsx (zip sem diretório central)')
  const total = buf.readUInt16LE(fim + 10)
  let p = buf.readUInt32LE(fim + 16)
  const mapa = new Map<string, Entrada>()
  for (let n = 0; n < total; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new XlsxErro('diretório do zip estragado')
    const metodo = buf.readUInt16LE(p + 10)
    const comprimido = buf.readUInt32LE(p + 20)
    const tamanho = buf.readUInt32LE(p + 24)
    const lenNome = buf.readUInt16LE(p + 28)
    const lenExtra = buf.readUInt16LE(p + 30)
    const lenComent = buf.readUInt16LE(p + 32)
    const offsetLocal = buf.readUInt32LE(p + 42)
    const nome = buf.subarray(p + 46, p + 46 + lenNome).toString('utf8')
    mapa.set(nome, { nome, metodo, comprimido, tamanho, offsetLocal })
    p += 46 + lenNome + lenExtra + lenComent
  }
  return mapa
}

function dadosDe(buf: Buffer, e: Entrada): Buffer {
  const p = e.offsetLocal
  if (buf.readUInt32LE(p) !== 0x04034b50) throw new XlsxErro(`cabeçalho do arquivo ${e.nome} estragado`)
  const inicio = p + 30 + buf.readUInt16LE(p + 26) + buf.readUInt16LE(p + 28)
  return buf.subarray(inicio, inicio + e.comprimido)
}

function lerInteiro(buf: Buffer, e: Entrada): string {
  const dados = dadosDe(buf, e)
  if (e.metodo === 0) return dados.toString('utf8')
  if (e.metodo !== 8) throw new XlsxErro(`compressão ${e.metodo} não suportada`)
  return zlib.inflateRawSync(dados, { maxOutputLength: MAX_DESCOMPRIMIDO }).toString('utf8')
}

const ENTIDADES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
export function textoXml(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10))
    return ENTIDADES[e.toLowerCase()] ?? _
  })
}

function textosCompartilhados(xml: string): string[] {
  const lista: string[] = []
  const re = /<si\b[^>]*>([\s\S]*?)<\/si>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(xml))) {
    // A pronúncia (<rPh>) também tem <t>; não é texto da célula.
    const corpo = m[1].replace(/<rPh\b[\s\S]*?<\/rPh>/g, '')
    let t = ''
    const rt = /<t\b[^>]*>([\s\S]*?)<\/t>|<t\b[^>]*\/>/g
    let r: RegExpExecArray | null
    while ((r = rt.exec(corpo))) t += r[1] ?? ''
    lista.push(textoXml(t))
  }
  return lista
}

/** "AB" → 27 (base 26, A = 1), devolve o índice a partir de 0. */
function coluna(ref: string): number {
  let n = 0
  for (const ch of ref) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n - 1
}

function celulasDaLinha(xml: string, compartilhados: string[]): string[] {
  const saida: string[] = []
  const re = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g
  let m: RegExpExecArray | null
  let proxima = 0
  while ((m = re.exec(xml))) {
    const attrs = m[1]
    const ref = /\br="([A-Z]+)\d+"/.exec(attrs)
    const idx = ref ? coluna(ref[1]) : proxima
    proxima = idx + 1
    const tipo = /\bt="(\w+)"/.exec(attrs)?.[1] ?? 'n'
    const corpo = m[2] ?? ''
    let valor = ''
    if (tipo === 'inlineStr') {
      const t = /<t\b[^>]*>([\s\S]*?)<\/t>/.exec(corpo)
      valor = t ? textoXml(t[1]) : ''
    } else {
      const v = /<v>([\s\S]*?)<\/v>/.exec(corpo)
      const bruto = v ? textoXml(v[1]) : ''
      if (tipo === 's') valor = compartilhados[Number(bruto)] ?? ''
      else if (tipo === 'n' && /e[+-]?\d+$/i.test(bruto) && Number.isFinite(Number(bruto))) {
        // EAN guardado como número em notação científica.
        valor = BigInt(Math.round(Number(bruto))).toString()
      } else valor = bruto
    }
    while (saida.length < idx) saida.push('')
    saida[idx] = valor
  }
  return saida
}

/** O caminho da planilha com esse nome (ou a de mais linhas, se não achar). */
function caminhoDaPlanilha(buf: Buffer, zip: Map<string, Entrada>, nome: string): string {
  const wb = zip.get('xl/workbook.xml')
  const rels = zip.get('xl/_rels/workbook.xml.rels')
  if (!wb || !rels) throw new XlsxErro('arquivo não é um .xlsx (sem workbook)')
  const xmlWb = lerInteiro(buf, wb)
  const xmlRels = lerInteiro(buf, rels)
  const alvos = new Map<string, string>()
  for (const r of xmlRels.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = /\bId="([^"]+)"/.exec(r[0])?.[1]
    const alvo = /\bTarget="([^"]+)"/.exec(r[0])?.[1]
    if (id && alvo) alvos.set(id, alvo.startsWith('/') ? alvo.slice(1) : `xl/${alvo}`)
  }
  const folhas: Array<{ nome: string; caminho: string }> = []
  for (const s of xmlWb.matchAll(/<sheet\b[^>]*>/g)) {
    const n = textoXml(/\bname="([^"]*)"/.exec(s[0])?.[1] ?? '')
    const rid = /\br:id="([^"]+)"/.exec(s[0])?.[1] ?? ''
    const caminho = alvos.get(rid)
    if (caminho && zip.has(caminho)) folhas.push({ nome: n, caminho })
  }
  const certa = folhas.find((f) => f.nome.trim().toLowerCase() === nome.trim().toLowerCase())
  if (certa) return certa.caminho
  const maior = folhas.sort((a, b) => (zip.get(b.caminho)!.tamanho - zip.get(a.caminho)!.tamanho))[0]
  if (!maior) throw new XlsxErro('planilha não encontrada no arquivo')
  return maior.caminho
}

/**
 * Lê a planilha `nomePlanilha` (ou a maior) e chama `aoLinha` com as células de
 * cada linha, em ordem. As células vazias vêm como ''.
 */
export async function lerPlanilhaXlsx(
  buf: Buffer,
  nomePlanilha: string,
  aoLinha: (celulas: string[]) => void
): Promise<number> {
  const zip = entradasDoZip(buf)
  const caminho = caminhoDaPlanilha(buf, zip, nomePlanilha)
  const ss = zip.get('xl/sharedStrings.xml')
  const compartilhados = ss ? textosCompartilhados(lerInteiro(buf, ss)) : []
  const e = zip.get(caminho)!
  if (e.metodo !== 8 && e.metodo !== 0) throw new XlsxErro(`compressão ${e.metodo} não suportada`)

  const dados = dadosDe(buf, e)
  const fluxo = e.metodo === 0 ? Readable.from([dados]) : Readable.from([dados]).pipe(zlib.createInflateRaw())
  const decoder = new StringDecoder('utf8')
  let resto = ''
  let lidos = 0
  let linhas = 0
  for await (const pedaco of fluxo as AsyncIterable<Buffer>) {
    lidos += pedaco.length
    if (lidos > MAX_DESCOMPRIMIDO) throw new XlsxErro('planilha grande demais')
    resto += decoder.write(pedaco)
    let fimLinha = resto.lastIndexOf('</row>')
    if (fimLinha < 0) continue
    fimLinha += 6
    const bloco = resto.slice(0, fimLinha)
    resto = resto.slice(fimLinha)
    for (const r of bloco.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>|<row\b[^>]*\/>/g)) {
      aoLinha(r[1] ? celulasDaLinha(r[1], compartilhados) : [])
      linhas++
    }
  }
  resto += decoder.end()
  for (const r of resto.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    aoLinha(celulasDaLinha(r[1], compartilhados))
    linhas++
  }
  return linhas
}
