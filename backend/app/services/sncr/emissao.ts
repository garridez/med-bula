import { DateTime } from 'luxon'
import { randomBytes, randomUUID } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import env from '#start/env'
import Document from '#models/document'
import type Patient from '#models/patient'
import type User from '#models/user'
import type Clinic from '#models/clinic'
import type { PrescriptionItem } from '#models/document'
import PdfService from '#services/pdf_service'
import { sha256Base64 } from '#utils/hash'
import { itensControlados, type ItemControlado } from '#services/sncr/classificacao'
import { ambienteSncr, origemFrontend } from '#services/sncr/sncr_client'
import { cnpjPlataforma, prescritorDe, SncrErro } from '#services/sncr/lotes_service'
import { ROTULO_TIPO, type AmbienteSncr, type TipoSncr } from '#services/sncr/tipos'
import {
  camposEmitente,
  camposPaciente,
  concentracaoDe,
  ehAnabolizante,
  enderecoPaciente,
  formaDe,
  formatarCpf,
  nomeDoManual,
  normalizarCid,
  quantidadeTexto,
  type MedicamentoCatalogo,
} from '#services/sncr/campos_receita'
import { manualCompleto, palavraPrincipal } from '#services/compartilhado/classificacao_sncr'
import { gerarModeloOficial } from '#services/sncr/modelo_oficial_pdf'
import { gerarReceitaControlada } from '#services/sncr/receita_controlada_pdf'

/**
 * Emissão de receita com item controlado (RDC 1.000/2025).
 *
 * Uma receita da tela vira vários documentos:
 *  - os itens comuns juntos, na receita de sempre;
 *  - cada item controlado no seu documento, com o seu número do SNCR.
 *
 * Quem decide o que pode sair:
 *  - SNCR_EMISSAO=desligada (padrão): Notificação de Receita não sai; RCE e
 *    RET saem SEM número até 03/03/2027 (art. 18, redação da RDC 1.046/2026).
 *  - SNCR_EMISSAO=treinamento (só com SNCR_AMBIENTE=hmg): tudo sai com número
 *    do ambiente de treinamento e marca d'água "sem validade". Só para teste.
 *  - SNCR_EMISSAO=ativa (só com SNCR_AMBIENTE=prd): NR A, B e B2, RCE e RET
 *    saem com número real. RCE/RET sem número no estoque caem na transição
 *    enquanto ela durar.
 * Retinoides e talidomida ficam de fora (exigem termo de consentimento).
 */

export type ModoEmissao = 'desligada' | 'treinamento' | 'ativa'
export type ModoDocumento = 'numerado' | 'transicao'

/** Último dia em que RCE e RET eletrônicas podem sair sem número do SNCR. */
export const FIM_TRANSICAO = '2027-03-03'
const FUSO = 'America/Sao_Paulo'

export function modoEmissao(): ModoEmissao {
  const m = env.get('SNCR_EMISSAO', 'desligada')
  const amb = ambienteSncr()
  if (m === 'ativa' && amb === 'prd') return 'ativa'
  if (m === 'treinamento' && amb === 'hmg') return 'treinamento'
  return 'desligada'
}

export function dentroDaTransicao(agora: DateTime = DateTime.now()): boolean {
  return agora.setZone(FUSO).toISODate()! <= FIM_TRANSICAO
}

const SEM_EMISSAO: Partial<Record<TipoSncr, string>> = {
  NRR: 'exige o termo de consentimento, que o med.bula ainda não gera',
  NRT: 'exige o termo de responsabilidade, que o med.bula ainda não gera',
}

/** Tipos de receita da tela que abrem os campos do medicamento fora do catálogo. */
const TIPOS_DE_CONTROLADO = new Set(['controle_especial', 'controle_antimicrobiano', 'duas_vias'])
const USOS_COM_QUANTIDADE = new Set(['comprimidos', 'embalagens', 'unidades'])

export interface ItemControladoPlanejado {
  indice: number
  item: PrescriptionItem
  tipo: TipoSncr
  modo: ModoDocumento
  med: MedicamentoCatalogo
}

export interface PlanoReceita {
  comuns: PrescriptionItem[]
  controlados: ItemControladoPlanejado[]
  problemas: string[]
  /** O que falta na ficha do paciente (a tela abre o cadastro dele para completar). */
  pendenciasPaciente: Array<'cpf' | 'endereco' | 'nascimento' | 'sexo'>
  /** Itens controlados e o receituário de cada um (vai na resposta 422) */
  classificados: ItemControlado[]
  modoEmissao: ModoEmissao
  ambiente: AmbienteSncr
}

