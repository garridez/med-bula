/**
 * Conexão de vídeo da teleconsulta (WebRTC), igual para o médico e o paciente.
 *
 * O servidor só passa recados (ver backend/app/services/sala/sala.ts):
 *  - quem chega manda 'oi';
 *  - o MÉDICO faz a oferta quando o paciente chega (ou já estava) e a refaz
 *    se a conexão cair; o PACIENTE só responde;
 *  - cada oferta tem um número de sessão; recado de sessão velha é ignorado.
 * Vídeo e áudio vão de aparelho a aparelho (ou pelo TURN da Cloudflare,
 * cifrados). Nada é gravado.
 */

export type Papel = 'medico' | 'paciente'
export type EstadoConexao = 'parada' | 'abrindo' | 'aguardando' | 'conectando' | 'conectada' | 'reconectando' | 'encerrada' | 'erro'

export interface IceDaSala {
  iceServers: RTCIceServer[]
  turn: { url: string; tiquete: string } | null
}
export interface Sinal {
  id: number
  tipo: 'oi' | 'offer' | 'answer' | 'ice' | 'tchau'
  corpo: any
}
export interface LeituraSinais {
  sinais: Sinal[]
  ultimoId: number
  outroOnline: boolean
  encerrada: boolean
  escutaConsentida: boolean
}
export interface CanalSala {
  /** Entra na sala no servidor e devolve os servidores ICE. */
  entrar: () => Promise<IceDaSala>
  ice: () => Promise<IceDaSala>
  ler: (depois: number) => Promise<LeituraSinais>
  enviar: (tipo: Sinal['tipo'], corpo?: unknown) => Promise<unknown>
}

/** Pede o TURN ao Worker com o tíquete. Sem resposta em 4 s, segue só com STUN. */
async function comTurn(ice: IceDaSala): Promise<RTCIceServer[]> {
  if (!ice.turn) return ice.iceServers
  try {
    const controle = new AbortController()
    const relogio = setTimeout(() => controle.abort(), 4000)
    const r = await fetch(ice.turn.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tiquete: ice.turn.tiquete }),
      signal: controle.signal,
    })
    clearTimeout(relogio)
    if (!r.ok) return ice.iceServers
    const d = await r.json()
    const turn: RTCIceServer[] = Array.isArray(d?.iceServers) ? d.iceServers : d?.iceServers ? [d.iceServers] : []
    // Navegadores recusam a porta 53 (DNS) para TURN.
    for (const s of turn) {
      if (Array.isArray(s.urls)) s.urls = s.urls.filter((u) => !/:53(\?|$)/.test(u))
    }
    return turn.length ? turn : ice.iceServers
  } catch {
    return ice.iceServers
  }
}

export function mensagemDaCamera(e: any): string {
  if (e?.name === 'NotAllowedError' || e?.name === 'SecurityError') {
    return 'O navegador bloqueou a câmera e o microfone. Libere o acesso para este site (no cadeado ao lado do endereço) e tente de novo.'
  }
  if (e?.name === 'NotFoundError' || e?.name === 'OverconstrainedError') return 'Nenhuma câmera ou microfone encontrado neste aparelho.'
  if (e?.name === 'NotReadableError') return 'A câmera ou o microfone está em uso por outro programa.'
  return 'Não foi possível abrir a câmera e o microfone.'
}

