import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import env from '#start/env'
import Document from '#models/document'
import DocumentEnvio from '#models/document_envio'
import type { StatusEnvio } from '#models/document_envio'
import {
  enviarTemplate,
  limparParametro,
  metaConfigurada,
  motivoLegivel,
} from '#services/whatsapp/cloud_api'

/**
 * Envio do documento assinado ao paciente pelo WhatsApp (template
 * `medbula_documento_paciente`, categoria utilidade, aprovado em 18/12/2026).
 *
 *   Olá, {{1}}. {{2}} emitiu {{3}} em {{4}}. O documento está disponível no
 *   botão abaixo.  [Abrir documento → https://med.bula.com.br/r/{{1}}]
 *
 * A mensagem não leva nada clínico: o link pede os 4 últimos dígitos do
 * telefone (com bloqueio depois de 5 erros) e o PDF nunca passa pela Meta.
 *
 * Ordem: trava o documento e a clínica, confere os limites, GRAVA o envio
 * ('criado') e só então chama a Meta. Assim um envio nunca some: ou fica
 * 'aceito' (com wamid), 'erro_envio' (a Meta recusou na hora) ou 'incerto'
 * (sem resposta). O que vem depois (enviado, entregue, lido, falhou) chega
 * pelo repasse do webhook do bula.
 */

export const LIMITE_POR_DOCUMENTO_24H = 3
export const INTERVALO_MINIMO_S = 60
/** 'criado' mais velho que isto é processo interrompido: vira 'incerto'. */
const CRIADO_ABANDONADO_MIN = 2
const FUSO = 'America/Sao_Paulo'

export class EnvioRecusado extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string
  ) {
    super(message)
  }
}

/**
 * Celular brasileiro em E.164 sem '+': 55 + DDD + 9 + 8 dígitos.
 * Aceita com ou sem 55, com ou sem máscara. Fixo e número curto: null.
 */
export function normalizarCelular(bruto: string | null | undefined): string | null {
  let d = String(bruto ?? '').replace(/\D/g, '')
  if (d.length === 13 && d.startsWith('55')) d = d.slice(2)
  if (d.length === 12 && d.startsWith('0')) d = d.slice(1) // 0 + DDD + número
  if (d.length !== 11) return null
  if (!/^[1-9][0-9]9[0-9]{8}$/.test(d)) return null
  return `55${d}`
}

/** "(31) •••••-4321": para a tela, sem expor o número inteiro. */
export function mascararCelular(e164: string): string {
  const d = e164.startsWith('55') ? e164.slice(2) : e164
  return d.length === 11 ? `(${d.slice(0, 2)}) •••••-${d.slice(7)}` : '•••••'
}

const ROTULO_TIPO: Record<string, string> = {
  prescription: 'sua receita',
  exam_request: 'seu pedido de exames',
  medical_certificate: 'seu atestado',
}

function primeiroNome(nome: string | null | undefined): string {
  const p = String(nome ?? '').trim().split(/\s+/)[0] ?? ''
  if (!p) return 'paciente'
  return p.charAt(0).toLocaleUpperCase('pt-BR') + p.slice(1).toLocaleLowerCase('pt-BR')
}

function medicoComCrm(d: Document): string {
  const nome = (d.doctor?.fullName ?? '').trim() || 'Seu médico'
  const crm = (d.doctor?.crm ?? '').replace(/\D/g, '')
  const uf = (d.doctor?.crmUf ?? '').trim().toUpperCase()
  return crm && uf ? `${nome} (CRM-${uf} ${crm})` : nome
}

function urlFrontend(): string {
  return env.get('FRONTEND_URL', 'http://localhost:3000').split(',')[0].trim().replace(/\/+$/, '')
}

export function urlDocumento(d: Document): string {
  return `${urlFrontend()}/r/${d.deliveryToken}`
}

/** Os 4 parâmetros do corpo do template, na ordem. */
export function parametrosDoTemplate(d: Document): string[] {
  const data = (d.createdAt ?? DateTime.now()).setZone(FUSO).toFormat('dd/LL/yyyy')
  return [
    primeiroNome(d.patient?.fullName),
    medicoComCrm(d),
    ROTULO_TIPO[d.type] ?? 'seu documento',
    data,
  ]
}

/** O mesmo texto do template, para a tela e para o envio manual. */
export function textoDaMensagem(d: Document): string {
  const [nome, medico, tipo, data] = parametrosDoTemplate(d).map((p) => limparParametro(p))
  return [
    `Olá, ${nome}. ${medico} emitiu ${tipo} em ${data}. O documento está disponível no link abaixo:`,
    urlDocumento(d),
    '',
    'Para abrir, informe os 4 últimos dígitos do seu telefone.',
  ].join('\n')
}

export const assinado = (d: Document) => d.status === 'signed' || d.status === 'delivered'

