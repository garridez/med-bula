import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import type { HttpContext } from '@adonisjs/core/http'
import Clinic from '#models/clinic'
import User from '#models/user'
import {
  createClinicValidator,
  updateClinicValidator,
  impersonateValidator,
  updateUserAdminValidator,
  verificarCrmValidator,
  removerVerificacaoCrmValidator,
} from '#validators/admin'
import { registrarAuditoria, auditoriaDoUsuario } from '#services/admin/auditoria'
import { cfmConfigurado } from '#services/crm/cfm_client'
import {
  VerificacaoErro,
  removerVerificacao,
  verificarManual,
  verificarPeloCfm,
} from '#services/crm/verificacao'
import { gerarSenhaTemporaria } from '#utils/senha'

/** Validade da senha temporária gerada pelo super admin. */
const DIAS_SENHA_TEMPORARIA = 7

/** Campos que o super admin edita em um usuário, e como aparecem na auditoria. */
const CAMPOS_USUARIO = [
  'fullName',
  'email',
  'phone',
  'cpf',
  'address',
  'crm',
  'crmUf',
  'specialty',
  'role',
  'isActive',
] as const

async function revogarSessoes(userId: number, client: any = db) {
  await client.from('auth_access_tokens').where('tokenable_id', userId).delete()
}

/**
 * Drop 5e, Painel do super_admin (dono do SaaS).
 *
 * Permissão: TODAS as rotas exigem role=super_admin (gate no router).
 *
 * Features:
 *  - CRUD de clínicas + criar gestor inicial atomicamente
 *  - Personificar qualquer user pra dar suporte/teste
 *  - Métricas globais
 */
export default class AdminController {
  // ============================================================
  // CLÍNICAS
  // ============================================================

  /**
   * GET /api/admin/clinics?q=&status=&plan=
   * Lista todas as clínicas com contagem de usuários e ações.
   */
  async listClinics({ request }: HttpContext) {
    const q = (request.input('q') as string)?.trim()
    const status = request.input('status') as string | undefined
    const plan = request.input('plan') as string | undefined

    const query = Clinic.query().orderBy('created_at', 'desc')
    if (q) {
      query.where((b) =>
        b.whereILike('name', `%${q}%`).orWhereILike('cnpj', `%${q}%`)
      )
    }
    if (status) query.where('subscription_status', status)
    if (plan) query.where('plan', plan)

    const clinics = await query

    // Counts em uma query só pra evitar N+1
    const counts: any[] = await db
      .from('users')
      .select('clinic_id', 'role')
      .count('* as total')
      .whereIn(
        'clinic_id',
        clinics.map((c) => c.id)
      )
      .where('is_active', true)
      .groupBy('clinic_id', 'role')
    const countMap = new Map<number, Record<string, number>>()
    for (const row of counts) {
      const cur = countMap.get(row.clinic_id) ?? {}
      cur[row.role] = Number(row.total)
      countMap.set(row.clinic_id, cur)
    }

    return {
      data: clinics.map((c) => ({
        ...c.serialize(),
        counts: countMap.get(c.id) ?? {},
      })),
    }
  }

  /**
   * GET /api/admin/clinics/:id
   * Detalhes da clínica + lista de usuários.
   */
  async showClinic({ params, response }: HttpContext) {
    const clinic = await Clinic.find(params.id)
    if (!clinic) return response.notFound({ error: 'Clínica não encontrada' })

    const users = await User.query()
      .where('clinic_id', clinic.id)
      .orderBy('role', 'asc')
      .orderBy('full_name', 'asc')

    return { data: { ...clinic.serialize(), users } }
  }