export function useConexaoSala(papel: Papel, canal: CanalSala) {
  const estado = ref<EstadoConexao>('parada')
  const local = shallowRef<MediaStream | null>(null)
  const remoto = shallowRef<MediaStream | null>(null)
  const micLigado = ref(true)
  const camLigada = ref(true)
  const semCamera = ref(false)
  const outroOnline = ref(false)
  const escutaConsentida = ref(false)
  const erro = ref<string | null>(null)
  const segundos = ref(0)
  const usandoTurn = ref(false)
  const frontal = ref(true)

  let pc: RTCPeerConnection | null = null
  let sessao = ''
  let iceServers: RTCIceServer[] = []
  let ultimo = 0
  let laco: ReturnType<typeof setTimeout> | null = null
  let ativo = false
  let ultimaOferta = 0
  /** Candidatos do outro lado que chegaram antes da descrição remota. */
  let pendentes: RTCIceCandidateInit[] = []
  /** Paciente: candidatos de uma sessão cuja oferta ainda não chegou. */
  const adiantados = new Map<string, RTCIceCandidateInit[]>()
  /** Candidatos deste lado esperando a oferta/resposta sair (para não chegarem antes dela). */
  let filaIce: unknown[] = []
  let podeMandarIce = false
  let quedaTimer: ReturnType<typeof setTimeout> | null = null
  let relogio: ReturnType<typeof setInterval> | null = null
  let aoConectar: (() => void) | null = null
  let aoTique: ((s: number) => void) | null = null

  const novaSessao = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36)

  async function abrirMidia() {
    const audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    try {
      local.value = await navigator.mediaDevices.getUserMedia({
        audio,
        video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
      })
    } catch (e: any) {
      // Sem câmera (ou recusada): tenta só o microfone para não perder a consulta.
      if (e?.name === 'NotFoundError' || e?.name === 'NotReadableError' || e?.name === 'OverconstrainedError') {
        local.value = await navigator.mediaDevices.getUserMedia({ audio })
        semCamera.value = true
        camLigada.value = false
      } else {
        throw e
      }
    }
  }

  function fecharPc() {
    if (quedaTimer) clearTimeout(quedaTimer)
    quedaTimer = null
    if (pc) {
      pc.onicecandidate = null
      pc.ontrack = null
      pc.onconnectionstatechange = null
      pc.close()
    }
    pc = null
    pendentes = []
    remoto.value = null
  }

  function novoPc(s: string) {
    fecharPc()
    sessao = s
    filaIce = []
    podeMandarIce = false
    const p = new RTCPeerConnection({ iceServers })
    pc = p
    for (const t of local.value?.getTracks() ?? []) p.addTrack(t, local.value!)
    p.onicecandidate = (ev) => {
      if (!ev.candidate || pc !== p) return
      const corpo = { sessao: s, c: ev.candidate.toJSON() }
      if (podeMandarIce) void canal.enviar('ice', corpo).catch(() => undefined)
      else filaIce.push(corpo)
    }
    p.ontrack = (ev) => {
      if (pc !== p) return
      remoto.value = ev.streams[0] ?? new MediaStream([ev.track])
    }
    p.onconnectionstatechange = () => {
      if (pc !== p) return
      const st = p.connectionState
      if (st === 'connected') {
        if (quedaTimer) clearTimeout(quedaTimer)
        quedaTimer = null
        const antes = estado.value
        estado.value = 'conectada'
        erro.value = null
        void detectarTurn(p)
        if (antes !== 'conectada') aoConectar?.()
      } else if (st === 'failed') {
        estado.value = 'reconectando'
        void reconectar()
      } else if (st === 'disconnected') {
        estado.value = 'reconectando'
        if (!quedaTimer) quedaTimer = setTimeout(() => void reconectar(), 5000)
      }
    }
    return p
  }

  function liberarIce() {
    podeMandarIce = true
    for (const c of filaIce.splice(0)) void canal.enviar('ice', c).catch(() => undefined)
  }

  async function detectarTurn(p: RTCPeerConnection) {
    try {
      const stats = await p.getStats()
      let par: any = null
      stats.forEach((r: any) => {
        if (r.type === 'transport' && r.selectedCandidatePairId) par = stats.get(r.selectedCandidatePairId)
      })
      if (!par) stats.forEach((r: any) => r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded' && (par = r))
      const loc = par ? stats.get(par.localCandidateId) : null
      usandoTurn.value = loc?.candidateType === 'relay'
    } catch {
      usandoTurn.value = false
    }
  }

  async function reconectar() {
    quedaTimer = null
    if (!ativo || estado.value === 'conectada') return
    if (papel === 'medico') await oferecer(true)
    else await canal.enviar('oi').catch(() => undefined)
  }

  // ------------------------------------------------------------- médico
  async function oferecer(forcar = false) {
    if (papel !== 'medico' || !ativo) return
    if (!forcar && Date.now() - ultimaOferta < 2500) return
    ultimaOferta = Date.now()
    const p = novoPc(novaSessao())
    const s = sessao
    estado.value = estado.value === 'conectada' ? 'reconectando' : 'conectando'
    try {
      const oferta = await p.createOffer()
      await p.setLocalDescription(oferta)
      await canal.enviar('offer', { sessao: s, sdp: p.localDescription })
      if (pc === p) liberarIce()
    } catch (e: any) {
      erro.value = 'Não foi possível chamar o paciente. Tentando de novo.'
    }
  }

  // ------------------------------------------------------------ paciente
  async function responder(corpo: any) {
    if (papel !== 'paciente' || !corpo?.sessao || !corpo?.sdp) return
    const s = String(corpo.sessao)
    const p = novoPc(s)
    estado.value = 'conectando'
    try {
      await p.setRemoteDescription(corpo.sdp)
      for (const c of [...(adiantados.get(s) ?? []), ...pendentes.splice(0)]) await p.addIceCandidate(c).catch(() => undefined)
      adiantados.clear()
      const resposta = await p.createAnswer()
      await p.setLocalDescription(resposta)
      await canal.enviar('answer', { sessao: s, sdp: p.localDescription })
      if (pc === p) liberarIce()
    } catch {
      erro.value = 'A conexão com o médico falhou. Tentando de novo.'
      void canal.enviar('oi').catch(() => undefined)
    }
  }

  async function tratar(s: Sinal) {
    const c = s.corpo ?? {}
    if (s.tipo === 'oi') {
      if (papel === 'medico') await oferecer(true)
      else {
        fecharPc() // o médico voltou: vem oferta nova
        estado.value = 'conectando'
      }
      return
    }
    if (s.tipo === 'tchau') {
      fecharPc()
      if (papel === 'paciente' && c?.fim) {
        estado.value = 'encerrada'
        parar(false)
      } else {
        estado.value = 'aguardando'
      }
      return
    }
    if (s.tipo === 'offer') return responder(c)
    if (c.sessao !== sessao || !pc) {
      // Paciente: candidato de uma sessão cuja oferta ainda não chegou.
      if (s.tipo === 'ice' && papel === 'paciente' && c.sessao && c.c) {
        const l = adiantados.get(c.sessao) ?? []
        l.push(c.c)
        adiantados.set(c.sessao, l.slice(-50))
      }
      return
    }
    if (s.tipo === 'answer' && papel === 'medico') {
      try {
        await pc.setRemoteDescription(c.sdp)
        for (const x of pendentes.splice(0)) await pc.addIceCandidate(x).catch(() => undefined)
      } catch {
        await oferecer(true)
      }
      return
    }
    if (s.tipo === 'ice' && c.c) {
      if (!pc.remoteDescription) pendentes.push(c.c)
      else await pc.addIceCandidate(c.c).catch(() => undefined)
    }
  }

  async function girar() {
    if (!ativo) return
    try {
      const r = await canal.ler(ultimo)
      outroOnline.value = r.outroOnline
      escutaConsentida.value = r.escutaConsentida
      if (r.encerrada) {
        estado.value = 'encerrada'
        parar(false)
        return
      }
      for (const s of r.sinais) {
        ultimo = Math.max(ultimo, s.id)
        await tratar(s)
      }
      // Médico: o paciente está na sala e não há conexão nem oferta recente.
      if (papel === 'medico' && r.outroOnline && !pc && estado.value !== 'conectada') await oferecer()
      // O outro saiu sem avisar (fechou a aba): depois de 10 s, volta a esperar.
      if (!r.outroOnline && estado.value !== 'conectada' && pc && Date.now() - ultimaOferta > 10_000) fecharPc()
      if (!r.outroOnline && !pc && estado.value !== 'conectada') estado.value = 'aguardando'
      if (estado.value !== 'conectada' && estado.value !== 'conectando' && estado.value !== 'reconectando') {
        estado.value = r.outroOnline ? 'conectando' : 'aguardando'
      }
    } catch (e: any) {
      if (e?.status === 410 || e?.data?.code === 'SALA_ENCERRADA' || e?.data?.code === 'SEM_SALA') {
        estado.value = 'encerrada'
        parar(false)
        return
      }
    }
    if (!ativo) return
    laco = setTimeout(girar, estado.value === 'conectada' ? 2500 : 1000)
  }

  /** Abre câmera e microfone (a tela de antes de entrar já mostra a imagem). */
  async function prepararMidia() {
    if (local.value) return
    await abrirMidia()
  }

  /**
   * Entra na chamada. `opcoes.aoConectar` roda a cada vez que a conexão
   * fica de pé; `aoTique` recebe os segundos conectados.
   */
  async function entrar(opcoes: { aoConectar?: () => void; aoTique?: (s: number) => void } = {}) {
    if (ativo) return
    erro.value = null
    estado.value = 'abrindo'
    aoConectar = opcoes.aoConectar ?? null
    aoTique = opcoes.aoTique ?? null
    try {
      await prepararMidia()
    } catch (e: any) {
      estado.value = 'erro'
      erro.value = mensagemDaCamera(e)
      return false
    }
    try {
      const ice = await canal.entrar()
      iceServers = await comTurn(ice)
      // Começa depois do que já estava na sala: recado velho não vale.
      const inicio = await canal.ler(0)
      ultimo = inicio.ultimoId
      outroOnline.value = inicio.outroOnline
      escutaConsentida.value = inicio.escutaConsentida
      if (inicio.encerrada) {
        estado.value = 'encerrada'
        return false
      }
    } catch (e: any) {
      estado.value = 'erro'
      erro.value = mensagemErro(e, 'Não foi possível entrar na sala.')
      return false
    }
    ativo = true
    await canal.enviar('oi').catch(() => undefined)
    estado.value = outroOnline.value ? 'conectando' : 'aguardando'
    if (papel === 'medico' && outroOnline.value) await oferecer(true)
    relogio = setInterval(() => {
      if (estado.value === 'conectada') {
        segundos.value++
        aoTique?.(segundos.value)
      }
    }, 1000)
    laco = setTimeout(girar, 800)
    // Credenciais do TURN valem 4 h: renova antes, sem derrubar a chamada.
    setTimeout(() => void renovarIce(), 3 * 3600_000)
    return true
  }

  async function renovarIce() {
    if (!ativo) return
    try {
      iceServers = await comTurn(await canal.ice())
      pc?.setConfiguration({ iceServers })
    } catch {
      /* segue com as atuais */
    }
  }

  function parar(avisar = true) {
    const estava = ativo
    ativo = false
    if (laco) clearTimeout(laco)
    laco = null
    if (relogio) clearInterval(relogio)
    relogio = null
    if (avisar && estava) void canal.enviar('tchau').catch(() => undefined)
    fecharPc()
  }

  /** Sai da chamada e solta câmera e microfone. */
  function sair(avisar = true) {
    parar(avisar)
    local.value?.getTracks().forEach((t) => t.stop())
    local.value = null
    if (estado.value !== 'encerrada') estado.value = 'parada'
  }

  function alternarMic() {
    micLigado.value = !micLigado.value
    local.value?.getAudioTracks().forEach((t) => (t.enabled = micLigado.value))
  }
  function alternarCam() {
    if (semCamera.value) return
    camLigada.value = !camLigada.value
    local.value?.getVideoTracks().forEach((t) => (t.enabled = camLigada.value))
  }

  /** Celular: troca entre a câmera da frente e a de trás, sem refazer a chamada. */
  async function virarCamera() {
    if (semCamera.value || !local.value) return
    try {
      const novo = await navigator.mediaDevices.getUserMedia({ video: { facingMode: frontal.value ? 'environment' : 'user' } })
      const faixa = novo.getVideoTracks()[0]
      const velha = local.value.getVideoTracks()[0]
      const remetente = pc?.getSenders().find((s) => s.track?.kind === 'video')
      if (remetente) await remetente.replaceTrack(faixa)
      if (velha) {
        local.value.removeTrack(velha)
        velha.stop()
      }
      faixa.enabled = camLigada.value
      local.value.addTrack(faixa)
      local.value = new MediaStream(local.value.getTracks())
      frontal.value = !frontal.value
    } catch {
      erro.value = 'Não deu para trocar de câmera neste aparelho.'
    }
  }

  return {
    estado,
    local,
    remoto,
    micLigado,
    camLigada,
    semCamera,
    outroOnline,
    escutaConsentida,
    erro,
    segundos,
    usandoTurn,
    prepararMidia,
    entrar,
    sair,
    alternarMic,
    alternarCam,
    virarCamera,
    ativo: () => ativo,
  }
}
