import type { HttpContext } from '@adonisjs/core/http'
import Patient from '#models/patient'
import { aceitar, apagar, apagarTodos, criar, editar, GanchoErro, listar } from '#services/ganchos'
import { ganchoAjusteValidator, ganchoValidator } from '#validators/ia'

/**
 * Ganchos de conversa do paciente (app/services/ganchos.ts). Só o MÉDICO, e só
 * os dele: secretária, admin da clínica e outro médico recebem 403 ou lista
 * vazia. Nada aqui entra em cache.
 */
export default class GanchosController {
  private medico(ctx: HttpContext) {
    const user = ctx.auth.getUserOrFail()
    if (user.role !== 'doctor' || !user.clinicId) {
      ctx.response.forbidden({ error: 'Só o médico vê os assuntos anotados.' })
      return null
    }
    ctx.response.header('Cache-Control', 'private, no-store')
    return user
  }

  private async paciente(ctx: HttpContext, clinicId: number) {
    const p = await Patient.query().where('id', Number(ctx.params.id) || 0).where('clinic_id', clinicId).first()
    if (!p) ctx.response.notFound({ error: 'Paciente não encontrado' })
    return p
  }

  private erro(ctx: HttpContext, e: unknown) {
    if (e instanceof GanchoErro) return ctx.response.status(e.status).send({ code: e.codigo, error: e.message })
    throw e
  }

  /** GET /api/patients/:id/ganchos */
  async index(ctx: HttpContext) {
    const user = this.medico(ctx)
    if (!user) return
    const p = await this.paciente(ctx, user.clinicId!)
    if (!p) return
    return { data: await listar(user.id, p.id) }
  }

  /** POST /api/patients/:id/ganchos { texto, categoria } */
  async store(ctx: HttpContext) {
    const user = this.medico(ctx)
    if (!user) return
    const dados = await ctx.request.validateUsing(ganchoValidator)
    const p = await this.paciente(ctx, user.clinicId!)
    if (!p) return
    try {
      return ctx.response.created({ data: await criar({ id: user.id, clinicId: user.clinicId! }, p.id, dados) })
    } catch (e) {
      return this.erro(ctx, e)
    }
  }

  /** DELETE /api/patients/:id/ganchos (apaga todos os deste médico: pedido do paciente) */
  async destroyAll(ctx: HttpContext) {
    const user = this.medico(ctx)
    if (!user) return
    const p = await this.paciente(ctx, user.clinicId!)
    if (!p) return
    return { data: { apagados: await apagarTodos(user.id, p.id) } }
  }

  /** POST /api/ganchos/:id/aceitar { texto?, categoria? } */
  async aceitar(ctx: HttpContext) {
    const user = this.medico(ctx)
    if (!user) return
    const ajuste = await ctx.request.validateUsing(ganchoAjusteValidator)
    try {
      return { data: await aceitar(user.id, Number(ctx.params.id) || 0, ajuste) }
    } catch (e) {
      return this.erro(ctx, e)
    }
  }

  /** PATCH /api/ganchos/:id { texto?, categoria? } */
  async update(ctx: HttpContext) {
    const user = this.medico(ctx)
    if (!user) return
    const dados = await ctx.request.validateUsing(ganchoAjusteValidator)
    try {
      return { data: await editar(user.id, Number(ctx.params.id) || 0, dados) }
    } catch (e) {
      return this.erro(ctx, e)
    }
  }

  /** DELETE /api/ganchos/:id (recusar a sugestão ou apagar o gancho: a linha some) */
  async destroy(ctx: HttpContext) {
    const user = this.medico(ctx)
    if (!user) return
    const ok = await apagar(user.id, Number(ctx.params.id) || 0)
    if (!ok) return ctx.response.notFound({ error: 'Assunto não encontrado.' })
    return { ok: true }
  }
}
