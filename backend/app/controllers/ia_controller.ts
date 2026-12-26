import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'
import Appointment from '#models/appointment'
import Document from '#models/document'
import MedicalRecord from '#models/medical_record'
import type User from '#models/user'
import type { IncomingMessage } from 'node:http'
import { iaConfig, IaErro, transcreverAudio, tipoDeAudioAceito } from '#services/ia/cliente'
import { alertasDeAlergia, type Alerta, type ItemDeReceita } from '#services/ia/alertas'
import { montarContexto, itensDeReceita, limpador, dicasParaEscuta, type DicasDeEscuta } from '#services/ia/contexto'
import { abrirVivo, enviarVivo, colherVivo, fecharVivo, VivoPerdido, VivoNoLimite } from '#services/ia/vivo'
import { lerConfiguracao } from '#services/configuracoes'
import { permitidoNaConsulta, existentes as ganchosExistentes, guardarSugestoes as guardarGanchos } from '#services/ganchos'
import Patient from '#models/patient'
import { gerarResumo, gerarSugestoes, organizarTranscricao, responderPergunta, type SugestaoIa } from '#services/ia/tarefas'
import { textoDosCandidatosCid } from '#services/compartilhado/tarefas_ia'
import { candidatosDaAvaliacao, normalizarCodigo, type ItemCid } from '#services/cid/cid10'
import {
  painelIaValidator,
  resumoIaValidator,
  transcricaoIaValidator,
  perguntaIaValidator,
  decisaoIaValidator,
  escutaIaValidator,
  preferenciasIaValidator,
} from '#validators/ia'

const ZONA = 'America/Sao_Paulo'
const ENCERRADA = ['completed', 'cancelled', 'no_show', 'expired']
type TipoInteracao = 'resumo' | 'sugestoes' | 'transcricao' | 'pergunta' | 'parcial'

// ---- Escuta da consulta pelo microfone ----
/** Versão do termo que o médico confirma ao ligar a escuta (o texto está na tela, em PainelIa.vue). */
const TERMO_ESCUTA = 'v1-2026-12'
/** Um trecho de até 60 s a 32 kbit/s tem uns 250 KB; 12 MB é folga para qualquer navegador. */
const AUDIO_MAX_BYTES = 12 * 1024 * 1024
/** Escuta esquecida aberta deixa de aceitar áudio depois disto. */
const ESCUTA_MAX_HORAS = 3
/** Ao vivo o som chega em pedaços de meio segundo; 2 MB (uns 40 s) é folga para rede lenta. */
const VIVO_MAX_BYTES = 2 * 1024 * 1024

// Os termos da ficha que ajudam a transcrição (remédios, alergias, diagnósticos)
// são os mesmos durante a escuta: ficam alguns minutos em memória, por escuta.
const dicasGuardadas = new Map<number, { dicas: DicasDeEscuta; ate: number }>()
async function dicasDaEscuta(escutaId: number, medico: User, pacienteId: number): Promise<DicasDeEscuta | undefined> {
  const guardada = dicasGuardadas.get(escutaId)
  if (guardada && guardada.ate > Date.now()) return guardada.dicas
  const paciente = await Patient.find(pacienteId)
  if (!paciente) return undefined
  const dicas = await dicasParaEscuta(medico, paciente)
  if (dicasGuardadas.size > 200) dicasGuardadas.clear()
  dicasGuardadas.set(escutaId, { dicas, ate: Date.now() + 20 * 60 * 1000 })
  return dicas
}

/** Lê o corpo da requisição direto na memória. O áudio nunca toca o disco. */
async function lerCorpo(req: IncomingMessage, max: number): Promise<Buffer | null> {
  const partes: Buffer[] = []
  let total = 0
  for await (const parte of req) {
    total += parte.length
    if (total > max) {
      // Passou do limite: joga fora o que já chegou e só escoa o resto, para
      // o navegador receber a resposta em vez de uma conexão cortada.
      partes.length = 0
      if (total > max * 4) {
        req.destroy()
        return null
      }
      continue
    }
    partes.push(parte as Buffer)
  }
  return total > max ? null : Buffer.concat(partes)
}

