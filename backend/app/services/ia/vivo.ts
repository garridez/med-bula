import logger from '@adonisjs/core/services/logger'
import { anotarFalha } from '#services/integridade/falhas'
import db from '@adonisjs/lucid/services/db'
import { iaConfig, IaErro } from '#services/ia/cliente'

/**
 * Escuta ao vivo: o servidor mantém uma conexão com a OpenAI (transcrição em
 * tempo real, modelo gpt-live-transcribe) enquanto o médico ouve a consulta.
 *
 * O navegador manda o som em pedaços pequenos (PCM 16 bits, mono, 24 kHz) por
 * pedidos comuns; cada pedido já volta com o texto que mudou. Assim a chave
 * da OpenAI nunca sai do servidor e não é preciso conexão permanente entre o
 * navegador e a API.
 *
 * O que mora aqui, só na memória e só enquanto a escuta está aberta: as falas
 * transcritas (para devolver ao médico na ordem certa). Nada vai para disco,
 * banco ou log. Ao encerrar, a sessão é apagada.
 *
 * Limite conhecido: a sessão vive neste processo. Com mais de uma réplica do
 * backend o navegador cai para a transcrição por trechos (a tela faz isso
 * sozinha quando a sessão some).
 */

/** PCM 16 bits, mono, 24 kHz. */
export const BYTES_POR_SEGUNDO = 48000
/** Pedaço de 200 ms, como nos exemplos da documentação. */
const PEDACO = 9600
/** Menos que isto de som desde a última fala fechada não vale um fechamento. */
const MINIMO_PARA_FECHAR = BYTES_POR_SEGUNDO * 0.3
const OCIOSA_MS = 75_000
const VIDA_MAX_MS = 3 * 60 * 60 * 1000
const ABERTURA_MS = 9000

export interface TurnoVivo {
  /** Ordem da fala na consulta. */
  n: number
  texto: string
  /** `false` enquanto a fala ainda está sendo transcrita. */
  final: boolean
}

interface Turno extends TurnoVivo {
  seq: number
}

interface Sessao {
  escutaId: number
  doctorId: number
  ws: WebSocket
  estado: 'abrindo' | 'aberta' | 'caida'
  turnos: Turno[]
  porItem: Map<string, Turno>
  seq: number
  bytesDesdeFecho: number
  bytesSemContar: number
  bytesRestantes: number
  abertaEm: number
  ultimoUso: number
  falhas: number
}

export class VivoPerdido extends Error {}
export class VivoNoLimite extends Error {}

const sessoes = new Map<number, Sessao>()

function enderecoWs(): string {
  return `${iaConfig().base.replace(/^http/i, 'ws')}/v1/realtime?intent=transcription`
}

/** Palavra-chave aceita pela API: uma linha, sem `<` nem `>`. */
export function palavraValida(p: string): string {
  return p.replace(/[<>\r\n]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60)
}

function turnoDe(s: Sessao, itemId: string): Turno {
  let t = s.porItem.get(itemId)
  if (!t) {
    t = { n: s.turnos.length + 1, texto: '', final: false, seq: ++s.seq }
    s.turnos.push(t)
    s.porItem.set(itemId, t)
  }
  return t
}

function aoReceber(s: Sessao, ev: any, aberta: () => void, recusada: (motivo: string) => void) {
  const tipo = String(ev?.type ?? '')
  if (tipo === 'session.updated') return aberta()
  if (tipo === 'error') {
    const codigo = String(ev?.error?.code ?? ev?.error?.type ?? 'erro')
    // Só o código vai para o log; a mensagem pode trazer conteúdo.
    logger.warn({ escuta: s.escutaId, codigo }, 'IA ao vivo: o provedor devolveu erro')
    anotarFalha({ servico: 'ia', operacao: 'escuta ao vivo', codigo, mensagem: 'O provedor devolveu erro na escuta ao vivo.', ref: `ia_escuta:${s.escutaId}` })
    s.falhas++
    if (s.estado === 'abrindo') recusada(codigo)
    return
  }
  const itemId = typeof ev?.item_id === 'string' ? ev.item_id : ''
  if (!itemId) return
  if (tipo === 'input_audio_buffer.committed') {
    turnoDe(s, itemId)
  } else if (tipo === 'conversation.item.input_audio_transcription.delta') {
    const t = turnoDe(s, itemId)
    if (!t.final && typeof ev.delta === 'string' && ev.delta) {
      t.texto += ev.delta
      t.seq = ++s.seq
    }
  } else if (tipo === 'conversation.item.input_audio_transcription.completed') {
    const t = turnoDe(s, itemId)
    t.texto = String(ev.transcript ?? t.texto).trim()
    t.final = true
    t.seq = ++s.seq
  } else if (tipo === 'conversation.item.input_audio_transcription.failed') {
    const t = turnoDe(s, itemId)
    t.texto = t.texto.trim()
    t.final = true
    t.seq = ++s.seq
    s.falhas++
  }
}

