import { erroTransitorio } from '~/utils/erros'

/**
 * Motor da escuta ao vivo, no navegador.
 *
 * Captura o microfone como som cru (PCM 16 bits, mono, 24 kHz), manda em
 * pedaços curtos para o servidor e recebe de volta as falas que mudaram. O
 * servidor repassa o som para a transcrição em tempo real; a chave da OpenAI
 * não passa por aqui.
 *
 * O que este motor decide sozinho:
 *  - Só manda som quando há voz (com meio segundo de folga antes e um segundo
 *    e meio depois). Silêncio não é enviado nem cobrado.
 *  - Fecha a fala quando a conversa faz uma pausa, para o texto final sair.
 *  - Se a rede falha, tenta de novo o mesmo pedaço; se a sessão some no
 *    servidor, reabre; se não der, avisa quem chamou (que cai para trechos).
 *  - Servidor fora do ar (deploy do med.bula, rede caída): guarda o som com
 *    voz, até 2 minutos, e manda tudo quando ele volta, sem contar como perda
 *    nem cair para trechos. As tentativas vão espaçando até 5 s.
 *
 * Nada é gravado: som e texto ficam na memória desta aba.
 */
export interface TurnoVivo {
  n: number
  texto: string
  final: boolean
}

export interface OpcoesMotorVivo {
  fluxo: MediaStream
  /** Manda um pedaço de som (ou nada, só para buscar texto). Devolve as falas que mudaram. */
  enviar: (pcm: ArrayBuffer | null, fim: boolean, desde: number) => Promise<{ turnos: TurnoVivo[]; seq: number }>
  /** Reabre a sessão no servidor depois de uma queda. */
  reabrir: () => Promise<void>
  /** Texto atual: as falas fechadas, em ordem, e a fala ainda em andamento. */
  aoTexto: (firmes: string[], provisorio: string) => void
  aoNivel: (nivel: number) => void
  /** Um pedaço de som não chegou ao servidor depois das tentativas. */
  aoPerder: () => void
  /** O motor parou: teto do dia, escuta encerrada no servidor, ou falha que pede a reserva por trechos. */
  aoCair: (motivo: 'limite' | 'encerrada' | 'falha', erro?: any) => void
}

export interface MotorVivo {
  pausar: () => void
  retomar: () => void
  trocarFluxo: (fluxo: MediaStream) => void
  /** Para de capturar e entrega ao servidor o som que faltava. */
  parar: () => Promise<void>
  /** Texto final de todas as falas da sessão (vem do servidor ao encerrar). */
  aplicarFinais: (turnos: TurnoVivo[]) => void
  /** Corta tudo na hora, sem rede. */
  desligar: () => void
}

const TAXA = 24000
/** Cada bloco que sai do capturador tem 100 ms. */
const BLOCO = 2400
const FOLGA_ANTES = 5
const PAUSA_FECHA_FALA = 7
const SILENCIO_PARA_DE_MANDAR = 15
const FALA_MAXIMA = 250
const LOTE_MAXIMO = 300
const CICLO_MS = 350
/** Som com voz guardado com o servidor fora: 2 minutos (1.200 blocos de 100 ms, uns 11 MB). */
const ATRASO_MAXIMO = 1200

const CAPTURADOR = `
class CapturaMedBula extends AudioWorkletProcessor {
  constructor() { super(); this.b = new Float32Array(${BLOCO}); this.i = 0 }
  process(entradas) {
    const c = entradas[0] && entradas[0][0]
    if (c) {
      for (let k = 0; k < c.length; k++) {
        this.b[this.i++] = c[k]
        if (this.i === ${BLOCO}) { this.port.postMessage(this.b.slice(0)); this.i = 0 }
      }
    }
    return true
  }
}
registerProcessor('captura-medbula', CapturaMedBula)
`

export function vivoDisponivel(): boolean {
  if (!import.meta.client) return false
  return typeof AudioWorkletNode !== 'undefined' && typeof AudioContext !== 'undefined'
}

function paraPcm16(blocos: Float32Array[]): ArrayBuffer {
  const saida = new Int16Array(blocos.length * BLOCO)
  let i = 0
  for (const b of blocos) {
    for (let k = 0; k < b.length; k++) {
      const v = Math.max(-1, Math.min(1, b[k]))
      saida[i++] = v < 0 ? v * 0x8000 : v * 0x7fff
    }
  }
  return saida.buffer
}