async function segundosDeEscutaHoje(doctorId: number): Promise<number> {
  const inicio = DateTime.now().setZone(ZONA).startOf('day').toUTC().toSQL()!
  const r = await db
    .from('ia_escutas')
    .where('doctor_id', doctorId)
    .whereRaw('COALESCE(aberta_no_servidor_em, iniciada_em) >= ?', [inicio])
    .sum('segundos as s')
  return Number(r[0].s ?? 0)
}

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
  // As organizações feitas durante a escuta não gastam este teto: o limite delas são os minutos de escuta.
  const r = await db.from('ia_interacoes').where('doctor_id', doctorId).whereNot('tipo', 'parcial').where('created_at', '>=', inicio).count('* as n')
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
  /** 'computador': veio da IA do computador do médico, sem conexão (med.bula Local). */
  onde: s.onde ?? 'servidor',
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
/**
 * Sugestão de CID que não está entre os candidatos da tabela oficial sai; a
 * que fica leva a descrição oficial (a da IA pode estar errada).
 */
export function soCidsDaLista(lista: SugestaoIa[], candidatos: ItemCid[]): SugestaoIa[] {
  const oficiais = new Map(candidatos.map((c) => [c.codigo, c]))
  return lista.flatMap((s) => {
    if (s.tipo !== 'cid') return [s]
    const codigo = normalizarCodigo(String((s.dados as any)?.code ?? ''))
    const oficial = codigo ? oficiais.get(codigo) : undefined
    if (!oficial) return []
    return [{ ...s, dados: { code: oficial.codigo, description: oficial.descricao } }]
  })
}

export default class IaController {
  /** GET /api/ia/status */
  async status({ auth }: HttpContext) {
    const cfg = iaConfig()
    const usados = cfg.ativa ? await usoHoje(auth.getUserOrFail().id) : 0
    const user = auth.getUserOrFail()
    const escuta = await lerConfiguracao('ia.escuta')
    return {
      data: {
        ativa: cfg.ativa,
        restanteHoje: Math.max(0, cfg.limiteMedicoDia - usados),
        /** O dono deixou a escuta sugerir ganchos de conversa. */
        ganchosDisponiveis: escuta.ganchos,
        preferencias: this.preferenciasDe(user),
      },
    }
  }

  /** `escutaAutomatica: null` = nunca respondeu à pergunta da primeira ativação. */
  private preferenciasDe(user: { preferencias?: any }) {
    const p = user.preferencias ?? {}
    return {
      escutaAutomatica: typeof p.escutaAutomatica === 'boolean' ? (p.escutaAutomatica as boolean) : null,
      ganchos: p.ganchos !== false,
    }
  }

  /** PATCH /api/ia/preferencias { escutaAutomatica?, ganchos? } (só médico) */
  async preferencias({ auth, request, response }: HttpContext) {
    const user = auth.getUserOrFail()
    if (user.role !== 'doctor') return response.forbidden({ error: 'Só o médico muda estas preferências.' })
    const novo = await request.validateUsing(preferenciasIaValidator)
    user.preferencias = { ...(user.preferencias ?? {}), ...novo }
    await user.save()
    return { data: this.preferenciasDe(user) }
  }

  // ------------------------------------------------------------------
  // Escuta da consulta pelo microfone
  //
  // Travas:
  //  - Só começa com o consentimento do paciente declarado pelo médico; a
  //    declaração fica gravada com data, hora e versão do termo.
  //  - O áudio passa pela memória do servidor a caminho da transcrição e é
  //    descartado. Não vai para disco, banco nem log.
  //  - O texto transcrito volta para a aba do médico e também não é gravado:
  //    só vira prontuário o que ele aceitar, bloco a bloco.
  //  - Teto de minutos por médico por dia (IA_ESCUTA_MIN_MEDICO_DIA).
  // ------------------------------------------------------------------

