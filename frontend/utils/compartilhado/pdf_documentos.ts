// GERADO de backend/app/services/compartilhado/ por scripts/copiar_compartilhado.mjs. Não edite aqui.
/**
 * Desenho dos documentos comuns em PDF: receita simples, pedido de exames e
 * atestado. Receita controlada tem gerador próprio (app/services/sncr).
 *
 * Mora no compartilhado porque o mesmo desenho sai em dois lugares:
 * - no servidor (services/pdf_service.ts), o arquivo que o VIDaaS assina (PAdES);
 * - no navegador, o papel do modo contingência, para assinar à mão
 *   (claude/medbula-contingencia-modelo.md, seção 7).
 *
 * Sem dependência de servidor nem de navegador: quem chama passa o PDFKit
 * (o do Node ou o standalone), a logo e o QR code já desenhado.
 *
 * O texto não pode afirmar que já está assinado: o mesmo arquivo é visto antes
 * da assinatura e também impresso. A faixa de assinatura diz como conferir.
 */
import { formatarCep, formatarCnpj, formatarCpf, formatarTelefone, paraPdf } from './texto_pdf.js'
import { porExtenso } from './extenso.js'

export type TipoDocumentoPdf = 'prescription' | 'exam_request' | 'medical_certificate'

export interface PacientePdf {
  fullName: string
  cpf?: string | null
  birthDate?: unknown
  address?: string | null
  city?: string | null
  state?: string | null
  zipcode?: string | null
}

export interface MedicoPdf {
  fullName: string
  crm?: string | null
  crmUf?: string | null
  specialty?: string | null
  address?: string | null
  phone?: string | null
}

export interface ClinicaPdf {
  name: string
  address?: string | null
  cnpj?: string | null
  phone?: string | null
}

export interface DadosPdf {
  tipo: TipoDocumentoPdf
  payload: any
  /** Hora da emissão (no papel da contingência, a da impressão). */
  emitidoEm: Date
  paciente: PacientePdf
  medico: MedicoPdf
  clinica: ClinicaPdf
  /** QR code do registro de recebimento, já em PNG (só no servidor). */
  qrPng?: unknown
  /** Papel do modo contingência: sem QR, com campo de assinatura e carimbo. */
  papel?: { codigo: string }
}

export interface AmbientePdf {
  /** O construtor do PDFKit (pdfkit no Node, pdfkit.standalone no navegador). */
  PDFDocument: any
  /** PNG da logo: Buffer no Node, ArrayBuffer ou data URL no navegador. */
  logo: unknown
  /** Relógio para a idade do paciente (teste). */
  agora?: Date
}

const COR_MARCA = '#e53935'
const PRETO = '#111827'
const CINZA = '#4b5563'
const COR_LINHA = '#d1d5db'
const FUNDO_FAIXA = '#f3f4f6'
const FUNDO_ANUNCIO = '#fef2f2'
const FUNDO_ASSINATURA = '#ecfdf5'
const VERDE_ESCURO = '#065f46'
const FUNDO_PAPEL = '#fffbeb'
const AMBAR_ESCURO = '#78350f'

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
/** No papel, o campo de assinatura e carimbo fica logo acima do rodapé. */
const CAMPO_ASSINATURA_Y = RODAPE_Y - 30

const UNIDADES: Record<string, [string, string]> = {
  comprimidos: ['comprimido', 'comprimidos'],
  embalagens: ['embalagem', 'embalagens'],
  unidades: ['unidade', 'unidades'],
}

// ---------------------------------------------------------------------------
// Datas no fuso de São Paulo, sem biblioteca (o navegador também desenha)
// ---------------------------------------------------------------------------

