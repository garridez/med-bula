/**
 * Sem servidor, as telas continuam chamando a API de sempre (useApi). Este
 * arquivo responde no lugar dele, com o que está no cofre, e transforma as
 * escritas em operações na fila (claude/medbula-contingencia-modelo.md, seção 6).
 *
 * Com o servidor no ar, `capturar` guarda no cofre o que as telas leram, para
 * estar ali quando ele cair.
 */
import type { Cofre } from './cofre'
import { canonico, valorDoBloco, type BlocoContingencia } from '~/utils/compartilhado/canonico'
import { normalizar } from '~/utils/compartilhado/classificacao_sncr'
import { sha256Hex } from './cripto'
import type { IaLocalRespondedor } from '~/composables/useIaLocal'
import {
  organizarLocal,
  sugerirLocal,
  decidirLocal,
  comSugestoesLocais,
  enfileirarTrilhaLocal,
  contarEscutaLocal,
  anotarTextoDaEscuta,
  dicaDaConsulta,
} from './iaLocal'

export interface Contexto {
  user: { id: number; role: string; clinicId: number | null; fullName: string; consultationPrice?: number | null }
  catalogo: (nome: 'medicamentos' | 'cid' | 'tuss') => Promise<{ colunas: string[]; linhas: unknown[][] } | null>
  /** A tela abriu uma ficha sem servidor (trilha `acesso.ficha`). */
  acessou: (pacienteId: number) => void
  /** IA deste computador (med.bula Local), se esta janela veio dele. */
  ia?: IaLocalRespondedor | null
  /** Com o servidor no ar a IA é a dele: a daqui só responde sem conexão. */
  semServidor?: boolean
}

/** A escrita não roda sem servidor: a tela recebe este erro (não é "de passagem"). */
export class SemConexao extends Error {
  status = 0
  data: { code: string; error: string }
  constructor(msg = 'Isto precisa de conexão com o servidor. O resto do atendimento continua funcionando.') {
    super(msg)
    this.data = { code: 'SEM_CONEXAO', error: msg }
  }
}

export const NAO_RESPONDE = Symbol('nao-responde')

const dia = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString('sv-SE') : null)
const num = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number(v))

function partes(caminho: string) {
  const u = new URL(caminho, 'http://x')
  return { rota: u.pathname, qs: u.searchParams }
}

export async function hashDoBloco(registro: any, bloco: BlocoContingencia) {
  return sha256Hex(canonico(valorDoBloco(registro ?? null, bloco)))
}

// ---------------------------------------------------------------------------
// Online: guarda o que passou
// ---------------------------------------------------------------------------

async function guardarConsulta(cofre: Cofre, a: any) {
  if (!a?.id) return
  await cofre.guardarEntidade('consulta', a.id, a, dia(a.scheduledAt))
  await cofre.guardarEntidade('consultaSrv', a.id, { updatedAt: a.updatedAt, status: a.status })
  if (a.patient?.id) {
    const atual = await cofre.entidade('paciente', a.patient.id)
    await cofre.guardarEntidade('paciente', a.patient.id, { ...(atual ?? {}), ...a.patient })
  }
}

async function guardarRegistro(cofre: Cofre, appointmentId: number, r: any) {
  await cofre.guardarEntidade('registro', appointmentId, r ?? { vazio: true })
  await cofre.guardarEntidade('registroSrv', appointmentId, r ?? { vazio: true })
}