/** Resumo do envio para a tela (sem telefone inteiro nem wamid). */
export function resumoEnvio(e: {
  id: string
  status: StatusEnvio
  telefone: string
  erroCodigo: number | null
  erroTitulo: string | null
  criadoEm: DateTime | Date | string
  entregueEm?: DateTime | Date | string | null
  lidoEm?: DateTime | Date | string | null
  falhouEm?: DateTime | Date | string | null
}) {
  const iso = (v: any) =>
    v == null ? null : v instanceof Date ? v.toISOString() : typeof v === 'string' ? v : v.toISO()
  const falha = e.status === 'erro_envio' || e.status === 'falhou'
  return {
    id: e.id,
    status: e.status,
    telefone: mascararCelular(e.telefone),
    motivo: falha
      ? motivoLegivel(e.erroCodigo, e.erroTitulo)
      : e.status === 'incerto'
        ? 'Sem confirmação da Meta. Pode ter saído; confira com o paciente antes de reenviar.'
        : null,
    erroCodigo: e.erroCodigo,
    criadoEm: iso(e.criadoEm),
    entregueEm: iso(e.entregueEm),
    lidoEm: iso(e.lidoEm),
    falhouEm: iso(e.falhouEm),
  }
}

export type ResumoEnvio = ReturnType<typeof resumoEnvio>

/**
 * Envia. Lança EnvioRecusado para o que barra antes de chamar a Meta
 * (documento, telefone, limites). Recusa da Meta volta como envio
 * 'erro_envio' (não lança), para a tela oferecer o caminho manual.
 */
