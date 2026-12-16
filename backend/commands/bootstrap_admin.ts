import { BaseCommand } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'
import env from '#start/env'

/**
 * Cria o primeiro super_admin de um ambiente novo (produção).
 *
 * Lê SUPER_ADMIN_EMAIL e SUPER_ADMIN_PASSWORD do ambiente. Não tem
 * fallback nem senha padrão: se faltar alguma, falha.
 *
 * Idempotente: se o e-mail já existe como super_admin, não altera nada
 * (nem a senha) — então pode ficar no entrypoint. Em produção a senha
 * inicial vem do segredo med-bula/super-admin; troque no primeiro login.
 *
 *   node ace bootstrap:admin
 */
export default class BootstrapAdmin extends BaseCommand {
  static commandName = 'bootstrap:admin'
  static description =
    'Cria o primeiro super_admin a partir de SUPER_ADMIN_EMAIL / SUPER_ADMIN_PASSWORD'

  static options: CommandOptions = {
    startApp: true,
  }

  async run() {
    const email = (env.get('SUPER_ADMIN_EMAIL') ?? '').trim().toLowerCase()
    const password = env.get('SUPER_ADMIN_PASSWORD') ?? ''
    const fullName = (env.get('SUPER_ADMIN_NAME') ?? '').trim() || 'Super Admin'

    if (!email || !password) {
      this.logger.error('Defina SUPER_ADMIN_EMAIL e SUPER_ADMIN_PASSWORD. Não há valor padrão.')
      this.exitCode = 1
      return
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      this.logger.error(`SUPER_ADMIN_EMAIL inválido: ${email}`)
      this.exitCode = 1
      return
    }

    const problema = fraquezaDaSenha(password, email)
    if (problema) {
      this.logger.error(`SUPER_ADMIN_PASSWORD recusada: ${problema}`)
      this.exitCode = 1
      return
    }

    const { default: User } = await import('#models/user')

    const existente = await User.findBy('email', email)
    if (existente) {
      if (existente.role !== 'super_admin') {
        this.logger.error(
          `${email} já existe com o papel "${existente.role}". Nada foi alterado — ` +
            'escolha outro e-mail para o super_admin.'
        )
        this.exitCode = 1
        return
      }
      this.logger.info(`super_admin ${email} já existe. Senha NÃO alterada.`)
      return
    }

    await User.create({
      clinicId: null,
      fullName,
      email,
      password, // o model faz o hash (scrypt) ao salvar
      role: 'super_admin',
      isActive: true,
    })

    this.logger.success(
      `super_admin ${email} criado. Troque essa senha no primeiro login.`
    )
  }
}

/** Devolve o motivo da recusa, ou null se a senha passa. */
function fraquezaDaSenha(senha: string, email: string): string | null {
  if (senha.length < 14) return 'precisa de pelo menos 14 caracteres'
  const baixa = senha.toLowerCase()
  if (baixa.includes('senha123') || baixa.includes('password') || baixa.includes('123456')) {
    return 'contém uma sequência óbvia'
  }
  const usuario = email.split('@')[0]
  if (usuario.length >= 4 && baixa.includes(usuario)) return 'contém o próprio e-mail'
  if (new Set(senha).size < 8) return 'tem caracteres repetidos demais'
  return null
}
