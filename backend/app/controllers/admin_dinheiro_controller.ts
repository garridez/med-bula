import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import { efiChavePagadora, efiChaveRecebedora, efiConfigurada, efiUrlWebhook } from '#services/efi/cliente'
import { mascararChave, ROTULO_CHAVE, type TipoChave } from '#services/efi/chave_pix'
import { gravarConfiguracao, lerConfiguracao, LIMITES_DINHEIRO } from '#services/configuracoes'
import { iso, RedeErro, responderErro } from '#services/rede/comum'
import { conferirCobranca, criarCobrancaTeste, qrDaCobranca, serializarCobranca } from '#services/dinheiro/cobrancas'
import { conferirDevolucao, pedirDevolucao, serializarDevolucao } from '#services/dinheiro/devolucoes'
import { conferirPagamento, enviarPagamento, montarEnvio, serializarPagamento } from '#services/dinheiro/pagamentos'
import { conciliar, obrigacoes, serializarConciliacao } from '#services/dinheiro/conciliacao'
import { cadastrarWebhook, consultarWebhook } from '#services/dinheiro/webhook'
import {
  ajusteValidator,
  configDinheiroValidator,
  envioAdminValidator,
  modoRepasseValidator,
  motivoAdminValidator,
  testeCobrancaValidator,
  testeCreditoValidator,
} from '#validators/rede'

/**
 * /admin/rede/dinheiro (super_admin): cobranças, devoluções, créditos e
 * envios aos médicos, ajustes, conferência, regras e o teste com centavos.
 * Nenhuma rota daqui marca nada como pago: pago é o que a Efí confirma.
 */

const n = (v: unknown) => Number(v ?? 0)

function serializarAjuste(a: any) {
  return {
    id: Number(a.id),
    medicoId: Number(a.medico_id),
    medicoNome: a.medico_nome ?? null,
    valorCentavos: Number(a.valor_centavos),
    motivo: a.motivo,
    teste: !!a.teste,
    status: a.status,
    pagamentoId: a.pagamento_id ? Number(a.pagamento_id) : null,
    criadoPor: a.criado_por_nome ?? null,
    criadoEm: iso(a.criado_em),
    pagoEm: iso(a.pago_em),
  }
}

