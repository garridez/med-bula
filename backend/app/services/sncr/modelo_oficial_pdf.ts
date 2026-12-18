import { readFile } from 'node:fs/promises'
import app from '@adonisjs/core/services/app'
import QRCode from 'qrcode'
import { PDFDocument, StandardFonts, degrees, rgb, type PDFFont, type PDFPage } from 'pdf-lib'
import type { CamposEmitente, CamposPaciente, CamposPrescricao } from '#services/sncr/campos_receita'

/**
 * Preenche o modelo eletrônico oficial da Anvisa (NR A, B, B2 e RCE).
 *
 * O PDF da Anvisa é o fundo, sem nenhuma alteração: as Notificações de
 * Receita não admitem mudança de leiaute. Só escrevemos os valores nos
 * espaços dos campos e trocamos o QR de exemplo pelo QR real, que aponta para
 * https://sncr.anvisa.gov.br/receita/consultar?numero={numero}.
 *
 * Coordenadas medidas nos PDFs baixados em 17/12/2026 (pontos, origem no
 * canto de cima, como o pdftotext mostra). `yMax` é o pé do rótulo.
 * Se a Anvisa publicar versão nova do modelo, medir de novo.
 */

export type TipoModelo = 'NRA' | 'NRB' | 'NRB2' | 'RCE'

interface Rotulo {
  /** x do fim do rótulo (valor na mesma linha começa depois dele) */
  fimX: number
  yMax: number
}

interface Geometria {
  arquivo: string
  numero: { x: number; base: number }
  emitente: { x: number; largura: number; nome: number; inscricao: number; endereco: number; telefone: number; fundo: number }
  paciente: { x: number; largura: number; nome: number; documento: number; endereco: number; fundo: number }
  prescricao: {
    x: number
    direita: number
    fundo: number
    medicamento: Rotulo
    concentracao: Rotulo
    forma: Rotulo
    quantidade: Rotulo
    posologia: Rotulo
  }
  rodape: { plataforma: Rotulo; assinatura: Rotulo; verificacao: Rotulo; limiteX: number }
  qr: { x0: number; y0: number; x1: number; y1: number }
}

const NR_EMITENTE = { x: 69.6, largura: 244, nome: 165.3, inscricao: 204.7, endereco: 244.1, telefone: 283.5, fundo: 303 }
const NR_PACIENTE = { x: 334.2, largura: 248, nome: 170.4, documento: 209.8, endereco: 249.2, fundo: 303 }
const NR_PRESCRICAO = {
  x: 71.7,
  direita: 582,
  fundo: 666,
  medicamento: { fimX: 316.5, yMax: 392.2 },
  concentracao: { fimX: 169.6, yMax: 422.0 },
  forma: { fimX: 206.2, yMax: 451.7 },
  quantidade: { fimX: 150.8, yMax: 481.5 },
  posologia: { fimX: 142.1, yMax: 511.3 },
}

