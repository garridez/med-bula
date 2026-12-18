import PDFDocument from 'pdfkit'
import QRCode from 'qrcode'
import type { CamposEmitente, CamposPaciente, CamposPrescricao } from '#services/sncr/campos_receita'
import { urlConsultaSncr } from '#services/sncr/modelo_oficial_pdf'

/**
 * Receita sujeita à retenção (RET) e Receita de Controle Especial emitida sem
 * número na transição.
 *
 * RET: a Anvisa não publicou modelo (página "Receituário Eletrônico",
 * "Receituários não contemplados"); usamos a mesma estrutura dos modelos
 * oficiais para o farmacêutico achar os campos no mesmo lugar.
 *
 * RCE sem número: o art. 18 da RDC 1.000/2025, com a redação da RDC
 * 1.046/2026, permite RCE e RET eletrônicas sem numeração do SNCR até
 * 03/03/2027. O modelo eletrônico oficial tem QR e campo de numeração do
 * SNCR, então não serve sem número; a RCE admite leiaute próprio desde que
 * traga "Receita de Controle Especial" e todos os campos obrigatórios.
 */

export interface DadosReceitaControlada {
  tipo: 'RET' | 'RCE'
  /** Número do SNCR, ou null na transição */
  numero: string | null
  emitente: CamposEmitente
  paciente: CamposPaciente
  prescricao: CamposPrescricao
  plataforma: string
  assinatura: string
  urlVerificacao: string
  treinamento: boolean
}

const PRETO = '#000000'
const CINZA = '#4b5563'
const BORDA = '#1f2937'
const X0 = 40
const X1 = 555

const TITULO: Record<'RET' | 'RCE', string> = {
  RET: 'RECEITA SUJEITA À RETENÇÃO',
  RCE: 'RECEITA DE CONTROLE ESPECIAL',
}

function caixa(doc: PDFKit.PDFDocument, x: number, y: number, w: number, h: number, titulo: string) {
  doc.lineWidth(0.8).strokeColor(BORDA).roundedRect(x, y, w, h, 3).stroke()
  doc.moveTo(x, y + 22).lineTo(x + w, y + 22).stroke()
  doc.font('Helvetica-Bold').fontSize(10.5).fillColor(PRETO)
  doc.text(titulo, x, y + 6.5, { width: w, align: 'center' })
}

function campo(doc: PDFKit.PDFDocument, rotulo: string, valor: string | null, x: number, y: number, w: number): number {
  doc.font('Helvetica').fontSize(7.5).fillColor(CINZA).text(rotulo, x, y, { width: w })
  doc.font('Helvetica').fontSize(9).fillColor(PRETO).text(valor || '-', x, doc.y + 1.5, { width: w })
  return doc.y + 7
}

function linhaPrescricao(doc: PDFKit.PDFDocument, rotulo: string, valor: string, y: number, negrito = false): number {
  doc.font('Helvetica').fontSize(9.5).fillColor(PRETO).text(`${rotulo}: `, X0 + 10, y, { continued: true })
  doc.font(negrito ? 'Helvetica-Bold' : 'Helvetica').text(valor || '-', { width: X1 - X0 - 20 })
  return doc.y + 9
}