export async function enviarDocumentoPorWhatsApp(
  documento: Document,
  userId: number
): Promise<ResumoEnvio> {
  if (!metaConfigurada()) {
    throw new EnvioRecusado(503, 'SEM_INTEGRACAO', 'Envio automático pelo WhatsApp não está configurado.')
  }
  if (documento.status === 'cancelled') {
    throw new EnvioRecusado(409, 'CANCELADO', 'Documento cancelado não é enviado.')
  }
  if (!assinado(documento)) {
    throw new EnvioRecusado(409, 'NAO_ASSINADO', 'Assine o documento antes de enviar ao paciente.')
  }
  if (!documento.deliveryToken) {
    throw new EnvioRecusado(409, 'SEM_LINK', 'Documento sem link de entrega.')
  }
  const telefone = normalizarCelular(documento.patient?.phone)
  if (!telefone) {
    throw new EnvioRecusado(
      400,
      'TELEFONE_INVALIDO',
      'O paciente precisa de um celular com DDD no cadastro (ex.: (31) 98765-4321). Telefone fixo não recebe WhatsApp.'
    )
  }

  const template = (env.get('WHATSAPP_TEMPLATE_DOCUMENTO') ?? '').trim() || 'medbula_documento_paciente'
  const idioma = (env.get('WHATSAPP_TEMPLATE_IDIOMA') ?? '').trim() || 'pt_BR'
  const limiteClinica = Number(env.get('WHATSAPP_LIMITE_CLINICA_DIA') ?? 200) || 200

  // 1) Trava, confere e grava a intenção. Tudo na mesma transação.
  const envioId: string = await db.transaction(async (trx) => {
    // Ordem fixa das travas (clínica, depois documento) para não haver deadlock.
    await trx.rawQuery('SELECT id FROM clinics WHERE id = ? FOR UPDATE', [documento.clinicId])
    const doc = await trx.rawQuery('SELECT status FROM documents WHERE id = ? FOR UPDATE', [documento.id])
    const st = doc.rows?.[0]?.status
    if (st !== 'signed' && st !== 'delivered') {
      throw new EnvioRecusado(409, 'NAO_ASSINADO', 'Documento não está assinado (ou foi cancelado).')
    }

    // Processo que morreu entre gravar e chamar a Meta não pode travar o
    // documento para sempre.
    await trx.rawQuery(
      `UPDATE document_envios
          SET status = 'incerto', erro_titulo = 'Envio interrompido antes da resposta da Meta'
        WHERE document_id = ? AND status = 'criado'
          AND criado_em < now() - (? * interval '1 minute')`,
      [documento.id, CRIADO_ABANDONADO_MIN]
    )

    const r = await trx.rawQuery(
      `SELECT
          count(*) FILTER (WHERE status = 'criado')::int AS em_andamento,
          count(*) FILTER (WHERE status <> 'erro_envio' AND criado_em > now() - interval '24 hours')::int AS ultimas_24h,
          extract(epoch FROM (now() - max(criado_em)))::int AS segundos_desde_ultimo
         FROM document_envios
        WHERE document_id = ?`,
      [documento.id]
    )
    const s = r.rows[0]
    if (s.em_andamento > 0) {
      throw new EnvioRecusado(409, 'EM_ANDAMENTO', 'Este documento já está sendo enviado.')
    }
    if (s.segundos_desde_ultimo !== null && s.segundos_desde_ultimo < INTERVALO_MINIMO_S) {
      const falta = INTERVALO_MINIMO_S - s.segundos_desde_ultimo
      throw new EnvioRecusado(429, 'AGUARDE', `Aguarde ${falta} s para enviar de novo.`)
    }
    if (s.ultimas_24h >= LIMITE_POR_DOCUMENTO_24H) {
      throw new EnvioRecusado(
        429,
        'LIMITE_DOCUMENTO',
        `Este documento já foi enviado ${LIMITE_POR_DOCUMENTO_24H} vezes nas últimas 24 horas.`
      )
    }

    const c = await trx.rawQuery(
      `SELECT count(*)::int AS n FROM document_envios
        WHERE clinic_id = ? AND status <> 'erro_envio' AND criado_em > now() - interval '24 hours'`,
      [documento.clinicId]
    )
    if (c.rows[0].n >= limiteClinica) {
      throw new EnvioRecusado(
        429,
        'LIMITE_CLINICA',
        `A clínica chegou ao limite de ${limiteClinica} envios pelo WhatsApp em 24 horas. Use o envio manual.`
      )
    }

    const ins = await trx.rawQuery(
      `INSERT INTO document_envios (document_id, clinic_id, enviado_por, canal, telefone, template, idioma, status)
       VALUES (?, ?, ?, 'whatsapp', ?, ?, ?, 'criado')
       RETURNING id`,
      [documento.id, documento.clinicId, userId, telefone, template, idioma]
    )
    return ins.rows[0].id as string
  })

  // 2) Chama a Meta fora da transação.
  const resultado = await enviarTemplate({
    to: telefone,
    template,
    idioma,
    corpo: parametrosDoTemplate(documento),
    botaoUrl: documento.deliveryToken,
    callback: `medbula:${envioId}`,
  })

  // 3) Grava o que voltou. UPDATE condicional: o repasse do webhook pode ter
  //    chegado antes (status já 'enviado' ou além).
  if (resultado.ok) {
    const u = await db.rawQuery(
      `UPDATE document_envios SET status = 'aceito', wamid = ?, aceito_em = now()
        WHERE id = ? AND status IN ('criado', 'incerto')`,
      [resultado.wamid, envioId]
    )
    if (!u.rowCount) {
      await db.rawQuery(
        `UPDATE document_envios
            SET wamid = COALESCE(wamid, ?), aceito_em = COALESCE(aceito_em, now())
          WHERE id = ?`,
        [resultado.wamid, envioId]
      )
    }
    logger.info({ envio: envioId, documento: documento.id }, '[whatsapp] documento aceito pela Meta')
  } else if (resultado.incerto) {
    await db.rawQuery(
      `UPDATE document_envios SET status = 'incerto', erro_titulo = ?
        WHERE id = ? AND status = 'criado'`,
      [resultado.titulo, envioId]
    )
    logger.warn({ envio: envioId, motivo: resultado.titulo }, '[whatsapp] envio incerto')
  } else {
    await db.rawQuery(
      `UPDATE document_envios SET status = 'erro_envio', erro_codigo = ?, erro_titulo = ?, falhou_em = now()
        WHERE id = ? AND status = 'criado'`,
      [resultado.codigo, resultado.titulo, envioId]
    )
    logger.error(
      { envio: envioId, codigo: resultado.codigo, titulo: resultado.titulo },
      '[whatsapp] Meta recusou o envio'
    )
  }

  const envio = await DocumentEnvio.findOrFail(envioId)
  return resumoEnvio(envio)
}

/** Últimos envios de um documento (mais novo primeiro). */
export async function enviosDoDocumento(documentId: string, limite = 10): Promise<ResumoEnvio[]> {
  const lista = await DocumentEnvio.query()
    .where('document_id', documentId)
    .orderBy('criado_em', 'desc')
    .limit(limite)
  return lista.map((e) => resumoEnvio(e))
}

/** Último envio de cada documento da lista, numa consulta. */
export async function ultimoEnvioPorDocumento(ids: string[]): Promise<Map<string, ResumoEnvio>> {
  const mapa = new Map<string, ResumoEnvio>()
  if (!ids.length) return mapa
  const r = await db.rawQuery(
    `SELECT DISTINCT ON (document_id)
            id, document_id, status, telefone, erro_codigo, erro_titulo,
            criado_em, entregue_em, lido_em, falhou_em
       FROM document_envios
      WHERE document_id = ANY(?::uuid[])
      ORDER BY document_id, criado_em DESC`,
    [ids]
  )
  for (const row of r.rows) {
    mapa.set(
      row.document_id,
      resumoEnvio({
        id: row.id,
        status: row.status,
        telefone: row.telefone,
        erroCodigo: row.erro_codigo,
        erroTitulo: row.erro_titulo,
        criadoEm: row.criado_em,
        entregueEm: row.entregue_em,
        lidoEm: row.lido_em,
        falhouEm: row.falhou_em,
      })
    )
  }
  return mapa
}
