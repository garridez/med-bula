import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import type { Authenticators } from '@adonisjs/auth/types'
import { ehPersonificacao, tocar } from '#services/signature/autorizacao'

/**
 * Rotas liberadas enquanto o usuário está com senha temporária (redefinida
 * pelo super admin): só o necessário para trocar a senha ou sair.
 */
const LIVRES_COM_SENHA_TEMPORARIA = new Set([
  'GET /api/auth/me',
  'POST /api/auth/logout',
  'GET /api/profile/me',
  'POST /api/profile/password',
])

export default class AuthMiddleware {
  redirectTo = '/login'

  async handle(
    ctx: HttpContext,
    next: NextFn,
    options: { guards?: (keyof Authenticators)[] } = {}
  ) {
    await ctx.auth.authenticateUsing(options.guards, { loginRoute: this.redirectTo })

    const user = ctx.auth.user as any
    // Token emitido antes de o usuário ser desativado não vale mais.
    if (user && user.isActive === false) {
      return ctx.response.forbidden({ error: 'Usuário inativo.', code: 'USUARIO_INATIVO' })
    }
    if (user?.senhaTemporariaAte) {
      const rota = `${ctx.request.method()} ${ctx.route?.pattern ?? ''}`
      if (!LIVRES_COM_SENHA_TEMPORARIA.has(rota)) {
        return ctx.response.forbidden({
          error: 'Troque a senha temporária antes de continuar.',
          code: 'SENHA_TEMPORARIA',
        })
      }
    }
    // Assinatura do dia: conta como uso do sistema qualquer pedido do próprio
    // médico, menos as consultas de status da própria assinatura (a tela as
    // repete sozinha). Depois de 30 minutos parado, a assinatura cai.
    if (user?.role === 'doctor') {
      const token = user.currentAccessToken
      // Também ficam de fora os sinais de atendimento em andamento: a tela os
      // manda sozinha com a consulta aberta, e não podem segurar a assinatura.
      const rota = ctx.route?.pattern ?? ''
      const consultaDeStatus =
        (ctx.request.method() === 'GET' && rota.startsWith('/api/signature/')) ||
        rota === '/api/atendimentos/abertos' ||
        rota === '/api/atendimentos/atividade'
      if (token && !consultaDeStatus && !ehPersonificacao(token)) {
        try {
          await tocar(user.id, Number(token.identifier))
        } catch {
          /* não impede o pedido */
        }
      }
    }
    return next()
  }
}