export default class AdminDinheiroController {
  /** GET /api/admin/rede/dinheiro: números, alertas, regras e estado da Efí. */
  async resumo() {
    const o = await obrigacoes()
    const hoje = (
      await db.rawQuery(
        `SELECT
           (SELECT coalesce(sum(pago_valor_centavos), 0) FROM tele_cobrancas WHERE status = 'paga' AND NOT teste
             AND (paga_em AT TIME ZONE 'America/Sao_Paulo')::date = (now() AT TIME ZONE 'America/Sao_Paulo')::date) AS recebido,
           (SELECT coalesce(sum(valor_centavos), 0) FROM tele_devolucoes WHERE status = 'devolvido'
             AND (concluida_em AT TIME ZONE 'America/Sao_Paulo')::date = (now() AT TIME ZONE 'America/Sao_Paulo')::date) AS devolvido,
           (SELECT coalesce(sum(valor_centavos), 0) FROM tele_pagamentos WHERE status = 'realizado'
             AND (concluido_em AT TIME ZONE 'America/Sao_Paulo')::date = (now() AT TIME ZONE 'America/Sao_Paulo')::date) AS enviado,
           (SELECT coalesce(sum(t.taxa_centavos), 0) FROM tele_cobrancas t WHERE t.status = 'paga' AND NOT t.teste
             AND NOT EXISTS (SELECT 1 FROM tele_devolucoes d WHERE d.cobranca_id = t.id AND d.status NOT IN ('recusado', 'nao_realizado'))
             AND (t.paga_em AT TIME ZONE 'America/Sao_Paulo')::date = (now() AT TIME ZONE 'America/Sao_Paulo')::date) AS taxa`
      )
    ).rows[0]
    const ultima = (await db.rawQuery(`SELECT * FROM tele_conciliacoes ORDER BY rodada_em DESC, id DESC LIMIT 1`)).rows[0]
    const rede = await lerConfiguracao('tele.rede')
    const alertas: Array<{ tipo: string; texto: string }> = []
    const contar = async (sql: string) => n((await db.rawQuery(sql)).rows[0]?.n)
    const devRuins = await contar(
      `SELECT count(*) AS n FROM tele_devolucoes d WHERE d.status IN ('recusado', 'nao_realizado')
         AND NOT EXISTS (SELECT 1 FROM tele_devolucoes x WHERE x.cobranca_id = d.cobranca_id AND x.id > d.id)`
    )
    if (devRuins) alertas.push({ tipo: 'devolucao', texto: `${devRuins} devolução(ões) não concluída(s): abra uma nova tentativa.` })
    const envRuins = await contar(
      `SELECT count(*) AS n FROM tele_pagamentos WHERE status IN ('recusado', 'nao_realizado') AND concluido_em > now() - interval '3 days'`
    )
    if (envRuins) alertas.push({ tipo: 'envio', texto: `${envRuins} envio(s) ao médico falharam nos últimos 3 dias (os créditos voltaram a esperar).` })
    const nomeRuim = await contar(`SELECT count(*) AS n FROM tele_pagamentos WHERE nome_confere = false AND concluido_em > now() - interval '30 days'`)
    if (nomeRuim) alertas.push({ tipo: 'nome', texto: `${nomeRuim} envio(s) com nome do recebedor diferente do cadastro.` })
    if (o.nDivergentes) alertas.push({ tipo: 'divergente', texto: `${o.nDivergentes} cobrança(s) paga(s) com valor diferente do cobrado.` })
    const parados = await contar(
      `SELECT count(*) AS n FROM tele_pedidos WHERE status = 'paciente_ausente' AND atualizado_em < now() - make_interval(days => ${Number(rede.averiguacaoDiasAlerta)})`
    )
    if (parados) alertas.push({ tipo: 'averiguacao', texto: `${parados} pedido(s) em averiguação há mais de ${rede.averiguacaoDiasAlerta} dias: dinheiro retido.` })
    const evRuins = await contar(`SELECT count(*) AS n FROM efi_eventos WHERE processado_em IS NULL AND tentativas >= 5`)
    if (evRuins) alertas.push({ tipo: 'evento', texto: `${evRuins} aviso(s) da Efí sem processar depois de 5 tentativas.` })
    if (ultima && !ultima.ok) alertas.push({ tipo: 'conferencia', texto: 'A última conferência não fechou: o envio automático está suspenso.' })

    return {
      data: {
        obrigacoes: o,
        hoje: {
          recebidoCentavos: n(hoje.recebido),
          devolvidoCentavos: n(hoje.devolvido),
          enviadoCentavos: n(hoje.enviado),
          taxaCentavos: n(hoje.taxa),
        },
        ultimaConciliacao: ultima ? serializarConciliacao(ultima) : null,
        config: await lerConfiguracao('tele.dinheiro'),
        limites: LIMITES_DINHEIRO,
        alertas,
        efi: {
          configurada: efiConfigurada(),
          chaveRecebedora: efiChaveRecebedora() ? mascararChave(tipoDaChave(efiChaveRecebedora()), efiChaveRecebedora()) : null,
          chavePagadoraIgual: efiChaveRecebedora() === efiChavePagadora(),
          webhookConfigurado: !!efiUrlWebhook(),
        },
      },
    }
  }

  async cobrancas({ request }: HttpContext) {
    const status = String(request.input('status', '') || '')
    const teste = request.input('teste')
    const r = await db.rawQuery(
      `SELECT c.*, p.codigo AS pedido_codigo, p.status AS pedido_status FROM tele_cobrancas c
         LEFT JOIN tele_pedidos p ON p.id = c.pedido_id
        WHERE (? = '' OR c.status = ?) AND (?::boolean IS NULL OR c.teste = ?::boolean)
        ORDER BY c.id DESC LIMIT 200`,
      [status, status, teste ?? null, teste ?? null]
    )
    return { data: r.rows.map((c: any) => ({ ...serializarCobranca(c), pedidoCodigo: c.pedido_codigo ?? null, pedidoStatus: c.pedido_status ?? null })) }
  }

