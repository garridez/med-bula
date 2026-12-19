import { createHash } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import { efiChavePagadora, efiChaveRecebedora, efiPix, efiUrlWebhook } from '#services/efi/cliente'
import { conferirCobranca } from '#services/dinheiro/cobrancas'
import { conferirDevolucao } from '#services/dinheiro/devolucoes'
import { conferirPagamento } from '#services/dinheiro/pagamentos'
import { conferirValidacao } from '#services/rede/validacao_chave'

/**
 * Webhook Pix da Efí (POST /api/webhooks/efi/{segredo}[/pix]).
 *
 * Ordem que não muda (a mesma do bula): segredo da URL e IP de origem →
 * GRAVA o evento (chave única = idempotência; reenvio morre aqui com 200) →
 * processa. Processar é só CONSULTAR a Efí sobre o que o evento cita (cob
 * pelo txid, envio pelo idEnvio/e2e, devolução pelo id): o corpo do webhook
 * nunca marca nada como pago.
 */

function itensDe(payload: any): any[] {
  return Array.isArray(payload?.pix) ? payload.pix : []
}

/** Id estável do evento. Envio de Pix repete o e2e a cada status: o status entra no id. */
export function chaveDoEvento(payload: any): string {
  const ids = itensDe(payload).map((p: any) =>
    [p.endToEndId ?? '', p.txid ?? '', p.gnExtras?.idEnvio ?? p.idEnvio ?? '', p.status ?? '', (p.devolucoes ?? []).map((d: any) => `${d.id}:${d.status}`).join('+')].join(':')
  )
  const base = ids.filter((x: string) => x.replace(/:/g, '')).join('|')
  const hash = createHash('sha1').update(JSON.stringify(payload ?? {})).digest('hex')
  return `pix:${(base || hash).slice(0, 180)}`
}

export async function registrarEvento(payload: any, ip: string | null): Promise<{ id: number | null; repetido: boolean }> {
  const tipo = itensDe(payload).length ? 'pix' : 'outro'
  const r = await db.rawQuery(
    `INSERT INTO efi_eventos (chave_evento, tipo, payload, ip) VALUES (?, ?, ?::jsonb, ?)
     ON CONFLICT (chave_evento) DO NOTHING RETURNING id`,
    [chaveDoEvento(payload), tipo, JSON.stringify(payload ?? {}), ip ? ip.slice(0, 64) : null]
  )
  const id = r.rows[0]?.id
  return { id: id ? Number(id) : null, repetido: !id }
}

/** Consulta à Efí tudo o que o evento cita. Erro fica anotado; o varredor reprocessa. */
export async function processarEvento(eventoId: number) {
  const ev = await db.from('efi_eventos').where('id', eventoId).first()
  if (!ev || ev.processado_em) return
  const erros: string[] = []
  const tentar = async (rotulo: string, fn: () => Promise<unknown>) => {
    try {
      await fn()
    } catch (e: any) {
      erros.push(`${rotulo}: ${String(e?.message ?? e).slice(0, 120)}`)
    }
  }
  for (const p of itensDe(ev.payload)) {
    const txid = String(p.txid ?? '')
    const e2e = String(p.endToEndId ?? '')
    const idEnvio = String(p.gnExtras?.idEnvio ?? p.idEnvio ?? '')
    if (txid) {
      const c = await db.from('tele_cobrancas').where('txid', txid).select('id').first()
      if (c) await tentar('cobrança', () => conferirCobranca(Number(c.id)))
    }
    for (const d of Array.isArray(p.devolucoes) ? p.devolucoes : []) {
      const dv = await db.from('tele_devolucoes').where('id_devolucao', String(d.id ?? '')).select('id').first()
      if (dv) await tentar('devolução', () => conferirDevolucao(Number(dv.id)))
    }
    const pg = idEnvio
      ? await db.from('tele_pagamentos').where('id_envio', idEnvio).select('id').first()
      : e2e
        ? await db.from('tele_pagamentos').where('e2e', e2e).select('id').first()
        : null
    if (pg) await tentar('envio', () => conferirPagamento(Number(pg.id)))
    const val = idEnvio
      ? await db.from('tele_chave_validacoes').where('id_envio', idEnvio).select('id').first()
      : e2e
        ? await db.from('tele_chave_validacoes').where('e2e', e2e).select('id').first()
        : null
    if (val) await tentar('conferência de chave', () => conferirValidacao(Number(val.id)))
  }
  await db.rawQuery(
    `UPDATE efi_eventos SET tentativas = tentativas + 1, processado_em = CASE WHEN ? THEN now() ELSE NULL END, erro = ? WHERE id = ?`,
    [erros.length === 0, erros.length ? erros.join(' | ').slice(0, 500) : null, eventoId]
  )
  if (erros.length) logger.warn({ evento: eventoId, erros }, '[dinheiro] evento da Efí com erro: o varredor tenta de novo')
}

/** Chaves do med.bula que precisam de webhook (recebedora e pagadora, sem repetir). */
function chavesComWebhook(): string[] {
  return [...new Set([efiChaveRecebedora(), efiChavePagadora()].filter(Boolean))]
}

/**
 * Cadastra o webhook nas chaves do med.bula. Cuidado: cada chave aceita UM
 * webhook, e cadastrar sobrescreve o anterior. Chaves exclusivas do med.bula.
 */
export async function cadastrarWebhook() {
  const url = efiUrlWebhook()
  if (!url) throw new Error('Defina EFI_WEBHOOK_URL_BASE e EFI_WEBHOOK_SEGREDO (24+ caracteres).')
  const saida: Array<{ chave: string; ok: boolean; mensagem: string }> = []
  for (const chave of chavesComWebhook()) {
    try {
      await efiPix('put', `/v2/webhook/${encodeURIComponent(chave)}`, { webhookUrl: url }, { headers: { 'x-skip-mtls-checking': 'true' } })
      saida.push({ chave, ok: true, mensagem: 'Cadastrado.' })
    } catch (e: any) {
      saida.push({ chave, ok: false, mensagem: String(e?.message ?? e).slice(0, 300) })
    }
  }
  return saida
}

/** O que a Efí tem cadastrado em cada chave (a URL sai sem o segredo). */
export async function consultarWebhook() {
  const nossa = efiUrlWebhook()
  const saida: Array<{ chave: string; url: string | null; nossa: boolean; erro: string | null }> = []
  for (const chave of chavesComWebhook()) {
    try {
      const r = await efiPix('get', `/v2/webhook/${encodeURIComponent(chave)}`)
      const url = String(r.webhookUrl ?? '') || null
      saida.push({ chave, url: url ? url.replace(/\/api\/webhooks\/efi\/[^/]+/, '/api/webhooks/efi/•••') : null, nossa: !!url && url === nossa, erro: null })
    } catch (e: any) {
      saida.push({ chave, url: null, nossa: false, erro: e?.status === 404 ? 'Sem webhook cadastrado.' : String(e?.message ?? e).slice(0, 200) })
    }
  }
  return saida
}
