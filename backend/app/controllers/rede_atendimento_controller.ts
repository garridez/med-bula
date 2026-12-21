import type { HttpContext } from '@adonisjs/core/http'
import { responderErro } from '#services/rede/comum'
import { concluirPedido, fotoParaMedico, marcarPacienteAusente, pedidoParaMedico } from '#services/rede/atendimento'
import { concluirPedidoValidator } from '#validators/rede'

/**
 * O pedido do bula visto de dentro da consulta (só o médico que aceitou).
 * Queixa e fotos são dado de saúde: nada de cache.
 */
export default class RedeAtendimentoController {
  private id = (ctx: HttpContext) => Number(ctx.params.id) || 0

  /** GET /api/rede/consultas/:id/pedido */
  async pedido(ctx: HttpContext) {
    ctx.response.header('Cache-Control', 'private, no-store')
    try {
      return { data: await pedidoParaMedico(ctx.auth.getUserOrFail().id, this.id(ctx)) }
    } catch (e) {
      return responderErro(ctx, e)
    }
  }

  /** GET /api/rede/consultas/:id/pedido/fotos/:foto */
  async foto(ctx: HttpContext) {
    const f = await fotoParaMedico(ctx.auth.getUserOrFail().id, this.id(ctx), Number(ctx.params.foto) || 0)
    if (!f) return ctx.response.notFound({ error: 'Foto não encontrada' })
    ctx.response.header('Content-Type', f.mime)
    ctx.response.header('Cache-Control', 'private, no-store')
    ctx.response.header('X-Content-Type-Options', 'nosniff')
    return ctx.response.send(f.dados)
  }

  /** POST /api/rede/consultas/:id/concluir { desfecho } */
  async concluir(ctx: HttpContext) {
    const { desfecho } = await ctx.request.validateUsing(concluirPedidoValidator)
    try {
      await concluirPedido(ctx.auth.getUserOrFail().id, this.id(ctx), desfecho)
      return { ok: true }
    } catch (e) {
      return responderErro(ctx, e)
    }
  }

  /** POST /api/rede/consultas/:id/ausente */
  async ausente(ctx: HttpContext) {
    try {
      await marcarPacienteAusente(ctx.auth.getUserOrFail().id, this.id(ctx))
      return { ok: true }
    } catch (e) {
      return responderErro(ctx, e)
    }
  }
}
