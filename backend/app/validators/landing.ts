import vine from '@vinejs/vine'
import { campoTelefone } from '#validators/campos'

const texto = (max: number) => vine.string().trim().maxLength(max).optional().nullable()

/** POST /api/public/leads — formulário "Quero conhecer" da landing. */
export const leadValidator = vine.compile(
  vine.object({
    name: vine.string().trim().minLength(2).maxLength(120),
    phone: campoTelefone(),
    email: vine.string().trim().email().normalizeEmail().maxLength(160).optional().nullable(),
    specialty: texto(120),
    city: texto(120),
    message: texto(1000),
    source: texto(80),
    /** Isca para robô: escondido na página, gente não preenche. */
    website: vine.string().optional().nullable(),
  })
)

export const leadStatusValidator = vine.compile(
  vine.object({
    status: vine.enum(['novo', 'em_contato', 'cliente', 'descartado']),
  })
)

/** POST/PATCH /api/admin/plans — o formulário manda o plano inteiro. */
export const planValidator = vine.compile(
  vine.object({
    name: vine.string().trim().minLength(2).maxLength(80),
    description: texto(255),
    priceCents: vine.number().withoutDecimals().min(0).max(100_000_000),
    period: vine.enum(['mensal', 'anual']),
    priceNote: texto(120),
    features: vine.array(vine.string().trim().minLength(1).maxLength(160)).maxLength(30),
    highlighted: vine.boolean().optional(),
    isActive: vine.boolean().optional(),
    sortOrder: vine.number().withoutDecimals().min(0).max(999).optional(),
  })
)
