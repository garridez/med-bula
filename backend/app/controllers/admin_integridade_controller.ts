import type { HttpContext } from '@adonisjs/core/http'
import { avaliarAmbiente } from '#services/integridade/ambiente'
import { listarFalhas } from '#services/integridade/falhas'
import { listarPendencias } from '#services/integridade/pendencias'
import { intervaloAutomatico, rodarVerificacoes, ultimaRodada } from '#services/integridade/verificacoes'

/**
 * Tela /admin/integridade (só super admin, ver start/routes.ts).
 *
 *   GET  /api/admin/integridade            configuração, última verificação, pendências e falhas
 *   POST /api/admin/integridade/verificar  testa as conexões agora
 *   GET  /api/admin/integridade/falhas     registro de falhas (?servico=&dias=)
 *
 * Nenhum valor de segredo sai daqui (ver services/integridade/ambiente.ts).
 */
export default class AdminIntegridadeController {
  async show() {
    const [conexoes, pendencias, falhas] = await Promise.all([
      ultimaRodada(),
      listarPendencias(),
      listarFalhas({ dias: 7, limite: 100 }),
    ])
    return {
      data: {
        geradoEm: new Date().toISOString(),
        servidor: {
          iniciadoEm: new Date(Date.now() - process.uptime() * 1000).toISOString(),
          node: process.version,
          verificacaoAutomaticaMin: intervaloAutomatico(),
        },
        ambiente: avaliarAmbiente(),
        conexoes,
        pendencias,
        falhas,
      },
    }
  }

  async verificar({ auth }: HttpContext) {
    const rodada = await rodarVerificacoes('manual', auth.user?.id ?? null)
    return { data: rodada }
  }

  async falhas({ request }: HttpContext) {
    const servico = request.input('servico') ? String(request.input('servico')) : null
    const dias = Number(request.input('dias') ?? 7)
    return { data: await listarFalhas({ servico, dias, limite: 300 }) }
  }
}
