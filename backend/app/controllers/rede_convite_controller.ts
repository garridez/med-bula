import { lerConfiguracao } from '#services/configuracoes'
import { recusarConvite } from '#services/rede/convite_massa'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import type { HttpContext } from '@adonisjs/core/http'
import User from '#models/user'
import { cadastroConviteValidator } from '#validators/rede'
import { especialidadePorCodigo } from '#utils/especialidades_cfm'
import { comoAtor, precosVigentes, responderErro, RedeErro } from '#services/rede/comum'
import { hashToken, situacaoDoConvite, tokenComFormato } from '#services/rede/convites'

/**
 * Link do convite (público, sem login): o médico avulso confere os dados e
 * cria a conta dele no med.bula, já no plano portal (só atende a demanda do
 * bula). Quem já usa o med.bula entra com o login de sempre e ativa a rede
 * pelo painel (POST /api/rede/entrar com o token do convite).
 */

function celularFormatado(v: string | null): string | null {
  const d = v && v.length === 13 && v.startsWith('55') ? v.slice(2) : v
  if (!d || d.length !== 11) return null
  return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`
}

/** Especialidades válidas, sem repetição, com exatamente uma principal. */
export function normalizarEspecialidades(lista: Array<{ codigo: string; rqe?: string | null; principal: boolean }> | undefined) {
  const vistos = new Set<string>()
  const saida: Array<{ codigo: string; rqe: string | null; principal: boolean }> = []
  for (const e of lista ?? []) {
    if (!especialidadePorCodigo(e.codigo)) throw new RedeErro(422, 'Especialidade fora da lista do CFM.')
    if (vistos.has(e.codigo)) continue
    vistos.add(e.codigo)
    saida.push({ codigo: e.codigo, rqe: e.rqe || null, principal: !!e.principal })
  }
  const idx = Math.max(0, saida.findIndex((e) => e.principal))
  saida.forEach((e, i) => (e.principal = i === idx))
  return saida
}

export default class RedeConviteController {
  /** GET /api/public/rede/convites/:token */
  /**
   * POST /api/public/rede/convites/:token/recusar ("Não quero receber").
   * É POST de propósito: abrir o link (ou a prévia dele) não recusa nada.
   */
  async recusar({ params, response }: HttpContext) {
    if (!tokenComFormato(params.token)) return response.notFound({ error: 'Convite não encontrado.' })
    const ok = await recusarConvite(params.token)
    if (!ok) return response.notFound({ error: 'Convite não encontrado.' })
    return { ok: true }
  }

  async mostrar({ params, response }: HttpContext) {
    if (!tokenComFormato(params.token)) return response.notFound({ error: 'Convite não encontrado.' })
    const c = await db.from('tele_convites').where('token_hash', hashToken(params.token)).first()
    if (!c) return response.notFound({ error: 'Convite não encontrado. Peça um link novo a quem convidou você.' })

    const rede = await lerConfiguracao('tele.rede')
    const situacao = situacaoDoConvite(c)
    if (situacao === 'pendente' && !c.aberto_em) {
      await db.from('tele_convites').where('id', c.id).whereNull('aberto_em').update({ aberto_em: DateTime.now().toSQL() })
    }
    const jaTemConta = !!(
      await db
        .from('users')
        .where((q) => {
          q.where((w) => w.where('crm', c.crm).where('crm_uf', c.crm_uf).where('role', 'doctor'))
          if (c.email) q.orWhere('email', c.email)
        })
        .select('id')
        .first()
    )
    return {
      data: {
        situacao,
        nome: c.nome,
        crm: c.crm,
        crmUf: c.crm_uf,
        email: c.email,
        celular: celularFormatado(c.celular),
        jaTemConta,
        expiraEm: new Date(c.expira_em).toISOString(),
        recusado: !!c.recusado_em,
        // O que o médico recebe por atendimento (a taxa é do paciente, à parte).
        // Modalidade fechada ao paciente não entra na promessa do convite.
        honorarios: Object.fromEntries(
          Object.entries(await precosVigentes()).map(([k, p]) => [
            k,
            p && (k === 'video' ? rede.videoAberto : rede.escritaAberta) ? p.honorarioCentavos : null,
          ])
        ),
      },
    }
  }

  /** POST /api/public/rede/convites/:token/cadastro */
  async cadastrar(ctx: HttpContext) {
    const { params, request, response } = ctx
    if (!tokenComFormato(params.token)) return response.notFound({ error: 'Convite não encontrado.' })
    const d = await request.validateUsing(cadastroConviteValidator)
    const faltando = (campo: string, msg: string) =>
      response.unprocessableEntity({ errors: [{ field: campo, message: msg }] })
    if (!d.cpf) return faltando('cpf', 'Informe o seu CPF: o Pix do honorário vai para uma chave no seu CPF.')
    if (!d.crm || !d.crmUf) return faltando('crm', 'Informe o CRM e a UF.')
    if (!d.celular || d.celular.length !== 11) return faltando('celular', 'Informe o seu celular com DDD (é por ele que chegam os pedidos).')

    try {
      const especialidades = d.generalista ? [] : normalizarEspecialidades(d.especialidades)
      if (!d.generalista && especialidades.length === 0) {
        return faltando('especialidades', 'Escolha a sua especialidade, ou marque que atende como generalista.')
      }
      const principal = especialidades.find((e) => e.principal)

      const user = await db.transaction(async (trx) => {
        const c = (
          await trx.rawQuery(`SELECT * FROM tele_convites WHERE token_hash = ? FOR UPDATE`, [hashToken(params.token)])
        ).rows[0]
        if (!c) throw new RedeErro(404, 'Convite não encontrado. Peça um link novo a quem convidou você.')
        const situacao = situacaoDoConvite(c)
        if (situacao === 'usado') throw new RedeErro(409, 'Este convite já foi usado. Entre com o seu e-mail e senha.', 'CONVITE_USADO')
        if (situacao === 'expirado') throw new RedeErro(410, 'Este convite venceu. Peça um link novo a quem convidou você.', 'CONVITE_VENCIDO')
        // O convite é pessoal (curadoria): o CRM é o que o admin convidou.
        if (String(d.crm).replace(/\D+/g, '') !== String(c.crm).replace(/\D+/g, '') || d.crmUf !== c.crm_uf) {
          throw new RedeErro(422, `Este convite é do CRM ${c.crm}/${c.crm_uf}. Se o número está errado, peça um convite novo.`, 'CRM_DO_CONVITE')
        }

        if (await trx.from('users').where('email', d.email).first()) {
          throw new RedeErro(409, 'Este e-mail já tem conta no med.bula. Entre com ele para ativar o atendimento.', 'EMAIL_EM_USO')
        }
        const mesmoCrm = await trx
          .from('users')
          .where('role', 'doctor')
          .where('crm', d.crm!)
          .where('crm_uf', d.crmUf!)
          .first()
        if (mesmoCrm) {
          throw new RedeErro(409, 'Já existe uma conta com este CRM. Entre com o e-mail dela ou fale com o suporte.', 'CRM_EM_USO')
        }

        const agora = DateTime.now().toSQL()
        const clinica = (
          await trx.rawQuery(
            `INSERT INTO clinics (name, plan, primary_color, is_active, subscription_status, subscription_started_at, created_at, updated_at)
             VALUES (?, 'portal', '#e53935', true, 'active', ?, ?, ?) RETURNING id`,
            [d.nome, agora, agora, agora]
          )
        ).rows[0]

        const novo = await User.create(
          {
            clinicId: clinica.id,
            role: 'doctor',
            fullName: d.nome,
            email: d.email,
            password: d.senha,
            phone: d.celular,
            cpf: d.cpf,
            crm: d.crm,
            crmUf: d.crmUf,
            especialidades: especialidades.length ? especialidades : null,
            generalista: !!d.generalista,
            specialty: principal ? especialidadePorCodigo(principal.codigo)!.nome : null,
            signatureProvider: 'vidaas',
            isActive: true,
            lastLoginAt: DateTime.now(),
          } as any,
          { client: trx }
        )

        await comoAtor(trx, 'medico', novo.id)
        await trx.rawQuery(
          `INSERT INTO tele_medicos (user_id, clinic_id, convite_id, status) VALUES (?, ?, ?, 'cadastro')`,
          [novo.id, clinica.id, c.id]
        )
        await trx.rawQuery(
          `UPDATE tele_convites SET user_id = ?, aberto_em = COALESCE(aberto_em, now()) WHERE id = ?`,
          [novo.id, c.id]
        )
        return novo
      })

      await user.load('clinic')
      const token = await User.accessTokens.create(user, ['*'], { name: 'web', expiresIn: '30 days' })
      return response.created({
        token: token.value!.release(),
        expiresAt: token.expiresAt,
        user: { ...user.serialize(), clinic: user.clinic ? user.clinic.serialize() : null },
      })
    } catch (e) {
      return responderErro(ctx, e)
    }
  }
}
