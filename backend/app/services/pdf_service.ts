import PDFDocument from 'pdfkit'
import QRCode from 'qrcode'
import { DateTime } from 'luxon'
import type Document from '#models/document'
import type Patient from '#models/patient'
import type User from '#models/user'
import type Clinic from '#models/clinic'
import type {
  PrescriptionItem,
  ExamItem,
  CertificatePayload,
} from '#models/document'
import { LOGO_PNG_BUFFER } from '#utils/logo'
import { formatCnpj } from '#utils/cnpj'
import { formatarCep, formatarTelefone, paraPdf } from '#utils/texto_pdf'
import { formatarCpf } from '#services/sncr/campos_receita'
import { porExtenso } from '#services/sncr/extenso'

/**
 * PDF dos documentos comuns: receita simples, pedido de exames e atestado.
 * Receita controlada tem gerador próprio (app/services/sncr).
 *
 * O arquivo gerado aqui é o que o VIDaaS assina (PAdES): o texto não pode
 * afirmar que já está assinado, porque o mesmo arquivo é visto antes da
 * assinatura e também impresso. A faixa de assinatura diz como conferir.
 */
export interface PdfContext {
  document: Document
  patient: Patient
  doctor: User
  clinic: Clinic
  /** URL pública do QR code (registro de recebimento por farmácia, laboratório ou empresa) */
  publicUrl?: string
}

const COR_MARCA = '#e53935'
const PRETO = '#111827'
const CINZA = '#4b5563'
const COR_LINHA = '#d1d5db'
const FUNDO_FAIXA = '#f3f4f6'
const FUNDO_ANUNCIO = '#fef2f2'
const FUNDO_ASSINATURA = '#ecfdf5'
const VERDE_ESCURO = '#065f46'

const ESQ = 50
const DIR = 545
const LARGURA = DIR - ESQ
const FUSO = 'America/Sao_Paulo'

// Rodapé em posição fixa na última página.
const RODAPE_Y = 668
const RODAPE_ALTURA = 62
const ASSINATURA_Y = RODAPE_Y + RODAPE_ALTURA + 6
const ASSINATURA_ALTURA = 28
const ANUNCIO_Y = ASSINATURA_Y + ASSINATURA_ALTURA + 6
const ANUNCIO_ALTURA = 22
/** Conteúdo que passar daqui vai para a página seguinte. */
const LIMITE_CONTEUDO = RODAPE_Y - 12

const UNIDADES: Record<string, [string, string]> = {
  comprimidos: ['comprimido', 'comprimidos'],
  embalagens: ['embalagem', 'embalagens'],
  unidades: ['unidade', 'unidades'],
}

export default class PdfService {
  async generate(ctx: PdfContext): Promise<Buffer> {
    switch (ctx.document.type) {
      case 'prescription':
        return this.generatePrescription(ctx)
      case 'exam_request':
        return this.generateExamRequest(ctx)
      case 'medical_certificate':
        return this.generateCertificate(ctx)
      default:
        throw new Error(`Tipo de documento desconhecido: ${ctx.document.type}`)
    }
  }

  // ========== Receita ==========
  private async generatePrescription(ctx: PdfContext): Promise<Buffer> {
    const doc = this.newDoc(ctx)
    this.writeHeader(doc, ctx.clinic)

    const items = ((ctx.document.payload as any)?.items ?? []) as PrescriptionItem[]
    this.writeTitle(doc, this.computePrescriptionTitle(items), ctx.document)
    this.writePatientBlock(doc, ctx.patient)

    if (items.length === 0) {
      doc.fontSize(9).fillColor(PRETO).font('Helvetica-Oblique')
      doc.text('(Nenhum medicamento prescrito)', ESQ, doc.y)
    } else {
      for (let i = 0; i < items.length; i++) {
        this.writePrescriptionItem(doc, items[i], i + 1)
      }
    }

    await this.writeFooter(doc, ctx)
    return this.streamToBuffer(doc)
  }

  /**
   * Título pelo tipo mais restritivo entre os itens. Os tipos controlados só
   * chegam aqui em documento antigo (payload legado com `controlled: true`).
   */
  private computePrescriptionTitle(items: PrescriptionItem[]): string {
    const has = (t: string) => items.some((it) => (it as any).prescriptionType === t)

    if (has('controle_especial') || items.some((it) => (it as any).controlled)) {
      return 'RECEITA DE CONTROLE ESPECIAL'
    }
    if (has('controle_antimicrobiano')) return 'RECEITA DE CONTROLE ANTIMICROBIANO'
    if (has('duas_vias')) return 'RECEITUÁRIO MÉDICO (2 VIAS)'
    return 'RECEITUÁRIO MÉDICO'
  }

