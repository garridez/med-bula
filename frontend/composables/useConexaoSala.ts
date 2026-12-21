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
 *
 * QUEDA E RECONEXÃO (21/12/2026). A chamada tenta voltar sozinha, em degraus,
 * do mais leve ao mais pesado, e nunca desiste enquanto a tela estiver aberta:
 *  1. reinício do ICE na MESMA conexão (troca de Wi-Fi para 4G, oscilação):
 *     som e imagem voltam sem piscar e a escuta da IA não é interrompida;
 *  2. conexão nova (oferta com sessão nova);
 *  3. busca credenciais novas do TURN;
 *  4. conexão nova só pelo TURN (rede que bloqueia o caminho direto),
 *     alternando com a normal.
 * Um vigia confere a cada giro: negociação parada além do prazo sobe um degrau.
 * Sem internet neste aparelho, ou com o outro lado fora da sala, o vigia espera
 * (não há com quem negociar) e retoma no instante em que a rede volta
 * ('online', aba de novo visível, troca de rede).
 * Os recados têm tempo limite: pedido preso em rede morta não trava o giro.
 * Microfone ou câmera que param (fone desconectado, outro app pegou a câmera)
 * são reabertos e trocados na conexão em curso; sem câmera, segue só o áudio.
 * Servidor de recados fora do ar não derruba chamada conectada: o som e a
 * imagem não passam por ele.
 */

export type Papel = 'medico' | 'paciente'
export type EstadoConexao = 'parada' | 'abrindo' | 'aguardando' | 'conectando' | 'conectada' | 'reconectando' | 'encerrada' | 'erro'
/** ok; este aparelho sem internet; ou com internet mas sem resposta do servidor de recados. */
export type EstadoRede = 'ok' | 'sem_internet' | 'servidor'