const GEOMETRIA: Record<TipoModelo, Geometria> = {
  NRA: {
    arquivo: 'nra.pdf',
    numero: { x: 400, base: 46 },
    emitente: NR_EMITENTE,
    paciente: NR_PACIENTE,
    prescricao: NR_PRESCRICAO,
    rodape: {
      plataforma: { fimX: 175.8, yMax: 721.6 },
      assinatura: { fimX: 209.4, yMax: 742.8 },
      verificacao: { fimX: 217.6, yMax: 785.2 },
      limiteX: 496,
    },
    qr: { x0: 502.8, y0: 724.0, x1: 569.2, y1: 794.0 },
  },
  NRB: {
    arquivo: 'nrb.pdf',
    numero: { x: 400, base: 46 },
    emitente: NR_EMITENTE,
    paciente: NR_PACIENTE,
    prescricao: NR_PRESCRICAO,
    rodape: {
      plataforma: { fimX: 177.9, yMax: 721.6 },
      assinatura: { fimX: 211.4, yMax: 742.8 },
      verificacao: { fimX: 219.6, yMax: 785.2 },
      limiteX: 502,
    },
    qr: { x0: 508.2, y0: 712.2, x1: 574.8, y1: 782.5 },
  },
  NRB2: {
    arquivo: 'nrb2.pdf',
    numero: { x: 407, base: 46 },
    emitente: NR_EMITENTE,
    paciente: NR_PACIENTE,
    prescricao: NR_PRESCRICAO,
    rodape: {
      plataforma: { fimX: 175.8, yMax: 724.6 },
      assinatura: { fimX: 209.4, yMax: 745.8 },
      verificacao: { fimX: 217.6, yMax: 788.2 },
      limiteX: 498,
    },
    qr: { x0: 504.8, y0: 726.5, x1: 571.2, y1: 796.5 },
  },
  RCE: {
    arquivo: 'rce.pdf',
    numero: { x: 400, base: 46 },
    emitente: { x: 31.3, largura: 244, nome: 165.3, inscricao: 204.7, endereco: 244.1, telefone: 283.5, fundo: 303 },
    paciente: { x: 306.9, largura: 273, nome: 165.3, documento: 204.7, endereco: 244.1, fundo: 303 },
    prescricao: {
      x: 36.2,
      direita: 580,
      fundo: 666,
      medicamento: { fimX: 281.0, yMax: 393.4 },
      concentracao: { fimX: 134.1, yMax: 423.2 },
      forma: { fimX: 170.7, yMax: 453.0 },
      quantidade: { fimX: 115.3, yMax: 482.8 },
      posologia: { fimX: 106.6, yMax: 512.6 },
    },
    rodape: {
      plataforma: { fimX: 139.2, yMax: 716.3 },
      assinatura: { fimX: 172.8, yMax: 737.5 },
      verificacao: { fimX: 181.0, yMax: 780.0 },
      limiteX: 486,
    },
    qr: { x0: 491.8, y0: 712.2, x1: 558.2, y1: 782.5 },
  },
}

export interface DadosModeloOficial {
  tipo: TipoModelo
  /** Como veio do SNCR: 0000.0-00.0000000 */
  numero: string
  emitente: CamposEmitente
  paciente: CamposPaciente
  prescricao: CamposPrescricao
  /** "med.bula · CNPJ ... · med.bula.com.br" */
  plataforma: string
  /** Texto do registro da assinatura e data */
  assinatura: string
  /** Página pública de verificação do documento no med.bula */
  urlVerificacao: string
  /** Ambiente de treinamento: marca d'água "sem validade" */
  treinamento: boolean
}

export function urlConsultaSncr(numero: string): string {
  return `https://sncr.anvisa.gov.br/receita/consultar?numero=${encodeURIComponent(numero)}`
}

const PRETO = rgb(0, 0, 0)

/**
 * Topo da página em coordenadas do PDF. Os modelos da Anvisa têm MediaBox
 * começando em y = 7,83 (não em 0): sem somar isso, tudo desce 7,8 pt.
 */
export function topoDaPagina(page: PDFPage): number {
  const mb = page.getMediaBox()
  return mb.y + mb.height
}

class Escritor {
  private readonly altura: number
  private readonly aceitos: Set<number>

  constructor(
    private readonly page: PDFPage,
    readonly fonte: PDFFont,
    readonly negrito: PDFFont
  ) {
    this.altura = topoDaPagina(page)
    this.aceitos = new Set(fonte.getCharacterSet())
  }

