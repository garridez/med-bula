import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'
import Appointment from '#models/appointment'
import Document from '#models/document'
import MedicalRecord from '#models/medical_record'
import type User from '#models/user'
import { iaConfig, IaErro } from '#services/ia/cliente'
import { alertasDeAlergia, type Alerta, type ItemDeReceita } from '#services/ia/alertas'
import { montarContexto, itensDeReceita } from '#services/ia/contexto'
import { gerarResumo, gerarSugestoes, organizarTranscricao, responderPergunta, type SugestaoIa } from '#services/ia/tarefas'
import {
  painelIaValidator,
  resumoIaValidator,
  transcricaoIaValidator,
  perguntaIaValidator,
  decisaoIaValidator,
} from '#validators/ia'

const ZONA = 'America/Sao_Paulo'
const ENCERRADA = ['completed', 'cancelled', 'no_show', 'expired']
type TipoInteracao = 'resumo' | 'sugestoes' | 'transcricao' | 'pergunta'

/** A consulta precisa ser do médico que está pedindo. A de um colega responde 404. */
async function consultaDoMedico(id: unknown, user: User) {
  return Appointment.query()
    .where('id', Number(id) || 0)
    .where('doctor_id', user.id)
    .preload('patient')
    .first()
}

async function usoHoje(doctorId: number): Promise<number> {
  const inicio = DateTime.now().setZone(ZONA).startOf('day').toUTC().toSQL()!
  const r = await db.from('ia_interacoes').where('doctor_id', doctorId).where('created_at', '>=', inicio).count('* as n')
  return Number(r[0].n)
}

async function registrar(
  user: User,
  consultaId: number,
  tipo: TipoInteracao,
  dados: { pergunta?: string; resposta?: unknown; modelo?: string; entrada?: number | null; saida?: number | null; ok?: boolean }
) {
  await db.table('ia_interacoes').insert({
    clinic_id: user.clinicId,
    doctor_id: user.id,
    appointment_id: consultaId,
    tipo,
    pergunta: dados.pergunta ?? null,
    resposta: dados.resposta === undefined ? null : JSON.stringify(dados.resposta),
    modelo_ia: dados.modelo ?? null,
    tokens_entrada: dados.entrada ?? null,
    tokens_saida: dados.saida ?? null,
    ok: dados.ok ?? true,
  })
}

const visaoSugestao = (s: any) => ({
  id: Number(s.id),
  origem: s.origem,
  bloco: s.bloco,
  tipo: s.tipo,
  titulo: s.titulo,
  texto: s.texto,
  dados: typeof s.dados === 'string' ? JSON.parse(s.dados) : s.dados,
  status: s.status,
  createdAt: s.created_at instanceof Date ? s.created_at.toISOString() : s.created_at,
})

async function sugestoesPendentes(consultaId: number) {
  const linhas = await db.from('ia_sugestoes').where('appointment_id', consultaId).where('status', 'pendente').orderBy('id', 'asc')
  return linhas.map(visaoSugestao)
}

/**
 * IA no atendimento (só médico, só nas próprias consultas).
 *
 * Travas:
 *  - A IA só propõe. O que o médico não aceita nunca entra no prontuário, e
 *    cada proposta fica guardada com o que ele fez com ela.
 *  - Alertas de alergia são regra fixa e funcionam com a IA desligada.
 *  - O provedor recebe idade, sexo e conteúdo clínico, sem identificação
 *    (services/ia/contexto.ts).
 *  - Teto de pedidos por médico por dia (IA_LIMITE_MEDICO_DIA).
 */
export default class IaController {
  /** GET /api/ia/status */
  async status({ auth }: HttpContext) {
    const cfg = iaConfig()
    const usados = cfg.ativa ? await usoHoje(auth.getUserOrFail().id) : 0
    return { data: { ativa: cfg.ativa, restanteHoje: Math.max(0, cfg.limiteMedicoDia - usados) } }
  }

