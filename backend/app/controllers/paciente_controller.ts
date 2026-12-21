import { readFile } from 'node:fs/promises'
import type { HttpContext } from '@adonisjs/core/http'
import { ipDe, precosVigentes, responderErro, RedeErro } from '#services/rede/comum'
import { disponibilidade } from '#services/rede/ofertas'
import { lerConfiguracao } from '#services/configuracoes'
import { entrar, pedirCodigo, sair } from '#services/paciente/sessao'
import {
  anexarFoto,
  apagarFoto,
  cancelarPedido,
  comecarPedido,
  enviarPedido,
  eu,
  fotoDoPaciente,
  pedidoDoPaciente,
  pedidosDaConta,
  qrDoPedido,
  removerDependente,
  salvarPessoa,
  salvarQueixa,
} from '#services/paciente/pedidos'
import {
  comecarPedidoValidator,
  entrarPacienteValidator,
  enviarPedidoValidator,
  pedirCodigoValidator,
  pessoaValidator,
  queixaValidator,
} from '#validators/paciente'

/**
 * Área do paciente da consulta avulsa (/api/paciente/*). Entrada pelo
 * celular com código no WhatsApp; o resto exige a sessão 'pc_…'.
 * Tudo responde com Cache-Control private, no-store (middleware).
 */
let vitrineCache: { ate: number; corpo: unknown } | null = null

export default class PacienteController {
  private conta(ctx: HttpContext) {
    if (!ctx.paciente) throw new RedeErro(401, 'Entre de novo com o seu celular.', 'SESSAO')
    return ctx.paciente.contaId
  }

  private async rodar(ctx: HttpContext, fn: () => Promise<unknown>) {
    try {
      return await fn()
    } catch (e) {
      return responderErro(ctx, e)
    }
  }

  /**
   * GET /api/public/medico-online (público): preço e quantos médicos podem
   * pegar agora, para a primeira tela (antes do celular). Nada pessoal.
   */
  async vitrine() {
    // Pública e chamada por toda tela de entrada (e, na etapa 7, pelo CTA do
    // bula): guarda 15 s em memória. Preço novo e médico que fica disponível
    // aparecem em até 15 s; o envio do pedido confere de novo na hora.
    if (vitrineCache && vitrineCache.ate > Date.now()) return vitrineCache.corpo
    const [precos, disp, rede] = await Promise.all([precosVigentes(), disponibilidade(), lerConfiguracao('tele.rede')])
    const corpo = {
      data: {
        precos,
        disponibilidade: disp,
        modalidades: { video: rede.videoAberto, escrita: rede.escritaAberta },
        minutosOferta: rede.minutosOferta,
        minutosPagamento: rede.minutosPagamento,
      },
    }
    vitrineCache = { ate: Date.now() + 15_000, corpo }
    return corpo
  }

  /** POST /api/paciente/codigo (público) */
  async codigo(ctx: HttpContext) {
    ctx.response.header('Cache-Control', 'private, no-store')
    const { celular } = await ctx.request.validateUsing(pedirCodigoValidator)
    return this.rodar(ctx, async () => ({ data: await pedirCodigo(celular, ipDe(ctx.request)) }))
  }

  /** POST /api/paciente/entrar (público) */
  async entrar(ctx: HttpContext) {
    ctx.response.header('Cache-Control', 'private, no-store')
    const d = await ctx.request.validateUsing(entrarPacienteValidator)
    return this.rodar(ctx, async () => ({ data: await entrar(d.celular, d.codigo, ipDe(ctx.request), d.origem) }))
  }

  /** POST /api/paciente/sair */
  async sair(ctx: HttpContext) {
    if (ctx.paciente) await sair(ctx.paciente.sessaoId)
    return { ok: true }
  }

  /** GET /api/paciente/eu */
  async eu(ctx: HttpContext) {
    return this.rodar(ctx, async () => ({ data: await eu(this.conta(ctx)) }))
  }

  /** POST /api/paciente/pessoas */
  async criarPessoa(ctx: HttpContext) {
    const d = await ctx.request.validateUsing(pessoaValidator)
    return this.rodar(ctx, async () => ({ data: await salvarPessoa(this.conta(ctx), d) }))
  }

  /** PUT /api/paciente/pessoas/:id */
  async editarPessoa(ctx: HttpContext) {
    const d = await ctx.request.validateUsing(pessoaValidator)
    return this.rodar(ctx, async () => ({ data: await salvarPessoa(this.conta(ctx), d, Number(ctx.params.id)) }))
  }

