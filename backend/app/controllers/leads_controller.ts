import { createHash } from 'node:crypto'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import type { HttpContext } from '@adonisjs/core/http'
import env from '#start/env'
import Lead from '#models/lead'
import { leadValidator, leadStatusValidator } from '#validators/landing'

/**
 * Versão do texto de consentimento mostrado no formulário da landing
 * (frontend/pages/index.vue). Mudou o texto, muda a versão.
 */
export const CONSENTIMENTO_LEAD = '2026-12-16'

/** Pedidos aceitos por IP por hora. Acima disso, 429. */
const LIMITE_POR_HORA = 5

/** Atrás do Cloudflare Tunnel + Traefik: o IP real vem no cabeçalho. */
function ipDe(request: HttpContext['request']): string {
  const cf = request.header('cf-connecting-ip')
  const xff = request.header('x-forwarded-for')?.split(',')[0]?.trim()
  return cf || xff || request.ip()
}

export default class LeadsController {
  /** POST /api/public/leads (sem auth). */
  async store({ request, response }: HttpContext) {
    const d = await request.validateUsing(leadValidator)

    // Isca preenchida = robô. Responde igual ao sucesso e não grava.
    if (d.website) return response.created({ ok: true })

    if (!d.phone) {
      return response.unprocessableEntity({
        errors: [{ field: 'phone', message: 'Informe seu WhatsApp com DDD.' }],
      })
    }

    const ipHash = createHash('sha256').update(`${env.get('APP_KEY')}:${ipDe(request)}`).digest('hex')
    const recentes = await db
      .from('leads')
      .where('ip_hash', ipHash)
      .where('created_at', '>=', DateTime.now().minus({ hours: 1 }).toJSDate())
      .count('* as total')
      .first()
    if (Number(recentes?.total ?? 0) >= LIMITE_POR_HORA) {
      return response.tooManyRequests({
        error: 'Recebemos vários pedidos seguidos daqui. Espere um pouco ou escreva para comercial@bula.com.br.',
      })
    }

    await Lead.create({
      name: d.name,
      phone: d.phone,
      email: d.email ?? null,
      specialty: d.specialty ?? null,
      city: d.city ?? null,
      message: d.message ?? null,
      source: d.source ?? null,
      consentVersion: CONSENTIMENTO_LEAD,
      ipHash,
      status: 'novo',
    })
    return response.created({ ok: true })
  }

  /** GET /api/admin/leads?status= (super_admin). */
  async index({ request }: HttpContext) {
    const status = request.input('status') as string | undefined
    const q = Lead.query().orderBy('created_at', 'desc').limit(500)
    if (status) q.where('status', status)
    return { data: await q }
  }

  /** PATCH /api/admin/leads/:id — só o status. */
  async update({ params, request }: HttpContext) {
    const lead = await Lead.findOrFail(params.id)
    const { status } = await request.validateUsing(leadStatusValidator)
    lead.status = status
    await lead.save()
    return { data: lead }
  }

  /** DELETE /api/admin/leads/:id — apaga de vez (LGPD). */
  async destroy({ params }: HttpContext) {
    const lead = await Lead.findOrFail(params.id)
    await lead.delete()
    return { ok: true }
  }
}
