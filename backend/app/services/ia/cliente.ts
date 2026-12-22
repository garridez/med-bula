import env from '#start/env'
import { anotarFalha } from '#services/integridade/falhas'
import logger from '@adonisjs/core/services/logger'

/**
 * Cliente do modelo de linguagem: API da OpenAI (Chat Completions com
 * Structured Outputs).
 *
 *   IA_API_KEY   a chave da OpenAI (segredo med-bula/ia ou painel do
 *                Coolify). Sem ela a IA fica desligada e o resto do sistema
 *                segue igual.
 *   IA_MODEL     o modelo. Padrão: gpt-6.2-sol. Para gastar menos em volume,
 *                gpt-6-luna.
 *   IA_BASE_URL  outro endereço compatível com a API da OpenAI (ou o
 *                servidor falso dos testes). Padrão: https://api.openai.com
 *   IA_TRANSCRICAO_MODEL  fala para texto, na escuta da consulta. Padrão:
 *                gpt-transcribe.
 *
 * Nada do que vai ou volta é escrito em log: é dado clínico. O log leva só
 * o tipo do erro e o status.
 */
export type CodigoIaErro = 'nao_configurada' | 'falha' | 'tempo' | 'recusa' | 'resposta_invalida' | 'limite'

export class IaErro extends Error {
  constructor(
    public codigo: CodigoIaErro,
    mensagem: string,
    public status = 502
  ) {
    super(mensagem)
  }
}

export interface IaConfig {
  ativa: boolean
  modelo: string
  base: string
  chave: string
  esforco: string | null
  timeoutMs: number
  limiteMedicoDia: number
  /** Modelo de fala para texto (escuta da consulta). */
  modeloTranscricao: string
  /** Teto de minutos de escuta por médico por dia. */
  escutaMinutosDia: number
  /** Tamanho máximo de cada trecho de áudio, em segundos. */
  escutaTrechoS: number
  /** Modelo da transcrição ao vivo. */
  modeloVivo: string
  /** Quanto o modelo ao vivo espera por contexto antes de soltar o texto: minimal, low, medium, high, xhigh. */
  vivoDelay: string
  /** Intervalo mínimo, em segundos, entre duas organizações do SOAP durante a escuta. */
  parcialS: number
}

export function iaConfig(): IaConfig {
  const chave = (env.get('IA_API_KEY') ?? '').trim()
  return {
    ativa: !!chave,
    modelo: (env.get('IA_MODEL') ?? '').trim() || 'gpt-6.2-sol',
    base: ((env.get('IA_BASE_URL') ?? '').trim() || 'https://api.openai.com').replace(/\/+$/, ''),
    chave,
    esforco: (env.get('IA_REASONING_EFFORT') ?? '').trim() || null,
    timeoutMs: env.get('IA_TIMEOUT_MS') || 60000,
    limiteMedicoDia: env.get('IA_LIMITE_MEDICO_DIA') || 150,
    modeloTranscricao: (env.get('IA_TRANSCRICAO_MODEL') ?? '').trim() || 'gpt-transcribe',
    escutaMinutosDia: env.get('IA_ESCUTA_MIN_MEDICO_DIA') || 240,
    escutaTrechoS: Math.min(60, Math.max(3, env.get('IA_ESCUTA_TRECHO_S') || 40)),
    modeloVivo: (env.get('IA_VIVO_MODEL') ?? '').trim() || 'gpt-live-transcribe',
    vivoDelay: ['minimal', 'low', 'medium', 'high', 'xhigh'].includes((env.get('IA_VIVO_DELAY') ?? '').trim()) ? (env.get('IA_VIVO_DELAY') as string).trim() : 'medium',
    // De quanto em quanto tempo o SOAP é refeito durante a escuta (só com fala nova).
    parcialS: Math.min(600, Math.max(5, env.get('IA_ESCUTA_PARCIAL_S') || 12)),
  }
}

export interface PedidoJson {
  /** Nome curto da tarefa (vira o nome do formato de resposta). */
  nome: string
  sistema: string
  usuario: string
  /**
   * JSON Schema do objeto esperado, escrito do jeito natural (campo opcional
   * fica fora de `required`). `esquemaEstrito` converte para o modo estrito.
   */
  esquema: Record<string, unknown>
}

export interface RespostaJson<T> {
  dados: T
  modelo: string
  tokensEntrada: number | null
  tokensSaida: number | null
}

/**
 * Modo estrito da OpenAI: todo objeto com additionalProperties=false e
 * todas as propriedades em `required`; o que era opcional vira anulável.
 * Limites de tamanho de lista saem do esquema (são aplicados no código que
 * lê a resposta).
 */
