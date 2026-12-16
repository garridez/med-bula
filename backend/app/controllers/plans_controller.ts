import type { HttpContext } from '@adonisjs/core/http'
import Plan from '#models/plan'
import { planValidator } from '#validators/landing'

/**
 * Catálogo de planos da landing.
 *  - GET /api/public/plans: ativos, na ordem do admin (sem auth).
 *  - /api/admin/plans: CRUD do super_admin (gate no router).
 *
 * Nada aqui cobra: a mensalidade da clínica é clinics.monthly_fee.
 */
export default class PlansController {
  async publicIndex({ response }: HttpContext) {
    const plans = await Plan.query().where('is_active', true).orderBy('sort_order').orderBy('id')
    response.header('Cache-Control', 'public, max-age=60')
    return {
      data: plans.map((p) => ({
        id: p.id,
        name: p.name,
        description: p.description,
        priceCents: p.priceCents,
        period: p.period,
        priceNote: p.priceNote,
        features: p.features,
        highlighted: p.highlighted,
      })),
    }
  }

  async index() {
    const plans = await Plan.query().orderBy('sort_order').orderBy('id')
    return { data: plans }
  }

  async store({ request, response }: HttpContext) {
    const d = await request.validateUsing(planValidator)
    const plan = await Plan.create({
      name: d.name,
      description: d.description ?? null,
      priceCents: d.priceCents,
      period: d.period,
      priceNote: d.priceNote ?? null,
      features: d.features,
      highlighted: d.highlighted ?? false,
      isActive: d.isActive ?? true,
      sortOrder: d.sortOrder ?? 0,
    })
    return response.created({ data: plan })
  }

  async update({ params, request }: HttpContext) {
    const plan = await Plan.findOrFail(params.id)
    const d = await request.validateUsing(planValidator)
    plan.merge({
      name: d.name,
      description: d.description ?? null,
      priceCents: d.priceCents,
      period: d.period,
      priceNote: d.priceNote ?? null,
      features: d.features,
      highlighted: d.highlighted ?? plan.highlighted,
      isActive: d.isActive ?? plan.isActive,
      sortOrder: d.sortOrder ?? plan.sortOrder,
    })
    await plan.save()
    return { data: plan }
  }

  async destroy({ params }: HttpContext) {
    const plan = await Plan.findOrFail(params.id)
    await plan.delete()
    return { ok: true }
  }
}