async function contabilizar(s: Sessao, tudo = false) {
  const inteiros = Math.floor(s.bytesSemContar / BYTES_POR_SEGUNDO)
  const segundos = tudo ? Math.round(s.bytesSemContar / BYTES_POR_SEGUNDO) : inteiros
  if (segundos <= 0) return
  s.bytesSemContar = tudo ? 0 : s.bytesSemContar - inteiros * BYTES_POR_SEGUNDO
  try {
    await db.rawQuery('UPDATE ia_escutas SET segundos = segundos + ? WHERE id = ?', [segundos, s.escutaId])
  } catch {
    /* contador é melhor esforço: a escuta não para por causa dele */
  }
}

function derrubar(s: Sessao) {
  s.estado = 'caida'
  for (const t of s.turnos) {
    if (!t.final) {
      t.final = true
      t.seq = ++s.seq
    }
  }
  try {
    s.ws.close()
  } catch {
    /* já fechada */
  }
}

/**
 * Abre a sessão ao vivo de uma escuta. `segundosRestantes` é o que sobra do
 * teto do médico hoje; passou disso, o áudio é recusado.
 */
export async function abrirVivo(opcoes: {
  escutaId: number
  doctorId: number
  segundosRestantes: number
  contexto: string
  palavras: string[]
}): Promise<void> {
  const cfg = iaConfig()
  if (!cfg.ativa) throw new IaErro('nao_configurada', 'A IA ainda não está ligada neste servidor.', 503)

  // Um médico ouve uma consulta de cada vez.
  for (const antiga of [...sessoes.values()]) {
    if (antiga.doctorId === opcoes.doctorId) await fecharVivo(antiga.escutaId, 0)
  }

  let ws: WebSocket
  try {
    ws = new WebSocket(enderecoWs(), { headers: { Authorization: `Bearer ${cfg.chave}` } } as any)
  } catch {
    throw new IaErro('falha', 'A transcrição ao vivo não abriu.', 502)
  }
  const s: Sessao = {
    escutaId: opcoes.escutaId,
    doctorId: opcoes.doctorId,
    ws,
    estado: 'abrindo',
    turnos: [],
    porItem: new Map(),
    seq: 0,
    bytesDesdeFecho: 0,
    bytesSemContar: 0,
    bytesRestantes: Math.max(0, opcoes.segundosRestantes) * BYTES_POR_SEGUNDO,
    abertaEm: Date.now(),
    ultimoUso: Date.now(),
    falhas: 0,
  }

  const palavras = [...new Set(opcoes.palavras.map(palavraValida).filter((p) => p.length >= 2))].slice(0, 60)
  const transcricao: Record<string, unknown> = {
    model: cfg.modeloVivo,
    languages: ['pt'],
    prompt: opcoes.contexto.slice(0, 600),
    delay: cfg.vivoDelay,
  }
  if (palavras.length) transcricao.keywords = palavras

  await new Promise<void>((resolve, reject) => {
    let decidido = false
    const fim = (erro?: IaErro) => {
      if (decidido) return
      decidido = true
      clearTimeout(relogio)
      if (erro) {
        derrubar(s)
        reject(erro)
      } else {
        s.estado = 'aberta'
        resolve()
      }
    }
    const relogio = setTimeout(() => fim(new IaErro('tempo', 'A transcrição ao vivo demorou para abrir.', 504)), ABERTURA_MS)

    ws.addEventListener('open', () => {
      ws.send(
        JSON.stringify({
          type: 'session.update',
          session: {
            type: 'transcription',
            audio: { input: { format: { type: 'audio/pcm', rate: 24000 }, transcription: transcricao, turn_detection: null } },
          },
        })
      )
    })
    ws.addEventListener('message', (m: MessageEvent) => {
      let ev: any
      try {
        ev = JSON.parse(typeof m.data === 'string' ? m.data : Buffer.from(m.data as ArrayBuffer).toString('utf8'))
      } catch {
        return
      }
      aoReceber(
        s,
        ev,
        () => fim(),
        (codigo) =>
          fim(
            /key|auth|permission/i.test(codigo)
              ? new IaErro('nao_configurada', 'A chave da IA foi recusada pelo provedor. Avise o suporte.', 503)
              : new IaErro('falha', 'A transcrição ao vivo não abriu.', 502)
          )
      )
    })
    ws.addEventListener('error', () => {
      if (s.estado === 'abrindo') anotarFalha({ servico: 'ia', operacao: 'escuta ao vivo', mensagem: 'A conexão da escuta ao vivo não abriu.', ref: `ia_escuta:${s.escutaId}` })
      fim(new IaErro('falha', 'A transcrição ao vivo não abriu.', 502))
    })
    ws.addEventListener('close', () => {
      if (s.estado === 'abrindo') fim(new IaErro('falha', 'A transcrição ao vivo não abriu.', 502))
      else if (s.estado === 'aberta') {
        logger.warn({ escuta: s.escutaId }, 'IA ao vivo: a conexão com o provedor caiu')
        anotarFalha({ servico: 'ia', operacao: 'escuta ao vivo', mensagem: 'A conexão da escuta ao vivo caiu no meio da consulta.', ref: `ia_escuta:${s.escutaId}` })
        derrubar(s)
      }
    })
  })
  sessoes.set(s.escutaId, s)
}