function partesSP(d: Date) {
  const f = new Intl.DateTimeFormat('pt-BR', {
    timeZone: FUSO,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
  const p: Record<string, string> = {}
  for (const x of f.formatToParts(d)) p[x.type] = x.value
  return { ano: p.year, mes: p.month, dia: p.day, hora: p.hour === '24' ? '00' : p.hour, minuto: p.minute }
}

export function dataBR(d: Date): string {
  const p = partesSP(d)
  return `${p.dia}/${p.mes}/${p.ano}`
}

export function dataHoraBR(d: Date): string {
  const p = partesSP(d)
  return `${p.dia}/${p.mes}/${p.ano} às ${p.hora}:${p.minuto}`
}

function dataPorExtenso(d: Date): string {
  const p = partesSP(d)
  const mes = new Intl.DateTimeFormat('pt-BR', { timeZone: FUSO, month: 'long' }).format(d)
  return `${Number(p.dia)} de ${mes} de ${p.ano}`
}

const diasNoMes = (ano: number, mes: number) => new Date(Date.UTC(ano, mes, 0)).getUTCDate()
const comparar = (a: [number, number, number], b: [number, number, number]) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]

/** "12/03/1980 (46 anos)" ou "02/05/2026 (7 meses)", contando como o calendário. */
function nascimentoComIdade(bruto: unknown, agora: Date): string | null {
  if (!bruto) return null
  const iso = bruto instanceof Date ? bruto.toISOString().slice(0, 10) : String(bruto).slice(0, 10)
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!m) return null
  const [a, me, di] = [Number(m[1]), Number(m[2]), Number(m[3])]
  if (me < 1 || me > 12 || di < 1 || di > diasNoMes(a, me)) return null
  const h = partesSP(agora)
  const hoje: [number, number, number] = [Number(h.ano), Number(h.mes), Number(h.dia)]
  // Somar anos ou meses ao nascimento prende o dia no fim do mês (29/02 + 1 ano = 28/02).
  const maisMeses = (n: number): [number, number, number] => {
    const total = a * 12 + (me - 1) + n
    const ano = Math.floor(total / 12)
    const mes = (total % 12) + 1
    return [ano, mes, Math.min(di, diasNoMes(ano, mes))]
  }
  let anos = hoje[0] - a
  while (anos > 0 && comparar(maisMeses(anos * 12), hoje) > 0) anos--
  let idade: string
  if (anos >= 1) idade = `${anos} ${anos === 1 ? 'ano' : 'anos'}`
  else {
    let meses = (hoje[0] - a) * 12 + (hoje[1] - me)
    while (meses > 0 && comparar(maisMeses(meses), hoje) > 0) meses--
    idade = `${Math.max(0, meses)} meses`
  }
  return `${m[3]}/${m[2]}/${m[1]} (${idade})`
}

// ---------------------------------------------------------------------------
// Documento
// ---------------------------------------------------------------------------

export async function gerarPdfDocumento(dados: DadosPdf, amb: AmbientePdf): Promise<Uint8Array> {
  const doc = new amb.PDFDocument({
    size: 'A4',
    margins: { top: 40, bottom: 20, left: ESQ, right: 50 },
    info: {
      Title: 'Documento médico · med.bula',
      Author: paraPdf(dados.medico.fullName),
      Creator: 'med.bula',
    },
  })
  const agora = amb.agora ?? new Date()
  cabecalho(doc, dados.clinica, amb.logo)

  if (dados.tipo === 'prescription') {
    const items = (dados.payload?.items ?? []) as any[]
    titulo(doc, tituloDaReceita(items), dados.emitidoEm)
    blocoDoPaciente(doc, dados.paciente, agora)
    if (items.length === 0) {
      doc.fontSize(9).fillColor(PRETO).font('Helvetica-Oblique')
      doc.text('(Nenhum medicamento prescrito)', ESQ, doc.y)
    } else {
      for (let i = 0; i < items.length; i++) itemDaReceita(doc, items[i], i + 1)
    }
  } else if (dados.tipo === 'exam_request') {
    titulo(doc, 'PEDIDO DE EXAMES', dados.emitidoEm)
    blocoDoPaciente(doc, dados.paciente, agora)
    pedidoDeExames(doc, (dados.payload?.items ?? []) as any[])
  } else if (dados.tipo === 'medical_certificate') {
    titulo(doc, 'ATESTADO MÉDICO', dados.emitidoEm)
    blocoDoPaciente(doc, dados.paciente, agora)
    atestado(doc, dados)
  } else {
    throw new Error(`Tipo de documento desconhecido: ${dados.tipo}`)
  }

  rodape(doc, dados, amb.logo)
  return paraBytes(doc)
}