  /**
   * POST /api/ia/consultas/:id/painel { rascunho?: string[] }
   * Tudo o que a aba da IA mostra, sem chamar o modelo: alertas por regra,
   * o último resumo, as sugestões pendentes e as últimas perguntas.
   */
  async painel({ params, request, auth, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const consulta = await consultaDoMedico(params.id, user)
    if (!consulta) return response.notFound({ error: 'Consulta não encontrada' })
    const { rascunho } = await request.validateUsing(painelIaValidator)
    const cfg = iaConfig()

    const docs = await Document.query().where('appointment_id', consulta.id).whereNot('status', 'cancelled')
    const itens: ItemDeReceita[] = [
      ...(rascunho ?? []).filter((t) => t.trim()).map((texto) => ({ texto, origem: 'rascunho' as const })),
      ...itensDeReceita(docs),
    ]
    const alertas: Alerta[] = alertasDeAlergia(consulta.patient?.allergies, itens)

    // Exame pedido em consulta anterior: o sistema não guarda resultado,
    // então só lembra o médico de conferir.
    if (!ENCERRADA.includes(consulta.status)) {
      const desde = consulta.scheduledAt.minus({ days: 180 }).toSQL()!
      const pedido = await Document.query()
        .where('patient_id', consulta.patientId)
        .where('clinic_id', consulta.clinicId)
        .where('type', 'exam_request')
        .whereNot('status', 'cancelled')
        .where((q) => q.whereNull('appointment_id').orWhereNot('appointment_id', consulta.id))
        .where('created_at', '>=', desde)
        .where('created_at', '<', consulta.scheduledAt.toSQL()!)
        .orderBy('created_at', 'desc')
        .first()
      const nomes = ((((pedido?.payload as any)?.items ?? []) as any[]).map((i) => String(i?.name ?? '').trim()).filter(Boolean)).slice(0, 6)
      if (pedido && nomes.length) {
        alertas.push({
          tipo: 'exames',
          gravidade: 'info',
          titulo: 'Exames pedidos antes',
          texto: `Em ${pedido.createdAt.setZone(ZONA).toFormat('dd/MM/yyyy')} foram pedidos: ${nomes.join(', ')}. Confira os resultados com o paciente.`,
          chave: `exames:${pedido.id}`,
        })
      }
    }

    const ultimoResumo = await db
      .from('ia_interacoes')
      .where('appointment_id', consulta.id)
      .where('tipo', 'resumo')
      .where('ok', true)
      .orderBy('id', 'desc')
      .first()
    const perguntas = await db
      .from('ia_interacoes')
      .where('appointment_id', consulta.id)
      .where('tipo', 'pergunta')
      .where('ok', true)
      .orderBy('id', 'desc')
      .limit(5)
    const json = (v: unknown) => (typeof v === 'string' ? JSON.parse(v) : v)

    return {
      data: {
        ia: {
          ativa: cfg.ativa,
          restanteHoje: cfg.ativa ? Math.max(0, cfg.limiteMedicoDia - (await usoHoje(user.id))) : 0,
        },
        alertas,
        resumo: ultimoResumo ? { ...(json(ultimoResumo.resposta) as object), geradoEm: ultimoResumo.created_at } : null,
        sugestoes: await sugestoesPendentes(consulta.id),
        perguntas: perguntas
          .reverse()
          .map((p) => ({ id: Number(p.id), pergunta: p.pergunta, ...(json(p.resposta) as object), em: p.created_at })),
      },
    }
  }

  /** Confere chave, teto do dia e a consulta antes de qualquer pedido ao modelo. */
  private async preparar(ctx: HttpContext, opcoes: { escreve: boolean }) {
    const user = ctx.auth.getUserOrFail()
    const cfg = iaConfig()
    if (!cfg.ativa) {
      ctx.response.serviceUnavailable({ code: 'IA_DESLIGADA', error: 'A IA ainda não está ligada neste servidor.' })
      return null
    }
    const consulta = await consultaDoMedico(ctx.params.id, user)
    if (!consulta || !consulta.patient) {
      ctx.response.notFound({ error: 'Consulta não encontrada' })
      return null
    }
    if (opcoes.escreve && ENCERRADA.includes(consulta.status)) {
      ctx.response.conflict({
        code: 'PRONTUARIO_FINALIZADO',
        error: 'Esta consulta já foi encerrada: o prontuário não recebe mais sugestões.',
      })
      return null
    }
    if ((await usoHoje(user.id)) >= cfg.limiteMedicoDia) {
      ctx.response.tooManyRequests({ code: 'IA_LIMITE', error: 'Você atingiu o limite de pedidos à IA por hoje.' })
      return null
    }
    return { user, consulta, paciente: consulta.patient }
  }

  private falha(ctx: HttpContext, e: unknown) {
    if (e instanceof IaErro) return ctx.response.status(e.status).send({ code: `IA_${e.codigo.toUpperCase()}`, error: e.message })
    throw e
  }

  /** POST /api/ia/consultas/:id/resumo { refazer? } */
  async resumo(ctx: HttpContext) {
    const { refazer } = await ctx.request.validateUsing(resumoIaValidator)
    const p = await this.preparar(ctx, { escreve: false })
    if (!p) return
    if (!refazer) {
      const pronto = await db
        .from('ia_interacoes')
        .where('appointment_id', p.consulta.id)
        .where('tipo', 'resumo')
        .where('ok', true)
        .orderBy('id', 'desc')
        .first()
      if (pronto) {
        const r = typeof pronto.resposta === 'string' ? JSON.parse(pronto.resposta) : pronto.resposta
        return { data: { ...r, geradoEm: pronto.created_at } }
      }
    }
    try {
      const contexto = await montarContexto(p.consulta, p.user, p.paciente)
      const r = await gerarResumo(contexto.texto)
      await registrar(p.user, p.consulta.id, 'resumo', { resposta: r.dados, modelo: r.modelo, entrada: r.tokensEntrada, saida: r.tokensSaida })
      return { data: { ...r.dados, geradoEm: new Date().toISOString() } }
    } catch (e) {
      if (e instanceof IaErro) await registrar(p.user, p.consulta.id, 'resumo', { ok: false })
      return this.falha(ctx, e)
    }
  }

  private async guardarSugestoes(user: User, consultaId: number, origem: 'registro' | 'transcricao', lista: SugestaoIa[], modelo: string) {
    const registro = await MedicalRecord.query().where('appointment_id', consultaId).orderBy('id', 'asc').first()
    await db.transaction(async (trx) => {
      // As pendentes da mesma origem dão lugar às novas (ficam guardadas como substituídas).
      await trx
        .from('ia_sugestoes')
        .where('appointment_id', consultaId)
        .where('origem', origem)
        .where('status', 'pendente')
        .update({ status: 'substituida', decidida_em: new Date() })
      for (const s of lista) {
        await trx.table('ia_sugestoes').insert({
          clinic_id: user.clinicId,
          doctor_id: user.id,
          appointment_id: consultaId,
          medical_record_id: registro?.id ?? null,
          origem,
          bloco: s.bloco,
          tipo: s.tipo,
          titulo: s.titulo,
          texto: s.texto,
          dados: s.dados ? JSON.stringify(s.dados) : null,
          modelo_ia: modelo.slice(0, 80),
        })
      }
    })
    return sugestoesPendentes(consultaId)
  }

  /** POST /api/ia/consultas/:id/sugestoes */
  async sugestoes(ctx: HttpContext) {
    const p = await this.preparar(ctx, { escreve: true })
    if (!p) return
    try {
      const contexto = await montarContexto(p.consulta, p.user, p.paciente)
      const r = await gerarSugestoes(contexto.texto)
      const pendentes = await this.guardarSugestoes(p.user, p.consulta.id, 'registro', r.dados, r.modelo)
      await registrar(p.user, p.consulta.id, 'sugestoes', { resposta: { total: r.dados.length }, modelo: r.modelo, entrada: r.tokensEntrada, saida: r.tokensSaida })
      return { data: { sugestoes: pendentes, novas: r.dados.length } }
    } catch (e) {
      if (e instanceof IaErro) await registrar(p.user, p.consulta.id, 'sugestoes', { ok: false })
      return this.falha(ctx, e)
    }
  }

  /**
   * POST /api/ia/consultas/:id/transcricao { texto, origem? }
   *
   * Texto da consulta (ditado ou colado; no futuro, transcrito do telefone)
   * organizado nos blocos do SOAP como sugestão. O texto recebido não é
   * gravado: fica só o que o médico aceitar.
   */
  async transcricao(ctx: HttpContext) {
    const { texto, origem } = await ctx.request.validateUsing(transcricaoIaValidator)
    const p = await this.preparar(ctx, { escreve: true })
    if (!p) return
    try {
      const contexto = await montarContexto(p.consulta, p.user, p.paciente)
      const r = await organizarTranscricao(contexto.texto, texto)
      const pendentes = await this.guardarSugestoes(p.user, p.consulta.id, 'transcricao', r.dados, r.modelo)
      await registrar(p.user, p.consulta.id, 'transcricao', {
        resposta: { total: r.dados.length, origem: origem ?? 'colado', caracteres: texto.length },
        modelo: r.modelo,
        entrada: r.tokensEntrada,
        saida: r.tokensSaida,
      })
      return { data: { sugestoes: pendentes, novas: r.dados.length } }
    } catch (e) {
      if (e instanceof IaErro) await registrar(p.user, p.consulta.id, 'transcricao', { ok: false })
      return this.falha(ctx, e)
    }
  }

  /** POST /api/ia/consultas/:id/perguntar { pergunta } */
  async perguntar(ctx: HttpContext) {
    const { pergunta } = await ctx.request.validateUsing(perguntaIaValidator)
    const p = await this.preparar(ctx, { escreve: false })
    if (!p) return
    try {
      const contexto = await montarContexto(p.consulta, p.user, p.paciente)
      const r = await responderPergunta(contexto.texto, pergunta)
      await registrar(p.user, p.consulta.id, 'pergunta', { pergunta, resposta: r.dados, modelo: r.modelo, entrada: r.tokensEntrada, saida: r.tokensSaida })
      return { data: { pergunta, ...r.dados, em: new Date().toISOString() } }
    } catch (e) {
      if (e instanceof IaErro) await registrar(p.user, p.consulta.id, 'pergunta', { pergunta, ok: false })
      return this.falha(ctx, e)
    }
  }

  /**
   * POST /api/ia/sugestoes/:id/decidir { decisao: 'aceita' | 'ignorada' }
   * Só marca a decisão. Quem escreve no prontuário é a tela do médico, pelo
   * salvamento normal do registro.
   */
  async decidir({ params, request, auth, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const { decisao } = await request.validateUsing(decisaoIaValidator)
    const s = await db.from('ia_sugestoes').where('id', Number(params.id) || 0).where('doctor_id', user.id).first()
    if (!s) return response.notFound({ error: 'Sugestão não encontrada' })
    if (s.status !== 'pendente') return response.conflict({ error: 'Esta sugestão já foi decidida.' })

    if (decisao === 'aceita') {
      const consulta = await Appointment.find(s.appointment_id)
      if (!consulta || ENCERRADA.includes(consulta.status)) {
        return response.conflict({ code: 'PRONTUARIO_FINALIZADO', error: 'Esta consulta já foi encerrada.' })
      }
    }
    const registro = await MedicalRecord.query().where('appointment_id', s.appointment_id).orderBy('id', 'asc').first()
    const mudou = await db
      .from('ia_sugestoes')
      .where('id', s.id)
      .where('status', 'pendente')
      .update({ status: decisao, decidida_em: new Date(), medical_record_id: registro?.id ?? s.medical_record_id })
    if (!mudou) return response.conflict({ error: 'Esta sugestão já foi decidida.' })
    return { data: visaoSugestao({ ...s, status: decisao }) }
  }
}
