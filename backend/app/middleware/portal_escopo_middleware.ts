import db from '@adonisjs/lucid/services/db'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'

/**
 * Plano portal: o médico avulso usa o med.bula só para atender a demanda do
 * bula. A trava de verdade está no banco (gatilhos da 0040: consulta só com
 * origem bula, paciente só vindo da plataforma, clínica com um usuário só);
 * aqui a recusa sai com mensagem clara antes de chegar nele.
 *
 * Fica de fora: equipe (secretárias), convênios, dados da clínica, cadastro
 * e exclusão de paciente, consulta criada à mão, pagamento marcado à mão e
 * os números do SNCR (sem controlados na rede nesta fase).
 */
const NEGADAS: Array<[string, RegExp]> = [
  ['*', /^\/api\/users(\/|$)/],
  ['POST', /^\/api\/insurances(\/|$)/],
  ['PATCH', /^\/api\/insurances\//],
  ['DELETE', /^\/api\/insurances\//],
  ['*', /^\/api\/doctor-insurances\//],
  ['PATCH', /^\/api\/clinic\/me$/],
  ['POST', /^\/api\/patients$/],
  ['DELETE', /^\/api\/patients\//],
  ['POST', /^\/api\/appointments$/],
  ['DELETE', /^\/api\/appointments\//],
  ['*', /^\/api\/appointments\/[^/]+\/payment$/],
  ['*', /^\/api\/sncr(\/|$)/],
]

const MENSAGEM = 'No atendimento pela rede do bula, o med.bula serve só para os pacientes que chegam pelo bula.com.br. Para usar o consultório completo, fale com o suporte.'

export default class PortalEscopoMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    const user = ctx.auth.user
    if (!user || user.role !== 'doctor' || !user.clinicId) return next()
    const metodo = ctx.request.method()
    const caminho = ctx.request.url()
    const negada = NEGADAS.some(([m, re]) => (m === '*' || m === metodo) && re.test(caminho))
    if (!negada) return next()
    const plano = (await db.from('clinics').where('id', user.clinicId).select('plan').first())?.plan
    if (plano !== 'portal') return next()
    return ctx.response.forbidden({ error: MENSAGEM, code: 'PLANO_PORTAL' })
  }
}
