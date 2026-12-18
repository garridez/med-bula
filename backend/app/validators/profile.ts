import vine from '@vinejs/vine'
import { campoTelefone, campoUf, campoCrm, campoCnpj } from '#validators/campos'

/** Atualização do próprio perfil, campos que o médico/secretária pode editar. */
export const updateProfileValidator = vine.compile(
  vine.object({
    fullName: vine.string().trim().minLength(2).maxLength(150).optional(),
    phone: campoTelefone(),
    address: vine.string().trim().maxLength(300).optional().nullable(),
    crm: campoCrm(),
    crmUf: campoUf(),
    specialty: vine.string().trim().maxLength(120).optional().nullable(),
    /** Preço default da consulta, só doctor/admin edita; secretária não. */
    consultationPrice: vine.number().min(0).max(99999).optional().nullable(),
    signatureProvider: vine.string().trim().maxLength(30).optional().nullable(),
    /**
     * Especialidades da lista do CFM (códigos de utils/especialidades_cfm).
     * O controller confere o código, garante uma principal e sincroniza o
     * texto `specialty`.
     */
    especialidades: vine
      .array(
        vine.object({
          codigo: vine.string().trim().maxLength(60),
          rqe: vine
            .string()
            .trim()
            .regex(/^[0-9]{1,8}$/)
            .optional()
            .nullable(),
          principal: vine.boolean().optional(),
        })
      )
      .maxLength(5)
      .optional(),
    generalista: vine.boolean().optional(),
  })
)

/** Troca de senha. */
export const changePasswordValidator = vine.compile(
  vine.object({
    currentPassword: vine.string().minLength(1),
    newPassword: vine.string().minLength(6).maxLength(100),
  })
)

/** Edição de dados da clínica, só doctor (consultório) ou admin pode. */
export const updateClinicValidator = vine.compile(
  vine.object({
    name: vine.string().trim().minLength(2).maxLength(150).optional(),
    cnpj: campoCnpj(),
    phone: campoTelefone(),
    address: vine.string().trim().maxLength(300).optional().nullable(),
  })
)
