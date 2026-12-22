import env from '#start/env'
import { anotarFalha } from '#services/integridade/falhas'

/**
 * Cliente mínimo da WhatsApp Cloud API (Meta) para mandar TEMPLATE.
 *
 * Mesma conta (WABA 947989881000710) e mesmo número do bula: 31 3939-3339,
 * phone_number_id 999550986573240. O webhook da Meta é um só e mora no bula;
 * por isso toda mensagem leva `biz_opaque_callback_data = 'medbula:<id>'`, que
 * a Meta devolve no status e o bula usa para repassar só o que é nosso.
 *
 * "accepted" na resposta NÃO é entrega: é só "a Meta recebeu". O veredito
 * (sent, delivered, read, failed) chega depois pelo repasse do bula.
 *
 * Nada de telefone, nome ou link no log.
 */

export type ResultadoMeta =
  | { ok: true; wamid: string }
  | {
      ok: false
      /** true: não dá para saber se saiu (tempo esgotado, rede, 5xx sem corpo). */
      incerto: boolean
      codigo: number | null
      titulo: string
    }

export interface TemplateMeta {
  to: string
  template: string
  idioma: string
  corpo: string[]
  /** Sufixo do botão de URL dinâmica (índice 0). */
  botaoUrl?: string | null
  /** Sufixo do segundo botão de URL (índice 1), quando o template tem dois. */
  botaoUrl2?: string | null
  callback: string
}

const TEMPO_LIMITE_MS = 15_000

/** 'medbula:oferta:12' -> 'oferta:12'; documento (uuid) -> 'documento:<uuid>'. */
function refDoCallback(callback: string): string {
  const c = String(callback ?? '').replace(/^medbula:/, '')
  if (/^[a-z_]{1,30}:[0-9a-f-]{1,40}$/i.test(c)) return c.toLowerCase()
  if (/^[0-9a-f-]{36}$/i.test(c)) return `documento:${c.toLowerCase()}`
  return 'envio'
}

/** Toda falha de envio vai para o registro da tela de integridade. */
function falhou(msg: TemplateMeta, r: Extract<ResultadoMeta, { ok: false }>, httpStatus: number | null): ResultadoMeta {
  anotarFalha({
    servico: 'whatsapp',
    operacao: `envio ${msg.template}`,
    httpStatus,
    codigo: r.codigo ?? (r.incerto ? 'incerto' : null),
    mensagem: r.titulo,
    ref: refDoCallback(msg.callback),
  })
  return r
}

export function configMeta() {
  const token = (env.get('WHATSAPP_TOKEN') ?? '').trim()
  const phoneNumberId = (env.get('WHATSAPP_PHONE_NUMBER_ID') ?? '').trim()
  const versao = (env.get('WHATSAPP_API_VERSION') ?? '').trim() || 'v22.0'
  // Só para teste (servidor falso). Em produção fica vazio.
  const base = (env.get('WHATSAPP_GRAPH_URL') ?? '').trim() || 'https://graph.facebook.com'
  return { token, phoneNumberId, versao, base: base.replace(/\/+$/, '') }
}

export function metaConfigurada(): boolean {
  if (env.get('WHATSAPP_PROVIDER', 'mock') !== 'meta') return false
  const c = configMeta()
  return c.token !== '' && /^\d{5,30}$/.test(c.phoneNumberId)
}

/**
 * Parâmetro de template: a Meta recusa quebra de linha, tabulação e mais de 4
 * espaços seguidos (erro 132018). Também corta o tamanho.
 */
