import env from '#start/env'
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