export function esquemaEstrito(s: any): any {
  if (Array.isArray(s)) return s.map(esquemaEstrito)
  if (!s || typeof s !== 'object') return s
  const o: any = {}
  for (const [k, v] of Object.entries(s)) {
    if (k === 'maxItems' || k === 'minItems') continue
    o[k] = v
  }
  if (o.type === 'object' && o.properties) {
    const obrigatorios = new Set<string>(Array.isArray(o.required) ? o.required : [])
    const props: any = {}
    for (const [nome, def] of Object.entries<any>(o.properties)) {
      let d = esquemaEstrito(def)
      if (!obrigatorios.has(nome)) {
        d = { ...d, type: Array.isArray(d.type) ? [...new Set([...d.type, 'null'])] : [d.type, 'null'] }
        if (Array.isArray(d.enum) && !d.enum.includes(null)) d.enum = [...d.enum, null]
      }
      props[nome] = d
    }
    o.properties = props
    o.required = Object.keys(props)
    o.additionalProperties = false
  }
  if (o.items) o.items = esquemaEstrito(o.items)
  return o
}

/** Pede ao modelo um objeto JSON no formato de `esquema`. */
export async function pedirJson<T = unknown>(pedido: PedidoJson): Promise<RespostaJson<T>> {
  const cfg = iaConfig()
  if (!cfg.ativa) throw new IaErro('nao_configurada', 'A IA ainda não está ligada neste servidor.', 503)

  const corpo: Record<string, unknown> = {
    model: cfg.modelo,
    messages: [
      { role: 'system', content: pedido.sistema },
      { role: 'user', content: pedido.usuario },
    ],
    response_format: {
      type: 'json_schema',
      json_schema: { name: pedido.nome, strict: true, schema: esquemaEstrito(pedido.esquema) },
    },
    // Folga para modelo com raciocínio: o teto conta também os tokens de
    // raciocínio. O tamanho útil da resposta é limitado no código que a lê.
    max_completion_tokens: 8000,
  }
  if (cfg.esforco) corpo.reasoning_effort = cfg.esforco

  let res: Response
  try {
    res = await fetch(`${cfg.base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.chave}` },
      body: JSON.stringify(corpo),
      signal: AbortSignal.timeout(cfg.timeoutMs),
    })
  } catch (e: any) {
    const tempo = e?.name === 'TimeoutError' || e?.name === 'AbortError'
    logger.warn({ erro: e?.name }, 'IA: sem resposta do provedor')
    anotarFalha({ servico: 'ia', operacao: 'texto', codigo: e?.name ?? null, mensagem: `Sem resposta da IA (${cfg.modelo}).` })
    throw new IaErro(
      tempo ? 'tempo' : 'falha',
      tempo ? 'A IA demorou demais para responder. Tente de novo.' : 'Não foi possível falar com a IA agora.',
      504
    )
  }

  if (!res.ok) {
    let tipo: string | undefined
    try {
      const j: any = await res.json()
      tipo = j?.error?.code ?? j?.error?.type
    } catch {
      /* corpo sem JSON */
    }
    logger.warn({ status: res.status, tipo, modelo: cfg.modelo }, 'IA: o provedor recusou o pedido')
    anotarFalha({ servico: 'ia', operacao: 'texto', httpStatus: res.status, codigo: tipo ?? null, mensagem: `A IA recusou o pedido (${cfg.modelo}).` })
    if (res.status === 401 || res.status === 403) {
      throw new IaErro('nao_configurada', 'A chave da IA foi recusada pelo provedor. Avise o suporte.', 503)
    }
    if (res.status === 429) throw new IaErro('limite', 'A IA está ocupada agora. Tente de novo em instantes.', 429)
    throw new IaErro('falha', 'A IA não conseguiu responder agora. Tente de novo.', 502)
  }

  let j: any
  try {
    j = await res.json()
  } catch {
    throw new IaErro('resposta_invalida', 'A IA respondeu em um formato inesperado. Tente de novo.')
  }
  const escolha = j?.choices?.[0]
  if (escolha?.message?.refusal) throw new IaErro('recusa', 'A IA não respondeu a este pedido.', 422)
  let dados: unknown
  try {
    dados = JSON.parse(String(escolha?.message?.content ?? ''))
  } catch {
    logger.warn({ fim: escolha?.finish_reason }, 'IA: resposta fora do formato')
    throw new IaErro('resposta_invalida', 'A IA respondeu em um formato inesperado. Tente de novo.')
  }
  if (typeof dados !== 'object' || dados === null || Array.isArray(dados)) {
    throw new IaErro('resposta_invalida', 'A IA respondeu em um formato inesperado. Tente de novo.')
  }
  return {
    dados: dados as T,
    modelo: String(j?.model ?? cfg.modelo),
    tokensEntrada: Number.isFinite(j?.usage?.prompt_tokens) ? j.usage.prompt_tokens : null,
    tokensSaida: Number.isFinite(j?.usage?.completion_tokens) ? j.usage.completion_tokens : null,
  }
}

