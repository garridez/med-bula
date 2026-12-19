import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { sessaoDoToken } from '#services/paciente/sessao'

declare module '@adonisjs/core/http' {
  interface HttpContext {
    paciente?: { sessaoId: number; contaId: number }
  }
}

/**
 * Sessão do paciente (conta da plataforma, entrada por código no WhatsApp).
 * Token 'pc_…' no Authorization. Separado da auth do médico: o token de um
 * nunca abre a área do outro.
 */
export default class PacienteMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    const bruto = ctx.request.header('authorization') ?? ''
    const token = bruto.startsWith('Bearer ') ? bruto.slice(7).trim() : ''
    const sessao = token ? await sessaoDoToken(token) : null
    if (!sessao) return ctx.response.unauthorized({ error: 'Entre de novo com o seu celular.', code: 'SESSAO' })
    ctx.paciente = sessao
    ctx.response.header('Cache-Control', 'private, no-store')
    return next()
  }
}
