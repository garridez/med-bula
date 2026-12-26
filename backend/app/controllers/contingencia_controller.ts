import type { HttpContext } from '@adonisjs/core/http'
import {
  aparelhoValidator,
  contatoValidator,
  sincronizarValidator,
  resolverPendenciaValidator,
} from '#validators/contingencia'
import {
  ErroAparelho,
  registrarAparelho,
  aparelhoDoUsuario,
  informarContato,
  listarAparelhos,
  revogarAparelho,
} from '#services/contingencia/aparelhos'
import { processarLote, PROTOCOLO, type OperacaoEntrada } from '#services/contingencia/operacoes'
import { CATALOGOS, catalogo, versoesDosCatalogos, type NomeCatalogo } from '#services/contingencia/catalogo'
import {
  ErroPendencia,
  listarPendencias,
  detalharPendencia,
  resolverPendencia,
  contarPendencias,
} from '#services/contingencia/pendencias'

/**
 * Modo contingência no navegador (claude/medbula-contingencia-modelo.md).
 * Todas as rotas exigem login. Nenhuma entra no cache de borda.
 */
const MAX_CONSULTAS_IA = 60

export default class ContingenciaController {
  /**
   * GET /api/contingencia/ia-contexto?consultas=1,2,3
   *
   * Para a IA do computador (med.bula Local, claude/medbula-local-windows.md,
   * seção 7): os dados com que o servidor monta o contexto de cada consulta
   * do médico (ficha e consultas anteriores) e a dica da transcrição. O
   * aparelho guarda no cofre cifrado e, sem conexão, troca o registro atual
   * pelo que está na tela. Só o médico, só das próprias consultas.
   */
  async iaContexto(ctx: HttpContext) {
    const user = ctx.auth.getUserOrFail()
    if (user.role !== 'doctor' || !user.clinicId) return ctx.response.forbidden({ error: 'Só o médico usa a IA da consulta.' })
    // Da query crua: o parser de query vira lista longa em objeto.
    const bruto = new URLSearchParams(String(ctx.request.parsedUrl.query ?? '')).get('consultas') ?? ''
    const ids = [...new Set(bruto.split(',').map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0))]
    if (ids.length > MAX_CONSULTAS_IA) return ctx.response.unprocessableEntity({ error: `No máximo ${MAX_CONSULTAS_IA} consultas por pedido.` })
    const { default: Appointment } = await import('#models/appointment')
    const { dadosDoContexto, dicasParaEscuta } = await import('#services/ia/contexto')
    const { textoDaDica } = await import('#services/compartilhado/contexto_ia')
    const { especialidadePrincipal } = await import('#utils/especialidades_cfm')
    const consultas = ids.length
      ? await Appointment.query().whereIn('id', ids).where('clinic_id', user.clinicId).where('doctor_id', user.id).preload('patient')
      : []
    const data = []
    for (const c of consultas) {
      if (!c.patient) continue
      data.push({ consultaId: c.id, dados: await dadosDoContexto(c, user, c.patient), dica: textoDaDica(await dicasParaEscuta(user, c.patient)) })
    }
    const esp = especialidadePrincipal(user)
    ctx.response.header('Cache-Control', 'no-store')
    return { data, medico: { especialidade: esp.nome ?? null, outras: esp.outras } }
  }

  private erro(ctx: HttpContext, e: unknown) {
    if (e instanceof ErroAparelho || e instanceof ErroPendencia) {
      return ctx.response.status(e.status).send({ code: e.code, error: e.message })
    }
    throw e
  }

  /** POST /api/contingencia/aparelho {id} — registra (primeira vez) e devolve o segredo. */
  async aparelho(ctx: HttpContext) {
    const { id, versaoApp } = await ctx.request.validateUsing(aparelhoValidator)
    try {
      const r = await registrarAparelho(ctx.auth.getUserOrFail(), id, ctx.request.header('user-agent'), versaoApp)
      ctx.response.header('Cache-Control', 'no-store')
      return {
        data: {
          aparelho: r.aparelho,
          segredo: r.segredo,
          agora: new Date().toISOString(),
          protocolo: PROTOCOLO,
          catalogos: await versoesDosCatalogos(),
        },
      }
    } catch (e) {
      return this.erro(ctx, e)
    }
  }

  /** POST /api/contingencia/contato — o aparelho conta a fila; devolve a hora do servidor. */
  async contato(ctx: HttpContext) {
    const { aparelhoId, fila, maisAntiga, versaoApp } = await ctx.request.validateUsing(contatoValidator)
    try {
      const user = ctx.auth.getUserOrFail()
      await aparelhoDoUsuario(user, aparelhoId)
      await informarContato(aparelhoId, fila, maisAntiga ?? null, versaoApp)
      return { data: { agora: new Date().toISOString(), pendencias: await contarPendencias(user) } }
    } catch (e) {
      return this.erro(ctx, e)
    }
  }

  /** POST /api/contingencia/sincronizar — até 50 operações, em ordem. */
  async sincronizar(ctx: HttpContext) {
    const dados = await ctx.request.validateUsing(sincronizarValidator)
    if (dados.protocolo !== PROTOCOLO) {
      return ctx.response.conflict({ code: 'APP_ANTIGO', error: 'Atualize a página para enviar o que foi feito sem conexão.', protocolo: PROTOCOLO })
    }
    try {
      const user = ctx.auth.getUserOrFail()
      if (!user.clinicId) return ctx.response.badRequest({ code: 'SEM_CLINICA', error: 'Usuário sem clínica.' })
      await aparelhoDoUsuario(user, dados.aparelhoId)
      const resultados = await processarLote(user, dados.aparelhoId, dados.ops as OperacaoEntrada[], dados.desvioRelogioS, dados.versaoApp)
      if (dados.fila !== undefined) {
        const restantes = resultados.filter((r) => r.resultado === 'aguardando').length
        await informarContato(dados.aparelhoId, Math.max(restantes, dados.fila - (resultados.length - restantes)), dados.maisAntiga ?? null, dados.versaoApp)
      }
      return { data: { resultados, agora: new Date().toISOString() } }
    } catch (e) {
      return this.erro(ctx, e)
    }
  }

  /** GET /api/contingencia/catalogo/:nome?versao= — catálogo comprimido (304 se igual). */
  async catalogo(ctx: HttpContext) {
    const nome = String(ctx.params.nome) as NomeCatalogo
    if (!CATALOGOS.includes(nome)) return ctx.response.notFound({ error: 'Catálogo desconhecido.' })
    const c = await catalogo(nome)
    ctx.response.header('ETag', `"${c.versao}"`)
    ctx.response.header('Cache-Control', 'private, no-cache')
    const pedida = String(ctx.request.input('versao') ?? '')
    const etag = String(ctx.request.header('if-none-match') ?? '').replace(/"/g, '')
    if (pedida === c.versao || etag === c.versao) return ctx.response.status(304).send('')
    ctx.response.header('Content-Type', 'application/json; charset=utf-8')
    ctx.response.header('Content-Encoding', 'gzip')
    return ctx.response.send(c.gzip)
  }

  /** GET /api/contingencia/aparelhos */
  async aparelhos(ctx: HttpContext) {
    return { data: await listarAparelhos(ctx.auth.getUserOrFail()) }
  }

  /** DELETE /api/contingencia/aparelhos/:id */
  async revogar(ctx: HttpContext) {
    try {
      const r = await revogarAparelho(ctx.auth.getUserOrFail(), String(ctx.params.id))
      return { data: r }
    } catch (e) {
      return this.erro(ctx, e)
    }
  }

  /** GET /api/contingencia/pendencias?todas=1 */
  async pendencias(ctx: HttpContext) {
    const todas = ctx.request.input('todas') === '1'
    return { data: await listarPendencias(ctx.auth.getUserOrFail(), { abertas: !todas }) }
  }

  /** GET /api/contingencia/pendencias/:id */
  async pendencia(ctx: HttpContext) {
    try {
      return { data: await detalharPendencia(ctx.auth.getUserOrFail(), Number(ctx.params.id) || 0) }
    } catch (e) {
      return this.erro(ctx, e)
    }
  }

  /** POST /api/contingencia/pendencias/:id/resolver {resolucao} */
  async resolver(ctx: HttpContext) {
    const { resolucao } = await ctx.request.validateUsing(resolverPendenciaValidator)
    try {
      return { data: await resolverPendencia(ctx.auth.getUserOrFail(), Number(ctx.params.id) || 0, resolucao) }
    } catch (e) {
      return this.erro(ctx, e)
    }
  }
}