  /**
   * POST /api/admin/clinics
   * Cria clínica + gestor inicial em transação atômica.
   *
   * Se plan='consultorio': gestor = doctor (CRM obrigatório na prática,
   *   mas não forçado no validator pra permitir cadastro provisório)
   * Se plan='clinica': gestor = admin
   */
  async createClinic({ request, response }: HttpContext) {
    const data = await request.validateUsing(createClinicValidator)

    // No plano consultório o gestor é o médico: sem CRM ele não assina documento.
    if (data.clinic.plan === 'consultorio' && (!data.initialUser.crm || !data.initialUser.crmUf)) {
      return response.unprocessableEntity({ error: 'Informe o CRM e a UF do médico.' })
    }

    // Email globalmente único
    const dup = await User.findBy('email', data.initialUser.email)
    if (dup) {
      return response.conflict({ error: 'Email já em uso por outro usuário' })
    }

    const trx = await db.transaction()
    try {
      const clinic = await Clinic.create(
        {
          name: data.clinic.name,
          cnpj: data.clinic.cnpj ?? null,
          phone: data.clinic.phone ?? null,
          address: data.clinic.address ?? null,
          plan: data.clinic.plan,
          primaryColor: '#e53935',
          monthlyFee: data.clinic.monthlyFee ?? null,
          subscriptionStatus: data.clinic.subscriptionStatus ?? 'active',
          subscriptionStartedAt: DateTime.now(),
          isActive: true,
        } as any,
        { client: trx }
      )

      const role = data.clinic.plan === 'consultorio' ? 'doctor' : 'admin'
      const user = await User.create(
        {
          clinicId: clinic.id,
          role,
          fullName: data.initialUser.fullName,
          email: data.initialUser.email,
          password: data.initialUser.password,
          phone: data.initialUser.phone ?? null,
          cpf: data.initialUser.cpf ?? null,
          crm: role === 'doctor' ? data.initialUser.crm ?? null : null,
          crmUf: role === 'doctor' ? data.initialUser.crmUf ?? null : null,
          specialty: role === 'doctor' ? data.initialUser.specialty ?? null : null,
          consultationPrice:
            role === 'doctor' ? data.initialUser.consultationPrice ?? null : null,
          signatureProvider: role === 'doctor' ? 'vidaas' : null,
          isActive: true,
        } as any,
        { client: trx }
      )

      await trx.commit()

      return response.created({ data: { clinic, user } })
    } catch (err) {
      await trx.rollback()
      throw err
    }
  }

  /**
   * PATCH /api/admin/clinics/:id
   */
  async updateClinic({ params, request, response }: HttpContext) {
    const clinic = await Clinic.find(params.id)
    if (!clinic) return response.notFound({ error: 'Clínica não encontrada' })

    const data = await request.validateUsing(updateClinicValidator)
    clinic.merge(data as any)
    await clinic.save()

    return { data: clinic }
  }

  /**
   * DELETE /api/admin/clinics/:id
   * Soft delete: marca isActive=false (e subscription cancelled).
   */
  async destroyClinic({ params, response }: HttpContext) {
    const clinic = await Clinic.find(params.id)
    if (!clinic) return response.notFound({ error: 'Clínica não encontrada' })

    clinic.isActive = false
    clinic.subscriptionStatus = 'cancelled'
    clinic.nextBillingAt = null
    await clinic.save()

    // Desativa todos os usuários da clínica também
    await User.query()
      .where('clinic_id', clinic.id)
      .update({ is_active: false } as any)

    return { ok: true }
  }

  // ============================================================
  // PERSONIFICAR
  // ============================================================

  /**
   * POST /api/admin/impersonate
   * Body: { userId }
   *
   * Gera um access token pra agir como aquele user. O super_admin
   * recebe o token e o frontend o usa como se fosse um login normal.
   * Pra "voltar", basta fazer logout + login como super_admin de novo.
   *
   * Audit trail mínimo: log no servidor.
   */
  async impersonate({ request, auth, response }: HttpContext) {
    const me = auth.getUserOrFail()
    const { userId } = await request.validateUsing(impersonateValidator)

    const target = await User.find(userId)
    if (!target) return response.notFound({ error: 'Usuário não encontrado' })
    if (!target.isActive) {
      return response.badRequest({ error: 'Usuário está inativo' })
    }
    if (target.id === me.id) {
      return response.badRequest({ error: 'Não personifique a si mesmo' })
    }
    if (target.clinicId) await target.load('clinic')

    const token = await User.accessTokens.create(target, ['*'], {
      name: `impersonate:${me.id}`,
      expiresIn: '1 day',
    })

    console.log(
      `[IMPERSONATE] super_admin ${me.id} (${me.email}) -> user ${target.id} (${target.email})`
    )
    await registrarAuditoria({
      adminId: me.id,
      alvoUserId: target.id,
      acao: 'personificar',
      detalhes: { email: target.email, role: target.role },
      ip: request.ip(),
    })

    return response.ok({
      token: token.value!.release(),
      expiresAt: token.expiresAt,
      user: {
        ...target.serialize(),
        clinic: target.clinic ? target.clinic.serialize() : null,
      },
      impersonatedBy: { id: me.id, email: me.email },
    })
  }

  // ============================================================
  // USUÁRIOS (editar, redefinir senha, verificar CRM)
  // ============================================================