export async function capturar(cofre: Cofre, metodo: string, caminho: string, resposta: any) {
  const { rota, qs } = partes(caminho)
  const d = resposta?.data
  if (metodo === 'GET') {
    if (rota === '/api/appointments' && Array.isArray(d)) {
      for (const a of d) await guardarConsulta(cofre, a)
      return
    }
    let m = rota.match(/^\/api\/appointments\/(\d+)$/)
    if (m) return guardarConsulta(cofre, d)
    m = rota.match(/^\/api\/patients\/(\d+)$/)
    if (m && d?.id) return cofre.guardarEntidade('paciente', d.id, d)
    if (rota === '/api/patients' && Array.isArray(d)) {
      for (const p of d) {
        const atual = await cofre.entidade('paciente', p.id)
        await cofre.guardarEntidade('paciente', p.id, { ...(atual ?? {}), ...p })
      }
      return
    }
    if (rota === '/api/medical-records' && qs.get('appointmentId') && Array.isArray(d)) {
      return guardarRegistro(cofre, Number(qs.get('appointmentId')), d[0] ?? null)
    }
    if (RESPOSTAS_GUARDADAS.some((r) => r.test(rota))) return cofre.gravarC('respostas', `GET ${caminho}`, resposta)
    return
  }
  // Escuta aberta online: guarda de que consulta ela é (o áudio pode ficar aqui
  // se o servidor cair no meio) e o tamanho dos trechos.
  const e = rota.match(/^\/api\/ia\/consultas\/(\d+)\/escuta$/)
  if (e && metodo === 'POST' && d?.id) {
    await cofre.definirMeta(`escuta:${d.id}`, { consultaId: Number(e[1]), encerrada: false })
    await cofre.definirMeta('sessaoEscuta', { trechoMaxS: d.trechoMaxS, trechoMinS: d.trechoMinS })
    return
  }
  // Painel da IA da consulta: o último que veio fica para a tela de sem conexão.
  const pi = rota.match(/^\/api\/ia\/consultas\/(\d+)\/painel$/)
  if (pi && metodo === 'POST' && d) {
    await cofre.gravarC('respostas', `PAINEL ${pi[1]}`, resposta)
    return
  }
  // Preferência da IA mudou: a resposta guardada do status acompanha (senão,
  // sem conexão, a tela perguntaria de novo).
  if (rota === '/api/ia/preferencias' && metodo === 'PATCH' && d) {
    const st = await cofre.lerC<any>('respostas', 'GET /api/ia/status')
    if (st?.data) await cofre.gravarC('respostas', 'GET /api/ia/status', { ...st, data: { ...st.data, preferencias: d } })
    return
  }
  // Escritas que o servidor aceitou: o cofre fica igual ao servidor.
  let m = rota.match(/^\/api\/appointments(?:\/(\d+))?$/)
  if (m && d?.id && (metodo === 'PATCH' || metodo === 'POST')) return guardarConsulta(cofre, d)
  m = rota.match(/^\/api\/medical-records\/consulta\/(\d+)$/)
  if (m && metodo === 'PATCH' && d) return guardarRegistro(cofre, Number(m[1]), d)
  m = rota.match(/^\/api\/patients(?:\/(\d+))?$/)
  if (m && d?.id && (metodo === 'PATCH' || metodo === 'POST')) return cofre.guardarEntidade('paciente', d.id, d)
}

/** Leituras guardadas pela URL inteira (não têm entidade própria). */
const RESPOSTAS_GUARDADAS = [
  /^\/api\/patients\/\d+\/history$/,
  /^\/api\/prontuario\/modelos$/,
  /^\/api\/clinics\/doctors$/,
  /^\/api\/exames\/modelos$/,
  /^\/api\/documents$/,
  /^\/api\/insurances$/,
  /^\/api\/insurances\/by-doctor\/\d+$/,
  // A escuta sem conexão precisa saber se a IA está ligada para o médico.
  /^\/api\/ia\/status$/,
  /^\/api\/medical-records$/,
]

// ---------------------------------------------------------------------------
// Sem servidor: responde no lugar dele
// ---------------------------------------------------------------------------