export function limparParametro(valor: string, max = 200): string {
  const limpo = String(valor ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim()
  return limpo.length > max ? limpo.slice(0, max - 1).trimEnd() + '…' : limpo
}

export async function enviarTemplate(msg: TemplateMeta): Promise<ResultadoMeta> {
  const c = configMeta()
  const components: Record<string, unknown>[] = [
    {
      type: 'body',
      parameters: msg.corpo.map((t) => ({ type: 'text', text: limparParametro(t) })),
    },
  ]
  if (msg.botaoUrl) {
    components.push({
      type: 'button',
      sub_type: 'url',
      index: '0',
      parameters: [{ type: 'text', text: msg.botaoUrl }],
    })
  }
  // Segundo botão de URL do template (ex.: "Não quero receber" do convite).
  if (msg.botaoUrl2) {
    components.push({
      type: 'button',
      sub_type: 'url',
      index: '1',
      parameters: [{ type: 'text', text: msg.botaoUrl2 }],
    })
  }

  const corpo = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: msg.to,
    type: 'template',
    template: { name: msg.template, language: { code: msg.idioma }, components },
    biz_opaque_callback_data: msg.callback,
  }

  const controle = new AbortController()
  const relogio = setTimeout(() => controle.abort(), TEMPO_LIMITE_MS)
  let resposta: Response
  try {
    resposta = await fetch(`${c.base}/${c.versao}/${c.phoneNumberId}/messages`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${c.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(corpo),
      signal: controle.signal,
    })
  } catch (e: any) {
    const tempo = e?.name === 'AbortError'
    return falhou(msg, {
      ok: false,
      incerto: true,
      codigo: null,
      titulo: tempo ? 'A Meta não respondeu a tempo' : 'Falha de rede ao chamar a Meta',
    }, null)
  } finally {
    clearTimeout(relogio)
  }

  let json: any = null
  try {
    json = await resposta.json()
  } catch {
    json = null
  }

  const wamid = json?.messages?.[0]?.id
  if (resposta.ok && typeof wamid === 'string' && wamid) {
    return { ok: true, wamid }
  }

  const erro = json?.error
  if (erro && typeof erro === 'object') {
    const codigo = Number.isFinite(Number(erro.code)) ? Number(erro.code) : null
    const titulo = String(
      erro.error_user_title || erro.error_data?.details || erro.message || 'Erro da Meta'
    ).slice(0, 290)
    return falhou(msg, { ok: false, incerto: false, codigo, titulo }, resposta.status)
  }

  // Sem corpo de erro: 5xx é incerto; 2xx sem wamid ou 4xx mudo, erro.
  return falhou(msg, {
    ok: false,
    incerto: resposta.status >= 500,
    codigo: null,
    titulo: `Resposta inesperada da Meta (HTTP ${resposta.status})`,
  }, resposta.status)
}

/** Mensagem para a tela, a partir do código de erro da Meta. */
export function motivoLegivel(codigo: number | null, titulo: string | null): string {
  switch (codigo) {
    case 131026:
      return 'O WhatsApp não entregou neste número. Pode não ter WhatsApp ou estar com versão antiga.'
    case 132000:
    case 132001:
      return 'O modelo da mensagem não existe ou ainda não foi aprovado pela Meta.'
    case 132005:
    case 132007:
    case 132012:
    case 132018:
      return 'A Meta recusou o conteúdo da mensagem.'
    case 131042:
      return 'A conta do WhatsApp está com pagamento pendente na Meta.'
    case 131031:
      return 'A conta do WhatsApp foi bloqueada pela Meta.'
    case 131056:
      return 'Muitas mensagens para este número em pouco tempo. Tente daqui a pouco.'
    case 130429:
    case 80007:
      return 'Limite de envio da Meta atingido. Tente daqui a pouco.'
    case 131048:
      return 'Envio limitado pela Meta por denúncias de spam no número.'
    case 190:
      return 'Credencial do WhatsApp inválida no servidor.'
    case 131051:
      return 'Tipo de mensagem não aceito pela Meta.'
    case 131000:
      return 'Erro interno da Meta. Tente de novo.'
    default:
      return titulo ? `A Meta recusou: ${titulo}` : 'A Meta recusou a mensagem.'
  }
}
