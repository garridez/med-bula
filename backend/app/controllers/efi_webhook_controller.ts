import { timingSafeEqual } from 'node:crypto'
import type { HttpContext } from '@adonisjs/core/http'
import logger from '@adonisjs/core/services/logger'
import env from '#start/env'
import { ipDe } from '#services/rede/comum'
import { processarEvento, registrarEvento } from '#services/dinheiro/webhook'
import { anotarFalha } from '#services/integridade/falhas'

/**
 * POST /api/webhooks/efi/:segredo e /api/webhooks/efi/:segredo/pix
 *
 * A Efí acrescenta "/pix" à URL cadastrada. Cadastrado com
 * x-skip-mtls-checking (o backend fica atrás do Cloudflare Tunnel), então a
 * prova de origem é o segredo no caminho mais o IP da Efí. Mesmo assim o
 * corpo nunca marca nada como pago: só dispara a consulta (services/dinheiro/webhook).
 * Responde rápido; a Efí reenvia o que não for 2xx.
 */
function segredoConfere(recebido: string): boolean {
  const certo = (env.get('EFI_WEBHOOK_SEGREDO') ?? '').trim()
  if (certo.length < 24 || !recebido) return false
  const a = Buffer.from(recebido)
  const b = Buffer.from(certo)
  return a.length === b.length && timingSafeEqual(a, b)
}

function ipConfere(ip: string): boolean {
  const lista = (env.get('EFI_WEBHOOK_IPS') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  return lista.length === 0 || lista.includes(ip)
}

export default class EfiWebhookController {
  async receber({ params, request, response }: HttpContext) {
    if (!segredoConfere(String(params.segredo ?? ''))) return response.notFound({ error: 'Não encontrado.' })
    const ip = ipDe(request)
    if (!ipConfere(ip)) {
      logger.warn({ ip }, '[dinheiro] webhook da Efí de IP fora da lista')
      // Com o segredo certo: ou a Efí mudou de IP, ou o IP real não está chegando.
      anotarFalha({
        servico: 'efi',
        operacao: 'webhook recebido',
        httpStatus: 403,
        codigo: String(ip || 'sem ip').slice(0, 45),
        mensagem: 'Aviso de Pix com o segredo certo, de um IP fora de EFI_WEBHOOK_IPS. Recusado.',
      })
      return response.forbidden({ error: 'Origem não autorizada.' })
    }
    const payload = request.body() ?? {}
    const { id, repetido } = await registrarEvento(payload, ip)
    if (id) {
      setImmediate(() => {
        processarEvento(id).catch((e) => {
          logger.warn({ evento: id, erro: e?.message }, '[dinheiro] processamento do webhook falhou')
          anotarFalha({ servico: 'efi', operacao: 'processar webhook', mensagem: String(e?.message ?? e), ref: `efi_evento:${id}` })
        })
      })
    }
    return response.ok({ ok: true, repetido })
  }
}