/**
 * Título pelo tipo mais restritivo entre os itens. Os tipos controlados só
 * chegam aqui em documento antigo (payload legado com `controlled: true`).
 */
function tituloDaReceita(items: any[]): string {
  const has = (t: string) => items.some((it) => it.prescriptionType === t)
  if (has('controle_especial') || items.some((it) => it.controlled)) return 'RECEITA DE CONTROLE ESPECIAL'
  if (has('controle_antimicrobiano')) return 'RECEITA DE CONTROLE ANTIMICROBIANO'
  if (has('duas_vias')) return 'RECEITUÁRIO MÉDICO (2 VIAS)'
  return 'RECEITUÁRIO MÉDICO'
}

function pedidoDeExames(doc: any, items: any[]) {
  doc.fontSize(10).fillColor(PRETO).font('Helvetica-Bold')
  doc.text('Solicito:', ESQ, doc.y)
  doc.moveDown(0.4)

  if (items.length === 0) {
    doc.font('Helvetica-Oblique').fontSize(9).text('(Nenhum exame solicitado)')
    return
  }
  items.forEach((item, idx) => {
    if (doc.y + 30 > LIMITE_CONTEUDO) novaPagina(doc)
    const y = doc.y
    doc.font('Helvetica-Bold').fontSize(10).fillColor(PRETO)
    doc.text(`${idx + 1}.`, ESQ, y, { width: 18, lineBreak: false })
    doc.font('Helvetica').text(paraPdf(item.name), ESQ + 18, y, { width: LARGURA - 18 })
    const detalhes = [item.tuss ? `TUSS ${tussLegivel(item.tuss)}` : '', paraPdf(item.notes)].filter(Boolean).join(' · ')
    if (detalhes) {
      doc.fontSize(8.5).fillColor(CINZA)
      doc.text(detalhes, ESQ + 18, doc.y + 1, { width: LARGURA - 18 })
    }
    doc.fillColor(PRETO)
    doc.y += 5
  })
}

function atestado(doc: any, dados: DadosPdf) {
  const payload = dados.payload ?? {}
  const days = Math.trunc(Number(payload.daysOff ?? 0))
  const reason = paraPdf(payload.reason).replace(/\.+$/, '')
  const emitido = dados.emitidoEm

  let text =
    `Atesto, para os devidos fins, que ${paraPdf(dados.paciente.fullName).toUpperCase()}` +
    (dados.paciente.cpf ? `, CPF ${formatarCpf(dados.paciente.cpf)}` : '') +
    `, esteve sob meus cuidados médicos no dia ${dataBR(emitido)}`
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
  const cidade = cidadeDe(dados.medico.address) ?? cidadeDe(dados.clinica.address)
  doc
    .fontSize(11)
    .font('Helvetica')
    .text(`${cidade ? cidade + ', ' : ''}${dataPorExtenso(emitido)}.`, ESQ, doc.y, { width: LARGURA, align: 'right' })
}

// ---------------------------------------------------------------------------
// Partes
// ---------------------------------------------------------------------------

function novaPagina(doc: any) {
  doc.addPage()
  doc.x = ESQ
  doc.y = 50
}

/**
 * "Conselheiro Lafaiete" a partir de "Rua X, 10 - Conselheiro Lafaiete/MG".
 * Só devolve quando o endereço termina em Cidade/UF: melhor a data sem
 * cidade do que o endereço inteiro na linha da data.
 */