/** Tipos de áudio que o navegador grava e a transcrição aceita. */
const EXTENSAO_DO_AUDIO: Record<string, string> = {
  'audio/webm': 'webm',
  'audio/mp4': 'mp4',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
  'audio/mpeg': 'mp3',
}

export function tipoDeAudioAceito(contentType: string | undefined | null): string | null {
  const base = String(contentType ?? '').split(';')[0].trim().toLowerCase()
  return EXTENSAO_DO_AUDIO[base] ? base : null
}

/**
 * Fala para texto (POST /v1/audio/transcriptions). O áudio chega e sai em
 * memória: nada é escrito em disco nem em log.
 */
export async function transcreverAudio(
  audio: Buffer,
  tipo: string,
  dicas?: { contexto?: string; palavras?: string[] }
): Promise<{ texto: string; modelo: string }> {
  const cfg = iaConfig()
  if (!cfg.ativa) throw new IaErro('nao_configurada', 'A IA ainda não está ligada neste servidor.', 503)
  const ext = EXTENSAO_DO_AUDIO[tipo]
  if (!ext) throw new IaErro('falha', 'Formato de áudio não aceito.', 415)

  // Os termos da ficha (remédios, alergias, diagnósticos) ajudam a acertar nomes difíceis.
  const termos = (dicas?.palavras ?? []).map((p) => p.replace(/[<>\r\n]/g, ' ').trim()).filter(Boolean).slice(0, 40)
  const dica = `${dicas?.contexto || 'Consulta médica em português do Brasil, conversa entre médico e paciente.'}${termos.length ? ` Termos que podem aparecer: ${termos.join(', ')}.` : ''}`.slice(0, 900)

  // O idioma vai em `languages[]` nos modelos atuais e em `language` nos
  // antigos (whisper-1). Se o provedor recusar o primeiro formato, tenta o outro.
  const pedir = (campoDoIdioma: 'languages[]' | 'language') => {
    const form = new FormData()
    form.append('file', new Blob([audio], { type: tipo }), `trecho.${ext}`)
    form.append('model', cfg.modeloTranscricao)
    form.append(campoDoIdioma, 'pt')
    form.append('prompt', dica)
    return fetch(`${cfg.base}/v1/audio/transcriptions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${cfg.chave}` },
      body: form,
      signal: AbortSignal.timeout(cfg.timeoutMs),
    })
  }

  let res: Response
  try {
    res = await pedir('languages[]')
    if (res.status === 400) {
      const segunda = await pedir('language')
      if (segunda.ok) res = segunda
    }
  } catch (e: any) {
    const tempo = e?.name === 'TimeoutError' || e?.name === 'AbortError'
    logger.warn({ erro: e?.name }, 'IA: transcrição sem resposta do provedor')
    anotarFalha({ servico: 'ia', operacao: 'transcrição', codigo: e?.name ?? null, mensagem: `Sem resposta da transcrição (${cfg.modeloTranscricao}).` })
    throw new IaErro(tempo ? 'tempo' : 'falha', 'Não foi possível transcrever este trecho agora.', 504)
  }
  if (!res.ok) {
    let codigo: string | undefined
    try {
      const j: any = await res.json()
      codigo = j?.error?.code ?? j?.error?.type
    } catch {
      /* corpo sem JSON */
    }
    logger.warn({ status: res.status, tipo: codigo, modelo: cfg.modeloTranscricao }, 'IA: o provedor recusou a transcrição')
    anotarFalha({ servico: 'ia', operacao: 'transcrição', httpStatus: res.status, codigo: codigo ?? null, mensagem: `A IA recusou a transcrição (${cfg.modeloTranscricao}).` })
    if (res.status === 401 || res.status === 403) {
      throw new IaErro('nao_configurada', 'A chave da IA foi recusada pelo provedor. Avise o suporte.', 503)
    }
    if (res.status === 429) throw new IaErro('limite', 'A IA está ocupada agora. Tente de novo em instantes.', 429)
    throw new IaErro('falha', 'Não foi possível transcrever este trecho agora.', 502)
  }
  let j: any
  try {
    j = await res.json()
  } catch {
    throw new IaErro('resposta_invalida', 'A transcrição voltou em um formato inesperado.')
  }
  return { texto: String(j?.text ?? '').replace(/\u0000/g, '').trim().slice(0, 20000), modelo: cfg.modeloTranscricao }
}
