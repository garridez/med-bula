import type { HttpContext } from '@adonisjs/core/http'
import type SncrLote from '#models/sncr_lote'
import { criarPedidoSncrValidator, executarPedidoSncrValidator } from '#validators/sncr'
import {
  SncrErro,
  cnpjPlataforma,
  criarPedido,
  executarPedido,
  prescritorDe,
  resumo,
} from '#services/sncr/lotes_service'
import { ambienteSncr, urlApiSncr } from '#services/sncr/sncr_client'
import { LIMITES_API, ROTULO_TIPO, TIPOS_SNCR, isTipoNr } from '#services/sncr/tipos'
import { FIM_TRANSICAO, dentroDaTransicao, modoEmissao } from '#services/sncr/emissao'

/**
 * Receituário controlado: números do SNCR (Anvisa).
 *
 *  GET  /api/sncr/config               ambiente, URL da API para o login, prescritor
 *  GET  /api/sncr/resumo               saldo por tipo e últimos pedidos
 *  POST /api/sncr/lotes                cria o pedido (antes do login gov.br)
 *  POST /api/sncr/lotes/:id/executar   recebe o access_token e pede os números
 *
 * Só médico: o número é do CRM de quem prescreve.
 */
function lotePublico(l: SncrLote) {
  return {
    id: l.id,
    ambiente: l.ambiente,
    tipo: l.tipo,
    rotulo: ROTULO_TIPO[l.tipo],
    status: l.status,
    quantidadePedida: l.quantidadePedida,
    quantidadeRecebida: l.quantidadeRecebida,
    saldoSncr: l.saldoSncr,
    inicio: l.inicio,
    fim: l.fim,
    mensagem: l.mensagem,
    httpStatus: l.httpStatus,
    // Pedido que não trouxe número: mostra o que o SNCR respondeu (só números
    // e mensagens, sem dado pessoal), para o suporte entender sem ir ao banco.
    respostaCrua:
      l.status === 'sem_saldo' || l.status === 'incerto' || l.status === 'erro'
        ? l.resposta == null
          ? null
          : JSON.stringify(l.resposta).slice(0, 600)
        : null,
    recuperadoEm: l.recuperadoEm?.toISO() ?? null,
    criadoEm: l.createdAt?.toISO() ?? null,
    respondidoEm: l.respondidoEm?.toISO() ?? null,
  }
}

function responderErro(e: unknown, response: HttpContext['response']) {
  if (e instanceof SncrErro) {
    return response.status(e.status).send({ error: e.message, code: e.codigo })
  }
  throw e
}

export default class SncrController {
  async config({ auth }: HttpContext) {
    const user = auth.getUserOrFail()
    const prescritor = prescritorDe(user)
    return {
      data: {
        ambiente: ambienteSncr(),
        apiUrl: urlApiSncr(),
        retornoPath: '/sncr/retorno',
        cnpjConfigurado: !!cnpjPlataforma(),
        emissao: modoEmissao(),
        transicaoAte: FIM_TRANSICAO,
        emTransicao: dentroDaTransicao(),
        prescritor,
        limites: LIMITES_API,
        tipos: TIPOS_SNCR.map((t) => ({ tipo: t, rotulo: ROTULO_TIPO[t], notificacao: isTipoNr(t) })),
      },
    }
  }

  async resumo({ auth }: HttpContext) {
    const user = auth.getUserOrFail()
    const r = await resumo(user)
    return {
      data: {
        ambiente: r.ambiente,
        saldo: r.saldo,
        naVigilancia: r.naVigilancia,
        lotes: r.lotes.map(lotePublico),
        crmVerificado: r.crmVerificado,
      },
    }
  }

  async criar({ auth, request, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const dados = await request.validateUsing(criarPedidoSncrValidator)
    try {
      const lote = await criarPedido(user, dados.tipo, dados.quantidade ?? null)
      return response.created({ data: lotePublico(lote) })
    } catch (e) {
      return responderErro(e, response)
    }
  }

  async executar({ auth, request, response, params }: HttpContext) {
    const user = auth.getUserOrFail()
    const { accessToken } = await request.validateUsing(executarPedidoSncrValidator)
    try {
      const r = await executarPedido(String(params.id), user, accessToken)
      return { data: { lote: lotePublico(r.lote), recebidos: r.recebidos } }
    } catch (e) {
      return responderErro(e, response)
    }
  }
}