  /** POST /api/ia/consultas/:id/escuta { consentimento: true } */
  async escutaIniciar(ctx: HttpContext) {
    const { consentimento, reserva, automatica } = await ctx.request.validateUsing(escutaIaValidator)
    const p = await this.preparar(ctx, { escreve: true })
    if (!p) return
    if (consentimento !== true) {
      return ctx.response.unprocessableEntity({
        code: 'ESCUTA_SEM_CONSENTIMENTO',
        error: 'A escuta só começa depois de o paciente ser informado e autorizar.',
      })
    }
    // Teleconsulta: com a sala de vídeo aberta, vale o aceite do próprio
    // paciente na sala (gravado com hora), não só a declaração do médico.
    const sala = await db
      .from('tele_salas')
      .where('appointment_id', p.consulta.id)
      .whereNull('encerrada_em')
      .select('escuta_consentida_em', 'paciente_entrou_em')
      .first()
      .catch(() => null)
    if (sala && !sala.escuta_consentida_em) {
      return ctx.response.conflict({
        code: 'ESCUTA_SEM_CONSENTIMENTO_PACIENTE',
        error: sala.paciente_entrou_em
          ? 'O paciente aceitou um termo antigo, sem a transcrição por IA. Encerre esta sala e abra outra para ele aceitar o termo atual.'
          : 'Na teleconsulta, a escuta liga quando o paciente entrar na sala e aceitar o termo.',
      })
    }
    const cfg = iaConfig()
    const usados = await segundosDeEscutaHoje(p.user.id)
    if (usados >= cfg.escutaMinutosDia * 60) {
      return ctx.response.tooManyRequests({ code: 'ESCUTA_LIMITE', error: 'Você atingiu o limite de minutos de escuta por hoje.' })
    }
    const agora = new Date()
    // Uma escuta por consulta de cada vez: a anterior, se ficou aberta, é encerrada.
    const abertas = await db.from('ia_escutas').where('appointment_id', p.consulta.id).whereNull('encerrada_em').select('id')
    for (const a of abertas) await fecharVivo(Number(a.id), 0)
    await db.from('ia_escutas').where('appointment_id', p.consulta.id).whereNull('encerrada_em').update({ encerrada_em: agora })
    const escuta = await lerConfiguracao('ia.escuta')
    const [linha] = await db
      .table('ia_escutas')
      .insert({
        clinic_id: p.consulta.clinicId,
        doctor_id: p.user.id,
        appointment_id: p.consulta.id,
        patient_id: p.consulta.patientId,
        consentimento_em: agora,
        consentimento_termo: TERMO_ESCUTA,
        iniciada_em: agora,
        // Ligada pela preferência do médico ao iniciar o atendimento, não pelo botão.
        automatica: automatica === true,
      })
      .returning('id')
    return {
      data: {
        id: Number(linha.id ?? linha),
        // O interruptor do admin decide; `reserva` é a tela pedindo trechos depois de o ao vivo falhar.
        modo: escuta.modo === 'vivo' && !reserva ? 'vivo' : 'trechos',
        soapAoVivo: escuta.soapAoVivo,
        parcialS: cfg.parcialS,
        trechoMaxS: cfg.escutaTrechoS,
        trechoMinS: Math.max(2, Math.min(15, Math.floor(cfg.escutaTrechoS / 2))),
        restanteMin: Math.max(0, Math.floor((cfg.escutaMinutosDia * 60 - usados) / 60)),
      },
    }
  }

  /** A escuta precisa ser do médico, estar aberta e a consulta em andamento. */
  private async escutaAberta(ctx: HttpContext) {
    const user = ctx.auth.getUserOrFail()
    const escuta = await db.from('ia_escutas').where('id', Number(ctx.params.id) || 0).where('doctor_id', user.id).first()
    if (!escuta) {
      ctx.response.notFound({ error: 'Escuta não encontrada' })
      return null
    }
    return { user, escuta }
  }

