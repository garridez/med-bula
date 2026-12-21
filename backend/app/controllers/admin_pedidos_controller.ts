import db from '@adonisjs/lucid/services/db'
import type { HttpContext } from '@adonisjs/core/http'
import { iso, responderErro } from '#services/rede/comum'
import { decidirAusencia } from '#services/rede/atendimento'
import { decidirAusenciaValidator } from '#validators/rede'
import { idadeDe } from '#services/rede/ofertas'
import { ROTULO_PEDIDO } from '#services/paciente/pedidos'

/**
 * Pedidos de consulta avulsa no admin (etapa 4). O admin vê estado, valores,
 * horários, para quantos médicos foi e o que aconteceu com cada oferta.
 * NUNCA a queixa, as fotos ou o celular do paciente: dado de saúde fica com
 * o paciente e o médico que aceitou.
 */
export default class AdminPedidosController {
  /** GET /api/admin/rede/pedidos?status=&pagina= */
  async lista({ request }: HttpContext) {
    const status = String(request.input('status', '') || '')
    const pagina = Math.max(1, Number(request.input('pagina', 1)) || 1)
    const filtro = status === 'vivos' ? `p.status IN ('aberto', 'aceito', 'pago', 'em_atendimento', 'paciente_ausente')` : status ? 'p.status = ?' : 'true'
    const params = status && status !== 'vivos' ? [status] : []
    const r = await db.rawQuery(
      `SELECT p.id, p.codigo, p.status, p.modalidade, p.total_centavos, p.honorario_centavos, p.taxa_centavos, p.origem_tipo,
              p.criado_em, p.enviado_em, p.aceito_em, p.pago_em, p.encerrado_em, p.alarme_motivo,
              pe.nascimento, pe.titular, u.full_name AS medico,
              (SELECT count(*)::int FROM tele_ofertas o WHERE o.pedido_id = p.id) AS ofertas,
              (SELECT count(*)::int FROM tele_pedido_anexos a WHERE a.pedido_id = p.id AND a.apagado_em IS NULL) AS fotos
         FROM tele_pedidos p JOIN plat_pessoas pe ON pe.id = p.pessoa_id
         LEFT JOIN tele_medicos m ON m.id = p.medico_id LEFT JOIN users u ON u.id = m.user_id
        WHERE ${filtro} AND p.status <> 'rascunho'
        ORDER BY p.id DESC LIMIT 50 OFFSET ?`,
      [...params, (pagina - 1) * 50]
    )
    const contagem = (
      await db.rawQuery(
        `SELECT status, count(*)::int AS n FROM tele_pedidos WHERE criado_em > now() - interval '30 days' AND status <> 'rascunho' GROUP BY status`
      )
    ).rows
    return {
      data: r.rows.map((p: any) => ({
        id: Number(p.id),
        codigo: p.codigo,
        status: p.status,
        rotulo: ROTULO_PEDIDO[p.status] ?? p.status,
        modalidade: p.modalidade,
        idade: idadeDe(p.nascimento),
        dependente: !p.titular,
        totalCentavos: p.total_centavos == null ? null : Number(p.total_centavos),
        honorarioCentavos: p.honorario_centavos == null ? null : Number(p.honorario_centavos),
        taxaCentavos: p.taxa_centavos == null ? null : Number(p.taxa_centavos),
        origem: p.origem_tipo ?? null,
        medico: p.medico ?? null,
        ofertas: p.ofertas,
        fotos: p.fotos,
        alarme: p.alarme_motivo ? String(p.alarme_motivo).split(',') : null,
        criadoEm: iso(p.criado_em),
        enviadoEm: iso(p.enviado_em),
        aceitoEm: iso(p.aceito_em),
        pagoEm: iso(p.pago_em),
        encerradoEm: iso(p.encerrado_em),
      })),
      ultimos30Dias: Object.fromEntries(contagem.map((c: any) => [c.status, c.n])),
    }
  }

  /**
   * POST /api/admin/rede/pedidos/:codigo/decidir { decisao, motivo, quando? }
   * Pedido em averiguação (paciente ausente): liberar o honorário, devolver ao
   * paciente ou remarcar com o mesmo médico. Sempre com motivo.
   */
  async decidir(ctx: HttpContext) {
    const d = await ctx.request.validateUsing(decidirAusenciaValidator)
    try {
      await decidirAusencia(ctx.auth.getUserOrFail().id, String(ctx.params.codigo), {
        decisao: d.decisao,
        motivo: d.motivo,
        quando: d.quando ?? null,
      })
      return { ok: true }
    } catch (e) {
      return responderErro(ctx, e)
    }
  }

  /** GET /api/admin/rede/pedidos/:codigo: trilha e ofertas. */
  async detalhe({ params, response }: HttpContext) {
    const p = (await db.rawQuery(`SELECT id, codigo, status, modalidade FROM tele_pedidos WHERE codigo = ?`, [String(params.codigo).toUpperCase()])).rows[0]
    if (!p) return response.notFound({ error: 'Pedido não encontrado.' })
    const eventos = (
      await db.rawQuery(`SELECT de, para, ator_tipo, ator_id, motivo, em FROM tele_eventos WHERE pedido_id = ? ORDER BY id`, [p.id])
    ).rows
    const ofertas = (
      await db.rawQuery(
        `SELECT o.id, u.full_name AS medico, o.envio_status, o.painel_entregue_em, o.vista_em, o.resposta, o.respondida_em, o.criada_em
           FROM tele_ofertas o JOIN tele_medicos m ON m.id = o.medico_id JOIN users u ON u.id = m.user_id
          WHERE o.pedido_id = ? ORDER BY o.id`,
        [p.id]
      )
    ).rows
    const cobrancas = (
      await db.rawQuery(`SELECT id, status, valor_centavos, criada_em, paga_em FROM tele_cobrancas WHERE pedido_id = ? ORDER BY id`, [p.id])
    ).rows
    return {
      data: {
        codigo: p.codigo,
        status: p.status,
        modalidade: p.modalidade,
        eventos: eventos.map((e: any) => ({
          de: e.de,
          para: e.para,
          ator: e.ator_tipo,
          atorId: e.ator_id,
          motivo: e.motivo,
          em: iso(e.em),
        })),
        ofertas: ofertas.map((o: any) => ({
          id: Number(o.id),
          medico: o.medico,
          envio: o.envio_status,
          painelEm: iso(o.painel_entregue_em),
          vistaEm: iso(o.vista_em),
          resposta: o.resposta,
          respondidaEm: iso(o.respondida_em),
          criadaEm: iso(o.criada_em),
        })),
        cobrancas: cobrancas.map((c: any) => ({
          id: Number(c.id),
          status: c.status,
          valorCentavos: Number(c.valor_centavos),
          criadaEm: iso(c.criada_em),
          pagaEm: iso(c.paga_em),
        })),
      },
    }
  }
}