function sessaoDe(escutaId: number, doctorId: number): Sessao {
  const s = sessoes.get(escutaId)
  if (!s || s.doctorId !== doctorId || s.estado !== 'aberta') throw new VivoPerdido()
  return s
}

/**
 * Manda som para a sessão. `fim` fecha a fala (pausa na conversa). Devolve
 * `true` quando acabou de gravar o contador de segundos (a cada poucos
 * segundos de som), que é a hora de quem chama conferir a consulta no banco.
 */
export async function enviarVivo(escutaId: number, doctorId: number, pcm: Buffer, fim: boolean): Promise<boolean> {
  const s = sessaoDe(escutaId, doctorId)
  s.ultimoUso = Date.now()
  const util = pcm.length - (pcm.length % 2)
  if (util > 0) {
    if (s.bytesRestantes <= 0) throw new VivoNoLimite()
    s.bytesRestantes -= util
    for (let i = 0; i < util; i += PEDACO) {
      s.ws.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: pcm.subarray(i, Math.min(util, i + PEDACO)).toString('base64') }))
    }
    s.bytesDesdeFecho += util
    s.bytesSemContar += util
  }
  if (fim && s.bytesDesdeFecho >= MINIMO_PARA_FECHAR) {
    s.ws.send(JSON.stringify({ type: 'input_audio_buffer.commit' }))
    s.bytesDesdeFecho = 0
  }
  if (s.bytesSemContar >= BYTES_POR_SEGUNDO * 6) {
    await contabilizar(s)
    return true
  }
  return false
}

/** As falas que mudaram desde `desde` (número devolvido na chamada anterior). */
export function colherVivo(escutaId: number, doctorId: number, desde: number): { turnos: TurnoVivo[]; seq: number } {
  const s = sessaoDe(escutaId, doctorId)
  return {
    turnos: s.turnos.filter((t) => t.seq > desde).map((t) => ({ n: t.n, texto: t.texto, final: t.final })),
    seq: s.seq,
  }
}

/**
 * Encerra a sessão: fecha a fala em andamento, espera o texto final por um
 * instante e devolve todas as falas. Depois disto nada da conversa fica aqui.
 */
export async function fecharVivo(escutaId: number, esperarMs = 3500): Promise<TurnoVivo[]> {
  const s = sessoes.get(escutaId)
  if (!s) return []
  sessoes.delete(escutaId)
  if (s.estado === 'aberta') {
    try {
      if (s.bytesDesdeFecho >= MINIMO_PARA_FECHAR) s.ws.send(JSON.stringify({ type: 'input_audio_buffer.commit' }))
    } catch {
      /* a conexão caiu neste instante */
    }
    const limite = Date.now() + esperarMs
    // Depois do fechamento o provedor ainda manda o texto final da última fala.
    await new Promise((r) => setTimeout(r, Math.min(esperarMs, 250)))
    while (Date.now() < limite && s.estado === 'aberta' && s.turnos.some((t) => !t.final)) {
      await new Promise((r) => setTimeout(r, 80))
    }
  }
  await contabilizar(s, true)
  const turnos = s.turnos.map((t) => ({ n: t.n, texto: t.texto.trim(), final: true }))
  derrubar(s)
  s.turnos = []
  s.porItem.clear()
  return turnos
}

// Sessão esquecida (aba fechada, rede caiu) não fica aberta gastando.
const vigia = setInterval(() => {
  const agora = Date.now()
  for (const s of [...sessoes.values()]) {
    if (agora - s.ultimoUso > OCIOSA_MS || agora - s.abertaEm > VIDA_MAX_MS || s.estado === 'caida') {
      void fecharVivo(s.escutaId, 0)
    }
  }
}, 15_000)
vigia.unref()