/** Números disponíveis por tipo, só os pedidos com o CRM e a UF atuais. */
async function estoque(user: User, ambiente: AmbienteSncr): Promise<Map<string, number>> {
  const prescritor = prescritorDe(user)
  if (!prescritor) return new Map()
  const linhas: Array<{ tipo: string; total: string }> = await db
    .from('sncr_numeros as n')
    .join('sncr_lotes as l', 'l.id', 'n.lote_id')
    .where({ 'n.doctor_id': user.id, 'n.ambiente': ambiente, 'n.status': 'disponivel' })
    .where({ 'l.documento': prescritor.documento, 'l.uf': prescritor.uf })
    .select('n.tipo')
    .count('* as total')
    .groupBy('n.tipo')
  return new Map(linhas.map((l) => [l.tipo, Number(l.total)]))
}

/**
 * Decide o que sai e como, e junta TODOS os problemas de uma vez (o médico
 * corrige tudo numa ida só). Não grava nada.
 */
export async function planejarReceita(
  itens: PrescriptionItem[],
  ctx: { user: User; patient: Patient; clinic: Clinic }
): Promise<PlanoReceita> {
  const modo = modoEmissao()
  const ambiente = ambienteSncr()
  const transicao = dentroDaTransicao()
  const classificados = await itensControlados(itens)
  const porIndice = new Map(classificados.map((c) => [c.indice, c]))
  const problemas: string[] = []
  const pendenciasPaciente: PlanoReceita['pendenciasPaciente'] = []

  const comuns = itens.filter((_, i) => !porIndice.has(i))
  if (!classificados.length) {
    return { comuns, controlados: [], problemas, pendenciasPaciente, classificados, modoEmissao: modo, ambiente }
  }

  if (ctx.user.role !== 'doctor') {
    problemas.push('Receita controlada só pode ser emitida pelo próprio médico (RDC 1.000/2025, art. 6º).')
  }

  const ids = classificados.map((c) => itens[c.indice].medicationId).filter((id): id is string => !!id)
  const meds = new Map<string, MedicamentoCatalogo>()
  if (ids.length) {
    const rows: MedicamentoCatalogo[] = await db
      .from('medications')
      .select('id', 'title', 'subtitle', 'description', 'unit_singular', 'unit_plural', 'list_type')
      .whereIn('id', ids)
    for (const r of rows) meds.set(r.id, r)
  }

  const disponivel = modo === 'desligada' ? new Map<string, number>() : await estoque(ctx.user, ambiente)
  const pedidosPorTipo = new Map<string, number>()
  const controlados: ItemControladoPlanejado[] = []
  let precisaEmitente = false
  let precisaCpfEndereco = false
  let precisaIdadeSexo = false
  let precisaCpfPrescritor = false

  for (const c of classificados) {
    const item = itens[c.indice]
    const nome = c.nome
    const motivo = SEM_EMISSAO[c.tipo]
    if (motivo) {
      problemas.push(`${nome}: ${c.rotulo} ${motivo}. Use o receituário físico.`)
      continue
    }

    let modoDoc: ModoDocumento | null = null
    const ehBranca = c.tipo === 'RCE' || c.tipo === 'RET'
    if (modo === 'desligada') {
      if (ehBranca && transicao) modoDoc = 'transicao'
      else if (ehBranca) {
        problemas.push(`${nome}: desde 04/03/2027 a ${c.rotulo} eletrônica exige número do SNCR, e a emissão numerada não está ligada no med.bula. Use o receituário físico.`)
      } else {
        problemas.push(`${nome}: a ${c.rotulo} eletrônica ainda não está ligada no med.bula. Use o receituário físico.`)
      }
    } else {
      const usados = (pedidosPorTipo.get(c.tipo) ?? 0) + 1
      if ((disponivel.get(c.tipo) ?? 0) >= usados) {
        modoDoc = 'numerado'
        pedidosPorTipo.set(c.tipo, usados)
      } else if (ehBranca && transicao && modo === 'ativa') {
        modoDoc = 'transicao'
      } else {
        problemas.push(`${nome}: você não tem números de ${c.rotulo} no med.bula. Peça na tela Controlados e emita de novo.`)
      }
    }
    if (!modoDoc) continue

    // Do catálogo; ou fora dele, com o que o médico informou (nome, princípio
    // ativo, concentração e forma: o que o modelo da Anvisa pede).
    const med = item.medicationId
      ? meds.get(item.medicationId)
      : manualCompleto(item.manual)
        ? await medicamentoDoManual(item.manual)
        : undefined
    if (!med) {
      // Texto livre que o servidor reconheceu como controlado, com o tipo de
      // receita ainda em "simples": a tela só abre os campos do fora do
      // catálogo quando o tipo é o de controlado, então dizemos qual escolher.
      const tipoNaTela = TIPOS_DE_CONTROLADO.has(item.prescriptionType ?? '')
        ? ''
        : ` É ${c.rotulo}: em "Tipo de receita", escolha ${c.tipo === 'RET' ? '"Receita em duas vias" ou "Controle antimicrobiano"' : '"Controle especial"'}.`
      problemas.push(
        `${nome}: escolha o medicamento no catálogo ou, em "Texto livre", preencha o medicamento fora do catálogo (nome, princípio ativo, concentração e forma farmacêutica).${tipoNaTela}`
      )
      continue
    }
    if (!concentracaoDe(med) || !formaDe(med)) {
      problemas.push(
        `${nome}: o catálogo não traz a concentração ou a forma farmacêutica deste item. Escreva em "Texto livre" e preencha o medicamento fora do catálogo.`
      )
    }
    const qtd = Number(item.usageQuantity)
    if (!USOS_COM_QUANTIDADE.has(item.usageType ?? '') || !Number.isInteger(qtd) || qtd <= 0) {
      problemas.push(`${nome}: informe a quantidade (número inteiro) e o tipo de uso em comprimidos, embalagens ou unidades.`)
    }
    if (!item.posology?.trim()) problemas.push(`${nome}: informe a posologia.`)
    if (ehAnabolizante(med)) {
      precisaCpfPrescritor = true
      if (!normalizarCid(item.cid)) {
        problemas.push(`${nome}: informe o CID-10. Anabolizante só sai com o CID e o CPF do prescritor na receita (Lei 9.965/2000).`)
      } else {
        item.cid = normalizarCid(item.cid)
      }
    }

    precisaEmitente = true
    if (c.tipo === 'RET') precisaIdadeSexo = true
    else precisaCpfEndereco = true
    controlados.push({ indice: c.indice, item, tipo: c.tipo, modo: modoDoc, med })
  }

  if (precisaEmitente) {
    const faltam: string[] = []
    if (!ctx.user.crm) faltam.push('número do CRM')
    if (!ctx.user.crmUf) faltam.push('UF do CRM')
    if (!(ctx.user.address || ctx.clinic.address)) faltam.push('endereço do consultório')
    if (!(ctx.user.phone || ctx.clinic.phone)) faltam.push('telefone')
    if (precisaCpfPrescritor && (ctx.user.cpf ?? '').replace(/\D+/g, '').length !== 11) faltam.push('seu CPF (vai na receita de anabolizante)')
    if (faltam.length) problemas.push(`Complete seu cadastro em Configurações: ${faltam.join(', ')} (vão impressos na receita controlada).`)
    if (ctx.user.crm && ctx.user.crmUf && !ctx.user.crmVerificadoEm) {
      problemas.push('Seu CRM ainda não foi verificado pelo med.bula: receita controlada só sai com CRM verificado. Fale com o suporte.')
    }
  }
  if (precisaCpfEndereco) {
    const faltam: string[] = []
    if ((ctx.patient.cpf ?? '').replace(/\D+/g, '').length !== 11) {
      faltam.push('CPF')
      pendenciasPaciente.push('cpf')
    }
    if (!enderecoPaciente(ctx.patient)) {
      faltam.push('endereço completo (rua, cidade e UF)')
      pendenciasPaciente.push('endereco')
    }
    if (faltam.length) problemas.push(`Complete o cadastro do paciente: ${faltam.join(' e ')} (obrigatórios na Notificação de Receita e na Receita de Controle Especial).`)
  }
  if (precisaIdadeSexo) {
    const faltam: string[] = []
    if (!ctx.patient.birthDate) {
      faltam.push('data de nascimento')
      pendenciasPaciente.push('nascimento')
    }
    if (!ctx.patient.gender) {
      faltam.push('sexo')
      pendenciasPaciente.push('sexo')
    }
    if (faltam.length) problemas.push(`Complete o cadastro do paciente: ${faltam.join(' e ')} (vão na receita de antimicrobiano).`)
  }

  return { comuns, controlados, problemas: [...new Set(problemas)], pendenciasPaciente, classificados, modoEmissao: modo, ambiente }
}