export async function ligarMotorVivo(o: OpcoesMotorVivo): Promise<MotorVivo> {
  const contexto = new AudioContext({ sampleRate: TAXA })
  if (contexto.sampleRate !== TAXA) {
    void contexto.close()
    throw new Error('O navegador não abriu o áudio em 24 kHz')
  }
  const endereco = URL.createObjectURL(new Blob([CAPTURADOR], { type: 'application/javascript' }))
  try {
    await contexto.audioWorklet.addModule(endereco)
  } finally {
    URL.revokeObjectURL(endereco)
  }
  const capturador = new AudioWorkletNode(contexto, 'captura-medbula', { numberOfInputs: 1, numberOfOutputs: 0 })
  let fonte = contexto.createMediaStreamSource(o.fluxo)
  fonte.connect(capturador)
  // Alguns navegadores criam o áudio parado até um gesto do usuário; o clique em "Ouvir" já conta.
  if (contexto.state === 'suspended') void contexto.resume().catch(() => undefined)

  let morto = false
  let pausado = false

  // ---- voz e silêncio ----
  let piso = 0.004
  let aberto = false
  let teveVoz = false
  let blocosDeSilencio = 0
  let blocosDaFala = 0
  let blocosDeVozSeguida = 0
  let folga: Float32Array[] = []

  // ---- som a enviar ----
  let atual: Float32Array[] = []
  const selados: Array<{ blocos: Float32Array[]; fim: boolean }> = []
  const selar = (fim: boolean) => {
    if (atual.length || fim) selados.push({ blocos: atual, fim })
    atual = []
  }

  // ---- texto ----
  /** Falas de sessões anteriores do servidor (depois de uma reabertura a numeração recomeça). */
  let base: string[] = []
  let turnos = new Map<number, TurnoVivo>()
  let seq = 0
  const publicar = () => {
    const ordenados = [...turnos.values()].sort((a, b) => a.n - b.n)
    const firmes = [...base]
    let provisorio = ''
    for (const t of ordenados) {
      const texto = t.texto.trim()
      if (!texto) continue
      if (t.final) firmes.push(texto)
      else provisorio = provisorio ? `${provisorio} ${texto}` : texto
    }
    o.aoTexto(firmes, provisorio)
  }
  const aplicar = (r: { turnos: TurnoVivo[]; seq: number }) => {
    if (!r?.turnos) return
    for (const t of r.turnos) turnos.set(t.n, t)
    seq = r.seq
    if (r.turnos.length) publicar()
  }
  /** O servidor vai começar uma sessão nova: o que já temos vira texto firme. */
  const congelar = () => {
    for (const t of [...turnos.values()].sort((a, b) => a.n - b.n)) {
      if (t.texto.trim()) base.push(t.texto.trim())
    }
    turnos = new Map()
    seq = 0
    publicar()
  }

  capturador.port.onmessage = (ev: MessageEvent<Float32Array>) => {
    if (morto) return
    const bloco = ev.data
    let soma = 0
    for (let k = 0; k < bloco.length; k++) soma += bloco[k] * bloco[k]
    const rms = Math.sqrt(soma / bloco.length)
    o.aoNivel(pausado ? 0 : Math.min(1, rms * 6))
    if (pausado) return

    const limiar = Math.min(0.05, Math.max(0.006, piso * 3))
    const voz = rms >= limiar
    // O piso acompanha o ruído da sala: desce rápido, sobe devagar e só no
    // silêncio. Se "voz" não para nunca (ar-condicionado ligou), sobe um pouco.
    if (rms < piso) piso = piso * 0.5 + rms * 0.5
    else if (!voz) piso += (rms - piso) * 0.05
    else if (blocosDeVozSeguida > 200) piso += (rms - piso) * 0.01

    if (voz) {
      blocosDeVozSeguida++
      blocosDeSilencio = 0
      if (!aberto) {
        aberto = true
        atual.push(...folga)
        folga = []
      }
      if (!teveVoz) blocosDaFala = 0
      teveVoz = true
      atual.push(bloco)
    } else {
      blocosDeVozSeguida = 0
      if (aberto) {
        atual.push(bloco)
        blocosDeSilencio++
        if (teveVoz && blocosDeSilencio >= PAUSA_FECHA_FALA) {
          selar(true)
          teveVoz = false
        }
        if (blocosDeSilencio >= SILENCIO_PARA_DE_MANDAR) {
          selar(false)
          aberto = false
        }
      } else {
        folga.push(bloco)
        if (folga.length > FOLGA_ANTES) folga.shift()
      }
    }
    // Fala muito longa sem pausa: fecha assim mesmo, para o texto final sair.
    if (teveVoz && ++blocosDaFala >= FALA_MAXIMA) {
      selar(true)
      teveVoz = false
    }
  }

  // ---- envio ----
  let ocupado = false
  let tentativas = 0
  let reaberturas: number[] = []
  let ultimoContato = performance.now()
  let foraSeguidas = 0
  let pausaAte = 0

  /** Servidor fora: espaça as tentativas (0,5 s, 1 s, 2 s, 4 s, 5 s…). */
  function esperarServidor() {
    pausaAte = performance.now() + Math.min(5000, 500 * 2 ** Math.min(foraSeguidas++, 4))
  }

  /** Mais de 2 minutos de som guardado: o mais antigo sai, e conta como perdido. */
  function podar() {
    let total = atual.length
    for (const l of selados) total += l.blocos.length
    while (total > ATRASO_MAXIMO && selados.length > 1) {
      const velho = selados.shift()!
      total -= velho.blocos.length
      o.aoPerder()
    }
  }

  async function ciclo(): Promise<void> {
    if (ocupado || morto) return
    if (performance.now() < pausaAte) return
    let lote = selados.shift()
    if (!lote && atual.length) {
      lote = { blocos: atual, fim: false }
      atual = []
    }
    if (lote && lote.blocos.length > LOTE_MAXIMO) {
      // Rede parada por muito tempo: manda em partes.
      selados.unshift({ blocos: lote.blocos.slice(LOTE_MAXIMO), fim: lote.fim })
      lote = { blocos: lote.blocos.slice(0, LOTE_MAXIMO), fim: false }
    }
    const esperandoTexto = [...turnos.values()].some((t) => !t.final)
    if (!lote && !esperandoTexto && performance.now() - ultimoContato < 20000) return
    ocupado = true
    try {
      const r = await o.enviar(lote && lote.blocos.length ? paraPcm16(lote.blocos) : null, lote?.fim ?? false, seq)
      ultimoContato = performance.now()
      tentativas = 0
      foraSeguidas = 0
      if (!morto) aplicar(r)
    } catch (e: any) {
      if (morto) return
      const codigo = e?.data?.code
      if (codigo === 'VIVO_PERDIDO') {
        // A sessão sumiu no servidor (queda, pausa longa, reinício). Reabre, no máximo duas vezes por minuto.
        const agora = performance.now()
        reaberturas = reaberturas.filter((t) => agora - t < 60000)
        if (reaberturas.length >= 2) return o.aoCair('falha', e)
        reaberturas.push(agora)
        try {
          congelar()
          await o.reabrir()
          if (lote) selados.unshift(lote)
        } catch (erro: any) {
          if (erroTransitorio(erro)) {
            // O servidor acabou de voltar e ainda não atende: tenta reabrir depois, sem gastar a vez.
            reaberturas.pop()
            if (lote) selados.unshift(lote)
            esperarServidor()
            podar()
            return
          }
          const c = erro?.data?.code
          return o.aoCair(c === 'ESCUTA_LIMITE' ? 'limite' : c === 'ESCUTA_ENCERRADA' || c === 'PRONTUARIO_FINALIZADO' ? 'encerrada' : 'falha', erro)
        }
      } else if (codigo === 'ESCUTA_LIMITE') {
        return o.aoCair('limite', e)
      } else if (codigo === 'ESCUTA_ENCERRADA' || codigo === 'PRONTUARIO_FINALIZADO' || codigo === 'IA_DESLIGADA') {
        return o.aoCair('encerrada', e)
      } else if (erroTransitorio(e)) {
        // Servidor reiniciando ou rede fora: guarda e tenta depois, sem contar como perda.
        if (lote) selados.unshift(lote)
        esperarServidor()
        podar()
      } else if (lote && ++tentativas <= 3) {
        selados.unshift(lote)
      } else {
        if (lote) o.aoPerder()
        tentativas = 0
      }
    } finally {
      ocupado = false
    }
    if (!morto && selados.length) void ciclo()
  }
  const relogio = setInterval(() => void ciclo(), CICLO_MS)

  function desligar() {
    if (morto) return
    morto = true
    clearInterval(relogio)
    capturador.port.onmessage = null
    try {
      fonte.disconnect()
      capturador.disconnect()
    } catch {
      /* já desligado */
    }
    void contexto.close().catch(() => undefined)
  }

  return {
    pausar() {
      if (pausado) return
      pausado = true
      selar(teveVoz)
      teveVoz = false
      aberto = false
      folga = []
    },
    retomar() {
      pausado = false
    },
    trocarFluxo(fluxo: MediaStream) {
      try {
        fonte.disconnect()
      } catch {
        /* segue */
      }
      fonte = contexto.createMediaStreamSource(fluxo)
      fonte.connect(capturador)
    },
    async parar() {
      if (morto) return
      capturador.port.onmessage = null
      try {
        fonte.disconnect()
      } catch {
        /* segue */
      }
      selar(teveVoz)
      teveVoz = false
      const limite = performance.now() + 6000
      while (!morto && (selados.length || ocupado) && performance.now() < limite) {
        await ciclo()
        // Ocupado ou esperando o servidor voltar: dá a vez ao resto da página.
        if (ocupado || performance.now() < pausaAte) await new Promise((r) => setTimeout(r, 60))
      }
      clearInterval(relogio)
    },
    aplicarFinais(finais: TurnoVivo[]) {
      if (!finais?.length) {
        // Sem resposta do servidor: o que estava provisório fica como está.
        for (const t of turnos.values()) t.final = true
      } else {
        turnos = new Map(finais.map((t) => [t.n, { ...t, final: true }]))
      }
      publicar()
    },
    desligar,
  }
}
