import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import Document from '#models/document'
import type { SignatureProvider } from '#services/signature/signature_provider'
import { contarUso, FUSO, travarEAbrirToken } from '#services/signature/autorizacao'

/**
 * Um caminho só para assinar documento, com QR code ou pela assinatura do dia:
 * trava a linha, confere de novo se ainda pode, chama o provedor, grava o PDF
 * assinado e registra em signature_log, tudo na mesma transação.
 */

export interface Recusa {
  status: number
  error: string
  code: string
}

/** Por que este médico não pode assinar este documento agora (ou null). */
export function motivoParaNaoAssinar(d: Document, userId: number): Recusa | null {
  if (d.doctorId !== userId) {
    return {
      status: 403,
      code: 'OUTRO_MEDICO',
      error: d.sncrTipo
        ? 'Receita controlada só pode ser assinada pelo médico que a emitiu.'
        : 'Só o médico que emitiu o documento pode assinar.',
    }
  }
  if (d.status !== 'awaiting_signature') {
    return {
      status: 400,
      code: 'NAO_AGUARDA_ASSINATURA',
      error: d.sncrTipo
        ? 'Esta receita controlada não está aguardando assinatura.'
        : 'Este documento não está aguardando assinatura.',
    }
  }
  if (!d.pdfUnsignedSha256 || !d.pdfUnsignedBase64) {
    return { status: 400, code: 'SEM_PDF', error: `Documento ${d.id} ainda não tem PDF gerado` }
  }
  // Receita controlada (SNCR): só o próprio prescritor assina (RDC 1.000/2025,
  // art. 6º), e no mesmo dia em que foi gerada, porque a data da assinatura é
  // a data de emissão (art. 12) e o PDF traz a data em que foi gerado. De
  // outro dia: cancelar e emitir de novo.
  if (d.sncrTipo) {
    const gerada = d.createdAt?.setZone(FUSO).toISODate()
    if (gerada && gerada !== DateTime.now().setZone(FUSO).toISODate()) {
      return {
        status: 409,
        code: 'OUTRO_DIA',
        error: 'Esta receita controlada foi gerada em outro dia. Cancele e emita de novo para a data sair certa.',
      }
    }
  }
  return null
}

export type ResultadoAssinatura = 'assinado' | 'ignorado' | 'sessao_encerrada'

export async function assinarDocumento(p: {
  documentId: string
  provider: SignatureProvider
  userId: number
  modo: 'qr' | 'sessao'
  /** Modo 'qr': token que acabou de voltar do provedor. */
  accessToken?: string | null
  /** Modo 'sessao': obrigatório. Modo 'qr': a autorização aberta no mesmo ato, se houver. */
  authorizationId?: string | null
  signatureSessionId?: string | null
  ip?: string | null
  userAgent?: string | null
}): Promise<ResultadoAssinatura> {
  return db.transaction(async (trx) => {
    let token = p.accessToken ?? null
    if (p.modo === 'sessao') {
      if (!p.authorizationId) return 'sessao_encerrada'
      token = await travarEAbrirToken(p.authorizationId, trx)
      if (!token) return 'sessao_encerrada'
    }
    if (!token) return 'ignorado'

    const documento = await Document.query({ client: trx }).where('id', p.documentId).forUpdate().first()
    if (!documento || motivoParaNaoAssinar(documento, p.userId)) return 'ignorado'

    const resultado = await p.provider.sign({
      accessToken: token,
      documentId: documento.id,
      alias: `${documento.type}-${documento.id.slice(0, 8)}.pdf`,
      pdfBase64: documento.pdfUnsignedBase64!,
      pdfHashBase64: documento.pdfUnsignedSha256!,
    })

    documento.useTransaction(trx)
    documento.pdfSignedBase64 = resultado.signedPdfBase64
    documento.signatureProvider = p.provider.info.id
    documento.signatureMetadata = resultado.metadata
    documento.status = 'signed'
    await documento.save()

    await trx.table('signature_log').insert({
      document_id: documento.id,
      user_id: p.userId,
      provider: p.provider.info.id,
      modo: p.modo,
      authorization_id: p.authorizationId ?? null,
      signature_session_id: p.signatureSessionId ?? null,
      pdf_sha256: documento.pdfUnsignedSha256,
      ip: p.ip ? p.ip.slice(0, 45) : null,
      user_agent: p.userAgent ? p.userAgent.slice(0, 255) : null,
    })
    if (p.modo === 'sessao') await contarUso(p.authorizationId!, trx)
    return 'assinado'
  })
}