  /**
   * POST /api/ia/escutas/:id/audio?segundos=N   (corpo: o áudio do trecho)
   * Devolve o texto do trecho. Nada do áudio fica guardado.
   */
  async escutaAudio(ctx: HttpContext) {
    const tipo = tipoDeAudioAceito(ctx.request.header('content-type'))
    if (!tipo) return ctx.response.status(415).send({ error: 'Formato de áudio não aceito.' })
    const e = await this.escutaAberta(ctx)
    if (!e) return
    const cfg = iaConfig()
    if (!cfg.ativa) return ctx.response.serviceUnavailable({ code: 'IA_DESLIGADA', error: 'A IA ainda não está ligada neste servidor.' })

    // Escuta gravada sem conexão (contingência): o prazo conta de quando chegou ao servidor.
    const velha = Date.now() - new Date(e.escuta.aberta_no_servidor_em ?? e.escuta.iniciada_em).getTime() > ESCUTA_MAX_HORAS * 3600 * 1000
    if (e.escuta.encerrada_em || velha) {
      return ctx.response.conflict({ code: 'ESCUTA_ENCERRADA', error: 'Esta escuta já foi encerrada.' })
    }
    const consulta = await Appointment.find(e.escuta.appointment_id)
    if (!consulta || ENCERRADA.includes(consulta.status)) {
      return ctx.response.conflict({ code: 'PRONTUARIO_FINALIZADO', error: 'Esta consulta já foi encerrada.' })
    }
    if ((await segundosDeEscutaHoje(e.user.id)) >= cfg.escutaMinutosDia * 60) {
      return ctx.response.tooManyRequests({ code: 'ESCUTA_LIMITE', error: 'Você atingiu o limite de minutos de escuta por hoje.' })
    }

    const audio = await lerCorpo(ctx.request.request, AUDIO_MAX_BYTES)
    if (!audio) return ctx.response.status(413).send({ error: 'Trecho de áudio grande demais.' })
    const segundos = Math.max(1, Math.min(120, Math.round(Number(ctx.request.input('segundos')) || 1)))
    // Trecho vazio (só o cabeçalho do arquivo): conta o tempo, não chama o provedor.
    if (audio.length < 600) {
      await db.from('ia_escutas').where('id', e.escuta.id).increment('segundos', segundos)
      return { data: { texto: '' } }
    }

    try {
      const r = await transcreverAudio(audio, tipo, await dicasDaEscuta(e.escuta.id, e.user, e.escuta.patient_id))
      await db.rawQuery(
        'UPDATE ia_escutas SET segundos = segundos + ?, trechos = trechos + 1, caracteres = caracteres + ? WHERE id = ?',
        [segundos, r.texto.length, e.escuta.id]
      )
      return { data: { texto: r.texto } }
    } catch (erro) {
      if (erro instanceof IaErro) {
        await db.rawQuery('UPDATE ia_escutas SET segundos = segundos + ?, falhas = falhas + 1 WHERE id = ?', [segundos, e.escuta.id])
      }
      return this.falha(ctx, erro)
    }
  }

  /** POST /api/ia/escutas/:id/encerrar */
  async escutaEncerrar(ctx: HttpContext) {
    const e = await this.escutaAberta(ctx)
    if (!e) return
    // Ao vivo: fecha a fala em andamento e devolve o texto final de todas.
    const turnos = await fecharVivo(e.escuta.id)
    dicasGuardadas.delete(e.escuta.id)
    if (!e.escuta.encerrada_em) {
      await db.from('ia_escutas').where('id', e.escuta.id).whereNull('encerrada_em').update({ encerrada_em: new Date() })
    }
    return { ok: true, data: { turnos } }
  }