  async cobranca({ params, response }: HttpContext) {
    const c = await db.from('tele_cobrancas').where('id', Number(params.id)).first()
    if (!c) return response.notFound({ error: 'Cobrança não encontrada.' })
    const devolucoes = await db.from('tele_devolucoes').where('cobranca_id', c.id).orderBy('id', 'desc')
    return {
      data: {
        ...serializarCobranca(c),
        qr: c.status === 'ativa' ? await qrDaCobranca(c.id) : null,
        devolucoes: devolucoes.map(serializarDevolucao),
      },
    }
  }

  async conferirCobranca(ctx: HttpContext) {
    try {
      await conferirCobranca(Number(ctx.params.id))
      return this.cobranca(ctx)
    } catch (e) {
      return responderErro(ctx, e)
    }
  }

  /** POST /cobrancas/:id/devolver: teste, ou nova tentativa depois de recusada. */
  async devolver(ctx: HttpContext) {
    const { detalhe } = await ctx.request.validateUsing(motivoAdminValidator)
    try {
      const d = await pedirDevolucao(Number(ctx.params.id), ctx.auth.getUserOrFail().id, detalhe)
      return ctx.response.created({ data: d })
    } catch (e) {
      return responderErro(ctx, e)
    }
  }

  async devolucoes() {
    const r = await db.rawQuery(
      `SELECT d.*, p.codigo AS pedido_codigo FROM tele_devolucoes d LEFT JOIN tele_pedidos p ON p.id = d.pedido_id
        ORDER BY d.id DESC LIMIT 200`
    )
    return { data: r.rows.map((d: any) => ({ ...serializarDevolucao(d), pedidoCodigo: d.pedido_codigo ?? null })) }
  }

  async conferirDevolucao(ctx: HttpContext) {
    try {
      return { data: await conferirDevolucao(Number(ctx.params.id)) }
    } catch (e) {
      return responderErro(ctx, e)
    }
  }

  /** GET /creditos: o que cada médico tem a receber, por situação. */
  async creditos() {
    const rede = await lerConfiguracao('tele.rede')
    const r = await db.rawQuery(
      `SELECT m.id, u.full_name, m.status, m.modo_repasse,
              (SELECT c.tipo FROM tele_medico_chaves c WHERE c.id = tele_chave_vigente(m.id)) AS chave_tipo,
              (SELECT c.chave FROM tele_medico_chaves c WHERE c.id = tele_chave_vigente(m.id)) AS chave,
              coalesce(sum(r.valor_centavos) FILTER (WHERE r.status = 'previsto'), 0) AS retido,
              coalesce(sum(r.valor_centavos) FILTER (WHERE r.status = 'liberado'), 0) AS liberado,
              coalesce(sum(r.valor_centavos) FILTER (WHERE r.status = 'em_pagamento'), 0) AS em_envio,
              coalesce(sum(r.valor_centavos) FILTER (WHERE r.status = 'pago'), 0) AS pago,
              (SELECT coalesce(sum(a.valor_centavos), 0) FROM tele_ajustes a WHERE a.medico_id = m.id AND a.status = 'pendente') AS ajustes,
              (SELECT row_to_json(p) FROM tele_pagamentos p WHERE p.medico_id = m.id ORDER BY p.id DESC LIMIT 1) AS ultimo
         FROM tele_medicos m
         JOIN users u ON u.id = m.user_id
         LEFT JOIN tele_repasses r ON r.medico_id = m.id
        GROUP BY m.id, u.full_name
       HAVING count(r.id) > 0 OR EXISTS (SELECT 1 FROM tele_ajustes a WHERE a.medico_id = m.id)
        ORDER BY coalesce(sum(r.valor_centavos) FILTER (WHERE r.status = 'liberado'), 0) DESC, u.full_name`
    )
    return {
      data: r.rows.map((m: any) => ({
        medicoId: Number(m.id),
        nome: m.full_name,
        status: m.status,
        modo: m.modo_repasse ?? null,
        modoEfetivo: m.modo_repasse ?? rede.modoRepassePadrao,
        chave: m.chave ? `${ROTULO_CHAVE[m.chave_tipo as TipoChave]}: ${mascararChave(m.chave_tipo, m.chave)}` : null,
        retidoCentavos: n(m.retido),
        liberadoCentavos: n(m.liberado),
        emEnvioCentavos: n(m.em_envio),
        pagoCentavos: n(m.pago),
        ajustesCentavos: n(m.ajustes),
        ultimoEnvio: m.ultimo ? serializarPagamento(m.ultimo) : null,
      })),
    }
  }