/** Quanto esperar por progresso em cada tentativa antes de subir um degrau. */
const PRAZOS_MS = [7000, 10_000, 15_000, 20_000]
/** 'disconnected' costuma voltar sozinho em 1 ou 2 s; depois disso, age. */
const TOLERANCIA_QUEDA_MS = 2500
const AUDIO = { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
const temTurn = (l: RTCIceServer[]) => l.some((s) => [s.urls].flat().some((u) => /^turns?:/.test(String(u))))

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
  /** Rede deste aparelho, pelo giro dos recados e pelos eventos do navegador. */
  const rede = ref<EstadoRede>('ok')
  /** Quando a chamada caiu (ms); 0 = não está caída. Para a tela contar o tempo. */
  const caiuEm = ref(0)
  /** Tentativas desde a última vez conectada. */
  const tentativa = ref(0)
  /** Já houve imagem e som nesta chamada (muda o texto de "aguardando" para "caiu"). */
  const jaConectou = ref(false)
  /** 'fraca': perda de pacotes ou atraso altos por duas medidas seguidas. */
  const qualidade = ref<'boa' | 'fraca'>('boa')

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
  let aoMudarMidia: (() => void) | null = null
  /** Degrau da reconexão e quando foi a última tentativa. */
  let nTent = 0
  let tentEm = 0
  let girando = false
  /** O outro saiu de propósito ('tchau'): por 9 s a presença dele no servidor ainda parece viva. */
  let tchauEm = 0
  let falhas = 0
  let recusas = 0
  let monitor: ReturnType<typeof setInterval> | null = null
  let bytesAntes = -1
  let parado = 0
  let ruim = 0
  let ultimoReinicioPorParada = 0
  const recuperando: Record<string, boolean> = {}

  const novaSessao = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36)

  /** Faixa que acaba no meio da chamada (aparelho desconectado, outro app pegou) é reaberta. */
  function vigiarFaixas() {
    for (const t of local.value?.getTracks() ?? []) {
      if ((t as any)._mbVigiada) continue
      ;(t as any)._mbVigiada = true
      t.addEventListener('ended', () => void recuperarFaixa(t.kind as 'audio' | 'video'))
    }
  }

  async function recuperarFaixa(tipo: 'audio' | 'video') {
    if (!local.value || recuperando[tipo]) return
    if (tipo === 'video' && semCamera.value) return
    recuperando[tipo] = true
    try {
      const novo = await navigator.mediaDevices.getUserMedia(
        tipo === 'audio' ? { audio: AUDIO } : { video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: frontal.value ? 'user' : 'environment' } }
      )
      const faixa = novo.getTracks()[0]
      if (!local.value) {
        faixa.stop()
        return
      }
      faixa.enabled = tipo === 'audio' ? micLigado.value : camLigada.value
      const remetente = pc?.getSenders().find((x) => x.track?.kind === tipo)
      if (remetente) await remetente.replaceTrack(faixa)
      else if (pc && local.value) pc.addTrack(faixa, local.value)
      const resto = local.value.getTracks().filter((t) => t.kind !== tipo)
      local.value.getTracks().filter((t) => t.kind === tipo).forEach((t) => t.stop())
      local.value = new MediaStream([...resto, faixa])
      vigiarFaixas()
      if (erro.value && /microfone|câmera/i.test(erro.value)) erro.value = null
      aoMudarMidia?.()
    } catch {
      if (tipo === 'video') {
        // Sem câmera, a consulta segue com o áudio.
        semCamera.value = true
        camLigada.value = false
        erro.value = 'A câmera parou de funcionar. A consulta continua só com áudio.'
      } else {
        erro.value = 'O microfone parou de funcionar. Confira o fone ou o microfone: a chamada religa sozinha quando ele voltar.'
      }
    } finally {
      recuperando[tipo] = false
    }
  }

  /** Fone plugado ou trocado: se alguma faixa tinha acabado, tenta de novo. */
  function aoMudarAparelhos() {
    if (!local.value) return
    for (const tipo of ['audio', 'video'] as const) {
      const faixas = local.value.getTracks().filter((t) => t.kind === tipo)
      const semFaixaViva = !faixas.some((t) => t.readyState === 'live')
      if (semFaixaViva && (tipo === 'audio' || (!semCamera.value && faixas.length > 0))) void recuperarFaixa(tipo)
    }
  }

  async function abrirMidia() {
    const audio = AUDIO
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
    vigiarFaixas()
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

  function marcarQueda() {
    if (!caiuEm.value) caiuEm.value = Date.now()
    if (estado.value !== 'encerrada' && estado.value !== 'erro') estado.value = 'reconectando'
  }

  /** Vídeo com teto (sobra banda para o som em rede fraca) e som com prioridade. */
  function ajustarEnvio(p: RTCPeerConnection) {
    for (const r of p.getSenders()) {
      if (!r.track) continue
      try {
        const par = r.getParameters()
        if (!par.encodings?.length) continue
        if (r.track.kind === 'video') par.encodings[0].maxBitrate = 1_500_000
        else {
          ;(par.encodings[0] as any).priority = 'high'
          ;(par.encodings[0] as any).networkPriority = 'high'
        }
        void r.setParameters(par).catch(() => undefined)
      } catch {
        /* navegador sem esse ajuste: segue com o padrão */
      }
    }
  }

  function novoPc(s: string, soTurn = false) {
    fecharPc()
    sessao = s
    filaIce = []
    podeMandarIce = false
    const p = new RTCPeerConnection(soTurn ? { iceServers, iceTransportPolicy: 'relay' } : { iceServers })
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
        if (erro.value && !/microfone|câmera/i.test(erro.value)) erro.value = null
        nTent = 0
        tentativa.value = 0
        caiuEm.value = 0
        jaConectou.value = true
        bytesAntes = -1
        parado = 0
        void detectarTurn(p)
        ajustarEnvio(p)
        if (antes !== 'conectada') aoConectar?.()
      } else if (st === 'failed') {
        marcarQueda()
        void recuperar()
      } else if (st === 'disconnected') {
        marcarQueda()
        if (!quedaTimer) {
          quedaTimer = setTimeout(() => {
            quedaTimer = null
            if (pc === p && p.connectionState !== 'connected') void recuperar()
          }, TOLERANCIA_QUEDA_MS)
        }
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

  /** Paciente: pede ao médico que refaça a conexão (ele é quem oferece). */
  function pedirOferta() {
    nTent++
    tentEm = Date.now()
    tentativa.value = nTent
    void canal.enviar('oi', { queda: true, sessao, n: nTent }).catch(() => undefined)
  }

  /** Médico: reinício do ICE na mesma conexão. Som e imagem não piscam. */
  async function reiniciarIce(p: RTCPeerConnection) {
    const s = sessao
    try {
      const oferta = await p.createOffer({ iceRestart: true })
      if (pc !== p) return
      await p.setLocalDescription(oferta)
      await canal.enviar('offer', { sessao: s, sdp: p.localDescription, reinicio: true })
    } catch {
      /* o vigia sobe o degrau no próximo prazo */
    }
  }

  /**
   * Um degrau da reconexão (ver o cabeçalho). Chamada pelo estado da conexão,
   * pelo vigia, pelo pedido do outro lado e pelo botão "Tentar agora".
   */
  async function recuperar(agora = false) {
    if (!ativo) return
    // Duas origens no mesmo segundo (o estado daqui e o pedido de lá) contam como uma.
    if (!agora && Date.now() - tentEm < 2000) return
    if (papel === 'paciente') return pedirOferta()
    const p = pc
    // Conexão de pé segundo este lado (o outro reclamou, ou o som parou): só o reinício leve.
    if (p && p.connectionState === 'connected') {
      tentEm = Date.now()
      return reiniciarIce(p)
    }
    const degrau = nTent
    nTent++
    tentEm = Date.now()
    tentativa.value = nTent
    marcarQueda()
    if (degrau === 0 && p && p.remoteDescription && p.signalingState === 'stable') return reiniciarIce(p)
    if (degrau >= 2 && (!temTurn(iceServers) || degrau % 4 === 2)) await renovarIce()
    return oferecer(true, degrau >= 3 && degrau % 2 === 1 && temTurn(iceServers))
  }

  /** Negociação parada além do prazo, com os dois lados na sala e a rede de pé: sobe um degrau. */
  function vigiar() {
    if (!ativo || falhas > 0) return
    if (estado.value !== 'conectando' && estado.value !== 'reconectando') return
    if (!outroOnline.value) return
    if (Date.now() - tentEm < PRAZOS_MS[Math.min(nTent, PRAZOS_MS.length - 1)]) return
    void recuperar(true)
  }

  /** Rede de volta, aba de novo visível ou toque em "Tentar agora": gira já. */
  function acordar(tentarJa = false) {
    if (!ativo) return
    if (tentarJa) tentEm = 0
    if (pc && (pc.connectionState === 'failed' || pc.connectionState === 'disconnected')) {
      marcarQueda()
      tentEm = 0
    }
    if (girando) return
    if (laco) clearTimeout(laco)
    laco = setTimeout(girar, 0)
  }
  const aoVoltarRede = () => acordar()
  const aoCairRede = () => {
    if (ativo) rede.value = 'sem_internet'
  }
  const aoVerAba = () => {
    if (document.visibilityState === 'visible') {
      acordar()
      aoMudarAparelhos()
    }
  }
  /** Wi-Fi para 4G e afins: o caminho antigo morreu; não espera o navegador perceber. */
  const aoTrocarRede = () => {
    if (!ativo || !pc || pc.connectionState === 'connected') return
    acordar(true)
  }

  /** A cada 4 s com a chamada de pé: som parado e qualidade da rede. */
  async function medir() {
    const p = pc
    if (!ativo || !p || p.connectionState !== 'connected') return
    try {
      const stats = await p.getStats()
      let bytes = 0
      let perda = 0
      let rtt = 0
      stats.forEach((r: any) => {
        if (r.type === 'inbound-rtp') bytes += r.bytesReceived ?? 0
        if (r.type === 'remote-inbound-rtp') {
          perda = Math.max(perda, r.fractionLost ?? 0)
          rtt = Math.max(rtt, r.roundTripTime ?? 0)
        }
        if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') rtt = Math.max(rtt, r.currentRoundTripTime ?? 0)
      })
      parado = bytesAntes >= 0 && bytes === bytesAntes ? parado + 1 : 0
      bytesAntes = bytes
      ruim = perda > 0.08 || rtt > 0.8 ? ruim + 1 : 0
      if (ruim >= 2) qualidade.value = 'fraca'
      else if (ruim === 0) qualidade.value = 'boa'
      // "Conectada" mas nada chega há 8 s: o caminho morreu e o navegador ainda
      // não notou. Reinício leve, no máximo um a cada 30 s.
      if (parado >= 2 && outroOnline.value && Date.now() - ultimoReinicioPorParada > 30_000) {
        ultimoReinicioPorParada = Date.now()
        parado = 0
        if (papel === 'medico') void reiniciarIce(p)
        else void canal.enviar('oi', { queda: true, sessao, n: 0 }).catch(() => undefined)
      }
    } catch {
      /* sem estatística nesta volta */
    }
  }

  // ------------------------------------------------------------- médico
  async function oferecer(forcar = false, soTurn = false) {
    if (papel !== 'medico' || !ativo) return
    if (!forcar && Date.now() - ultimaOferta < 2500) return
    ultimaOferta = Date.now()
    tentEm = Date.now()
    const p = novoPc(novaSessao(), soTurn)
    const s = sessao
    estado.value = caiuEm.value || estado.value === 'conectada' || estado.value === 'reconectando' ? 'reconectando' : 'conectando'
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
    tentEm = Date.now()
    // Reinício do ICE: a mesma conexão renegocia; som e imagem continuam.
    if (corpo.reinicio && pc && s === sessao && pc.signalingState !== 'closed') {
      const p = pc
      try {
        await p.setRemoteDescription(corpo.sdp)
        const resposta = await p.createAnswer()
        await p.setLocalDescription(resposta)
        await canal.enviar('answer', { sessao: s, sdp: p.localDescription })
      } catch {
        // Esta conexão não aceita mais (fechada do lado de cá): pede uma nova.
        if (pc === p) fecharPc()
        marcarQueda()
        tentEm = 0
        void canal.enviar('oi').catch(() => undefined)
      }
      return
    }
    // Reinício de uma conexão que este lado já não tem (a página recarregou): pede uma nova.
    if (corpo.reinicio) {
      void canal.enviar('oi').catch(() => undefined)
      return
    }
    const p = novoPc(s)
    estado.value = caiuEm.value ? 'reconectando' : 'conectando'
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
      tchauEm = 0
      if (papel === 'medico') {
        // 'oi' de queda na conexão que este lado ainda tem: degrau de reconexão
        // (começa pelo reinício leve). 'oi' de chegada: conexão nova.
        if (c?.queda && pc && c.sessao === sessao) await recuperar()
        else await oferecer(true)
      } else {
        fecharPc() // o médico voltou: vem oferta nova
        estado.value = caiuEm.value ? 'reconectando' : 'conectando'
        tentEm = Date.now()
      }
      return
    }
    if (s.tipo === 'tchau') {
      tchauEm = Date.now()
      caiuEm.value = 0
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
    if (!ativo || girando) return
    girando = true
    try {
      const r = await canal.ler(ultimo)
      falhas = 0
      recusas = 0
      rede.value = 'ok'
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
      // Quem saiu pelo botão ainda aparece "na sala" por alguns segundos no
      // servidor: sem isto, o médico oferecia conexão a quem acabou de sair.
      const naSala = r.outroOnline && Date.now() - tchauEm > 9000
      outroOnline.value = naSala
      // Médico: o paciente está na sala e não há conexão nem oferta recente.
      if (papel === 'medico' && naSala && !pc && estado.value !== 'conectada') await oferecer()
      // O outro saiu sem avisar (fechou a aba, ficou sem rede): depois de 10 s, volta a esperar.
      if (!naSala && estado.value !== 'conectada' && pc && Date.now() - ultimaOferta > 10_000) fecharPc()
      if (!naSala && !pc && estado.value !== 'conectada') estado.value = 'aguardando'
      if (estado.value !== 'conectada' && estado.value !== 'conectando' && estado.value !== 'reconectando') {
        estado.value = naSala ? (caiuEm.value ? 'reconectando' : 'conectando') : 'aguardando'
      }
      vigiar()
    } catch (e: any) {
      const st = e?.status ?? e?.statusCode ?? e?.response?.status
      if (st === 410 || e?.data?.code === 'SALA_ENCERRADA' || e?.data?.code === 'SEM_SALA') {
        estado.value = 'encerrada'
        parar(false)
        return
      }
      // Link trocado ou sessão vencida: insistir não resolve. Três seguidas para não cair por um erro solto.
      if (st === 401 || st === 403 || st === 404) {
        if (++recusas >= 3) {
          estado.value = 'erro'
          erro.value =
            papel === 'paciente'
              ? 'Este link deixou de valer. Peça o link novo ao médico.'
              : 'A sua sessão expirou ou a sala foi trocada. Recarregue a página e entre de novo.'
          parar(false)
          return
        }
      } else {
        falhas++
        if (falhas >= 2) rede.value = typeof navigator !== 'undefined' && navigator.onLine === false ? 'sem_internet' : 'servidor'
      }
    } finally {
      girando = false
    }
    if (!ativo) return
    // Com falha, espaça (1, 2, 4, 5 s) para não martelar rede morta; 'online' e a aba visível giram na hora.
    const espera = falhas ? Math.min(1000 * 2 ** (falhas - 1), 5000) : estado.value === 'conectada' ? 2500 : 1000
    laco = setTimeout(girar, espera)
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
  async function entrar(opcoes: { aoConectar?: () => void; aoTique?: (s: number) => void; aoMudarMidia?: () => void } = {}) {
    if (ativo) return
    erro.value = null
    estado.value = 'abrindo'
    aoConectar = opcoes.aoConectar ?? null
    aoTique = opcoes.aoTique ?? null
    aoMudarMidia = opcoes.aoMudarMidia ?? null
    nTent = 0
    tentEm = Date.now()
    falhas = 0
    recusas = 0
    caiuEm.value = 0
    tentativa.value = 0
    jaConectou.value = false
    rede.value = 'ok'
    qualidade.value = 'boa'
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
    monitor = setInterval(() => void medir(), 4000)
    window.addEventListener('online', aoVoltarRede)
    window.addEventListener('offline', aoCairRede)
    document.addEventListener('visibilitychange', aoVerAba)
    navigator.mediaDevices?.addEventListener?.('devicechange', aoMudarAparelhos)
    ;(navigator as any).connection?.addEventListener?.('change', aoTrocarRede)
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
    if (monitor) clearInterval(monitor)
    monitor = null
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', aoVoltarRede)
      window.removeEventListener('offline', aoCairRede)
      document.removeEventListener('visibilitychange', aoVerAba)
      navigator.mediaDevices?.removeEventListener?.('devicechange', aoMudarAparelhos)
      ;(navigator as any).connection?.removeEventListener?.('change', aoTrocarRede)
    }
    caiuEm.value = 0
    tentativa.value = 0
    qualidade.value = 'boa'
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
      vigiarFaixas()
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
    rede,
    caiuEm,
    tentativa,
    jaConectou,
    qualidade,
    /** Botão "Tentar agora": pula a espera do vigia. */
    tentarAgora: () => acordar(true),
    prepararMidia,
    entrar,
    sair,
    alternarMic,
    alternarCam,
    virarCamera,
    ativo: () => ativo,
  }
}