export async function responder(
  cofre: Cofre,
  ctx: Contexto,
  metodo: string,
  caminho: string,
  corpo: any
): Promise<unknown | typeof NAO_RESPONDE> {
  const { rota, qs } = partes(caminho)
  if (metodo === 'GET') return ler(cofre, ctx, rota, qs, caminho)

  // Atendimento parado é coisa do servidor; sem ele, nada a avisar.
  if (rota === '/api/atendimentos/atividade') return { data: [], paradoMin: 15 }

  let m = rota.match(/^\/api\/medical-records\/consulta\/(-?\d+)$/)
  if (m && metodo === 'PATCH') return escreverRegistro(cofre, Number(m[1]), corpo ?? {})

  m = rota.match(/^\/api\/appointments\/(-?\d+)$/)
  if (m && metodo === 'PATCH') return mudarConsulta(cofre, ctx, Number(m[1]), corpo ?? {})

  m = rota.match(/^\/api\/atendimentos\/(-?\d+)\/finalizar$/)
  if (m && metodo === 'POST') {
    await mudarConsulta(cofre, ctx, Number(m[1]), { status: 'completed' })
    return { data: [], paradoMin: 15 }
  }

  // Painel da IA: sem conexão não há resumo nem sugestões novas, mas a escuta
  // e os alertas que já vieram continuam na tela.
  m = rota.match(/^\/api\/ia\/consultas\/(-?\d+)\/painel$/)
  if (m && metodo === 'POST') {
    const guardado = await cofre.lerC<any>('respostas', `PAINEL ${m[1]}`)
    const status = guardado?.data ? null : await cofre.lerC<any>('respostas', 'GET /api/ia/status')
    const painel = guardado?.data
      ? guardado
      : { data: { ia: { ativa: status?.data?.ativa === true, restanteHoje: 0 }, alertas: [], resumo: null, sugestoes: [], perguntas: [] } }
    // As sugestões da IA deste computador (pendentes) entram junto.
    return comSugestoesLocais(cofre, Number(m[1]), painel, ctx)
  }

  // IA deste computador, só sem conexão: organizar no SOAP, sugerir e decidir.
  m = rota.match(/^\/api\/ia\/consultas\/(-?\d+)\/transcricao$/)
  if (m && metodo === 'POST') {
    if (!ctx.semServidor || !ctx.ia?.prontaTexto()) return NAO_RESPONDE
    return organizarLocal(cofre, ctx, Number(m[1]), corpo ?? {})
  }
  m = rota.match(/^\/api\/ia\/consultas\/(-?\d+)\/sugestoes$/)
  if (m && metodo === 'POST') {
    if (!ctx.semServidor || !ctx.ia?.prontaTexto()) return NAO_RESPONDE
    return sugerirLocal(cofre, ctx, Number(m[1]), (q, n) => buscarCatalogo(ctx, 'cid', q, n))
  }
  m = rota.match(/^\/api\/ia\/sugestoes\/(-\d+)\/decidir$/)
  if (m && metodo === 'POST') return decidirLocal(cofre, Number(m[1]), corpo ?? {})

  m = rota.match(/^\/api\/ia\/consultas\/(-?\d+)\/escuta$/)
  if (m && metodo === 'POST') return abrirEscuta(cofre, ctx, Number(m[1]), corpo ?? {})
  // Áudio só da escuta aberta sem conexão (id negativo). A escuta aberta online
  // segura os trechos na memória e reenvia sozinha, com o texto aparecendo na
  // hora; se a espera passar do limite, ela mesma guarda aqui (useEscuta).
  m = rota.match(/^\/api\/ia\/escutas\/(-\d+)\/audio$/)
  if (m && metodo === 'POST' && corpo instanceof Blob) {
    const id = Number(m[1])
    const segundos = Math.max(1, Number(qs.get('segundos')) || 1)
    const meta = (await cofre.meta<{ consultaId?: number; local?: boolean }>(`escuta:${id}`)) ?? {}
    const texto = await transcreverAqui(cofre, ctx, id, Number(meta.consultaId ?? 0), segundos, corpo)
    if (texto !== null) return { data: { texto } }
    // Escuta com o termo da IA deste computador: o trecho espera a IA daqui, nunca o servidor.
    await cofre.guardarAudio(id, segundos, corpo, meta.local === true)
    return { data: { texto: '' } }
  }
  m = rota.match(/^\/api\/ia\/escutas\/(-?\d+)\/encerrar$/)
  if (m && metodo === 'POST') {
    const id = Number(m[1])
    const e = (await cofre.meta(`escuta:${id}`)) ?? {}
    await cofre.definirMeta(`escuta:${id}`, { ...e, encerrada: true })
    return { data: { turnos: [] } }
  }

  if (rota === '/api/appointments' && metodo === 'POST') return encaixe(cofre, ctx, corpo ?? {})
  if (rota === '/api/patients' && metodo === 'POST') return pacienteNovo(cofre, corpo ?? {})

  return NAO_RESPONDE
}