  async modoRepasse(ctx: HttpContext) {
    const { modo } = await ctx.request.validateUsing(modoRepasseValidator)
    const r = await db.rawQuery(`UPDATE tele_medicos SET modo_repasse = ? WHERE id = ? RETURNING id`, [modo, Number(ctx.params.id)])
    if (!r.rows[0]) return ctx.response.notFound({ error: 'Médico não encontrado na rede.' })
    return this.creditos()
  }

  async pagamentos({ request }: HttpContext) {
    const medicoId = Number(request.input('medicoId', 0)) || null
    const r = await db.rawQuery(
      `SELECT p.*, u.full_name AS medico_nome FROM tele_pagamentos p
         JOIN tele_medicos m ON m.id = p.medico_id JOIN users u ON u.id = m.user_id
        WHERE (?::int IS NULL OR p.medico_id = ?::int)
        ORDER BY p.id DESC LIMIT 200`,
      [medicoId, medicoId]
    )
    return { data: r.rows.map((p: any) => ({ ...serializarPagamento(p), medicoNome: p.medico_nome })) }
  }

  /** POST /pagamentos: o admin manda agora o que o médico tem a receber (dentro dos tetos). */
  async enviar(ctx: HttpContext) {
    const { medicoId, motivo } = await ctx.request.validateUsing(envioAdminValidator)
    try {
      const p = await montarEnvio(medicoId, { origem: 'admin', adminId: ctx.auth.getUserOrFail().id, motivo })
      if (!p) throw new RedeErro(409, 'Este médico não tem crédito liberado para enviar.', 'SEM_CREDITO')
      return ctx.response.created({ data: p })
    } catch (e) {
      return responderErro(ctx, e)
    }
  }

  async conferirPagamento(ctx: HttpContext) {
    try {
      const p = await db.from('tele_pagamentos').where('id', Number(ctx.params.id)).select('status').first()
      if (!p) throw new RedeErro(404, 'Envio não encontrado.')
      return { data: p.status === 'nao_encontrado' ? await enviarPagamento(Number(ctx.params.id)) : await conferirPagamento(Number(ctx.params.id)) }
    } catch (e) {
      return responderErro(ctx, e)
    }
  }

  async ajustes() {
    const r = await db.rawQuery(
      `SELECT a.*, u.full_name AS medico_nome, c.full_name AS criado_por_nome FROM tele_ajustes a
         JOIN tele_medicos m ON m.id = a.medico_id JOIN users u ON u.id = m.user_id
         LEFT JOIN users c ON c.id = a.criado_por
        ORDER BY a.id DESC LIMIT 200`
    )
    return { data: r.rows.map(serializarAjuste) }
  }

  async novoAjuste(ctx: HttpContext) {
    const d = await ctx.request.validateUsing(ajusteValidator)
    try {
      if (d.valorCentavos === 0) throw new RedeErro(422, 'Valor zero não é ajuste.')
      const m = await db.from('tele_medicos').where('id', d.medicoId).first()
      if (!m) throw new RedeErro(404, 'Médico não encontrado na rede.')
      await db.rawQuery(`INSERT INTO tele_ajustes (medico_id, valor_centavos, motivo, criado_por) VALUES (?, ?, ?, ?)`, [
        d.medicoId,
        d.valorCentavos,
        d.motivo,
        ctx.auth.getUserOrFail().id,
      ])
      return ctx.response.created(await this.ajustes())
    } catch (e) {
      return responderErro(ctx, e)
    }
  }

  async cancelarAjuste(ctx: HttpContext) {
    try {
      const r = await db.rawQuery(
        `UPDATE tele_ajustes SET status = 'cancelado', cancelado_por = ? WHERE id = ? AND status = 'pendente' RETURNING id`,
        [ctx.auth.getUserOrFail().id, Number(ctx.params.id)]
      )
      if (!r.rows[0]) throw new RedeErro(409, 'Só ajuste pendente é cancelado.')
      return this.ajustes()
    } catch (e) {
      return responderErro(ctx, e)
    }
  }

  async conciliacoes() {
    const r = await db.rawQuery(`SELECT * FROM tele_conciliacoes ORDER BY rodada_em DESC, id DESC LIMIT 60`)
    return { data: r.rows.map(serializarConciliacao) }
  }