  // ========== Pedido de exame ==========
  private async generateExamRequest(ctx: PdfContext): Promise<Buffer> {
    const doc = this.newDoc(ctx)
    this.writeHeader(doc, ctx.clinic)
    this.writeTitle(doc, 'PEDIDO DE EXAMES', ctx.document)
    this.writePatientBlock(doc, ctx.patient)

    const items = ((ctx.document.payload as any)?.items ?? []) as ExamItem[]
    doc.fontSize(10).fillColor(PRETO).font('Helvetica-Bold')
    doc.text('Solicito:', ESQ, doc.y)
    doc.moveDown(0.4)

    if (items.length === 0) {
      doc.font('Helvetica-Oblique').fontSize(9).text('(Nenhum exame solicitado)')
    } else {
      items.forEach((item, idx) => {
        if (doc.y + 30 > LIMITE_CONTEUDO) this.novaPagina(doc)
        const y = doc.y
        doc.font('Helvetica-Bold').fontSize(10).fillColor(PRETO)
        doc.text(`${idx + 1}.`, ESQ, y, { width: 18, lineBreak: false })
        doc.font('Helvetica').text(paraPdf(item.name), ESQ + 18, y, { width: LARGURA - 18 })
        const detalhes = [item.tuss ? `TUSS ${tussLegivel(item.tuss)}` : '', paraPdf(item.notes)]
          .filter(Boolean)
          .join(' · ')
        if (detalhes) {
          doc.fontSize(8.5).fillColor(CINZA)
          doc.text(detalhes, ESQ + 18, doc.y + 1, { width: LARGURA - 18 })
        }
        doc.fillColor(PRETO)
        doc.y += 5
      })
    }

    await this.writeFooter(doc, ctx)
    return this.streamToBuffer(doc)
  }

  // ========== Atestado ==========
  private async generateCertificate(ctx: PdfContext): Promise<Buffer> {
    const doc = this.newDoc(ctx)
    this.writeHeader(doc, ctx.clinic)
    this.writeTitle(doc, 'ATESTADO MÉDICO', ctx.document)
    this.writePatientBlock(doc, ctx.patient)

    const payload = (ctx.document.payload ?? {}) as CertificatePayload
    const days = Math.trunc(Number(payload.daysOff ?? 0))
    const reason = paraPdf(payload.reason).replace(/\.+$/, '')
    const issued = this.emissao(ctx.document)

    let text =
      `Atesto, para os devidos fins, que ${paraPdf(ctx.patient.fullName).toUpperCase()}` +
      (ctx.patient.cpf ? `, CPF ${formatarCpf(ctx.patient.cpf)}` : '') +
      `, esteve sob meus cuidados médicos no dia ${issued.toFormat('dd/LL/yyyy')}`
    if (days > 0) {
      text += `, necessitando de afastamento de suas atividades por ${days} (${porExtenso(days, 'm')}) ${days === 1 ? 'dia' : 'dias'}`
    }
    text += reason ? `. Motivo: ${reason}.` : '.'

    doc.y += 8
    doc.fontSize(11).fillColor(PRETO).font('Helvetica')
    doc.text(text, ESQ, doc.y, { width: LARGURA, align: 'justify', lineGap: 4 })

    if (payload.cid) {
      doc.moveDown(0.8)
      doc.font('Helvetica-Bold').text('CID-10: ', ESQ, doc.y, { continued: true })
      doc.font('Helvetica').text(paraPdf(payload.cid))
    }
    if (payload.notes) {
      doc.moveDown(0.6)
      doc.fontSize(10).text(paraPdf(payload.notes), ESQ, doc.y, { width: LARGURA, lineGap: 2 })
    }

    doc.moveDown(1.6)
    const cidade = this.cidadeDe(ctx.doctor.address) ?? this.cidadeDe(ctx.clinic.address)
    doc
      .fontSize(11)
      .font('Helvetica')
      .text(
        `${cidade ? cidade + ', ' : ''}${issued.toFormat("d 'de' LLLL 'de' yyyy")}.`,
        ESQ,
        doc.y,
        { width: LARGURA, align: 'right' }
      )

    await this.writeFooter(doc, ctx)
    return this.streamToBuffer(doc)
  }