/** Mesmo formato do documents_controller (link /r/:token). */
function tokenEntrega(): string {
  return randomBytes(16).toString('hex')
}

function formatarCnpj(c: string): string {
  return `${c.slice(0, 2)}.${c.slice(2, 5)}.${c.slice(5, 8)}/${c.slice(8, 12)}-${c.slice(12)}`
}

export function textoPlataforma(): string {
  let host = 'med.bula.com.br'
  try {
    host = new URL(origemFrontend()).host
  } catch {}
  const cnpj = cnpjPlataforma()
  return ['med.bula', host, cnpj ? `CNPJ ${formatarCnpj(cnpj)}` : null].filter(Boolean).join(' · ')
}

function textoAssinatura(doctor: User, quando: DateTime): string {
  const data = quando.setZone(FUSO).toFormat("dd/LL/yyyy 'às' HH:mm")
  return `ICP-Brasil · ${doctor.fullName} · gerada em ${data} · vale a data da assinatura digital`
}

export interface ContextoEmissao {
  user: User
  patient: Patient
  clinic: Clinic
  appointmentId: number | null
  medicalRecordId: number | null
  titulo: string | null
}

/**
 * Cria os documentos numa transação só: se qualquer um falhar, nenhum número
 * é gasto e nenhum documento fica pela metade.
 */