  /** DELETE /api/paciente/pessoas/:id (dependente) */
  async removerPessoa(ctx: HttpContext) {
    return this.rodar(ctx, async () => {
      await removerDependente(this.conta(ctx), Number(ctx.params.id))
      return { ok: true }
    })
  }

  /** GET /api/paciente/pedidos */
  async pedidos(ctx: HttpContext) {
    return this.rodar(ctx, async () => ({ data: await pedidosDaConta(this.conta(ctx)) }))
  }

  /** POST /api/paciente/pedidos */
  async comecar(ctx: HttpContext) {
    const d = await ctx.request.validateUsing(comecarPedidoValidator)
    return this.rodar(ctx, async () => {
      const contaId = this.conta(ctx)
      const codigo = await comecarPedido(contaId, {
        pessoaId: d.pessoaId,
        modalidade: d.modalidade,
        alarmes: d.alarmes,
        origem: d.origem ?? undefined,
      })
      return { data: await pedidoDoPaciente(contaId, codigo) }
    })
  }

  /** GET /api/paciente/pedidos/:codigo */
  async pedido(ctx: HttpContext) {
    return this.rodar(ctx, async () => ({ data: await pedidoDoPaciente(this.conta(ctx), ctx.params.codigo) }))
  }

  /** PUT /api/paciente/pedidos/:codigo/queixa */
  async queixa(ctx: HttpContext) {
    const { queixa } = await ctx.request.validateUsing(queixaValidator)
    return this.rodar(ctx, async () => {
      await salvarQueixa(this.conta(ctx), ctx.params.codigo, queixa)
      return { ok: true }
    })
  }

  /** POST /api/paciente/pedidos/:codigo/fotos (multipart, campo "foto") */
  async foto(ctx: HttpContext) {
    return this.rodar(ctx, async () => {
      const contaId = this.conta(ctx)
      const arquivo = ctx.request.file('foto', { size: '10mb' })
      if (!arquivo) throw new RedeErro(422, 'Escolha uma foto.', 'FOTO')
      if (!arquivo.isValid) throw new RedeErro(413, 'Foto acima de 10 MB.', 'FOTO_GRANDE')
      if (!arquivo.tmpPath) throw new RedeErro(422, 'A foto não chegou. Tente de novo.', 'FOTO')
      const dados = await readFile(arquivo.tmpPath)
      return { data: await anexarFoto(contaId, ctx.params.codigo, dados) }
    })
  }

  /** DELETE /api/paciente/pedidos/:codigo/fotos/:id */
  async apagarFoto(ctx: HttpContext) {
    return this.rodar(ctx, async () => {
      await apagarFoto(this.conta(ctx), ctx.params.codigo, Number(ctx.params.id))
      return { ok: true }
    })
  }

  /** GET /api/paciente/fotos/:id (a imagem) */
  async verFoto(ctx: HttpContext) {
    return this.rodar(ctx, async () => {
      const f = await fotoDoPaciente(this.conta(ctx), Number(ctx.params.id))
      ctx.response.header('Content-Type', f.mime)
      ctx.response.header('Cache-Control', 'private, no-store')
      ctx.response.header('X-Content-Type-Options', 'nosniff')
      return ctx.response.send(f.dados)
    })
  }

  /** POST /api/paciente/pedidos/:codigo/enviar */
  async enviar(ctx: HttpContext) {
    const d = await ctx.request.validateUsing(enviarPedidoValidator)
    return this.rodar(ctx, async () => {
      const contaId = this.conta(ctx)
      const codigo = await enviarPedido(contaId, ctx.params.codigo, d, ipDe(ctx.request))
      return { data: await pedidoDoPaciente(contaId, codigo) }
    })
  }

  /** POST /api/paciente/pedidos/:codigo/cancelar */
  async cancelar(ctx: HttpContext) {
    return this.rodar(ctx, async () => {
      const contaId = this.conta(ctx)
      await cancelarPedido(contaId, ctx.params.codigo)
      return { data: await pedidoDoPaciente(contaId, ctx.params.codigo) }
    })
  }

  /** GET /api/paciente/pedidos/:codigo/qrcode */
  async qrcode(ctx: HttpContext) {
    return this.rodar(ctx, async () => ({ data: { imagem: await qrDoPedido(this.conta(ctx), ctx.params.codigo) } }))
  }
}