  /** Troca o que a fonte padrão (WinAnsi) não sabe desenhar. */
  limpar(texto: string): string {
    const t = texto
      .normalize('NFC')
      .replace(/[\u2010-\u2015]/g, '-')
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u201C\u201D]/g, '"')
      .replace(/\s+/g, ' ')
      .trim()
    let saida = ''
    for (const ch of t) saida += this.aceitos.has(ch.codePointAt(0)!) ? ch : '?'
    return saida
  }

  /** Escreve numa linha, encolhendo a fonte até caber na largura. */
  linha(texto: string, x: number, baseTopo: number, largura: number, tamanho: number, negrito = false, minimo = 6) {
    const f = negrito ? this.negrito : this.fonte
    const t = this.limpar(texto)
    let size = tamanho
    while (size > minimo && f.widthOfTextAtSize(t, size) > largura) size -= 0.25
    let final = t
    while (f.widthOfTextAtSize(final, size) > largura && final.length > 1) final = final.slice(0, -2) + '…'
    this.page.drawText(final, { x, y: this.altura - baseTopo, size, font: f, color: PRETO })
  }

  /** Quebra em linhas pela largura. */
  quebrar(texto: string, largura: number, tamanho: number, negrito = false): string[] {
    const f = negrito ? this.negrito : this.fonte
    const linhas: string[] = []
    let atual = ''
    for (const palavra of this.limpar(texto).split(' ')) {
      const tentativa = atual ? `${atual} ${palavra}` : palavra
      if (f.widthOfTextAtSize(tentativa, tamanho) <= largura) atual = tentativa
      else {
        if (atual) linhas.push(atual)
        atual = palavra
      }
    }
    if (atual) linhas.push(atual)
    return linhas
  }

  /**
   * Bloco de várias linhas entre `baseTopo` e `fundo`. Encolhe a fonte até
   * caber; se ainda não couber, corta com reticências (não acontece com os
   * tamanhos que validamos antes de emitir).
   */
  bloco(texto: string, x: number, baseTopo: number, largura: number, fundo: number, tamanho: number, minimo = 6.5) {
    let size = tamanho
    let linhas = this.quebrar(texto, largura, size)
    const cabe = (s: number, n: number) => baseTopo + (n - 1) * s * 1.2 <= fundo
    while (size > minimo && !cabe(size, linhas.length)) {
      size -= 0.25
      linhas = this.quebrar(texto, largura, size)
    }
    const max = Math.max(1, Math.floor((fundo - baseTopo) / (size * 1.2)) + 1)
    if (linhas.length > max) {
      linhas = linhas.slice(0, max)
      linhas[max - 1] = linhas[max - 1].slice(0, -2) + '…'
    }
    linhas.forEach((l, i) => {
      this.page.drawText(l, { x, y: this.altura - (baseTopo + i * size * 1.2), size, font: this.fonte, color: PRETO })
    })
  }

  /**
   * Primeira linha começa depois do rótulo; as seguintes voltam para a
   * margem do quadro (posologia).
   */
  depoisDoRotulo(texto: string, rotulo: Rotulo, margemX: number, direita: number, fundo: number, tamanho: number) {
    const base = rotulo.yMax - 3.7
    const xInicio = rotulo.fimX + 6
    const palavras = this.limpar(texto).split(' ')
    let primeira = ''
    while (palavras.length) {
      const t = primeira ? `${primeira} ${palavras[0]}` : palavras[0]
      if (this.fonte.widthOfTextAtSize(t, tamanho) > direita - xInicio) break
      primeira = t
      palavras.shift()
    }
    if (primeira) {
      this.page.drawText(primeira, { x: xInicio, y: this.altura - base, size: tamanho, font: this.fonte, color: PRETO })
    }
    if (palavras.length) {
      this.bloco(palavras.join(' '), margemX, base + tamanho * 1.45, direita - margemX, fundo, tamanho)
    }
  }
}

const cache = new Map<string, Uint8Array>()

async function modelo(arquivo: string): Promise<Uint8Array> {
  let bytes = cache.get(arquivo)
  if (!bytes) {
    bytes = new Uint8Array(await readFile(app.makePath('resources', 'sncr', 'modelos', arquivo)))
    cache.set(arquivo, bytes)
  }
  return bytes
}