  /**
   * GET /api/admin/users/:id
   * Cadastro completo, verificação do CRM, sessões abertas e o que o super
   * admin já fez com este usuário.
   */
  async showUser({ params, response }: HttpContext) {
    const user = await User.find(params.id)
    if (!user) return response.notFound({ error: 'Usuário não encontrado' })
    if (user.clinicId) await user.load('clinic')

    const verificador = user.crmVerificadoPor ? await User.find(user.crmVerificadoPor) : null
    const sessoes = await db
      .from('auth_access_tokens')
      .where('tokenable_id', user.id)
      .where((q) => q.whereNull('expires_at').orWhere('expires_at', '>', DateTime.now().toSQL()!))
      .count('* as total')
      .first()

    return {
      data: {
        ...user.serialize(),
        clinic: user.clinic ? user.clinic.serialize() : null,
        crmVerificadoPorNome: verificador?.fullName ?? null,
        sessoesAbertas: Number(sessoes?.total ?? 0),
        auditoria: await auditoriaDoUsuario(user.id),
        cfmConfigurado: cfmConfigurado(),
      },
    }
  }

  /**
   * PATCH /api/admin/users/:id
   * Mudar CRM ou UF apaga a verificação (trigger da 0030). Mudar e-mail,
   * papel ou desativar derruba as sessões abertas do usuário.
   */
  async updateUser(ctx: HttpContext) {
    const { params, request, auth, response } = ctx
    const me = auth.getUserOrFail()
    const user = await User.find(params.id)
    if (!user) return response.notFound({ error: 'Usuário não encontrado' })

    const data = (await request.validateUsing(updateUserAdminValidator)) as Record<string, any>

    if (user.role === 'super_admin' && data.role !== undefined && data.role !== user.role) {
      return response.unprocessableEntity({ error: 'O papel de super admin não muda por aqui.' })
    }
    if (user.id === me.id && data.isActive === false) {
      return response.unprocessableEntity({ error: 'Você não pode desativar a sua própria conta.' })
    }

    const antes: Record<string, unknown> = {}
    const depois: Record<string, unknown> = {}
    for (const campo of CAMPOS_USUARIO) {
      if (data[campo] === undefined) continue
      const novo = data[campo] ?? null
      const velho = (user as any)[campo] ?? null
      if (novo !== velho) {
        antes[campo] = velho
        depois[campo] = novo
      }
    }
    if (!Object.keys(depois).length) return this.showUser(ctx)

    if (depois.email) {
      const dup = await User.query()
        .whereRaw('lower(email) = ?', [String(depois.email).toLowerCase()])
        .whereNot('id', user.id)
        .first()
      if (dup) return response.conflict({ error: 'Esse e-mail já é de outro usuário.' })
    }

    const crmMudou = 'crm' in depois || 'crmUf' in depois
    const apagaVerificacao = crmMudou && !!user.crmVerificadoEm
    const revogar =
      user.id !== me.id && ('email' in depois || 'role' in depois || depois.isActive === false)

    // CPF não vai inteiro para a auditoria.
    if ('cpf' in depois) {
      antes.cpf = antes.cpf ? 'preenchido' : null
      depois.cpf = depois.cpf ? 'alterado' : null
    }

    await db.transaction(async (trx) => {
      user.useTransaction(trx)
      for (const campo of Object.keys(depois)) (user as any)[campo] = data[campo] ?? null
      await user.save()
      if (revogar) await revogarSessoes(user.id, trx)
      await registrarAuditoria(
        {
          adminId: me.id,
          alvoUserId: user.id,
          acao: 'editar_usuario',
          detalhes: {
            antes,
            depois,
            ...(apagaVerificacao ? { verificacaoCrmApagada: true } : {}),
            ...(revogar ? { sessoesEncerradas: true } : {}),
          },
          ip: request.ip(),
        },
        trx
      )
    })

    return this.showUser(ctx)
  }

