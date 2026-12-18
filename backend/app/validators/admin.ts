import vine from '@vinejs/vine'
import { campoCpf, campoTelefone, campoUf, campoCrm, campoCnpj } from '#validators/campos'

/**
 * Cria clínica + gestor inicial em uma chamada só.
 * Se plan='consultorio': initialUser.role = 'doctor' (com CRM obrigatório).
 * Se plan='clinica': initialUser.role = 'admin'.
 */
export const createClinicValidator = vine.compile(
  vine.object({
    clinic: vine.object({
      name: vine.string().trim().minLength(2),
      cnpj: campoCnpj(),
      phone: campoTelefone(),
      address: vine.string().trim().optional().nullable(),
      plan: vine.enum(['consultorio', 'clinica']),
      monthlyFee: vine.number().min(0).optional().nullable(),
      subscriptionStatus: vine
        .enum(['active', 'past_due', 'cancelled', 'trial'])
        .optional(),
    }),
    initialUser: vine.object({
      fullName: vine.string().trim().minLength(2),
      email: vine.string().email().normalizeEmail(),
      password: vine.string().minLength(6).maxLength(72),
      phone: campoTelefone(),
      cpf: campoCpf(),
      crm: campoCrm(),
      crmUf: campoUf(),
      specialty: vine.string().trim().optional().nullable(),
      consultationPrice: vine.number().positive().optional().nullable(),
    }),
  })
)

export const updateClinicValidator = vine.compile(
  vine.object({
    name: vine.string().trim().minLength(2).optional(),
    cnpj: campoCnpj(),
    phone: campoTelefone(),
    address: vine.string().trim().optional().nullable(),
    plan: vine.enum(['consultorio', 'clinica']).optional(),
    monthlyFee: vine.number().min(0).optional().nullable(),
    subscriptionStatus: vine
      .enum(['active', 'past_due', 'cancelled', 'trial'])
      .optional(),
    isActive: vine.boolean().optional(),
  })
)

export const impersonateValidator = vine.compile(
  vine.object({
    userId: vine.number().positive(),
  })
)

/**
 * Super admin edita um usuário (pages/admin/usuarios/[id].vue). Papel
 * super_admin não se cria nem se tira por aqui.
 */
export const updateUserAdminValidator = vine.compile(
  vine.object({
    fullName: vine.string().trim().minLength(2).maxLength(200).optional(),
    email: vine.string().trim().email().normalizeEmail().maxLength(254).optional(),
    phone: campoTelefone(),
    cpf: campoCpf(),
    address: vine.string().trim().maxLength(300).optional().nullable(),
    crm: campoCrm(),
    crmUf: campoUf(),
    specialty: vine.string().trim().maxLength(120).optional().nullable(),
    role: vine.enum(['admin', 'doctor', 'secretary']).optional(),
    isActive: vine.boolean().optional(),
  })
)

export const verificarCrmValidator = vine.compile(
  vine.object({
    fonte: vine.enum(['manual', 'cfm']),
    observacao: vine.string().trim().maxLength(500).optional(),
  })
)

export const removerVerificacaoCrmValidator = vine.compile(
  vine.object({
    motivo: vine.string().trim().maxLength(500).optional(),
  })
)
