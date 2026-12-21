import type { HttpContext } from '@adonisjs/core/http'
import { ipDe, RedeErro, responderErro } from '#services/rede/comum'
import {
  abrirSala,
  conferirTiquete,
  encerrarSala,
  enviarSinal,
  iceDaSala,
  lerSinais,
  marcarConexao,
  medicoEntrou,
  novoLink,
  pacienteEntra,
  paraPaciente,
  salaDoMedico,
  salaIdDoMedico,
  salaIdDoPaciente,
} from '#services/sala/sala'
import { enviarLinkDaSala } from '#services/sala/envio_whatsapp'
import { conexaoValidator, entrarSalaValidator, sinalValidator, tiqueteValidator } from '#validators/sala'

/**
 * Sala de vídeo da teleconsulta.
 *  - Médico (logado, rota só de médico): /api/consultas/:id/sala/*
 *  - Paciente (link com token): /api/public/salas/:token/*
 *  - Worker do TURN: /api/public/turn/conferir
 */
export default class SalaController {
  private async rodar(ctx: HttpContext, fn: () => Promise<unknown>) {
    ctx.response.header('Cache-Control', 'private, no-store')
    try {
      return await fn()
    } catch (e) {
      return responderErro(ctx, e)
    }
  }
  private usuario(ctx: HttpContext) {
    return ctx.auth.getUserOrFail().id
  }
  private consulta(ctx: HttpContext) {
    const id = Number(ctx.params.id)
    if (!Number.isInteger(id) || id <= 0) throw new RedeErro(404, 'Consulta não encontrada.')
    return id
  }

  // ------------------------------------------------------------ médico

  /** GET /api/consultas/:id/sala */
  async mostrar(ctx: HttpContext) {
    return this.rodar(ctx, async () => ({ data: await salaDoMedico(this.usuario(ctx), this.consulta(ctx)) }))
  }

  /** POST /api/consultas/:id/sala */
  async abrir(ctx: HttpContext) {
    return this.rodar(ctx, async () => ({ data: await abrirSala(this.usuario(ctx), this.consulta(ctx)) }))
  }

  /** POST /api/consultas/:id/sala/novo-link */
  async novoLink(ctx: HttpContext) {
    return this.rodar(ctx, async () => ({ data: await novoLink(this.usuario(ctx), this.consulta(ctx)) }))
  }

  /** POST /api/consultas/:id/sala/whatsapp: manda o link pelo WhatsApp do bula. */
  async enviarWhatsapp(ctx: HttpContext) {
    return this.rodar(ctx, async () => ({ data: await enviarLinkDaSala(this.usuario(ctx), this.consulta(ctx)) }))
  }

  /** POST /api/consultas/:id/sala/encerrar */
  async encerrar(ctx: HttpContext) {
    return this.rodar(ctx, async () => {
      await encerrarSala(this.usuario(ctx), this.consulta(ctx))
      return { ok: true }
    })
  }

  /** POST /api/consultas/:id/sala/entrar: a câmera do médico abriu. */
  async medicoEntra(ctx: HttpContext) {
    return this.rodar(ctx, async () => {
      const sala = await medicoEntrou(this.usuario(ctx), this.consulta(ctx))
      return { data: { sala, ...(await iceDaSala(sala, 'medico')) } }
    })
  }

  /** POST /api/consultas/:id/sala/ice: servidores ICE de novo (TURN com tíquete novo). */
  async iceMedico(ctx: HttpContext) {
    return this.rodar(ctx, async () => {
      const sala = await salaIdDoMedico(this.usuario(ctx), this.consulta(ctx))
      return { data: await iceDaSala(sala, 'medico') }
    })
  }

  /** POST /api/consultas/:id/sala/sinais */
  async sinalMedico(ctx: HttpContext) {
    const { tipo, corpo } = await ctx.request.validateUsing(sinalValidator)
    return this.rodar(ctx, async () => {
      const sala = await salaIdDoMedico(this.usuario(ctx), this.consulta(ctx))
      return { data: { id: await enviarSinal(sala, 'medico', tipo, corpo) } }
    })
  }

  /** GET /api/consultas/:id/sala/sinais?depois= */
  async sinaisMedico(ctx: HttpContext) {
    return this.rodar(ctx, async () => {
      const sala = await salaIdDoMedico(this.usuario(ctx), this.consulta(ctx))
      return { data: await lerSinais(sala, 'medico', Number(ctx.request.input('depois', 0))) }
    })
  }

  /** POST /api/consultas/:id/sala/conexao { segundos } */
  async conexao(ctx: HttpContext) {
    const { segundos } = await ctx.request.validateUsing(conexaoValidator)
    return this.rodar(ctx, async () => {
      await marcarConexao(this.usuario(ctx), this.consulta(ctx), segundos)
      return { ok: true }
    })
  }

  // ---------------------------------------------------------- paciente

  /** GET /api/public/salas/:token */
  async paciente(ctx: HttpContext) {
    return this.rodar(ctx, async () => {
      const d = await paraPaciente(String(ctx.params.token ?? ''))
      if (!d) throw new RedeErro(404, 'Este link de consulta não existe ou foi trocado pelo médico.', 'LINK_INVALIDO')
      return { data: d }
    })
  }

  /** POST /api/public/salas/:token/entrar { consentimento, escuta, versao } */
  async pacienteEntra(ctx: HttpContext) {
    const d = await ctx.request.validateUsing(entrarSalaValidator)
    return this.rodar(ctx, async () => {
      const sala = await pacienteEntra(String(ctx.params.token ?? ''), d, ipDe(ctx.request))
      return { data: { sala, ...(await iceDaSala(sala, 'paciente')) } }
    })
  }

  /** POST /api/public/salas/:token/ice */
  async icePaciente(ctx: HttpContext) {
    return this.rodar(ctx, async () => {
      const sala = await salaIdDoPaciente(String(ctx.params.token ?? ''))
      return { data: await iceDaSala(sala, 'paciente') }
    })
  }

  /** POST /api/public/salas/:token/sinais */
  async sinalPaciente(ctx: HttpContext) {
    const { tipo, corpo } = await ctx.request.validateUsing(sinalValidator)
    return this.rodar(ctx, async () => {
      const sala = await salaIdDoPaciente(String(ctx.params.token ?? ''))
      return { data: { id: await enviarSinal(sala, 'paciente', tipo, corpo) } }
    })
  }

  /** GET /api/public/salas/:token/sinais?depois= */
  async sinaisPaciente(ctx: HttpContext) {
    return this.rodar(ctx, async () => {
      const sala = await salaIdDoPaciente(String(ctx.params.token ?? ''))
      return { data: await lerSinais(sala, 'paciente', Number(ctx.request.input('depois', 0))) }
    })
  }

  // ------------------------------------------------------------- Worker

  /** POST /api/public/turn/conferir { tiquete }: o Worker pergunta antes de dar o TURN. */
  async conferirTiquete(ctx: HttpContext) {
    const { tiquete } = await ctx.request.validateUsing(tiqueteValidator)
    ctx.response.header('Cache-Control', 'no-store')
    const r = await conferirTiquete(tiquete)
    if (!r) return ctx.response.forbidden({ ok: false })
    return { ok: true, sala: r.sala, quem: r.quem }
  }
}