export async function gerarReceitaControlada(d: DadosReceitaControlada): Promise<Buffer> {
  const doc = new PDFDocument({
    size: 'A4',
    margins: { top: 20, bottom: 10, left: X0, right: 40 },
    info: {
      Title: `${TITULO[d.tipo]}${d.numero ? ` ${d.numero}` : ''}`,
      Author: d.emitente.nome,
      Creator: 'med.bula',
      Producer: 'med.bula',
    },
  })
  const partes: Buffer[] = []
  doc.on('data', (b: Buffer) => partes.push(b))
  const fim = new Promise<Buffer>((ok) => doc.on('end', () => ok(Buffer.concat(partes))))

  // Título e numeração
  doc.font('Helvetica-Bold').fontSize(17).fillColor(PRETO).text(TITULO[d.tipo], X0, 30, { width: 320 })
  doc.font('Helvetica-Bold').fontSize(9.5).text('ELETRÔNICA', X0, doc.y + 2)
  if (d.tipo === 'RET') {
    doc.font('Helvetica').fontSize(7.5).fillColor(CINZA)
    doc.text('Antimicrobiano ou agonista do receptor de GLP-1 (RDC nº 471/2021)', X0, doc.y + 2)
  }
  doc.lineWidth(0.8).strokeColor(BORDA).rect(370, 22, X1 - 370, 37).stroke()
  doc.font('Helvetica').fontSize(10).fillColor(PRETO).text('N.º', 376, 35)
  if (d.numero) {
    doc.font('Helvetica-Bold').fontSize(14).text(d.numero, 400, 33, { width: X1 - 405 })
  } else {
    doc.font('Helvetica-Bold').fontSize(8.5).text('Sem numeração do SNCR', 400, 29, { width: X1 - 405 })
    doc.font('Helvetica').fontSize(7).text('Permitido até 03/03/2027 (RDC 1.000/2025, art. 18)', 400, 41, { width: X1 - 405 })
  }

  // Emitente e paciente
  const topo = 113
  const altura = 193
  const meio = (X0 + X1) / 2
  caixa(doc, X0, topo, meio - X0 - 6, altura, 'EMITENTE')
  caixa(doc, meio + 6, topo, X1 - meio - 6, altura, 'PACIENTE')
  const wE = meio - X0 - 22
  let y = topo + 32
  y = campo(doc, 'NOME DO PRESCRITOR', d.emitente.nome, X0 + 8, y, wE)
  y = campo(doc, 'INSCRIÇÃO NO CONSELHO PROFISSIONAL / UF', d.emitente.inscricao, X0 + 8, y, wE)
  y = campo(doc, 'ENDEREÇO COMPLETO', d.emitente.endereco, X0 + 8, y, wE)
  campo(doc, 'TELEFONE', d.emitente.telefone, X0 + 8, y, wE)

  const xP = meio + 14
  const wP = X1 - meio - 26
  y = topo + 32
  y = campo(doc, 'NOME', d.paciente.nome, xP, y, wP)
  if (d.tipo === 'RET') {
    y = campo(doc, 'IDADE E SEXO', [d.paciente.idade, d.paciente.sexo].filter(Boolean).join(' · '), xP, y, wP)
    if (d.paciente.documento) y = campo(doc, 'CPF', d.paciente.documento, xP, y, wP)
    if (d.paciente.endereco) campo(doc, 'ENDEREÇO', d.paciente.endereco, xP, y, wP)
  } else {
    y = campo(doc, 'CPF ou, se estrangeiro, PASSAPORTE', d.paciente.documento, xP, y, wP)
    campo(doc, 'ENDEREÇO COMPLETO', d.paciente.endereco, xP, y, wP)
  }

  // Prescrição
  caixa(doc, X0, 340, X1 - X0, 332, 'PRESCRIÇÃO')
  y = 375
  y = linhaPrescricao(doc, 'NOME DO MEDICAMENTO OU SUBSTÂNCIA', d.prescricao.medicamento, y, true)
  y = linhaPrescricao(doc, 'CONCENTRAÇÃO', d.prescricao.concentracao, y)
  y = linhaPrescricao(doc, 'FORMA FARMACÊUTICA', d.prescricao.forma, y)
  y = linhaPrescricao(doc, 'QUANTIDADE', d.prescricao.quantidade, y, true)
  linhaPrescricao(doc, 'POSOLOGIA', d.prescricao.posologia, y)

  // Rodapé
  const rodape: Array<[string, string]> = [
    ['IDENTIFICAÇÃO DA PLATAFORMA', d.plataforma],
    ['REGISTRO DA ASSINATURA DIGITAL E DATA', d.assinatura],
    ['VALIDE ESSA ASSINATURA EM', 'validar.iti.gov.br'],
    ['ESTA PRESCRIÇÃO PODE SER VERIFICADA EM', d.urlVerificacao],
  ]
  if (d.numero) {
    rodape.push(['VERIFIQUE A NUMERAÇÃO E REGISTRE A UTILIZAÇÃO DESTA PRESCRIÇÃO EM', 'sncr.anvisa.gov.br'])
  } else {
    rodape.push([
      'NUMERAÇÃO',
      'Emitida sem número do SNCR, como permite o art. 18 da RDC nº 1.000/2025 (redação da RDC nº 1.046/2026) até 03/03/2027.',
    ])
  }
  y = 705
  for (const [rotulo, valor] of rodape) {
    doc.font('Helvetica-Oblique').fontSize(6.5).fillColor(PRETO).text(`${rotulo}: `, X0, y, { continued: true, width: 440 })
    doc.font('Helvetica').fontSize(7).text(valor, { width: 440 })
    y = doc.y + 6
  }
  if (d.numero) {
    const png = await QRCode.toBuffer(urlConsultaSncr(d.numero), { margin: 0, width: 400, errorCorrectionLevel: 'M' })
    doc.image(png, X1 - 68, 712, { width: 68, height: 68 })
  }

  if (d.treinamento) {
    doc.save()
    doc.rotate(-35, { origin: [300, 420] })
    doc.font('Helvetica-Bold').fontSize(40).fillColor('#cc1a1a').fillOpacity(0.18)
    doc.text('TREINAMENTO · SEM VALIDADE', 20, 400, { width: 600, align: 'center' })
    doc.restore()
    doc.font('Helvetica-Bold').fontSize(7).fillColor('#cc1a1a').fillOpacity(1)
    doc.text('Ambiente de treinamento da Anvisa: número sem validade', 370, 64, { width: X1 - 370 })
  }

  doc.end()
  return fim
}