async function ler(cofre: Cofre, ctx: Contexto, rota: string, qs: URLSearchParams, caminho: string) {
  if (rota === '/api/atendimentos/abertos') return { data: [], paradoMin: 15 }

  if (rota === '/api/appointments') {
    const de = qs.get('from') ? Date.parse(qs.get('from')!) : -Infinity
    const ate = qs.get('to') ? Date.parse(qs.get('to')!) : Infinity
    const medico = qs.get('doctorId') ? Number(qs.get('doctorId')) : null
    const lista = (await cofre.entidades('consulta'))
      .map((e) => e.valor)
      .filter((a: any) => {
        const t = Date.parse(a.scheduledAt)
        return t >= de && t < ate && (!medico || a.doctorId === medico)
      })
      .sort((a: any, b: any) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt))
    for (const a of lista) if (a.patientId) a.patient = (await cofre.entidade('paciente', a.patientId)) ?? a.patient
    return { data: lista, range: qs.get('from') && qs.get('to') ? { from: qs.get('from'), to: qs.get('to') } : null }
  }

  let m = rota.match(/^\/api\/appointments\/(-?\d+)$/)
  if (m) {
    const a = await cofre.entidade('consulta', Number(m[1]))
    if (!a) return NAO_RESPONDE
    if (a.patientId) a.patient = (await cofre.entidade('paciente', a.patientId)) ?? a.patient
    return { data: a }
  }

  m = rota.match(/^\/api\/patients\/(-?\d+)$/)
  if (m) {
    const p = await cofre.entidade('paciente', Number(m[1]))
    if (!p) return NAO_RESPONDE
    ctx.acessou(Number(m[1]))
    return { data: p }
  }

  if (rota === '/api/patients') {
    const q = normalizar(qs.get('q') ?? '')
    const digitos = q.replace(/\D/g, '')
    const limite = Math.min(Number(qs.get('limit') ?? 50) || 50, 200)
    const lista = (await cofre.entidades('paciente'))
      .map((e) => e.valor)
      .filter((p: any) => {
        if (!q) return true
        if (normalizar(p.fullName).includes(q)) return true
        return digitos.length >= 3 && String(p.cpf ?? '').includes(digitos)
      })
      .sort((a: any, b: any) => String(a.fullName).localeCompare(String(b.fullName), 'pt-BR'))
      .slice(0, limite)
    return { data: lista }
  }

  m = rota.match(/^\/api\/medical-records$/)
  if (m && qs.get('appointmentId')) {
    const r = await cofre.entidade('registro', Number(qs.get('appointmentId')))
    if (r === undefined) {
      // Consulta criada sem conexão, ou do pacote sem registro: começa vazio.
      const a = await cofre.entidade('consulta', Number(qs.get('appointmentId')))
      return a ? { data: [] } : NAO_RESPONDE
    }
    return { data: r.vazio ? [] : [r] }
  }

  if (rota === '/api/cid') {
    return { data: await buscarCatalogo(ctx, 'cid', qs.get('q') ?? '', Number(qs.get('limite') ?? 10)) }
  }
  if (rota === '/api/exames/tuss') {
    return { data: await buscarCatalogo(ctx, 'tuss', qs.get('q') ?? '', Number(qs.get('limite') ?? 10)) }
  }
  if (rota === '/api/medications/search') {
    return { data: await buscarCatalogo(ctx, 'medicamentos', qs.get('q') ?? '', Number(qs.get('limit') ?? 10)) }
  }

  const guardada = await cofre.lerC('respostas', `GET ${caminho}`)
  if (guardada !== undefined) return guardada
  // Histórico pedido com outro limite: serve o que estiver guardado do paciente.
  m = rota.match(/^\/api\/patients\/(-?\d+)\/history$/)
  if (m) {
    const outras = await cofre.todosC('respostas', `GET /api/patients/${m[1]}/history`)
    if (outras.length) return outras.sort((x, y) => y.em - x.em)[0].valor
    return { data: [] }
  }
  // Documentos da consulta que ainda não foram lidos online: lista vazia (o papel feito aqui entra depois).
  if (rota === '/api/documents' && qs.get('appointmentId')) return { data: [] }
  return NAO_RESPONDE
}