export async function emitirReceita(plano: PlanoReceita, ctx: ContextoEmissao): Promise<Document[]> {
  const frontend = origemFrontend()
  const pdf = new PdfService()
  const agora = DateTime.now()

  return db.transaction(async (trx) => {
    const docs: Document[] = []
    const base = {
      clinicId: ctx.user.clinicId!,
      patientId: ctx.patient.id,
      doctorId: ctx.user.id,
      appointmentId: ctx.appointmentId,
      medicalRecordId: ctx.medicalRecordId,
      type: 'prescription' as const,
      status: 'awaiting_signature' as const,
      signatureProvider: null,
      viewCount: 0,
    }

    if (plano.comuns.length) {
      const doc = await Document.create(
        {
          ...base,
          id: randomUUID(),
          title: ctx.titulo ?? 'Receita',
          payload: { items: plano.comuns },
          deliveryToken: tokenEntrega(),
        } as any,
        { client: trx }
      )
      const buf = await pdf.generate({
        document: doc,
        patient: ctx.patient,
        doctor: ctx.user,
        clinic: ctx.clinic,
        publicUrl: `${frontend}/r/${doc.deliveryToken}?baixa=1`,
      })
      doc.merge({ pdfUnsignedBase64: buf.toString('base64'), pdfUnsignedSha256: sha256Base64(buf) } as any)
      await doc.save()
      docs.push(doc)
    }

    const emitente = camposEmitente(ctx.user, ctx.clinic)!
    const paciente = camposPaciente(ctx.patient)
    const prescritor = prescritorDe(ctx.user)

    for (const c of plano.controlados) {
      let numero: { id: number; numero: string } | null = null
      if (c.modo === 'numerado') {
        // Só número pedido com o CRM e a UF que vão impressos na receita.
        const r = await trx.rawQuery(
          `SELECT n.id, n.numero FROM sncr_numeros n
             JOIN sncr_lotes l ON l.id = n.lote_id
            WHERE n.doctor_id = ? AND n.ambiente = ? AND n.tipo = ? AND n.status = 'disponivel'
              AND l.documento = ? AND l.uf = ?
            ORDER BY n.id LIMIT 1 FOR UPDATE OF n SKIP LOCKED`,
          [ctx.user.id, plano.ambiente, c.tipo, prescritor?.documento ?? '', prescritor?.uf ?? '']
        )
        numero = r.rows?.[0] ?? null
        if (!numero) {
          throw new SncrErro(409, `Os números de ${ROTULO_TIPO[c.tipo]} acabaram durante a emissão. Peça mais na tela Controlados.`)
        }
      }

      const id = randomUUID()
      // O nome impresso é o do catálogo, não o que a tela mandou.
      const medicamento = (c.med.title || c.item.medicationTitle || '').trim()
      const doc = await Document.create(
        {
          ...base,
          id,
          title: `${ROTULO_TIPO[c.tipo]} · ${medicamento}`.slice(0, 200),
          payload: { items: [c.item] },
          deliveryToken: tokenEntrega(),
          sncrTipo: c.tipo,
          sncrModo: c.modo,
          sncrNumero: numero?.numero ?? null,
          sncrAmbiente: numero ? plano.ambiente : null,
        } as any,
        { client: trx }
      )
      if (numero) {
        await trx
          .from('sncr_numeros')
          .where('id', numero.id)
          .where('status', 'disponivel')
          .update({ status: 'usado', document_id: id, usado_em: agora.toSQL(), updated_at: agora.toSQL() })
      }

      const prescricao = {
        medicamento,
        concentracao: concentracaoDe(c.med) ?? '',
        forma: formaDe(c.med) ?? '',
        quantidade: quantidadeTexto(Number(c.item.usageQuantity), c.item.usageType, c.med) ?? '',
        posologia: ehAnabolizante(c.med)
          ? `${(c.item.posology ?? '').trim().replace(/\.?$/, '.')} CID-10: ${normalizarCid(c.item.cid)}. CPF do prescritor: ${formatarCpf(ctx.user.cpf)}.`
          : (c.item.posology ?? '').trim(),
      }
      const comum = {
        emitente,
        paciente,
        prescricao,
        plataforma: textoPlataforma(),
        assinatura: textoAssinatura(ctx.user, agora),
        urlVerificacao: `${frontend}/r/${doc.deliveryToken}`,
        treinamento: plano.modoEmissao === 'treinamento' && !!numero,
      }
      const buf =
        numero && c.tipo !== 'RET'
          ? await gerarModeloOficial({ ...comum, tipo: c.tipo as 'NRA' | 'NRB' | 'NRB2' | 'RCE', numero: numero.numero })
          : await gerarReceitaControlada({ ...comum, tipo: c.tipo as 'RET' | 'RCE', numero: numero?.numero ?? null })

      doc.merge({ pdfUnsignedBase64: buf.toString('base64'), pdfUnsignedSha256: sha256Base64(buf) } as any)
      await doc.save()
      docs.push(doc)
    }
    return docs
  })
}

