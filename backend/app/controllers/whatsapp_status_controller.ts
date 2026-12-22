import type { HttpContext } from '@adonisjs/core/http'
import logger from '@adonisjs/core/services/logger'
import { configMeta } from '#services/whatsapp/cloud_api'
import { aplicarStatus, assinaturaValida } from '#services/whatsapp/status_repasse'
import type { StatusRepassado } from '#services/whatsapp/status_repasse'
import { anotarFalha } from '#services/integridade/falhas'

/**
 * POST /api/webhooks/whatsapp/status  (público, assinado pelo bula)
 *
 * Recebe os status (sent, delivered, read, failed) das mensagens que o
 * med.bula mandou. Ver services/whatsapp/status_repasse.ts.
 *
 * Responde 200 a todo lote com assinatura válida, mesmo com item desconhecido:
 * o bula só tenta de novo quando a resposta não é 2xx.
 */
export default class WhatsappStatusController {
  async receber({ request, response }: HttpContext) {
    const { token } = configMeta()
    if (!token) {
      anotarFalha({ servico: 'bula', operacao: 'repasse de status', httpStatus: 503, mensagem: 'O bula repassou status, mas este servidor está sem WHATSAPP_TOKEN.' })
      return response.serviceUnavailable({ error: 'WhatsApp não configurado' })
    }

    const corpo = request.raw() ?? ''
    const cabecalho = request.header('x-medbula-assinatura')
    if (!assinaturaValida(cabecalho, corpo, token)) {
      logger.warn({ ip: request.ip() }, '[whatsapp] repasse de status com assinatura inválida')
      // Só com o cabeçalho presente: chamada solta de robô não vira alarme.
      if (cabecalho) {
        anotarFalha({
          servico: 'bula',
          operacao: 'repasse de status',
          httpStatus: 401,
          mensagem: 'Assinatura do repasse inválida: o WHATSAPP_TOKEN deste servidor não é o mesmo do bula (ou o relógio está fora).',
        })
      }
      return response.unauthorized({ error: 'Assinatura inválida' })
    }

    const lista = request.input('statuses')
    if (!Array.isArray(lista)) {
      return response.badRequest({ error: 'statuses ausente' })
    }

    const contagem: Record<string, number> = {}
    for (const item of lista.slice(0, 200) as StatusRepassado[]) {
      let r: string
      try {
        r = await aplicarStatus(item)
      } catch (e: any) {
        // Item ruim não derruba o lote; o resto segue.
        logger.error({ erro: e?.message }, '[whatsapp] status não aplicado')
        r = 'erro'
      }
      contagem[r] = (contagem[r] ?? 0) + 1
    }
    return { ok: true, ...contagem }
  }
}