// ---- prontuário ----

const CAMPOS = ['subjective', 'objective', 'assessment', 'plan', 'notes']

async function escreverRegistro(cofre: Cofre, consultaId: number, corpo: any) {
  const consulta = await cofre.entidade('consulta', consultaId)
  if (!consulta) throw new SemConexao('Esta consulta não está neste computador.')
  const srvBruto = await cofre.entidade('registroSrv', consultaId)
  const srv = srvBruto && !srvBruto.vazio ? srvBruto : null
  const atualBruto = await cofre.entidade('registro', consultaId)
  const atual = atualBruto && !atualBruto.vazio ? { ...atualBruto } : null
  if (atual?.finalizadoEm) throw new SemConexao('Este prontuário já foi finalizado.')

  const vista: any = atual ?? {
    id: -Math.abs(consultaId) - 1_000_000,
    clinicId: consulta.clinicId,
    patientId: consulta.patientId,
    doctorId: consulta.doctorId,
    appointmentId: consultaId,
    subjective: null,
    objective: null,
    assessment: null,
    plan: null,
    notes: null,
    vitals: null,
    aiSummary: null,
    blocks: {},
    cids: [],
    layoutSnapshot: null,
    templateRef: corpo.modelo ?? null,
    finalizadoEm: null,
    createdAt: new Date().toISOString(),
    updatedAt: null,
  }
  // O id da tela (negativo se criado aqui); a troca pelo do servidor é na hora de mandar.
  const alvo = { tipo: 'consulta' as const, id: consultaId }
  // Sem registro no servidor, a primeira operação que chegar cria com o modelo da tela.
  const modelo = !srv && typeof corpo.modelo === 'string' ? corpo.modelo : undefined
  const enfileirar = async (bloco: BlocoContingencia, valor: unknown) => {
    await cofre.enfileirar(
      'prontuario.bloco',
      { alvo, dados: { bloco, valor, ...(modelo ? { modelo } : {}) }, base: await hashDoBloco(srv, bloco) },
      `bloco|${consultaId}|${bloco}`
    )
  }

  if (corpo.campos && typeof corpo.campos === 'object') {
    for (const [c, v] of Object.entries(corpo.campos)) {
      if (!CAMPOS.includes(c)) continue
      const valor = typeof v === 'string' && v.trim() ? v : null
      vista[c] = valor
      await enfileirar(`campo:${c}` as BlocoContingencia, valor)
    }
  }
  if (corpo.vitals && typeof corpo.vitals === 'object') {
    vista.vitals = { ...(vista.vitals ?? {}), ...corpo.vitals }
    await enfileirar('vitais', vista.vitals)
  }
  if (corpo.blocks && typeof corpo.blocks === 'object') {
    vista.blocks = { ...(vista.blocks ?? {}) }
    for (const [id, v] of Object.entries(corpo.blocks)) {
      vista.blocks[id] = v ?? null
      await enfileirar(`b:${id}` as BlocoContingencia, v ?? null)
    }
  }
  if (Array.isArray(corpo.cids)) {
    vista.cids = corpo.cids
    await enfileirar('cids', corpo.cids)
  }
  if (modelo) vista.templateRef = modelo
  vista.updatedAt = new Date().toISOString()
  await cofre.guardarEntidade('registro', consultaId, vista)
  return { data: vista }
}