function cidadeDe(endereco: string | null | undefined): string | null {
  const m = (endereco ?? '').trim().match(/([A-Za-zÀ-ÿ'. ]{2,60}?)\s*[/-]\s*[A-Za-z]{2}\s*(?:[,-]?\s*(?:CEP\s*)?\d{5}-?\d{3})?\s*$/)
  if (!m) return null
  const cidade = m[1].trim().replace(/^[-,.\s]+/, '')
  return cidade.length >= 2 ? paraPdf(cidade) : null
}

/** Logo, nome da clínica e uma linha com endereço, CNPJ e telefone. */
function cabecalho(doc: any, clinica: ClinicaPdf, logo: unknown) {
  try {
    doc.image(logo, ESQ, 38, { width: 26 })
  } catch {
    /* sem logo, segue */
  }

  doc.fontSize(12).fillColor(PRETO).font('Helvetica-Bold')
  doc.text(paraPdf(clinica.name), ESQ + 36, 40, { width: LARGURA - 36, lineBreak: false, ellipsis: true })

  const sub: string[] = []
  if (clinica.address) sub.push(paraPdf(clinica.address))
  if (clinica.cnpj) sub.push(`CNPJ ${formatarCnpj(clinica.cnpj)}`)
  if (clinica.phone) sub.push(formatarTelefone(clinica.phone))
  if (sub.length) {
    doc.fontSize(8).font('Helvetica').fillColor(CINZA)
    doc.text(sub.join(' · '), ESQ + 36, 56, { width: LARGURA - 36, lineBreak: false, ellipsis: true })
  }

  doc.strokeColor(COR_MARCA).lineWidth(1.2).moveTo(ESQ, 78).lineTo(DIR, 78).stroke()
  doc.fillColor(PRETO)
  doc.x = ESQ
  doc.y = 88
}

/** Título à esquerda e data de emissão à direita, na mesma linha. */
function titulo(doc: any, texto: string, emitidoEm: Date) {
  doc.fontSize(13).fillColor(PRETO).font('Helvetica-Bold')
  doc.text(texto, ESQ, 93, { width: LARGURA - 150, characterSpacing: 0.8 })
  doc.fontSize(9).font('Helvetica').fillColor(CINZA)
  doc.text(`Emissão: ${dataHoraBR(emitidoEm)}`, DIR - 150, 96, { width: 150, align: 'right' })
  doc.fillColor(PRETO)
  doc.x = ESQ
  doc.y = 118
}

function blocoDoPaciente(doc: any, paciente: PacientePdf, agora: Date) {
  const topo = 120
  const colunaDireita = 170

  const campo = (rotulo: string, valor: string, y: number, largura: number) => {
    doc.fontSize(9.5).fillColor(PRETO).font('Helvetica-Bold')
    doc.text(`${rotulo}: `, ESQ, y, { continued: true, width: largura })
    doc.font('Helvetica').text(valor, { width: largura })
    return doc.y
  }

  // Esquerda: nome e CPF. Direita: nascimento com idade.
  let y = campo('Paciente', paraPdf(paciente.fullName), topo, LARGURA - colunaDireita - 10)
  if (paciente.cpf) y = campo('CPF', formatarCpf(paciente.cpf), y + 1, LARGURA - colunaDireita - 10)

  const nascimento = nascimentoComIdade(paciente.birthDate, agora)
  if (nascimento) {
    doc.fontSize(9.5).font('Helvetica').fillColor(PRETO)
    doc.text(`Nascimento: ${nascimento}`, DIR - colunaDireita, topo, { width: colunaDireita, align: 'right' })
  }

  const endereco = enderecoDoPaciente(paciente)
  if (endereco) y = campo('Endereço', endereco, y + 1, LARGURA)

  const sepY = y + 7
  doc.strokeColor(COR_LINHA).lineWidth(0.5).moveTo(ESQ, sepY).lineTo(DIR, sepY).stroke()
  doc.x = ESQ
  doc.y = sepY + 12
}

/** "20 comprimidos", "1 embalagem", "Uso contínuo" ou vazio. */
function quantidadeDoItem(item: any): string {
  const tipo = item.usageType ?? ''
  if (tipo === 'uso_continuo') return 'Uso contínuo'
  const q = Number(item.usageQuantity)
  const unidade = UNIDADES[tipo]
  if (unidade && Number.isFinite(q) && q > 0) return `${q.toLocaleString('pt-BR')} ${q === 1 ? unidade[0] : unidade[1]}`
  return ''
}

function itemDaReceita(doc: any, item: any, idx: number) {
  const recuo = 18
  const nome = paraPdf(item.medicationTitle ?? (item.freeText ? item.freeText.split('\n')[0] : null) ?? item.name ?? '').toUpperCase()
  const quantidade = quantidadeDoItem(item)

  const subtitulo = [
    item.activeIngredient && item.activeIngredient.toLowerCase() !== nome.toLowerCase() ? paraPdf(item.activeIngredient) : '',
    paraPdf(item.laboratoryName),
    paraPdf(item.category),
  ]
    .filter(Boolean)
    .join(' · ')
  const restoTextoLivre = !item.medicationTitle && item.freeText ? paraPdf(item.freeText.split('\n').slice(1).join('\n')) : ''
  const posologia = paraPdf(item.posology || [item.dose, item.frequency, item.duration].filter(Boolean).join(', '))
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
  if (doc.y + altura > LIMITE_CONTEUDO) novaPagina(doc)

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

const crmDe = (m: MedicoPdf) => (m.crm ? `CRM ${m.crm}${m.crmUf ? '/' + m.crmUf.toUpperCase() : ''}` : '')

/**
 * Rodapé fixo na última página: faixa do médico com o QR code, faixa da
 * assinatura (digital, ou à mão no papel da contingência) e faixa do bula.com.br.
 */
function rodape(doc: any, dados: DadosPdf, logo: unknown) {
  const { medico, clinica } = dados
  const papel = dados.papel
  // No papel, o campo de assinatura e carimbo precisa de espaço acima do rodapé.
  if (papel ? doc.y > CAMPO_ASSINATURA_Y - 34 : doc.y > LIMITE_CONTEUDO + 12) novaPagina(doc)

  if (papel) {
    const meio = ESQ + LARGURA / 2
    doc.strokeColor(PRETO).lineWidth(0.7).moveTo(meio - 120, CAMPO_ASSINATURA_Y).lineTo(meio + 120, CAMPO_ASSINATURA_Y).stroke()
    doc.fontSize(8).font('Helvetica').fillColor(CINZA)
    doc.text('Assinatura e carimbo do médico', meio - 120, CAMPO_ASSINATURA_Y + 4, { width: 240, align: 'center', lineBreak: false })
  }

  doc.save().fillColor(FUNDO_FAIXA).rect(ESQ, RODAPE_Y, LARGURA, RODAPE_ALTURA).fill().restore()

  const temQr = !papel && !!dados.qrPng
  const tamanhoQr = 46
  const larguraInfo = LARGURA - 24 - (temQr ? tamanhoQr + 130 : 0)
  const x = ESQ + 12

  const registro = [crmDe(medico), paraPdf(medico.specialty)].filter(Boolean).join(' · ')
  const endereco = paraPdf(medico.address || clinica.address)
  const telefone = formatarTelefone(medico.phone || clinica.phone)

  doc.fontSize(10.5).fillColor(PRETO).font('Helvetica-Bold')
  doc.text(paraPdf(medico.fullName), x, RODAPE_Y + 9, { width: larguraInfo, lineBreak: false, ellipsis: true })
  doc.fontSize(8.5).font('Helvetica')
  if (registro) doc.text(registro, x, RODAPE_Y + 24, { width: larguraInfo, lineBreak: false, ellipsis: true })
  doc.fontSize(8).fillColor(CINZA)
  if (endereco) doc.text(endereco, x, RODAPE_Y + 37, { width: larguraInfo, lineBreak: false, ellipsis: true })
  if (telefone) doc.text(telefone, x, RODAPE_Y + 48, { width: larguraInfo, lineBreak: false })

  if (temQr) {
    const qrX = DIR - tamanhoQr - 10
    const qrY = RODAPE_Y + (RODAPE_ALTURA - tamanhoQr) / 2
    try {
      doc.save().fillColor('#ffffff').rect(qrX - 3, qrY - 3, tamanhoQr + 6, tamanhoQr + 6).fill().restore()
      doc.image(dados.qrPng, qrX, qrY, { width: tamanhoQr, height: tamanhoQr })
      doc.fontSize(7).fillColor(CINZA).font('Helvetica')
      doc.text('Farmácia, laboratório ou empresa: leia o QR code para registrar o recebimento deste documento.', qrX - 8 - 116, RODAPE_Y + 16, {
        width: 116,
        align: 'right',
        lineGap: 1,
      })
    } catch {
      /* sem QR, segue */
    }
  }

  const crm = medico.crm ? ` · ${crmDe(medico)}` : ''
  if (papel) {
    // Papel da contingência: diz quando saiu e que só vale assinado à mão.
    doc.save().fillColor(FUNDO_PAPEL).rect(ESQ, ASSINATURA_Y, LARGURA, ASSINATURA_ALTURA).fill().restore()
    doc.fontSize(7.5).fillColor(AMBAR_ESCURO).font('Helvetica-Bold')
    doc.text(`EMITIDO SEM CONEXÃO EM ${dataHoraBR(dados.emitidoEm).toUpperCase()} · CÓDIGO ${paraPdf(papel.codigo).toUpperCase()}`, x, ASSINATURA_Y + 6, {
      width: LARGURA - 24,
      lineBreak: false,
      ellipsis: true,
    })
    doc.fontSize(7).font('Helvetica')
    doc.text(
      `Emitido sem conexão em ${dataHoraBR(dados.emitidoEm)}. Assinatura manual: vale somente com a assinatura e o carimbo de ${paraPdf(medico.fullName)}${crm}.`,
      x,
      ASSINATURA_Y + 16.5,
      { width: LARGURA - 24, lineBreak: false, ellipsis: true }
    )
  } else {
    // Faixa da assinatura: diz como conferir, sem afirmar que já foi assinado.
    doc.save().fillColor(FUNDO_ASSINATURA).rect(ESQ, ASSINATURA_Y, LARGURA, ASSINATURA_ALTURA).fill().restore()
    doc.fontSize(7.5).fillColor(VERDE_ESCURO).font('Helvetica-Bold')
    doc.text(`ASSINATURA DIGITAL ICP-BRASIL · ${paraPdf(medico.fullName).toUpperCase()}${crm}`, x, ASSINATURA_Y + 6, {
      width: LARGURA - 24,
      lineBreak: false,
      ellipsis: true,
    })
    doc.fontSize(7).font('Helvetica')
    doc.text('Confira este arquivo em validar.iti.gov.br. A via impressa vale somente com a assinatura do médico.', x, ASSINATURA_Y + 16.5, {
      width: LARGURA - 24,
      lineBreak: false,
    })
  }

  // Faixa do bula.com.br
  doc.save().fillColor(FUNDO_ANUNCIO).rect(ESQ, ANUNCIO_Y, LARGURA, ANUNCIO_ALTURA).fill().restore()
  try {
    doc.image(logo, ESQ + 10, ANUNCIO_Y + 4, { width: 13 })
  } catch {
    /* sem logo, segue */
  }
  doc.fontSize(7.5).fillColor(COR_MARCA).font('Helvetica-Bold')
  doc.text('Em bula.com.br você recebe parte do dinheiro de volta na compra de medicamentos.', ESQ + 30, ANUNCIO_Y + 7.5, {
    width: LARGURA - 40,
    lineBreak: false,
  })
  doc.fillColor(PRETO)
}

/** "Rua X, 100 - Belo Horizonte/MG - CEP 30000-000", só com o que existir. */
function enderecoDoPaciente(p: PacientePdf): string | null {
  const street = p.address?.trim() || ''
  const city = p.city?.trim() || ''
  const state = p.state?.trim() || ''
  const zip = p.zipcode?.trim() || ''

  const parts: string[] = []
  if (street) parts.push(street)
  if (city && state) parts.push(`${city}/${state}`)
  else if (city) parts.push(city)
  else if (state) parts.push(state)
  if (zip) parts.push(`CEP ${formatarCep(zip)}`)
  return parts.length > 0 ? paraPdf(parts.join(' - ')) : null
}

/** "40304361" vira "4.03.04.36-1", como a TUSS aparece nas guias. */
function tussLegivel(c: string): string {
  const d = String(c).replace(/\D/g, '')
  return d.length === 8 ? `${d[0]}.${d.slice(1, 3)}.${d.slice(3, 5)}.${d.slice(5, 7)}-${d[7]}` : paraPdf(c)
}

function paraBytes(doc: any): Promise<Uint8Array> {
  return new Promise((ok, falha) => {
    const pedacos: Uint8Array[] = []
    doc.on('data', (c: Uint8Array) => pedacos.push(c))
    doc.on('end', () => {
      const total = pedacos.reduce((n, p) => n + p.length, 0)
      const out = new Uint8Array(total)
      let i = 0
      for (const p of pedacos) {
        out.set(p, i)
        i += p.length
      }
      ok(out)
    })
    doc.on('error', falha)
    doc.end()
  })
}
