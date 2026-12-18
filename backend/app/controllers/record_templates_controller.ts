import type { HttpContext } from '@adonisjs/core/http'
import RecordTemplate from '#models/record_template'
import { salvarModeloValidator, modeloPadraoValidator } from '#validators/record_template'
import {
  BIBLIOTECA,
  LIMITES,
  ModeloInvalido,
  normalizarEstrutura,
  prontosParaEspecialidades,
  modeloPronto,
} from '#services/prontuario/modelos'
import { refPadraoDe } from '#services/prontuario/resolver'
import { especialidadePrincipal } from '#utils/especialidades_cfm'

const visao = (m: RecordTemplate) => ({
  ref: `m:${m.id}`,
  id: m.id,
  nome: m.nome,
  estrutura: m.estrutura,
  updatedAt: m.updatedAt ?? m.createdAt,
})

/**
 * Modelos de prontuário do médico (só médico). O modelo é do médico que o
 * criou: ninguém mais lê, usa ou altera.
 */
export default class RecordTemplatesController {
  /** GET /api/prontuario/modelos */
  async index({ auth }: HttpContext) {
    const user = auth.getUserOrFail()
    const meus = await RecordTemplate.query().where('doctor_id', user.id).orderBy('nome', 'asc')
    const codigos = (user.especialidades ?? []).map((e) => e.codigo)

    let padrao = refPadraoDe(user)
    // O padrão guardado pode apontar para um modelo que já foi apagado.
    const existe = padrao.startsWith('m:')
      ? meus.some((m) => `m:${m.id}` === padrao)
      : !!modeloPronto(padrao.slice(2))
    if (!existe) padrao = 'p:soap'

    return {
      data: {
        padrao,
        meus: meus.map(visao),
        prontos: prontosParaEspecialidades(codigos, especialidadePrincipal(user).codigo).map((m) => ({
          ref: `p:${m.chave}`,
          nome: m.nome,
          descricao: m.descricao,
          daEspecialidade: m.daEspecialidade,
          estrutura: m.estrutura,
        })),
        biblioteca: BIBLIOTECA,
        limites: LIMITES,
      },
    }
  }

  /** POST /api/prontuario/modelos */
  async store({ request, auth, response }: HttpContext) {
    const user = auth.getUserOrFail()
    if (!user.clinicId) return response.badRequest({ error: 'Usuário sem clínica' })
    const data = await request.validateUsing(salvarModeloValidator)

    const total = await RecordTemplate.query().where('doctor_id', user.id).count('* as n')
    if (Number(total[0].$extras.n) >= LIMITES.modelosPorMedico) {
      return response.unprocessableEntity({
        error: `Você já tem ${LIMITES.modelosPorMedico} modelos. Apague um para criar outro.`,
      })
    }

    let estrutura
    try {
      estrutura = normalizarEstrutura(data.estrutura)
    } catch (e) {
      if (e instanceof ModeloInvalido) return response.unprocessableEntity({ error: e.message })
      throw e
    }

    const modelo = await RecordTemplate.create({
      clinicId: user.clinicId,
      doctorId: user.id,
      nome: data.nome,
      estrutura,
    })
    if (data.padrao) {
      user.modeloProntuario = `m:${modelo.id}`
      await user.save()
    }
    return response.created({ data: visao(modelo), padrao: refPadraoDe(user) })
  }

  /** PATCH /api/prontuario/modelos/:id */
  async update({ params, request, auth, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const modelo = await RecordTemplate.query().where('id', Number(params.id) || 0).where('doctor_id', user.id).first()
    if (!modelo) return response.notFound({ error: 'Modelo não encontrado' })
    const data = await request.validateUsing(salvarModeloValidator)

    try {
      modelo.estrutura = normalizarEstrutura(data.estrutura)
    } catch (e) {
      if (e instanceof ModeloInvalido) return response.unprocessableEntity({ error: e.message })
      throw e
    }
    modelo.nome = data.nome
    await modelo.save()
    if (data.padrao) {
      user.modeloProntuario = `m:${modelo.id}`
      await user.save()
    }
    return { data: visao(modelo), padrao: refPadraoDe(user) }
  }

  /**
   * DELETE /api/prontuario/modelos/:id
   * Apagar o modelo não mexe em prontuário: cada registro guarda a própria
   * fotografia dos blocos.
   */
  async destroy({ params, auth, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const modelo = await RecordTemplate.query().where('id', Number(params.id) || 0).where('doctor_id', user.id).first()
    if (!modelo) return response.notFound({ error: 'Modelo não encontrado' })
    if (user.modeloProntuario === `m:${modelo.id}`) {
      user.modeloProntuario = null
      await user.save()
    }
    await modelo.delete()
    return { ok: true, padrao: refPadraoDe(user) }
  }

  /** POST /api/prontuario/modelos/padrao { ref } */
  async padrao({ request, auth, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const { ref } = await request.validateUsing(modeloPadraoValidator)
    if (ref.startsWith('p:')) {
      if (!modeloPronto(ref.slice(2))) return response.notFound({ error: 'Modelo não encontrado' })
    } else {
      const m = await RecordTemplate.query().where('id', Number(ref.slice(2))).where('doctor_id', user.id).first()
      if (!m) return response.notFound({ error: 'Modelo não encontrado' })
    }
    user.modeloProntuario = ref
    await user.save()
    return { padrao: ref }
  }
}