/** Cancelamento antes da assinatura: o número do SNCR vira inutilizado. */
export async function inutilizarNumeroDoDocumento(documentId: string, trx: any) {
  await trx
    .from('sncr_numeros')
    .where('document_id', documentId)
    .where('status', 'usado')
    .update({
      status: 'inutilizado',
      inutilizado_em: DateTime.now().toSQL(),
      motivo: 'Documento cancelado antes da assinatura',
      updated_at: DateTime.now().toSQL(),
    })
}


/**
 * O item fora do catálogo como se fosse do catálogo, para o PDF e as travas.
 * A lista da Portaria 344 vem da substância no catálogo: só importa para o
 * anabolizante (C5), que exige CID e CPF do prescritor.
 */
async function medicamentoDoManual(m: { nome: string; principio: string; concentracao: string; forma: string }): Promise<MedicamentoCatalogo> {
  const manual = { nome: m.nome.trim(), principio: m.principio.trim(), concentracao: m.concentracao.trim(), forma: m.forma.trim() }
  const chave = palavraPrincipal(manual.principio)
  let lista: string | null = null
  if (chave) {
    const r = await db.rawQuery(
      `SELECT list_type FROM medications
        WHERE immutable_unaccent(lower(coalesce(description, ''))) ~ ?
          AND list_type IS NOT NULL
        GROUP BY list_type`,
      [`(^|[^a-z])${chave}([^a-z]|$)`]
    )
    const listas = r.rows.map((x: { list_type: string }) => (x.list_type ?? '').trim().toUpperCase())
    lista = listas.includes('C5') ? 'C5' : (listas.find((l: string) => l && l !== 'N/A') ?? null)
  }
  return {
    id: 'manual',
    title: nomeDoManual(manual),
    subtitle: manual.forma,
    description: `${manual.principio} ${manual.concentracao}`,
    unit_singular: null,
    unit_plural: null,
    list_type: lista,
    manual,
  }
}