  async conciliar(ctx: HttpContext) {
    return ctx.response.created({ data: await conciliar(ctx.auth.getUserOrFail().id) })
  }

  async salvarConfig(ctx: HttpContext) {
    const d = await ctx.request.validateUsing(configDinheiroValidator)
    try {
      for (const [k, [min, max]] of Object.entries(LIMITES_DINHEIRO)) {
        const v = (d as any)[k]
        if (v !== undefined && (v < min || v > max)) throw new RedeErro(422, `Valor fora do limite (${min} a ${max}).`, 'FORA_DO_LIMITE', { campo: k })
      }
      if (d.envioAutomatico && !efiConfigurada()) {
        throw new RedeErro(409, 'A Efí não está configurada: o envio automático não liga sem ela.', 'EFI_NAO_CONFIGURADA')
      }
      const config = await gravarConfiguracao('tele.dinheiro', d as any, ctx.auth.getUserOrFail().id)
      return { data: { config, limites: LIMITES_DINHEIRO } }
    } catch (e) {
      return responderErro(ctx, e)
    }
  }

  /** POST /teste/cobranca: cob de centavos sem pedido, para o admin pagar e devolver. */
  async testeCobranca(ctx: HttpContext) {
    const { valorCentavos } = await ctx.request.validateUsing(testeCobrancaValidator)
    try {
      const c = await criarCobrancaTeste(ctx.auth.getUserOrFail().id, valorCentavos ?? 1)
      return ctx.response.created({ data: { ...c, qr: c.status === 'ativa' ? await qrDaCobranca(c.id) : null } })
    } catch (e) {
      return responderErro(ctx, e)
    }
  }

  /** POST /teste/credito: R$ 0,01 de ajuste de teste para um médico ativo, enviado já. */
  async testeCredito(ctx: HttpContext) {
    const { medicoId } = await ctx.request.validateUsing(testeCreditoValidator)
    const admin = ctx.auth.getUserOrFail()
    try {
      const m = await db.from('tele_medicos').where('id', medicoId).first()
      if (!m) throw new RedeErro(404, 'Médico não encontrado na rede.')
      if (!efiConfigurada()) throw new RedeErro(503, 'A Efí não está configurada neste servidor.', 'EFI_NAO_CONFIGURADA')
      const ch = (await db.rawQuery(`SELECT tele_chave_vigente(?) AS id`, [medicoId])).rows[0]
      if (!ch?.id) throw new RedeErro(409, 'O médico não tem chave Pix conferida.', 'SEM_CHAVE')
      await db.rawQuery(
        `INSERT INTO tele_ajustes (medico_id, valor_centavos, motivo, criado_por, teste) VALUES (?, 1, 'Teste de envio de R$ 0,01', ?, true)`,
        [medicoId, admin.id]
      )
      const p = await montarEnvio(medicoId, { origem: 'admin', adminId: admin.id, motivo: 'Teste de envio de R$ 0,01', soAjustesDeTeste: true })
      return ctx.response.created({ data: p })
    } catch (e) {
      return responderErro(ctx, e)
    }
  }

  async webhook() {
    return { data: { urlConfigurada: !!efiUrlWebhook(), chaves: efiConfigurada() ? await consultarWebhook() : [] } }
  }

  async cadastrarWebhook(ctx: HttpContext) {
    try {
      if (!efiConfigurada()) throw new RedeErro(503, 'A Efí não está configurada neste servidor.', 'EFI_NAO_CONFIGURADA')
      if (!efiUrlWebhook()) throw new RedeErro(409, 'Defina EFI_WEBHOOK_URL_BASE e EFI_WEBHOOK_SEGREDO no servidor.', 'SEM_URL')
      const resultado = await cadastrarWebhook()
      return { data: { resultado, chaves: await consultarWebhook() } }
    } catch (e) {
      return responderErro(ctx, e)
    }
  }
}

function tipoDaChave(chave: string): TipoChave {
  if (chave.includes('@')) return 'email'
  if (chave.startsWith('+')) return 'celular'
  if (/^\d{11}$/.test(chave)) return 'cpf'
  if (/^\d{14}$/.test(chave)) return 'cnpj'
  return 'aleatoria'
}