// ---- escuta sem conexão: grava aqui e transcreve na volta ----

async function abrirEscuta(cofre: Cofre, ctx: Contexto, consultaId: number, corpo: any) {
  if (ctx.user.role !== 'doctor') throw new SemConexao('Só o médico da consulta liga a escuta.')
  if (corpo.consentimento !== true) throw new SemConexao('Confirme que o paciente foi informado e autorizou a escuta.')
  const consulta = await cofre.entidade('consulta', consultaId)
  if (!consulta) throw new SemConexao('Esta consulta não está neste computador.')
  if (['completed', 'cancelled', 'no_show', 'expired'].includes(consulta.status)) {
    throw new SemConexao('Esta consulta já foi encerrada.')
  }
  const { id, local } = await cofre.novoIdLocal('escuta')
  const agora = new Date().toISOString()
  // Com a IA deste computador pronta, o aviso ao paciente é outro: o áudio não sai daqui (v3-local).
  const aqui = !!ctx.ia?.prontaTranscricao()
  await cofre.enfileirar('escuta.abrir', {
    alvo: { tipo: 'consulta', id: consultaId },
    dados: { consentimento: true, consentimentoEm: agora, localId: local, ...(aqui ? { termo: 'v3-local' } : {}) },
  })
  await cofre.definirMeta(`escuta:${id}`, { consultaId, encerrada: false, local: aqui })
  const cfg = (await cofre.meta<{ trechoMaxS?: number; trechoMinS?: number }>('sessaoEscuta')) ?? {}
  return {
    data: {
      id,
      modo: 'trechos',
      soapAoVivo: false,
      parcialS: 60,
      trechoMaxS: cfg.trechoMaxS ?? 40,
      trechoMinS: cfg.trechoMinS ?? 15,
      restanteMin: 180,
      semConexao: true,
      local: aqui,
    },
  }
}

/**
 * Trecho para texto com a IA deste computador. Devolve o texto (pode ser
 * vazio, silêncio) ou null quando não deu (a IA daqui não está pronta ou falhou).
 */
export async function transcreverAqui(cofre: Cofre, ctx: Contexto, escutaId: number, consultaId: number, segundos: number, audio: Blob): Promise<string | null> {
  if (!ctx.ia?.prontaTranscricao() || audio.size < 600) return null
  try {
    const r = await ctx.ia.transcrever(audio, consultaId ? await dicaDaConsulta(cofre, consultaId) : null)
    const texto = r.texto.trim()
    await contarEscutaLocal(cofre, escutaId, { segundos, trechos: 1, caracteres: texto.length, modelo: r.modelo })
    if (texto && consultaId) await anotarTextoDaEscuta(cofre, consultaId, texto)
    return texto
  } catch {
    await contarEscutaLocal(cofre, escutaId, { falhas: 1 })
    return null
  }
}

// ---- consulta ----

