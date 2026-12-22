import db from '@adonisjs/lucid/services/db'
import type { HttpContext } from '@adonisjs/core/http'
import { iso, RedeErro, responderErro } from '#services/rede/comum'
import { aceitarOferta, ofertaDoLink, ofertasAbertas, recusarOferta } from '#services/rede/ofertas'

/**
 * Oferta de pedido ao médico (etapa 4): pelo link do WhatsApp (público, o
 * token identifica médico e pedido) e pelo painel /rede (logado).
 * Nenhuma das duas mostra a queixa: ela só abre para quem aceitou, no
 * atendimento (etapa 5).
 */
export default class RedeOfertaController {
  private async medicoDe(userId: number) {
    const m = (await db.rawQuery(`SELECT id, status FROM tele_medicos WHERE user_id = ?`, [userId])).rows[0]
    if (!m) throw new RedeErro(404, 'Você ainda não entrou na rede.', 'FORA_DA_REDE')
    return m
  }

  /** O pedido aceito, do jeito que o médico vê antes do Pix. */
  private async aceito(pedidoId: number) {
    const p = (await db.rawQuery(`SELECT codigo, status, modalidade, pagamento_expira_em FROM tele_pedidos WHERE id = ?`, [pedidoId])).rows[0]
    return { pedidoCodigo: p.codigo, status: p.status, modalidade: p.modalidade, pagamentoExpiraEm: iso(p.pagamento_expira_em) }
  }

  // ---------------------------------------------------------- link (público)

  /** GET /api/public/rede/ofertas/:token */
  async mostrar(ctx: HttpContext) {
    ctx.response.header('Cache-Control', 'private, no-store')
    const o = await ofertaDoLink(String(ctx.params.token ?? ''))
    if (!o) return ctx.response.notFound({ error: 'Link de oferta inválido.', code: 'LINK_INVALIDO' })
    return { data: { medicoNome: o.medicoNome, oferta: o.oferta } }
  }

  /** POST /api/public/rede/ofertas/:token/aceitar */
  async aceitarPeloLink(ctx: HttpContext) {
    ctx.response.header('Cache-Control', 'private, no-store')
    try {
      const o = await ofertaDoLink(String(ctx.params.token ?? ''))
      if (!o) throw new RedeErro(404, 'Link de oferta inválido.', 'LINK_INVALIDO')
      await aceitarOferta(o.medicoId, o.pedidoId)
      return { data: await this.aceito(o.pedidoId) }
    } catch (e) {
      return responderErro(ctx, e)
    }
  }

  /** POST /api/public/rede/ofertas/:token/recusar */
  async recusarPeloLink(ctx: HttpContext) {
    ctx.response.header('Cache-Control', 'private, no-store')
    try {
      const o = await ofertaDoLink(String(ctx.params.token ?? ''))
      if (!o) throw new RedeErro(404, 'Link de oferta inválido.', 'LINK_INVALIDO')
      await recusarOferta(o.medicoId, o.pedidoId)
      return { ok: true }
    } catch (e) {
      return responderErro(ctx, e)
    }
  }

  // --------------------------------------------------------- painel (logado)

  /** GET /api/rede/ofertas: as abertas agora (o painel consulta a cada 5 s). */
  async abertas(ctx: HttpContext) {
    try {
      const user = ctx.auth.getUserOrFail()
      const m = (await db.rawQuery(`SELECT id, status FROM tele_medicos WHERE user_id = ?`, [user.id])).rows[0]
      // Fora da rede (ou pausado): a tela passa a consultar a cada minuto.
      if (!m || m.status !== 'ativo') return { data: [], ativo: false }
      // Presença só ordena quem recebe a oferta: basta gravar a cada 30 s.
      await db.rawQuery(
        `UPDATE tele_medicos SET presenca_em = now() WHERE id = ? AND (presenca_em IS NULL OR presenca_em < now() - interval '30 seconds')`,
        [m.id]
      )
      return { data: await ofertasAbertas(Number(m.id)), ativo: true }
    } catch (e) {
      return responderErro(ctx, e)
    }
  }

  /** POST /api/rede/ofertas/:id/aceitar */
  async aceitar(ctx: HttpContext) {
    try {
      const m = await this.medicoDe(ctx.auth.getUserOrFail().id)
      const o = (await db.rawQuery(`SELECT pedido_id FROM tele_ofertas WHERE id = ? AND medico_id = ?`, [Number(ctx.params.id), m.id])).rows[0]
      if (!o) throw new RedeErro(404, 'Oferta não encontrada.')
      await db.rawQuery(`UPDATE tele_ofertas SET vista_em = coalesce(vista_em, now()) WHERE id = ?`, [Number(ctx.params.id)])
      await aceitarOferta(Number(m.id), Number(o.pedido_id))
      return { data: await this.aceito(Number(o.pedido_id)) }
    } catch (e) {
      return responderErro(ctx, e)
    }
  }

  /** POST /api/rede/ofertas/:id/recusar */
  async recusar(ctx: HttpContext) {
    try {
      const m = await this.medicoDe(ctx.auth.getUserOrFail().id)
      const o = (await db.rawQuery(`SELECT pedido_id FROM tele_ofertas WHERE id = ? AND medico_id = ?`, [Number(ctx.params.id), m.id])).rows[0]
      if (!o) throw new RedeErro(404, 'Oferta não encontrada.')
      await recusarOferta(Number(m.id), Number(o.pedido_id))
      return { ok: true }
    } catch (e) {
      return responderErro(ctx, e)
    }
  }

  /**
   * GET /api/rede/pedidos: os pedidos que o médico aceitou e ainda não
   * terminaram (aguardando Pix, pagos). Sem queixa: o atendimento é a etapa 5.
   */
  async meusPedidos(ctx: HttpContext) {
    try {
      const m = await this.medicoDe(ctx.auth.getUserOrFail().id)
      const r = await db.rawQuery(
        `SELECT p.codigo, p.status, p.modalidade, p.honorario_centavos, p.aceito_em, p.pago_em, p.pagamento_expira_em, p.appointment_id, pe.nascimento, pe.sexo
           FROM tele_pedidos p JOIN plat_pessoas pe ON pe.id = p.pessoa_id
          WHERE p.medico_id = ? AND (p.status IN ('aceito', 'pago', 'em_atendimento', 'paciente_ausente')
                                  OR (p.encerrado_em > now() - interval '7 days'))
          ORDER BY p.aceito_em DESC LIMIT 30`,
        [m.id]
      )
      const { idadeDe } = await import('#services/rede/ofertas')
      return {
        data: r.rows.map((p: any) => ({
          pedidoCodigo: p.codigo,
          status: p.status,
          modalidade: p.modalidade,
          idade: idadeDe(p.nascimento),
          sexo: p.sexo ?? null,
          honorarioCentavos: Number(p.honorario_centavos),
          aceitoEm: iso(p.aceito_em),
          pagoEm: iso(p.pago_em),
          pagamentoExpiraEm: iso(p.pagamento_expira_em),
          // Pago: a consulta já existe na agenda do médico, e o painel leva direto a ela.
          consultaId: p.appointment_id ? Number(p.appointment_id) : null,
        })),
      }
    } catch (e) {
      return responderErro(ctx, e)
    }
  }
}
