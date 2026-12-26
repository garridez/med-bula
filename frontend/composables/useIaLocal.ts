import { paraWav16k } from '~/utils/contingencia/wav'

/**
 * IA deste computador: o med.bula Local (claude/medbula-local-windows.md).
 *
 * A janela aberta pelo programa chega com `#medbula-local=<porta>.<token>` no
 * fim do endereço: o plugin guarda e apaga do endereço. Sem isso, este
 * navegador não sabe do serviço local e nada aqui roda.
 *
 * Travas:
 *  - A primeira conexão sai de um clique do médico ("Ligar a IA deste
 *    computador"): o navegador pergunta se o site pode acessar apps neste
 *    dispositivo. Com a permissão dada, as próximas são sozinhas.
 *  - Só é usada no modo contingência (o respondedor decide); com conexão, a
 *    IA continua sendo a do servidor.
 *  - Áudio e texto vão e voltam pela memória: nada daqui vai para o disco.
 */
export interface EstadoAgente {
  app: string
  versao: string
  maquina: { memoriaGb: number; memoriaLivreGb?: number; nucleos: number; sistema: string }
  /** forte: SOAP com o Gemma 4 E4B (16 GB); completo: com o E2B (8 GB); leve: só transcrição. */
  perfil: 'forte' | 'completo' | 'leve'
  pecas: Array<{ id: string; nome: string; licenca: string; estado: 'falta' | 'baixando' | 'conferindo' | 'pronta' | 'erro'; feito: number; total: number; erro: string | null }>
  erro: string | null
  transcricao: { pronta: boolean; ligada: boolean; modelo: string | null; semMemoria?: SemMemoria | null }
  texto: { pronta: boolean; ligada: boolean; modelo: string | null; modeloDaFaixa?: string | null; semMemoria?: SemMemoria | null }
}
/** O programa não carregou o modelo porque faltava memória livre (tenta de novo). */
export interface SemMemoria {
  precisaGb: number
  livreGb: number
  em: string
}
export type PermissaoLocal = 'granted' | 'prompt' | 'denied' | 'desconhecida'

const CHAVE = 'mb_local'
const config = ref<{ porta: number; token: string } | null>(null)
const estado = ref<EstadoAgente | null>(null)
const conectado = ref(false)
const permissao = ref<PermissaoLocal>('desconhecida')
const erro = ref<string | null>(null)
let iniciado = false
let vigia: ReturnType<typeof setInterval> | null = null
/** Modo sem conexão pediu os modelos carregados: se faltou memória, tenta de novo a cada minuto. */
let querCarregado = false

function lerGuardado() {
  try {
    const v = JSON.parse(localStorage.getItem(CHAVE) || 'null')
    if (v && Number.isInteger(v.porta) && typeof v.token === 'string' && v.token.length >= 40) config.value = { porta: v.porta, token: v.token }
  } catch {}
}

/** A janela do programa trouxe a porta e o token: guarda e tira do endereço. */
function lerDoEndereco() {
  const m = /#medbula-local=(\d{4,5})\.([\w-]{40,})$/.exec(location.hash)
  if (!m) return
  config.value = { porta: Number(m[1]), token: m[2] }
  try {
    localStorage.setItem(CHAVE, JSON.stringify(config.value))
  } catch {}
  history.replaceState(history.state, '', location.pathname + location.search)
}

async function lerPermissao(): Promise<PermissaoLocal> {
  try {
    const p = await (navigator.permissions as any).query({ name: 'loopback-network' })
    permissao.value = p.state
    p.onchange = () => (permissao.value = p.state)
  } catch {
    // Navegador sem a permissão de rede local: a chamada decide.
    permissao.value = 'desconhecida'
  }
  return permissao.value
}

async function chamar(caminho: string, init: RequestInit & { tempo?: number } = {}): Promise<Response> {
  const c = config.value
  if (!c) throw new Error('sem med.bula Local')
  const { tempo = 15_000, headers, ...resto } = init
  return fetch(`http://127.0.0.1:${c.porta}${caminho}`, {
    ...resto,
    // Chrome e Edge: pedido para o próprio computador (permissão de rede local).
    targetAddressSpace: 'loopback',
    mode: 'cors',
    headers: { authorization: `Bearer ${c.token}`, ...(headers ?? {}) },
    signal: AbortSignal.timeout(tempo),
  } as RequestInit)
}

async function atualizar(): Promise<EstadoAgente | null> {
  if (!config.value) return null
  try {
    const r = await chamar('/v1/estado', { tempo: 5000 })
    if (r.status === 401) {
      erro.value = 'O med.bula deste computador foi reinstalado. Abra pelo ícone dele de novo.'
      conectado.value = false
      return null
    }
    estado.value = (await r.json()) as EstadoAgente
    conectado.value = true
    erro.value = null
    // Conectou por qualquer caminho (o card também chama direto): mantém a batida de 60 s.
    vigiar()
    return estado.value
  } catch {
    conectado.value = false
    return null
  }
}