  // ===========================================================
  // Helpers
  // ===========================================================

  private newDoc(ctx: PdfContext) {
    return new PDFDocument({
      size: 'A4',
      margins: { top: 40, bottom: 20, left: ESQ, right: 50 },
      info: {
        Title: 'Documento médico · med.bula',
        Author: paraPdf(ctx.doctor.fullName),
        Creator: 'med.bula',
      },
    })
  }

  private emissao(document: Document) {
    return DateTime.fromISO((document.createdAt ?? DateTime.now()).toString())
      .setZone(FUSO)
      .setLocale('pt-BR')
  }

  private novaPagina(doc: PDFKit.PDFDocument) {
    doc.addPage()
    doc.x = ESQ
    doc.y = 50
  }

  /**
   * "Conselheiro Lafaiete" a partir de "Rua X, 10 - Conselheiro Lafaiete/MG".
   * Só devolve quando o endereço termina em Cidade/UF: melhor a data sem
   * cidade do que o endereço inteiro na linha da data.
   */
  private cidadeDe(endereco: string | null | undefined): string | null {
    const m = (endereco ?? '').trim().match(/([A-Za-zÀ-ÿ'. ]{2,60}?)\s*[/-]\s*[A-Za-z]{2}\s*(?:[,-]?\s*(?:CEP\s*)?\d{5}-?\d{3})?\s*$/)
    if (!m) return null
    const cidade = m[1].trim().replace(/^[-,.\s]+/, '')
    return cidade.length >= 2 ? paraPdf(cidade) : null
  }

  /** Logo, nome da clínica e uma linha com endereço, CNPJ e telefone. */
  private writeHeader(doc: PDFKit.PDFDocument, clinic: Clinic) {
    try {
      doc.image(LOGO_PNG_BUFFER, ESQ, 38, { width: 26 })
    } catch {
      /* sem logo, segue */
    }

    doc.fontSize(12).fillColor(PRETO).font('Helvetica-Bold')
    doc.text(paraPdf(clinic.name), ESQ + 36, 40, { width: LARGURA - 36, lineBreak: false, ellipsis: true })

    const sub: string[] = []
    if (clinic.address) sub.push(paraPdf(clinic.address))
    if (clinic.cnpj) sub.push(`CNPJ ${formatCnpj(clinic.cnpj)}`)
    if (clinic.phone) sub.push(formatarTelefone(clinic.phone))
    if (sub.length) {
      doc.fontSize(8).font('Helvetica').fillColor(CINZA)
      doc.text(sub.join(' · '), ESQ + 36, 56, {
        width: LARGURA - 36,
        lineBreak: false,
        ellipsis: true,
      })
    }

    doc.strokeColor(COR_MARCA).lineWidth(1.2).moveTo(ESQ, 78).lineTo(DIR, 78).stroke()
    doc.fillColor(PRETO)
    doc.x = ESQ
    doc.y = 88
  }

  /** Título à esquerda e data de emissão à direita, na mesma linha. */
  private writeTitle(doc: PDFKit.PDFDocument, title: string, document: Document) {
    doc.fontSize(13).fillColor(PRETO).font('Helvetica-Bold')
    doc.text(title, ESQ, 93, { width: LARGURA - 150, characterSpacing: 0.8 })
    doc.fontSize(9).font('Helvetica').fillColor(CINZA)
    doc.text(`Emissão: ${this.emissao(document).toFormat("dd/LL/yyyy 'às' HH:mm")}`, DIR - 150, 96, {
      width: 150,
      align: 'right',
    })
    doc.fillColor(PRETO)
    doc.x = ESQ
    doc.y = 118
  }

  private writePatientBlock(doc: PDFKit.PDFDocument, patient: Patient) {
    const topo = 120
    const colunaDireita = 170

    const campo = (rotulo: string, valor: string, y: number, largura: number) => {
      doc.fontSize(9.5).fillColor(PRETO).font('Helvetica-Bold')
      doc.text(`${rotulo}: `, ESQ, y, { continued: true, width: largura })
      doc.font('Helvetica').text(valor, { width: largura })
      return doc.y
    }

    // Esquerda: nome e CPF. Direita: nascimento com idade.
    let y = campo('Paciente', paraPdf(patient.fullName), topo, LARGURA - colunaDireita - 10)
    if (patient.cpf) y = campo('CPF', formatarCpf(patient.cpf), y + 1, LARGURA - colunaDireita - 10)

    const nascimento = this.nascimentoComIdade(patient)
    if (nascimento) {
      doc.fontSize(9.5).font('Helvetica').fillColor(PRETO)
      doc.text(`Nascimento: ${nascimento}`, DIR - colunaDireita, topo, {
        width: colunaDireita,
        align: 'right',
      })
    }

    const endereco = this.buildPatientAddress(patient)
    if (endereco) y = campo('Endereço', endereco, y + 1, LARGURA)

    const sepY = y + 7
    doc.strokeColor(COR_LINHA).lineWidth(0.5).moveTo(ESQ, sepY).lineTo(DIR, sepY).stroke()
    doc.x = ESQ
    doc.y = sepY + 12
  }

  private nascimentoComIdade(patient: Patient): string | null {
    const bruto = (patient as any).birthDate
    if (!bruto) return null
    const iso = bruto instanceof Date ? bruto.toISOString().slice(0, 10) : String(bruto).slice(0, 10)
    const bd = DateTime.fromISO(iso, { zone: FUSO })
    if (!bd.isValid) return null
    const hoje = DateTime.now().setZone(FUSO)
    const anos = Math.floor(hoje.diff(bd, 'years').years)
    const idade =
      anos >= 1
        ? `${anos} ${anos === 1 ? 'ano' : 'anos'}`
        : `${Math.max(0, Math.floor(hoje.diff(bd, 'months').months))} meses`
    return `${bd.toFormat('dd/LL/yyyy')} (${idade})`
  }

  /** "20 comprimidos", "1 embalagem", "Uso contínuo" ou vazio. */
  private quantidadeDoItem(item: PrescriptionItem): string {
    const tipo = item.usageType ?? ''
    if (tipo === 'uso_continuo') return 'Uso contínuo'
    const q = Number(item.usageQuantity)
    const unidade = UNIDADES[tipo]
    if (unidade && Number.isFinite(q) && q > 0) {
      return `${q.toLocaleString('pt-BR')} ${q === 1 ? unidade[0] : unidade[1]}`
    }
    return ''
  }

  private writePrescriptionItem(doc: PDFKit.PDFDocument, item: PrescriptionItem, idx: number) {
    const recuo = 18
    const nome = paraPdf(
      item.medicationTitle ?? (item.freeText ? item.freeText.split('\n')[0] : null) ?? item.name ?? ''
    ).toUpperCase()
    const quantidade = this.quantidadeDoItem(item)

    const subtitulo = [
      item.activeIngredient && item.activeIngredient.toLowerCase() !== nome.toLowerCase()
        ? paraPdf(item.activeIngredient)
        : '',
      paraPdf(item.laboratoryName),
      paraPdf(item.category),
    ]
      .filter(Boolean)
      .join(' · ')
    const restoTextoLivre =
      !item.medicationTitle && item.freeText ? paraPdf(item.freeText.split('\n').slice(1).join('\n')) : ''
    const posologia = paraPdf(
      item.posology || [item.dose, item.frequency, item.duration].filter(Boolean).join(', ')
    )
    const notas = paraPdf(item.notes)

    doc.font('Helvetica-Bold').fontSize(10.5)
    const larguraQtd = quantidade ? doc.widthOfString(quantidade) + 10 : 0
    const larguraNome = LARGURA - recuo - larguraQtd
    const larguraTexto = LARGURA - recuo

    // Altura real do item, para não partir um medicamento entre duas páginas.
    let altura = doc.heightOfString(nome || ' ', { width: larguraNome }) + 8
    if (subtitulo) altura += doc.font('Helvetica-Oblique').fontSize(8.5).heightOfString(subtitulo, { width: larguraTexto }) + 1
    if (restoTextoLivre) altura += doc.font('Helvetica').fontSize(10).heightOfString(restoTextoLivre, { width: larguraTexto }) + 2
    if (posologia) altura += doc.font('Helvetica').fontSize(10).heightOfString(posologia, { width: larguraTexto, lineGap: 1.5 }) + 3
    if (notas) altura += doc.font('Helvetica-Oblique').fontSize(8.5).heightOfString(notas, { width: larguraTexto }) + 2
    if (doc.y + altura > LIMITE_CONTEUDO) this.novaPagina(doc)

    const topo = doc.y
    doc.font('Helvetica-Bold').fontSize(10.5).fillColor(PRETO)
    doc.text(`${idx}.`, ESQ, topo, { width: recuo, lineBreak: false })
    doc.text(nome, ESQ + recuo, topo, { width: larguraNome })
    let y = doc.y

    if (quantidade) {
      doc.text(quantidade, DIR - larguraQtd, topo, { width: larguraQtd, align: 'right', lineBreak: false })
      // Pontilhado entre o nome e a quantidade, quando o nome cabe em uma linha.
      const fimDoNome = ESQ + recuo + doc.widthOfString(nome) + 6
      const inicioDaQtd = DIR - larguraQtd + 4
      if (y - topo < 16 && inicioDaQtd - fimDoNome > 12) {
        doc
          .save()
          .strokeColor('#9ca3af')
          .lineWidth(0.6)
          .dash(1, { space: 2.5 })
          .moveTo(fimDoNome, topo + 8.5)
          .lineTo(inicioDaQtd, topo + 8.5)
          .stroke()
          .undash()
          .restore()
      }
    }

    if (subtitulo) {
      doc.font('Helvetica-Oblique').fontSize(8.5).fillColor(CINZA)
      doc.text(subtitulo, ESQ + recuo, y + 1, { width: larguraTexto })
      y = doc.y
    }
    if (restoTextoLivre) {
      doc.font('Helvetica').fontSize(10).fillColor(PRETO)
      doc.text(restoTextoLivre, ESQ + recuo, y + 2, { width: larguraTexto })
      y = doc.y
    }
    if (posologia) {
      doc.font('Helvetica').fontSize(10).fillColor(PRETO)
      doc.text(posologia, ESQ + recuo, y + 3, { width: larguraTexto, lineGap: 1.5 })
      y = doc.y
    }
    if (notas) {
      doc.font('Helvetica-Oblique').fontSize(8.5).fillColor(CINZA)
      doc.text(notas, ESQ + recuo, y + 2, { width: larguraTexto })
      y = doc.y
    }

    doc.fillColor(PRETO).font('Helvetica')
    doc.x = ESQ
    doc.y = y + 9
  }

  /**
   * Rodapé fixo na última página: faixa do médico com o QR code, faixa da
   * assinatura digital e faixa do bula.com.br.
   */
  private async writeFooter(doc: PDFKit.PDFDocument, ctx: PdfContext) {
    if (doc.y > LIMITE_CONTEUDO + 12) this.novaPagina(doc)

    doc.save().fillColor(FUNDO_FAIXA).rect(ESQ, RODAPE_Y, LARGURA, RODAPE_ALTURA).fill().restore()

    const temQr = !!ctx.publicUrl
    const tamanhoQr = 46
    const larguraInfo = LARGURA - 24 - (temQr ? tamanhoQr + 130 : 0)
    const x = ESQ + 12

    const registro = [
      ctx.doctor.crm ? `CRM ${ctx.doctor.crm}${ctx.doctor.crmUf ? '/' + ctx.doctor.crmUf.toUpperCase() : ''}` : '',
      paraPdf(ctx.doctor.specialty),
    ]
      .filter(Boolean)
      .join(' · ')
    const endereco = paraPdf(ctx.doctor.address || ctx.clinic.address)
    const telefone = formatarTelefone(ctx.doctor.phone || ctx.clinic.phone)

    doc.fontSize(10.5).fillColor(PRETO).font('Helvetica-Bold')
    doc.text(paraPdf(ctx.doctor.fullName), x, RODAPE_Y + 9, { width: larguraInfo, lineBreak: false, ellipsis: true })
    doc.fontSize(8.5).font('Helvetica')
    if (registro) doc.text(registro, x, RODAPE_Y + 24, { width: larguraInfo, lineBreak: false, ellipsis: true })
    doc.fontSize(8).fillColor(CINZA)
    if (endereco) doc.text(endereco, x, RODAPE_Y + 37, { width: larguraInfo, lineBreak: false, ellipsis: true })
    if (telefone) doc.text(telefone, x, RODAPE_Y + 48, { width: larguraInfo, lineBreak: false })

    if (temQr) {
      const qrX = DIR - tamanhoQr - 10
      const qrY = RODAPE_Y + (RODAPE_ALTURA - tamanhoQr) / 2
      try {
        const qrDataUrl = await QRCode.toDataURL(ctx.publicUrl!, {
          margin: 0,
          width: 184,
          color: { dark: '#000000', light: '#ffffff' },
        })
        doc.save().fillColor('#ffffff').rect(qrX - 3, qrY - 3, tamanhoQr + 6, tamanhoQr + 6).fill().restore()
        doc.image(Buffer.from(qrDataUrl.split(',')[1], 'base64'), qrX, qrY, {
          width: tamanhoQr,
          height: tamanhoQr,
        })
        doc.fontSize(7).fillColor(CINZA).font('Helvetica')
        doc.text(
          'Farmácia, laboratório ou empresa: leia o QR code para registrar o recebimento deste documento.',
          qrX - 8 - 116,
          RODAPE_Y + 16,
          { width: 116, align: 'right', lineGap: 1 }
        )
      } catch {
        /* sem QR, segue */
      }
    }

    // Faixa da assinatura: diz como conferir, sem afirmar que já foi assinado.
    doc.save().fillColor(FUNDO_ASSINATURA).rect(ESQ, ASSINATURA_Y, LARGURA, ASSINATURA_ALTURA).fill().restore()
    const crm = ctx.doctor.crm
      ? ` · CRM ${ctx.doctor.crm}${ctx.doctor.crmUf ? '/' + ctx.doctor.crmUf.toUpperCase() : ''}`
      : ''
    doc.fontSize(7.5).fillColor(VERDE_ESCURO).font('Helvetica-Bold')
    doc.text(
      `ASSINATURA DIGITAL ICP-BRASIL · ${paraPdf(ctx.doctor.fullName).toUpperCase()}${crm}`,
      x,
      ASSINATURA_Y + 6,
      { width: LARGURA - 24, lineBreak: false, ellipsis: true }
    )
    doc.fontSize(7).font('Helvetica')
    doc.text(
      'Confira este arquivo em validar.iti.gov.br. A via impressa vale somente com a assinatura do médico.',
      x,
      ASSINATURA_Y + 16.5,
      { width: LARGURA - 24, lineBreak: false }
    )

    // Faixa do bula.com.br
    doc.save().fillColor(FUNDO_ANUNCIO).rect(ESQ, ANUNCIO_Y, LARGURA, ANUNCIO_ALTURA).fill().restore()
    try {
      doc.image(LOGO_PNG_BUFFER, ESQ + 10, ANUNCIO_Y + 4, { width: 13 })
    } catch {
      /* sem logo, segue */
    }
    doc.fontSize(7.5).fillColor(COR_MARCA).font('Helvetica-Bold')
    doc.text(
      'Em bula.com.br você recebe parte do dinheiro de volta na compra de medicamentos.',
      ESQ + 30,
      ANUNCIO_Y + 7.5,
      { width: LARGURA - 40, lineBreak: false }
    )
    doc.fillColor(PRETO)
  }

  /** "Rua X, 100 - Belo Horizonte/MG - CEP 30000-000", só com o que existir. */
  private buildPatientAddress(patient: Patient): string | null {
    const street = (patient as any).address?.trim() || ''
    const city = (patient as any).city?.trim() || ''
    const state = (patient as any).state?.trim() || ''
    const zip = (patient as any).zipcode?.trim() || ''

    const parts: string[] = []
    if (street) parts.push(street)
    if (city && state) parts.push(`${city}/${state}`)
    else if (city) parts.push(city)
    else if (state) parts.push(state)
    if (zip) parts.push(`CEP ${formatarCep(zip)}`)

    return parts.length > 0 ? paraPdf(parts.join(' - ')) : null
  }

  private streamToBuffer(doc: PDFKit.PDFDocument): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = []
      doc.on('data', (c: Buffer) => chunks.push(c))
      doc.on('end', () => resolve(Buffer.concat(chunks)))
      doc.on('error', reject)
      doc.end()
    })
  }
}

/** "40304361" vira "4.03.04.36-1", como a TUSS aparece nas guias. */
function tussLegivel(c: string): string {
  const d = String(c).replace(/\D/g, '')
  return d.length === 8 ? `${d[0]}.${d.slice(1, 3)}.${d.slice(3, 5)}.${d.slice(5, 7)}-${d[7]}` : paraPdf(c)
}
