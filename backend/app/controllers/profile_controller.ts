import type { HttpContext } from '@adonisjs/core/http'
import hash from '@adonisjs/core/services/hash'
import {
  updateProfileValidator,
  changePasswordValidator,
} from '#validators/profile'
import {
  ESPECIALIDADES_CFM,
  especialidadePorCodigo,
  especialidadePrincipal,
} from '#utils/especialidades_cfm'

export default class ProfileController {
  /**
   * GET /api/profile/me, retorna dados do usuário logado com extensão
   * (preço da consulta, endereço, CPF mesmo que mascarado, plano da clínica).
   */
  async me({ auth }: HttpContext) {
    const user = auth.getUserOrFail()
    await user.load('clinic')
    return {
      data: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        role: user.role,
        cpf: user.cpf, // bate com o cert; read-only no front
        phone: user.phone,
        address: user.address,
        crm: user.crm,
        crmUf: user.crmUf,
        crmVerificadoEm: user.crmVerificadoEm,
        crmVerificacaoFonte: user.crmVerificacaoFonte,
        senhaTemporaria: !!user.senhaTemporariaAte,
        specialty: user.specialty,
        especialidades: (user.especialidades ?? []).map((e) => ({
          ...e,
          nome: especialidadePorCodigo(e.codigo)?.nome ?? e.codigo,
        })),
        generalista: !!user.generalista,
        // Médico que ainda não disse a especialidade: a tela pergunta.
        especialidadeInformada: user.role !== 'doctor' || !!user.generalista || (user.especialidades ?? []).length > 0,
        especialidadePrincipal: especialidadePrincipal(user).nome,
        consultationPrice: user.consultationPrice,
        signatureProvider: user.signatureProvider,
        clinic: user.clinic
          ? {
              id: user.clinic.id,
              name: user.clinic.name,
              plan: user.clinic.plan,
              cnpj: user.clinic.cnpj,
              phone: user.clinic.phone,
              address: user.clinic.address,
            }
          : null,
      },
    }
  }

  /**
   * PATCH /api/profile/me, médico atualiza próprio perfil.
   * Secretárias não podem editar consultationPrice nem dados clínicos.
   */
  async update({ request, auth, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const data = await request.validateUsing(updateProfileValidator)

    // Secretária não edita preço de consulta, CRM, especialidade, signatureProvider
    if (user.role === 'secretary') {
      delete data.consultationPrice
      delete data.crm
      delete data.crmUf
      delete data.specialty
      delete data.signatureProvider
    }
    // Especialidade estruturada é só do médico.
    const { especialidades, generalista, ...resto } = data
    if (user.role === 'doctor' && (especialidades !== undefined || generalista !== undefined)) {
      if (generalista === true) {
        user.generalista = true
        user.especialidades = null
        user.specialty = null
      } else if (especialidades !== undefined) {
        const vistos = new Set<string>()
        const lista = []
        for (const e of especialidades) {
          if (!especialidadePorCodigo(e.codigo)) {
            return response.unprocessableEntity({ error: 'Especialidade fora da lista do CFM.' })
          }
          if (vistos.has(e.codigo)) continue
          vistos.add(e.codigo)
          lista.push({ codigo: e.codigo, rqe: e.rqe || null, principal: !!e.principal })
        }
        // Exatamente uma principal: a marcada, ou a primeira.
        const idx = Math.max(0, lista.findIndex((e) => e.principal))
        lista.forEach((e, i) => (e.principal = i === idx))
        user.especialidades = lista.length ? lista : null
        user.generalista = false
        // O texto antigo acompanha a principal (PDFs e histórico usam `specialty`).
        user.specialty = lista.length ? especialidadePorCodigo(lista[idx].codigo)!.nome : null
      } else if (generalista === false) {
        user.generalista = false
      }
      delete (resto as any).specialty
    }

    // Médico em clínica (não consultório) também não edita o próprio preço
    // o admin da clínica que define. Em consultório, o médico configura.
    if (user.role === 'doctor') {
      await user.load('clinic')
      if (user.clinic?.plan === 'clinica') {
        delete data.consultationPrice
      }
    }

    user.merge(resto as any)
    await user.save()
    return this.me({ auth } as HttpContext)
  }

  /** GET /api/especialidades, lista do CFM para a tela de perfil. */
  async especialidades() {
    return { data: ESPECIALIDADES_CFM }
  }

  /**
   * POST /api/profile/password, troca de senha.
   */
  async changePassword({ request, auth, response }: HttpContext) {
    const { currentPassword, newPassword } =
      await request.validateUsing(changePasswordValidator)
    const user = auth.getUserOrFail()

    const match = await hash.verify(user.password, currentPassword)
    if (!match) {
      return response.badRequest({ error: 'Senha atual incorreta' })
    }

    if (newPassword === currentPassword) {
      return response.badRequest({ error: 'A nova senha precisa ser diferente da atual.' })
    }

    user.password = newPassword
    // Senha redefinida pelo super admin deixa de ser temporária aqui.
    user.senhaTemporariaAte = null
    await user.save()
    return { ok: true }
  }
}
