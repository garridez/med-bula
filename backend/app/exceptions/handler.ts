import app from '@adonisjs/core/services/app'
import { HttpContext, ExceptionHandler } from '@adonisjs/core/http'

export default class HttpExceptionHandler extends ExceptionHandler {
  protected debug = !app.inProduction
  async handle(error: unknown, ctx: HttpContext) {
    const e = error as any
    // Violação de índice único no Postgres: é conflito do usuário, não erro
    // do servidor. Os controllers tratam os casos conhecidos com mensagem
    // própria; isto cobre o resto (antes virava 500 sem explicação).
    if (e?.code === '23505') {
      return ctx.response.conflict({
        error: 'Já existe um cadastro com esses dados. Confira se ele não foi feito antes.',
      })
    }
    return super.handle(error, ctx)
  }
  async report(error: unknown, ctx: HttpContext) {
    return super.report(error, ctx)
  }
}