  // ------------------------------------------------------------------
  // Escuta ao vivo (gpt-live-transcribe)
  //
  // O navegador manda o som cru (PCM 16 bits, mono, 24 kHz) em pedaços de
  // meio segundo e cada resposta já traz as falas que mudaram. A conexão com
  // a OpenAI fica no servidor (services/ia/vivo.ts). Mesmas travas dos
  // trechos: consentimento, dono da consulta, consulta em andamento, teto de
  // minutos, nada de áudio ou texto em disco.
  // ------------------------------------------------------------------

  /** POST /api/ia/escutas/:id/vivo  · abre (ou reabre) a sessão ao vivo desta escuta */
  async escutaVivoAbrir(ctx: HttpContext) {
    const e = await this.escutaAberta(ctx)
    if (!e) return
    const cfg = iaConfig()
    if (!cfg.ativa) return ctx.response.serviceUnavailable({ code: 'IA_DESLIGADA', error: 'A IA ainda não está ligada neste servidor.' })
    // Escuta gravada sem conexão (contingência): o prazo conta de quando chegou ao servidor.
    const velha = Date.now() - new Date(e.escuta.aberta_no_servidor_em ?? e.escuta.iniciada_em).getTime() > ESCUTA_MAX_HORAS * 3600 * 1000
    if (e.escuta.encerrada_em || velha) {
      return ctx.response.conflict({ code: 'ESCUTA_ENCERRADA', error: 'Esta escuta já foi encerrada.' })
    }
    const consulta = await Appointment.find(e.escuta.appointment_id)
    if (!consulta || ENCERRADA.includes(consulta.status)) {
      return ctx.response.conflict({ code: 'PRONTUARIO_FINALIZADO', error: 'Esta consulta já foi encerrada.' })
    }
    if ((await lerConfiguracao('ia.escuta')).modo !== 'vivo') {
      return ctx.response.conflict({ code: 'VIVO_DESLIGADO', error: 'A transcrição ao vivo está desligada.' })
    }
    const restantes = cfg.escutaMinutosDia * 60 - (await segundosDeEscutaHoje(e.user.id))
    if (restantes <= 0) {
      return ctx.response.tooManyRequests({ code: 'ESCUTA_LIMITE', error: 'Você atingiu o limite de minutos de escuta por hoje.' })
    }
    try {
      const dicas = await dicasDaEscuta(e.escuta.id, e.user, e.escuta.patient_id)
      await abrirVivo({
        escutaId: e.escuta.id,
        doctorId: e.user.id,
        segundosRestantes: restantes,
        contexto: dicas?.contexto ?? 'Consulta médica em português do Brasil, conversa entre médico e paciente.',
        palavras: dicas?.palavras ?? [],
      })
      await db.from('ia_escutas').where('id', e.escuta.id).update({ modo: 'vivo' })
      return { data: { ok: true } }
    } catch (erro) {
      if (erro instanceof IaErro) {
        await db.from('ia_escutas').where('id', e.escuta.id).increment('falhas', 1)
        return ctx.response.status(erro.status).send({ code: 'VIVO_INDISPONIVEL', error: 'A transcrição ao vivo não abriu agora.' })
      }
      throw erro
    }
  }