  /**
   * POST /api/admin/users/:id/password
   * Gera uma senha temporária (mostrada uma vez, nunca gravada em claro nem
   * na auditoria), derruba as sessões e obriga a troca no próximo login.
   */
  async resetPassword({ params, request, auth, response }: HttpContext) {
    const me = auth.getUserOrFail()
    const user = await User.find(params.id)
    if (!user) return response.notFound({ error: 'Usuário não encontrado' })
    if (user.id === me.id) {
      return response.unprocessableEntity({ error: 'Para trocar a sua senha, use Configurações.' })
    }
    if (!user.isActive) {
      return response.unprocessableEntity({ error: 'Usuário inativo: ative antes de redefinir a senha.' })
    }

    const senha = gerarSenhaTemporaria()
    const validaAte = DateTime.now().plus({ days: DIAS_SENHA_TEMPORARIA })

    await db.transaction(async (trx) => {
      user.useTransaction(trx)
      user.password = senha
      user.senhaTemporariaAte = validaAte
      await user.save()
      await revogarSessoes(user.id, trx)
      await registrarAuditoria(
        {
          adminId: me.id,
          alvoUserId: user.id,
          acao: 'redefinir_senha',
          detalhes: { validaAte: validaAte.toISO() },
          ip: request.ip(),
        },
        trx
      )
    })

    return response.ok({ senhaTemporaria: senha, validaAte: validaAte.toISO() })
  }

  /**
   * POST /api/admin/users/:id/crm/verificacao
   * Body: { fonte: 'manual', observacao } ou { fonte: 'cfm' }
   */
  async verifyCrm(ctx: HttpContext) {
    const { params, request, auth, response } = ctx
    const me = auth.getUserOrFail()
    const user = await User.find(params.id)
    if (!user) return response.notFound({ error: 'Usuário não encontrado' })
    const { fonte, observacao } = await request.validateUsing(verificarCrmValidator)

    try {
      if (fonte === 'manual') {
        await verificarManual(user, me, observacao ?? '', request.ip())
      } else {
        const r = await verificarPeloCfm(user, me, request.ip())
        if (!r.verificado) {
          return response.unprocessableEntity({ error: r.motivo, code: 'CRM_NAO_CONFERE', cfm: r.dados })
        }
      }
    } catch (err) {
      if (err instanceof VerificacaoErro) {
        return response.status(err.status).send({ error: err.message, ...err.extra })
      }
      throw err
    }
    return this.showUser(ctx)
  }

  /**
   * DELETE /api/admin/users/:id/crm/verificacao
   */
  async removeCrmVerification(ctx: HttpContext) {
    const { params, request, auth, response } = ctx
    const me = auth.getUserOrFail()
    const user = await User.find(params.id)
    if (!user) return response.notFound({ error: 'Usuário não encontrado' })
    const { motivo } = await request.validateUsing(removerVerificacaoCrmValidator)
    await removerVerificacao(user, me, motivo ?? '', request.ip())
    return this.showUser(ctx)
  }

  // ============================================================
  // MÉTRICAS
  // ============================================================

  /**
   * GET /api/admin/metrics
   * Dashboard agregado pro super_admin.
   */
  async metrics() {
    const now = DateTime.now()
    const thisMonthStart = now.startOf('month')
    const lastMonthStart = now.minus({ months: 1 }).startOf('month')
    const lastMonthEnd = thisMonthStart.minus({ seconds: 1 })

    const clinics = await Clinic.query().where('is_active', true)
    const totalClinics = clinics.length
    const byStatus = {
      active: 0,
      past_due: 0,
      cancelled: 0,
      trial: 0,
    } as Record<string, number>
    const byPlan = { consultorio: 0, clinica: 0 } as Record<string, number>
    let mrr = 0
    for (const c of clinics) {
      byStatus[c.subscriptionStatus] = (byStatus[c.subscriptionStatus] ?? 0) + 1
      byPlan[c.plan] = (byPlan[c.plan] ?? 0) + 1
      if (c.subscriptionStatus === 'active' && c.monthlyFee) {
        mrr += Number(c.monthlyFee)
      }
    }

    // Novas clínicas este mês e mês passado
    const newThisMonth = await Clinic.query()
      .where('created_at', '>=', thisMonthStart.toJSDate() as any)
      .count('* as total')
      .first()
    const newLastMonth = await Clinic.query()
      .whereBetween('created_at', [
        lastMonthStart.toJSDate() as any,
        lastMonthEnd.toJSDate() as any,
      ])
      .count('* as total')
      .first()

    // Churn, clínicas canceladas no mês
    const churnThisMonth = await Clinic.query()
      .where('subscription_status', 'cancelled')
      .where('updated_at', '>=', thisMonthStart.toJSDate() as any)
      .count('* as total')
      .first()

    return {
      totalClinics,
      byStatus,
      byPlan,
      mrr,
      newThisMonth: Number(newThisMonth?.$extras.total ?? 0),
      newLastMonth: Number(newLastMonth?.$extras.total ?? 0),
      churnThisMonth: Number(churnThisMonth?.$extras.total ?? 0),
    }
  }
}