export async function gerarModeloOficial(d: DadosModeloOficial): Promise<Buffer> {
  const g = GEOMETRIA[d.tipo]
  const pdf = await PDFDocument.load(await modelo(g.arquivo))
  const page = pdf.getPage(0)
  const H = topoDaPagina(page)
  const fonte = await pdf.embedFont(StandardFonts.Helvetica)
  const negrito = await pdf.embedFont(StandardFonts.HelveticaBold)
  const w = new Escritor(page, fonte, negrito)

  // N.º
  w.linha(d.numero, g.numero.x, g.numero.base, 585 - g.numero.x, 14, true)

  // Emitente: valor na linha de baixo do rótulo (os rótulos ocupam a largura).
  // Pé do rótulo (linha de base) = yMax - 3,3; o valor vem 12 pt abaixo.
  const abaixo = (yMax: number) => yMax - 3.3 + 12
  const e = g.emitente
  w.linha(d.emitente.nome, e.x, abaixo(e.nome), e.largura, 9, true)
  w.linha(d.emitente.inscricao, e.x, abaixo(e.inscricao), e.largura, 9)
  w.bloco(d.emitente.endereco, e.x, abaixo(e.endereco), e.largura, e.telefone - 14.5, 8.5)
  w.linha(d.emitente.telefone, e.x, abaixo(e.telefone), e.largura, 9)

  // Paciente
  const p = g.paciente
  w.linha(d.paciente.nome, p.x, abaixo(p.nome), p.largura, 9, true)
  w.linha(d.paciente.documento, p.x, abaixo(p.documento), p.largura, 9)
  w.bloco(d.paciente.endereco, p.x, abaixo(p.endereco), p.largura, p.fundo, 8.5)

  // Prescrição
  const r = g.prescricao
  // Rótulos da prescrição: linha de base = yMax - 3,7 (medido no modelo).
  const naLinha = (rt: Rotulo) => rt.yMax - 3.7
  w.linha(d.prescricao.medicamento, r.medicamento.fimX + 6, naLinha(r.medicamento), r.direita - r.medicamento.fimX - 6, 10.5, true)
  w.linha(d.prescricao.concentracao, r.concentracao.fimX + 6, naLinha(r.concentracao), r.direita - r.concentracao.fimX - 6, 10.5)
  w.linha(d.prescricao.forma, r.forma.fimX + 6, naLinha(r.forma), r.direita - r.forma.fimX - 6, 10.5)
  w.linha(d.prescricao.quantidade, r.quantidade.fimX + 6, naLinha(r.quantidade), r.direita - r.quantidade.fimX - 6, 10.5, true)
  w.depoisDoRotulo(d.prescricao.posologia, r.posologia, r.x, r.direita, r.fundo, 10.5)

  // Rodapé
  const f = g.rodape
  // Rodapé: linha de base = yMax - 2,6.
  w.linha(d.plataforma, f.plataforma.fimX + 5, f.plataforma.yMax - 2.6, f.limiteX - f.plataforma.fimX - 5, 7.5)
  w.linha(d.assinatura, f.assinatura.fimX + 5, f.assinatura.yMax - 2.6, f.limiteX - f.assinatura.fimX - 5, 7.5)
  w.linha(d.urlVerificacao, f.verificacao.fimX + 5, f.verificacao.yMax - 2.6, f.limiteX - f.verificacao.fimX - 5, 7.5)

  // QR real por cima do QR de exemplo do modelo.
  const q = g.qr
  const lado = Math.max(q.x1 - q.x0, q.y1 - q.y0) + 2
  page.drawRectangle({ x: q.x0 - 2, y: H - q.y1 - 2, width: q.x1 - q.x0 + 4, height: q.y1 - q.y0 + 4, color: rgb(1, 1, 1) })
  const png = await QRCode.toBuffer(urlConsultaSncr(d.numero), { margin: 0, width: 400, errorCorrectionLevel: 'M' })
  const img = await pdf.embedPng(png)
  page.drawImage(img, { x: q.x0 - 1, y: H - q.y0 - lado + 1, width: lado, height: lado })

  if (d.treinamento) {
    page.drawText('TREINAMENTO · SEM VALIDADE', {
      x: 95,
      y: 250,
      size: 40,
      font: negrito,
      color: rgb(0.8, 0.1, 0.1),
      opacity: 0.18,
      rotate: degrees(35),
    })
    w.linha('Ambiente de treinamento da Anvisa: número sem validade', 376, 70, 210, 7, true)
  }

  pdf.setTitle(`${d.tipo} ${d.numero}`)
  pdf.setAuthor(d.emitente.nome)
  pdf.setCreator('med.bula')
  pdf.setProducer('med.bula')
  return Buffer.from(await pdf.save())
}