async function mudarConsulta(cofre: Cofre, ctx: Contexto, consultaId: number, corpo: any) {
  const consulta = await cofre.entidade('consulta', consultaId)
  if (!consulta) throw new SemConexao('Esta consulta não está neste computador.')
  const chaves = Object.keys(corpo).filter((k) => corpo[k] !== undefined)
  const status = corpo.status
  if (chaves.length !== 1 || chaves[0] !== 'status') {
    throw new SemConexao('Sem conexão dá para iniciar, finalizar, marcar falta ou cancelar. Remarcar e editar ficam para quando a conexão voltar.')
  }
  // O id da tela (negativo se criado aqui); a troca pelo do servidor é na hora de mandar.
  const alvo = { tipo: 'consulta' as const, id: consultaId }
  const agora = new Date().toISOString()
  if (status === 'completed') {
    if (ctx.user.role !== 'doctor') throw new SemConexao('Só o médico finaliza a consulta.')
    // O que a IA deste computador fez nesta consulta sobe antes de ela fechar.
    await enfileirarTrilhaLocal(cofre, consultaId)
    await cofre.enfileirar('consulta.finalizar', { alvo })
    consulta.atendimentoEncerradoEm = agora
  } else if (status === 'in_progress' || status === 'no_show' || status === 'cancelled') {
    if (status === 'in_progress' && ctx.user.role !== 'doctor') throw new SemConexao('Só o médico inicia o atendimento.')
    const srv = await cofre.entidade('consultaSrv', consultaId)
    const base = srv?.updatedAt ? String(Date.parse(srv.updatedAt)) : null
    await cofre.enfileirar('consulta.status', { alvo, dados: { status }, base })
    if (status === 'in_progress' && !consulta.atendimentoIniciadoEm) consulta.atendimentoIniciadoEm = agora
  } else {
    throw new SemConexao('Esta mudança precisa de conexão com o servidor.')
  }
  consulta.status = status
  await cofre.guardarEntidade('consulta', consultaId, consulta, dia(consulta.scheduledAt))
  return { data: consulta }
}

async function encaixe(cofre: Cofre, ctx: Contexto, corpo: any) {
  if (!corpo.patientId || !corpo.scheduledAt) throw new SemConexao('Escolha o paciente e o horário.')
  const doctorId = ctx.user.role === 'doctor' ? ctx.user.id : num(corpo.doctorId)
  if (!doctorId) throw new SemConexao('Escolha o médico.')
  const paciente = await cofre.entidade('paciente', Number(corpo.patientId))
  if (!paciente) throw new SemConexao('Este paciente não está neste computador.')
  const { id, local } = await cofre.novoIdLocal('consulta')
  const status = corpo.status === 'in_progress' && ctx.user.role === 'doctor' ? 'in_progress' : 'confirmed'
  const duracao = Math.max(5, Math.min(240, Math.round(Number(corpo.durationMinutes) || 30)))
  await cofre.enfileirar('consulta.encaixe', {
    dados: {
      localId: local,
      pacienteId: Number(corpo.patientId),
      doctorId,
      scheduledAt: new Date(corpo.scheduledAt).toISOString(),
      durationMinutes: duracao,
      reason: corpo.reason ?? null,
      status,
    },
  })
  const medicos = (await cofre.lerC<any>('respostas', 'GET /api/clinics/doctors'))?.data ?? []
  const medico = medicos.find((d: any) => d.id === doctorId) ?? (ctx.user.id === doctorId ? { id: ctx.user.id, fullName: ctx.user.fullName } : null)
  const agora = new Date().toISOString()
  const consulta = {
    id,
    clinicId: ctx.user.clinicId,
    doctorId,
    patientId: Number(corpo.patientId),
    insuranceId: null,
    scheduledAt: new Date(corpo.scheduledAt).toISOString(),
    durationMinutes: duracao,
    status,
    reason: corpo.reason ?? null,
    notes: corpo.notes ?? null,
    price: medico?.consultationPrice ?? ctx.user.consultationPrice ?? null,
    copayAmount: null,
    paymentStatus: 'none',
    origin: 'contingencia',
    atendimentoIniciadoEm: status === 'in_progress' ? agora : null,
    createdAt: agora,
    updatedAt: null,
    patient: paciente,
    doctor: medico,
    insurance: null,
    semConexao: true,
  }
  await cofre.guardarEntidade('consulta', id, consulta, dia(consulta.scheduledAt))
  return { data: consulta }
}

