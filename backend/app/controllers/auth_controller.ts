import { DateTime } from 'luxon'
import vine from '@vinejs/vine'
import type { HttpContext } from '@adonisjs/core/http'
import User from '#models/user'
import { ipDe } from '#services/rede/comum'
import { falhas, limpar, registrarFalha } from '#services/tentativas'

/** Força bruta: 8 senhas erradas por e-mail ou 40 por IP em 15 minutos. */
const JANELA_MS = 15 * 60_000
const POR_EMAIL = 8
const POR_IP = 40

const loginValidator = vine.compile(
  vine.object({
    email: vine.string().email().normalizeEmail(),
    password: vine.string().minLength(6),
  })
)

export default class AuthController {
  /**
   * POST /api/auth/login
   */
  async login({ request, response }: HttpContext) {
    const { email, password } = await request.validateUsing(loginValidator)
    const chaveEmail = email.toLowerCase()
    const ip = ipDe(request)
    if (falhas('login-email', chaveEmail) >= POR_EMAIL || falhas('login-ip', ip) >= POR_IP) {
      return response.tooManyRequests({
        code: 'MUITAS_TENTATIVAS',
        error: 'Muitas tentativas de entrar. Espere 15 minutos ou peça uma senha nova ao suporte do med.bula.',
      })
    }

    let user: User
    try {
      user = await User.verifyCredentials(email, password)
    } catch {
      registrarFalha('login-email', chaveEmail, JANELA_MS)
      registrarFalha('login-ip', ip, JANELA_MS)
      return response.unauthorized({ error: 'E-mail ou senha incorretos.' })
    }
    limpar('login-email', chaveEmail)

    if (!user.isActive) {
      return response.forbidden({ error: 'Usuário inativo' })
    }
    if (user.senhaTemporariaAte && user.senhaTemporariaAte < DateTime.now()) {
      return response.forbidden({
        error: 'A senha temporária venceu. Peça uma nova ao suporte do med.bula.',
        code: 'SENHA_TEMPORARIA_VENCIDA',
      })
    }

    user.lastLoginAt = DateTime.now()
    await user.save()
    if (user.clinicId) await user.load('clinic')

    const token = await User.accessTokens.create(user, ['*'], {
      name: 'web',
      expiresIn: '30 days',
    })

    return response.ok({
      token: token.value!.release(),
      expiresAt: token.expiresAt,
      user: {
        ...user.serialize(),
        clinic: user.clinic ? user.clinic.serialize() : null,
      },
    })
  }

  /**
   * GET /api/auth/me
   */
  async me({ auth, response }: HttpContext) {
    const user = auth.getUserOrFail()
    if (user.clinicId) await user.load('clinic')
    return response.ok({
      user: {
        ...user.serialize(),
        clinic: user.clinic ? user.clinic.serialize() : null,
      },
    })
  }

  /**
   * POST /api/auth/logout
   */
  async logout({ auth, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const token = auth.user!.currentAccessToken
    if (token) {
      await User.accessTokens.delete(user, token.identifier)
    }
    return response.ok({ ok: true })
  }
}