function vigiar() {
  if (vigia) return
  // Também mantém o programa aberto enquanto o med.bula estiver na tela.
  vigia = setInterval(async () => {
    const e = await atualizar()
    if (e && querCarregado && (e.texto.semMemoria || e.transcricao.semMemoria)) void preparar()
  }, 60_000)
}

/** Primeira conexão: precisa vir de um clique (o navegador pergunta). */
async function conectar(): Promise<boolean> {
  const e = await atualizar()
  await lerPermissao()
  if (e) vigiar()
  else if (permissao.value === 'denied') erro.value = 'O navegador bloqueou o acesso aos apps deste computador. Libere "Apps neste dispositivo" nas permissões do site.'
  else if (!erro.value) erro.value = 'O med.bula deste computador não respondeu. Abra pelo ícone dele.'
  return !!e
}

async function iniciar() {
  if (iniciado || import.meta.server) return
  iniciado = true
  lerGuardado()
  lerDoEndereco()
  if (!config.value) return
  // Já permitido: conecta sozinho. Ainda não: espera o clique do médico.
  if ((await lerPermissao()) === 'granted') await conectar()
}

const prontaTranscricao = computed(() => conectado.value && !!estado.value?.transcricao.pronta)
const prontaTexto = computed(() => conectado.value && !!estado.value?.texto.pronta)

async function preparar() {
  querCarregado = true
  if (!conectado.value) return
  await chamar('/v1/preparar', { method: 'POST', tempo: 5000 }).catch(() => null)
}

/** A conexão voltou: a IA é a do servidor de novo, não precisa carregar nada aqui. */
function soltar() {
  querCarregado = false
}

async function lerErro(r: Response, padrao: string) {
  const j = await r.json().catch(() => ({}))
  const e: any = new Error(j?.erro || padrao)
  e.status = r.status
  e.codigo = j?.codigo ?? null
  // A tela mostra a mensagem do programa (por exemplo, a de falta de memória livre).
  if (j?.erro) e.data = { code: e.codigo ?? 'IA_LOCAL', error: j.erro }
  return e
}

/** Trecho gravado (webm etc.) para texto, aqui mesmo. */
async function transcrever(audio: Blob, dica?: string | null): Promise<{ texto: string; modelo: string; ms: number }> {
  const wav = await paraWav16k(audio)
  const h: Record<string, string> = { 'content-type': 'audio/wav' }
  if (dica) h['x-dica'] = btoa(String.fromCharCode(...new TextEncoder().encode(dica.slice(0, 900)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  const r = await chamar('/v1/transcrever', { method: 'POST', body: wav, headers: h, tempo: 10 * 60_000 })
  if (!r.ok) throw await lerErro(r, 'A IA deste computador não transcreveu o trecho.')
  return r.json()
}

export interface PedidoLocal {
  nome: string
  sistema: string
  usuario: string
  esquema: Record<string, unknown>
}
async function gerar<T = any>(pedido: PedidoLocal, maxTokens = 1500): Promise<{ dados: T; modelo: string; tokensEntrada: number | null; tokensSaida: number | null; ms: number }> {
  const r = await chamar('/v1/gerar', { method: 'POST', body: JSON.stringify({ ...pedido, maxTokens }), headers: { 'content-type': 'application/json' }, tempo: 10 * 60_000 })
  if (!r.ok) throw await lerErro(r, 'A IA deste computador não respondeu.')
  return r.json()
}

/** Para o respondedor da contingência (fora de componente). */
export function iaLocalParaRespondedor() {
  if (!config.value) return null
  return {
    prontaTranscricao: () => prontaTranscricao.value,
    prontaTexto: () => prontaTexto.value,
    modeloTranscricao: () => estado.value?.transcricao.modelo ?? null,
    modeloTexto: () => estado.value?.texto.modelo ?? null,
    transcrever,
    gerar,
  }
}
export type IaLocalRespondedor = NonNullable<ReturnType<typeof iaLocalParaRespondedor>>

export function iniciarIaLocal() {
  void iniciar()
}

export function useIaLocal() {
  return {
    /** Esta janela veio do med.bula Local (sabe a porta e o token). */
    temAgente: computed(() => !!config.value),
    conectado: readonly(conectado),
    estado: readonly(estado),
    permissao: readonly(permissao),
    erro: readonly(erro),
    prontaTranscricao,
    prontaTexto,
    conectar,
    atualizar,
    preparar,
    soltar,
    transcrever,
    gerar,
  }
}