  /**
   * POST /api/ia/escutas/:id/vivo/audio?fim=1&desde=N   (corpo: PCM 16 bits, mono, 24 kHz)
   * `fim=1` fecha a fala (a tela detectou uma pausa). Corpo vazio só busca o
   * texto. Devolve as falas que mudaram desde `desde`.
   */
  async escutaVivoAudio(ctx: HttpContext) {
    const user = ctx.auth.getUserOrFail()
    const escutaId = Number(ctx.params.id) || 0
    const tipo = String(ctx.request.header('content-type') ?? '').split(';')[0].trim().toLowerCase()
    if (tipo !== 'application/octet-stream') return ctx.response.status(415).send({ error: 'Formato de áudio não aceito.' })
    const pcm = await lerCorpo(ctx.request.request, VIVO_MAX_BYTES)
    if (!pcm) return ctx.response.status(413).send({ error: 'Pedaço de áudio grande demais.' })
    const desde = Math.max(0, Math.floor(Number(ctx.request.input('desde')) || 0))
    try {
      const contou = await enviarVivo(escutaId, user.id, pcm, ctx.request.input('fim') === '1')
      // A sessão em memória já garante dono e escuta aberta. A cada poucos
      // segundos de som, confere no banco se a consulta não foi encerrada por
      // outro caminho.
      if (contou) {
        const linha = await db
          .from('ia_escutas as e')
          .join('appointments as a', 'a.id', 'e.appointment_id')
          .where('e.id', escutaId)
          .where('e.doctor_id', user.id)
          .select('e.encerrada_em', 'a.status')
          .first()
        if (!linha || linha.encerrada_em || ENCERRADA.includes(linha.status)) {
          await fecharVivo(escutaId, 0)
          return ctx.response.conflict({ code: 'ESCUTA_ENCERRADA', error: 'Esta escuta já foi encerrada.' })
        }
      }
      return { data: colherVivo(escutaId, user.id, desde) }
    } catch (erro) {
      if (erro instanceof VivoPerdido) {
        return ctx.response.conflict({ code: 'VIVO_PERDIDO', error: 'A transcrição ao vivo caiu.' })
      }
      if (erro instanceof VivoNoLimite) {
        await fecharVivo(escutaId, 0)
        return ctx.response.tooManyRequests({ code: 'ESCUTA_LIMITE', error: 'Você atingiu o limite de minutos de escuta por hoje.' })
      }
      throw erro
    }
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

    const docs = await Document.semPdf().where('appointment_id', consulta.id).whereNot('status', 'cancelled')
    const itens: ItemDeReceita[] = [
      ...(rascunho ?? []).filter((t) => t.trim()).map((texto) => ({ texto, origem: 'rascunho' as const })),
      ...itensDeReceita(docs),
    ]
    const alertas: Alerta[] = alertasDeAlergia(consulta.patient?.allergies, itens)

    // Exame pedido em consulta anterior: o sistema não guarda resultado,
    // então só lembra o médico de conferir.
    if (!ENCERRADA.includes(consulta.status)) {
      const desde = consulta.scheduledAt.minus({ days: 180 }).toSQL()!
      const pedido = await Document.semPdf()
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
          escutaRestanteMin: cfg.ativa
            ? Math.max(0, Math.floor((cfg.escutaMinutosDia * 60 - (await segundosDeEscutaHoje(user.id))) / 60))
            : 0,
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
  private async preparar(ctx: HttpContext, opcoes: { escreve: boolean; semTeto?: boolean }) {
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
    if (!opcoes.semTeto && (await usoHoje(user.id)) >= cfg.limiteMedicoDia) {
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
      // CID só da tabela oficial e só do que está na Avaliação: a IA escolhe
      // entre os candidatos que a busca acha no texto do A (sem A, sem CID).
      const registro = await MedicalRecord.query().where('appointment_id', p.consulta.id).orderBy('id', 'asc').first()
      const candidatos = await candidatosDaAvaliacao(registro?.assessment)
      const r = await gerarSugestoes(contexto.texto + textoDosCandidatosCid(candidatos))
      r.dados = soCidsDaLista(r.dados, candidatos)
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
    const { texto, origem, parcial } = await ctx.request.validateUsing(transcricaoIaValidator)
    const p = await this.preparar(ctx, { escreve: true, semTeto: parcial === true })
    if (!p) return
    // Organizar durante a escuta: só com uma escuta aberta nesta consulta, e
    // não mais que uma vez a cada intervalo. Não gasta o teto de pedidos do
    // dia (o limite são os minutos de escuta).
    let escutaParcial: number | null = null
    if (parcial) {
      const aberta = await db
        .from('ia_escutas')
        .where('appointment_id', p.consulta.id)
        .where('doctor_id', p.user.id)
        .whereNull('encerrada_em')
        .orderBy('id', 'desc')
        .first()
      if (!aberta) return ctx.response.conflict({ code: 'ESCUTA_ENCERRADA', error: 'Não há escuta aberta nesta consulta.' })
      const ultima = await db
        .from('ia_interacoes')
        .where('appointment_id', p.consulta.id)
        .where('tipo', 'parcial')
        .orderBy('id', 'desc')
        .first()
      const minimo = Math.max(5, Math.floor(iaConfig().parcialS * 0.7)) * 1000
      if (ultima && Date.now() - new Date(ultima.created_at).getTime() < minimo) {
        return ctx.response.tooManyRequests({ code: 'PARCIAL_CEDO', error: 'O SOAP acabou de ser atualizado.' })
      }
      escutaParcial = Number(aberta.id)
    }
    const tipoInteracao: TipoInteracao = parcial ? 'parcial' : 'transcricao'
    try {
      const contexto = await montarContexto(p.consulta, p.user, p.paciente)
      // O texto da conversa também vai sem nome, CPF, telefone e e-mail.
      // Ganchos de conversa: só na organização final e só se permitidos nesta consulta.
      const comGanchos = !parcial && (await permitidoNaConsulta(p.user, p.consulta.id))
      const r = await organizarTranscricao(contexto.texto, limpador(p.paciente.fullName)(texto, 150000), {
        parcial: parcial === true,
        ganchos: comGanchos ? { existentes: await ganchosExistentes(p.user.id, p.consulta.patientId) } : undefined,
      })
      if (escutaParcial) {
        // A escuta foi encerrada enquanto o modelo respondia: a organização
        // final vale mais que esta parcial, que é descartada.
        const ainda = await db.from('ia_escutas').where('id', escutaParcial).whereNull('encerrada_em').first()
        if (!ainda) return ctx.response.conflict({ code: 'ESCUTA_ENCERRADA', error: 'A escuta foi encerrada.' })
        await db.from('ia_escutas').where('id', escutaParcial).increment('parciais', 1)
      }
      const pendentes = await this.guardarSugestoes(p.user, p.consulta.id, 'transcricao', r.dados, r.modelo)
      await registrar(p.user, p.consulta.id, tipoInteracao, {
        resposta: { total: r.dados.length, origem: origem ?? 'colado', caracteres: texto.length },
        modelo: r.modelo,
        entrada: r.tokensEntrada,
        saida: r.tokensSaida,
      })
      // Falha ao guardar gancho não derruba o SOAP da consulta.
      const ganchos = comGanchos
        ? await guardarGanchos(
            { id: p.consulta.id, clinicId: p.consulta.clinicId, patientId: p.consulta.patientId },
            p.user.id,
            r.ganchos,
            r.modelo
          ).catch(() => 0)
        : 0
      return { data: { sugestoes: pendentes, novas: r.dados.length, ganchos } }
    } catch (e) {
      if (e instanceof IaErro) await registrar(p.user, p.consulta.id, tipoInteracao, { ok: false })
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
    const { decisao, automatica } = await request.validateUsing(decisaoIaValidator)
    const s = await db.from('ia_sugestoes').where('id', Number(params.id) || 0).where('doctor_id', user.id).first()
    if (!s) return response.notFound({ error: 'Sugestão não encontrada' })
    // Durante a escuta as sugestões são refeitas a cada minuto: a que o médico
    // estava lendo pode ter acabado de ser trocada, e a decisão dele ainda vale.
    if (s.status !== 'pendente' && s.status !== 'substituida') return response.conflict({ error: 'Esta sugestão já foi decidida.' })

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
      .whereIn('status', ['pendente', 'substituida'])
      .update({
        status: decisao,
        decidida_em: new Date(),
        medical_record_id: registro?.id ?? s.medical_record_id,
        aceita_automaticamente: decisao === 'aceita' && automatica === true,
      })
    if (!mudou) return response.conflict({ error: 'Esta sugestão já foi decidida.' })
    return { data: visaoSugestao({ ...s, status: decisao }) }
  }
}