async function pacienteNovo(cofre: Cofre, corpo: any) {
  if (!corpo.fullName || String(corpo.fullName).trim().length < 3) throw new SemConexao('Informe o nome completo do paciente.')
  const cpf = corpo.cpf ? String(corpo.cpf).replace(/\D/g, '') : null
  if (cpf) {
    const igual = (await cofre.entidades('paciente')).find((e: any) => String(e.valor.cpf ?? '') === cpf)
    if (igual) return { data: igual.valor }
  }
  const { id, local } = await cofre.novoIdLocal('paciente')
  const dados: Record<string, unknown> = { localId: local }
  for (const [k, v] of Object.entries(corpo)) if (v !== undefined && v !== null && v !== '') dados[k] = v
  if (cpf) dados.cpf = cpf
  await cofre.enfileirar('paciente.criar', { dados })
  const paciente = { ...corpo, cpf, id, active: true, createdAt: new Date().toISOString(), semConexao: true }
  await cofre.guardarEntidade('paciente', id, paciente)
  return { data: paciente }
}

// ---- catálogos ----

const memoria = new Map<string, { colunas: string[]; linhas: unknown[][]; norm: string[] }>()

async function buscarCatalogo(ctx: Contexto, nome: 'medicamentos' | 'cid' | 'tuss', q: string, limite: number) {
  let cat = memoria.get(nome)
  if (!cat) {
    const bruto = await ctx.catalogo(nome)
    if (!bruto) return []
    const ix = (c: string) => bruto.colunas.indexOf(c)
    const texto =
      nome === 'medicamentos'
        ? (l: unknown[]) => `${l[ix('title')] ?? ''} ${l[ix('description')] ?? ''}`
        : nome === 'cid'
          ? (l: unknown[]) => `${l[ix('codigo')] ?? ''} ${l[ix('descricao')] ?? ''}`
          : (l: unknown[]) => `${l[ix('codigo')] ?? ''} ${l[ix('termo')] ?? ''}`
    cat = { ...bruto, norm: bruto.linhas.map((l) => normalizar(texto(l))) }
    memoria.set(nome, cat)
  }
  const termos = normalizar(q).split(/\s+/).filter(Boolean)
  if (!termos.length) return []
  const ix = (c: string) => cat!.colunas.indexOf(c)
  const achados: Array<{ l: unknown[]; peso: number }> = []
  for (let i = 0; i < cat.linhas.length; i++) {
    const t = cat.norm[i]
    if (!termos.every((x) => t.includes(x))) continue
    achados.push({ l: cat.linhas[i], peso: t.startsWith(termos[0]) ? 0 : 1 })
  }
  achados.sort((a, b) => a.peso - b.peso)
  const n = Math.max(1, Math.min(limite || 10, 50))
  return achados.slice(0, n).map(({ l }) => {
    if (nome === 'cid') return { codigo: l[ix('codigo')], descricao: l[ix('descricao')], nivel: l[ix('nivel')], ativo: l[ix('ativo')] !== false }
    if (nome === 'tuss') return { codigo: l[ix('codigo')], termo: l[ix('termo')], ativo: l[ix('ativo')] !== false }
    return {
      id: String(l[ix('id')]),
      title: l[ix('title')] ?? null,
      subtitle: l[ix('subtitle')] ?? null,
      activeIngredient: l[ix('description')] ?? null,
      laboratoryName: l[ix('laboratory_name')] ?? null,
      category: l[ix('category')] ?? null,
      prescriptionType: l[ix('prescription_type')] ?? null,
      listType: l[ix('list_type')] ?? null,
      unitSingular: l[ix('unit_singular')] ?? null,
      unitPlural: l[ix('unit_plural')] ?? null,
      available: l[ix('available')] !== false,
    }
  })
}
