import { useApi } from '~/composables/useApi'
import { mensagemErro, erroTransitorio, esperar } from '~/utils/erros'
import { ligarMotorVivo, vivoDisponivel, type MotorVivo, type TurnoVivo } from '~/utils/escutaVivo'

/**
 * Escuta da consulta pelo microfone (o de reunião, ligado no computador).
 *
 * Dois modos, escolhidos pelo interruptor do admin:
 *  - `vivo`: o texto aparece enquanto a pessoa fala (utils/escutaVivo.ts).
 *  - `trechos`: o navegador grava trechos curtos, cortando em uma pausa da
 *    conversa, e cada trecho volta transcrito.
 * Se o modo ao vivo não abrir ou cair, a escuta segue sozinha por trechos,
 * sem perder o que já foi entendido.
 *
 * Servidor fora (deploy do med.bula, rede caída): nenhum dos dois modos para.
 * O som com voz fica na memória da aba e vai quando ele volta (até 5 min por
 * trechos, 2 min no ao vivo).
 *
 * Travas:
 *  - Só começa depois de o médico confirmar o consentimento do paciente (o
 *    servidor grava a confirmação e recusa sem ela).
 *  - Áudio e texto não vão para o disco do computador: nada de localStorage,
 *    nada de arquivo. Recarregar a página perde o que ainda não virou sugestão.
 *  - Silêncio não é enviado.
 *  - Sair da tela desliga o microfone na hora.
 */
export type EstadoEscuta = 'parada' | 'pedindo' | 'ouvindo' | 'pausada' | 'encerrando'
/**
 * Som de fora do microfone: na teleconsulta, a voz do médico e a do paciente
 * já misturadas (ver utils/misturarAudio.ts). `fechar` solta a mistura.
 */
export type FonteDeAudio = () => Promise<{ fluxo: MediaStream; fechar: () => void }>
export type ModoEscuta = 'vivo' | 'trechos'

interface SessaoEscuta {
  id: number
  modo: ModoEscuta
  soapAoVivo: boolean
  parcialS: number
  trechoMaxS: number
  trechoMinS: number
  restanteMin: number
}

const CHAVE_MICROFONE = 'mb_microfone'
/** Por trechos, com o servidor fora: até quanto tempo um trecho espera para ser enviado. */
const ESPERA_MAXIMA_MS = 5 * 60_000
/** Modo por trechos: volume (RMS) acima disto conta como voz; abaixo, por mais de PAUSA_MS, como pausa. */
const LIMIAR_VOZ = 0.012
const PAUSA_MS = 700

function tipoDeGravacao(): string {
  const candidatos = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']
  if (typeof MediaRecorder === 'undefined') return ''
  return candidatos.find((t) => MediaRecorder.isTypeSupported(t)) ?? ''
}

export function escutaDisponivel(): boolean {
  if (!import.meta.client || typeof MediaRecorder === 'undefined') return false
  return !!navigator.mediaDevices?.getUserMedia && tipoDeGravacao() !== ''
}

export function useEscuta(consultaId: () => number) {
  const api = useApi()

  const estado = ref<EstadoEscuta>('parada')
  const modo = ref<ModoEscuta | null>(null)
  const soapAoVivo = ref(false)
  const parcialS = ref(60)
  const segundos = ref(0)
  const nivel = ref(0)
  /** Falas já fechadas, uma por linha. */
  const linhas = ref<string[]>([])
  /** Fala em andamento (só no modo ao vivo): ainda pode mudar. */
  const provisorio = ref('')
  const texto = computed(() => [...linhas.value, provisorio.value].filter((l) => l.trim()).join('\n'))
  const erro = ref<string | null>(null)
  /** Aviso que não para a escuta (por exemplo, caiu do ao vivo para trechos). */
  const aviso = ref<string | null>(null)
  const trechosPerdidos = ref(0)
  const microfones = ref<Array<{ id: string; nome: string }>>([])
  const microfoneId = ref<string>('')
  /** O médico marcou que o paciente autorizou. Vale para esta consulta, nesta tela. */
  const consentido = ref(false)
  /** A escuta ouve a chamada de vídeo (os dois lados), não o microfone escolhido. */
  const ouvindoChamada = ref(false)
  let fonteExterna: FonteDeAudio | null = null
  let fecharFonte: (() => void) | null = null
  const ativa = computed(() => estado.value === 'ouvindo' || estado.value === 'pausada')

  let sessao: SessaoEscuta | null = null
  /** Tamanho dos trechos da última sessão: vale enquanto a sessão de reserva não abre. */
  let ultimaSessao: SessaoEscuta | null = null
  let fluxo: MediaStream | null = null
  let relogio: ReturnType<typeof setInterval> | null = null
  let ultimoTique = 0
  let morta = false
  let trava: any = null

  /** Linhas que não dependem mais de nenhum motor (trechos já transcritos, ou falas de um motor ao vivo que parou). */
  let fixas: string[] = []
  /** `fixas` veio de restaurar (escuta gravada sem conexão), não de uma escuta desta tela. */
  let restaurado = false

  // ---- modo ao vivo ----
  let motor: MotorVivo | null = null
  let firmesDoMotor: string[] = []

  // ---- modo por trechos ----
  let contexto: AudioContext | null = null
  let analisador: AnalyserNode | null = null
  let amostras: Float32Array | null = null
  let gravador: MediaRecorder | null = null
  let fila: Promise<void> = Promise.resolve()
  /**
   * Cada escuta ligada ganha um número novo. O que ficou na fila (ou esperando a
   * sessão de reserva) de uma escuta que já acabou nunca vai para a seguinte.
   */
  let geracao = 0
  /** Encerrando: até quando a fila ainda tenta mandar o que ficou com o servidor fora. */
  let prazoFila = Infinity
  /** "Parar e descartar": o que está na fila não é mais enviado. */
  let jogarFora = false
  let inicioDoTrecho = 0
  let teveVoz = false
  let ultimaVoz = 0

  try {
    microfoneId.value = localStorage.getItem(CHAVE_MICROFONE) ?? ''
  } catch {
    /* sem localStorage, usa o microfone padrão */
  }

  const publicar = () => (linhas.value = [...fixas, ...firmesDoMotor])

  async function listarMicrofones() {
    try {
      const todos = await navigator.mediaDevices.enumerateDevices()
      microfones.value = todos
        .filter((d) => d.kind === 'audioinput' && d.deviceId)
        .map((d, i) => ({ id: d.deviceId, nome: d.label || `Microfone ${i + 1}` }))
    } catch {
      microfones.value = []
    }
  }

  async function abrirMicrofone(id: string): Promise<MediaStream> {
    const base: MediaTrackConstraints = { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: id ? { ...base, deviceId: { exact: id } } : base })
    } catch (e: any) {
      // O microfone guardado pode não estar mais ligado: tenta o padrão.
      if (id && (e?.name === 'OverconstrainedError' || e?.name === 'NotFoundError')) {
        return navigator.mediaDevices.getUserMedia({ audio: base })
      }
      throw e
    }
  }

  function mensagemDoMicrofone(e: any): string {
    if (e?.name === 'NotAllowedError' || e?.name === 'SecurityError') {
      return 'O navegador bloqueou o microfone. Libere o acesso ao microfone para este site e tente de novo.'
    }
    if (e?.name === 'NotFoundError' || e?.name === 'OverconstrainedError') return 'Nenhum microfone encontrado. Confira se ele está ligado no computador.'
    if (e?.name === 'NotReadableError') return 'O microfone está em uso por outro programa.'
    return 'Não foi possível abrir o microfone.'
  }

  /** O servidor mandou parar (teto do dia, consulta encerrada, IA desligada): para, mantendo o texto. */
  function interromper(e: any) {
    erro.value = mensagemErro(e, 'A escuta foi interrompida.')
    desligarMotores()
    soltarMicrofone()
    sessao = null
    estado.value = 'parada'
  }

  // ------------------------------------------------------------ ao vivo
  async function ligarVivo(s: SessaoEscuta) {
    if (!fluxo) throw new Error('sem microfone')
    if (!vivoDisponivel()) throw new Error('sem captura de som cru')
    await api.post(`/api/ia/escutas/${s.id}/vivo`, {})
    firmesDoMotor = []
    motor = await ligarMotorVivo({
      fluxo,
      enviar: async (pcm, fim, desde) => {
        const res = await api.post<{ data: { turnos: TurnoVivo[]; seq: number } }>(
          `/api/ia/escutas/${s.id}/vivo/audio?fim=${fim ? 1 : 0}&desde=${desde}`,
          pcm ? new Blob([pcm], { type: 'application/octet-stream' }) : new Blob([], { type: 'application/octet-stream' }),
          { headers: { 'content-type': 'application/octet-stream' } }
        )
        return res.data
      },
      reabrir: async () => {
        await api.post(`/api/ia/escutas/${s.id}/vivo`, {})
      },
      aoTexto: (firmes, prov) => {
        firmesDoMotor = firmes
        provisorio.value = prov
        publicar()
      },
      aoNivel: (n) => (nivel.value = estado.value === 'ouvindo' ? n : 0),
      aoPerder: () => trechosPerdidos.value++,
      aoCair: (motivo, e) => {
        if (motivo === 'falha') void cairParaTrechos()
        else interromper(e)
      },
    })
    modo.value = 'vivo'
  }

  /** Tira o motor ao vivo de cena, guardando o texto que ele já tinha. */
  function recolherMotorVivo() {
    motor?.desligar()
    motor = null
    fixas = [...fixas, ...firmesDoMotor, ...(provisorio.value.trim() ? [provisorio.value.trim()] : [])]
    firmesDoMotor = []
    provisorio.value = ''
    publicar()
  }

  /**
   * O ao vivo não abriu ou caiu: a escuta segue por trechos, com o que já foi
   * entendido. A gravação recomeça na hora; os trechos esperam a sessão nova
   * (com o servidor fora, ela é pedida de novo até ele voltar).
   */
  async function cairParaTrechos() {
    recolherMotorVivo()
    if (morta || !fluxo) return
    if (sessao) ultimaSessao = sessao
    sessao = null
    modo.value = 'trechos'
    aviso.value = 'O texto ao vivo não está disponível agora. A escuta segue normalmente, com o texto aparecendo a cada pausa.'
    if (estado.value === 'ouvindo' || estado.value === 'pedindo') ligarTrechos()
    const inicio = Date.now()
    const g = geracao
    // A escuta acabou (ou outra começou) enquanto a reserva era pedida: para aqui.
    const acabou = () => morta || g !== geracao || estado.value === 'parada' || estado.value === 'encerrando'
    for (let n = 0; ; n++) {
      if (acabou()) return
      try {
        const res = await api.post<{ data: SessaoEscuta }>(`/api/ia/consultas/${consultaId()}/escuta`, { consentimento: true, reserva: true })
        if (acabou()) return
        sessao = res.data
        ultimaSessao = res.data
        aviso.value = 'O texto ao vivo não está disponível agora. A escuta segue normalmente, com o texto aparecendo a cada pausa.'
        return
      } catch (e: any) {
        if (acabou()) return
        if (!erroTransitorio(e) || Date.now() - inicio > ESPERA_MAXIMA_MS) return interromper(e)
        aviso.value = 'Sem conexão com o servidor. A escuta continua gravando aqui e envia o que ouviu assim que ele voltar.'
        await esperar(Math.min(10_000, 1000 * 2 ** Math.min(n, 4)))
      }
    }
  }

  /** A sessão de reserva ainda está sendo aberta: o trecho espera por ela (só a desta escuta). */
  async function sessaoParaEnviar(limite: number, g: number): Promise<SessaoEscuta | null> {
    while (!sessao && !morta && !jogarFora && g === geracao && Date.now() < Math.min(limite, prazoFila) && estado.value !== 'parada') await esperar(500)
    return g === geracao ? sessao : null
  }

  // ------------------------------------------------------------ trechos
  /** Envia um trecho; os envios andam em fila para o texto sair na ordem. */
  function enviarTrecho(blob: Blob, duracaoS: number) {
    if (blob.size < 600) return
    // Sem sessão só quando o ao vivo acabou de cair e a de reserva está abrindo.
    if (!sessao && !ultimaSessao) return
    const gravadoEm = Date.now()
    // A sessão é a da hora da gravação; vazia só enquanto a reserva abre.
    const naGravacao = sessao
    const g = geracao
    fila = fila.then(async () => {
      if (jogarFora || g !== geracao) return
      const limite = gravadoEm + ESPERA_MAXIMA_MS
      const s = naGravacao ?? (await sessaoParaEnviar(limite, g))
      if (jogarFora || g !== geracao) return
      if (!s) {
        if (!morta) trechosPerdidos.value++
        return
      }
      for (let n = 0; ; n++) {
        if (jogarFora || g !== geracao) return
        try {
          const res = await api.post<{ data: { texto: string } }>(
            `/api/ia/escutas/${s.id}/audio?segundos=${Math.max(1, Math.round(duracaoS))}`,
            blob,
            { headers: { 'content-type': blob.type || tipoDeGravacao() } }
          )
          const t = res.data.texto.trim()
          if (t) {
            fixas = [...fixas, t]
            publicar()
          }
          if (aviso.value?.startsWith('Sem conexão com o servidor')) aviso.value = null
          return
        } catch (e: any) {
          const codigo = e?.data?.code
          if (codigo === 'ESCUTA_LIMITE' || codigo === 'ESCUTA_ENCERRADA' || codigo === 'PRONTUARIO_FINALIZADO' || codigo === 'IA_DESLIGADA') {
            // Só interrompe se a escuta em curso ainda é esta.
            if (sessao?.id === s.id) interromper(e)
            return
          }
          // Servidor reiniciando ou rede fora: o trecho espera e vai de novo, na ordem.
          // Encerrando, espera pouco: o médico não fica preso no botão.
          const ate = Math.min(limite, prazoFila)
          if (erroTransitorio(e) && !morta && Date.now() < ate) {
            if (estado.value !== 'parada') aviso.value = 'Sem conexão com o servidor. A escuta continua gravando aqui e envia o que ouviu assim que ele voltar.'
            await esperar(Math.max(250, Math.min(10_000, 1000 * 2 ** Math.min(n, 4), ate - Date.now())))
            continue
          }
          // Passou da espera sem servidor: com a IA deste computador o trecho vira
          // texto aqui; sem ela, o modo contingência guarda, cifrado, e ele vira
          // texto quando a conexão voltar.
          if (erroTransitorio(e)) {
            const guardado = await useContingencia().guardarTrechoDaEscuta(s.id, consultaId(), duracaoS, blob)
            if (guardado) {
              if (guardado.texto && !jogarFora && g === geracao) {
                fixas = [...fixas, guardado.texto]
                publicar()
              }
              return
            }
          }
          trechosPerdidos.value++
          return
        }
      }
    })
  }

  function novoGravador(): MediaRecorder | null {
    if (!fluxo) return null
    const tipo = tipoDeGravacao()
    const g = new MediaRecorder(fluxo, { mimeType: tipo, audioBitsPerSecond: 32000 })
    const partes: Blob[] = []
    const inicio = performance.now()
    // Cada gravador sabe se o trecho dele teve voz.
    const marca = { voz: false }
    ;(g as any)._marca = marca
    g.ondataavailable = (ev) => {
      if (ev.data.size) partes.push(ev.data)
    }
    g.onstop = () => {
      if (!marca.voz) return
      enviarTrecho(new Blob(partes, { type: tipo.split(';')[0] }), (performance.now() - inicio) / 1000)
    }
    g.start()
    inicioDoTrecho = inicio
    teveVoz = false
    return g
  }

  function fecharTrecho(abrirOutro: boolean) {
    const antigo = gravador
    if (antigo) (antigo as any)._marca.voz = teveVoz
    // O novo começa antes de o antigo parar: sobra um instante repetido, não falta fala.
    gravador = abrirOutro ? novoGravador() : null
    if (antigo && antigo.state !== 'inactive') antigo.stop()
  }

  function ligarTrechos() {
    if (!fluxo) return
    const Ctx: typeof AudioContext = window.AudioContext || (window as any).webkitAudioContext
    contexto = new Ctx()
    analisador = contexto.createAnalyser()
    analisador.fftSize = 2048
    amostras = new Float32Array(analisador.fftSize)
    contexto.createMediaStreamSource(fluxo).connect(analisador)
    ultimaVoz = performance.now()
    gravador = novoGravador()
    modo.value = 'trechos'
  }

  function desligarTrechos() {
    if (gravador && gravador.state !== 'inactive') {
      ;(gravador as any)._marca.voz = teveVoz
      gravador.stop()
    }
    gravador = null
    void contexto?.close().catch(() => undefined)
    contexto = null
    analisador = null
    amostras = null
  }

  // ------------------------------------------------------------ comum
  function tique() {
    const agora = performance.now()
    if (estado.value === 'ouvindo') segundos.value += (agora - ultimoTique) / 1000
    ultimoTique = agora
    if (modo.value !== 'trechos') return
    if (!analisador || !amostras || estado.value !== 'ouvindo') {
      nivel.value = 0
      return
    }
    analisador.getFloatTimeDomainData(amostras as any)
    let soma = 0
    for (let i = 0; i < amostras.length; i++) soma += amostras[i] * amostras[i]
    const rms = Math.sqrt(soma / amostras.length)
    nivel.value = Math.min(1, rms * 6)
    if (rms >= LIMIAR_VOZ) {
      teveVoz = true
      ultimaVoz = agora
    }
    // Sem sessão (a de reserva abrindo): os trechos seguem o tamanho da última.
    const cfg = sessao ?? ultimaSessao
    if (!cfg || !gravador) return
    const duracao = (agora - inicioDoTrecho) / 1000
    const emPausa = agora - ultimaVoz >= PAUSA_MS
    if (duracao >= cfg.trechoMaxS || (duracao >= cfg.trechoMinS && teveVoz && emPausa)) fecharTrecho(true)
    // Trecho longo só de silêncio: recomeça sem enviar.
    else if (duracao >= cfg.trechoMinS && !teveVoz && duracao >= cfg.trechoMaxS / 2) fecharTrecho(true)
  }

  function desligarMotores() {
    if (motor) recolherMotorVivo()
    desligarTrechos()
    nivel.value = 0
  }

  function soltarMicrofone() {
    if (relogio) clearInterval(relogio)
    relogio = null
    fluxo?.getTracks().forEach((t) => t.stop())
    fluxo = null
    fecharFonte?.()
    fecharFonte = null
    void trava?.release?.().catch(() => undefined)
    trava = null
  }

  async function pegarMicrofone(id: string) {
    fecharFonte?.()
    fecharFonte = null
    if (fonteExterna) {
      const f = await fonteExterna()
      fluxo = f.fluxo
      fecharFonte = f.fechar
    } else {
      fluxo = await abrirMicrofone(id)
    }
    // Microfone desligado da tomada no meio da consulta.
    fluxo.getAudioTracks()[0]?.addEventListener('ended', () => {
      if (!ativa.value) return
      erro.value = 'O microfone foi desconectado. A escuta parou; o que já foi entendido continua aqui.'
      if (modo.value === 'trechos') fecharTrecho(false)
      else motor?.pausar()
      estado.value = 'pausada'
    })
    ultimoTique = performance.now()
    if (!relogio) relogio = setInterval(tique, 100)
    // Consulta longa: não deixa a tela dormir e cortar a escuta.
    try {
      trava = await (navigator as any).wakeLock?.request('screen')
    } catch {
      trava = null
    }
  }

  /**
   * Liga a escuta. `consentimento` é a confirmação do médico de que o paciente autorizou.
   * `automatica`: ligou pela preferência do médico ao iniciar o atendimento, sem clique
   * (fica separado na trilha).
   */
  async function iniciar(consentimento: boolean, opcoes: { automatica?: boolean } = {}): Promise<boolean> {
    if (estado.value !== 'parada') return false
    erro.value = null
    aviso.value = null
    if (!consentimento) {
      erro.value = 'Confirme que o paciente foi informado e autorizou a escuta.'
      return false
    }
    if (!escutaDisponivel()) {
      erro.value = 'Este navegador não grava áudio. Use o Chrome ou o Edge atualizado.'
      return false
    }
    estado.value = 'pedindo'
    geracao++
    prazoFila = Infinity
    jogarFora = false
    const desistir = (mensagem: string | null) => {
      desligarMotores()
      soltarMicrofone()
      sessao = null
      estado.value = 'parada'
      if (mensagem) erro.value = mensagem
      return false
    }
    try {
      // Primeiro o microfone (o navegador pede a permissão); só depois abre a escuta no servidor.
      await pegarMicrofone(microfoneId.value)
    } catch (e: any) {
      return desistir(mensagemDoMicrofone(e))
    }
    // A tela saiu enquanto o navegador pedia a permissão: não grava nada.
    if (morta) return desistir(null)
    try {
      const res = await api.post<{ data: SessaoEscuta }>(
        `/api/ia/consultas/${consultaId()}/escuta`,
        opcoes.automatica ? { consentimento: true, automatica: true } : { consentimento: true }
      )
      sessao = res.data
      ultimaSessao = res.data
    } catch (e: any) {
      return desistir(mensagemErro(e, 'Não foi possível ligar a escuta.'))
    }
    if (morta) return desistir(null)
    fixas = []
    restaurado = false
    firmesDoMotor = []
    linhas.value = []
    provisorio.value = ''
    segundos.value = 0
    trechosPerdidos.value = 0
    soapAoVivo.value = sessao.soapAoVivo === true
    parcialS.value = sessao.parcialS || 60

    if (sessao.modo === 'vivo') {
      try {
        await ligarVivo(sessao)
      } catch {
        await cairParaTrechos()
        if (!sessao) return false
      }
    } else {
      ligarTrechos()
    }
    if (morta) return desistir(null)
    if (!motor && !gravador) ligarTrechos()
    estado.value = 'ouvindo'
    await listarMicrofones()
    const emUso = fluxo?.getAudioTracks()[0]?.getSettings().deviceId
    if (emUso) microfoneId.value = emUso
    return true
  }

  function pausar() {
    if (estado.value !== 'ouvindo') return
    if (modo.value === 'trechos') fecharTrecho(false)
    else motor?.pausar()
    fluxo?.getAudioTracks().forEach((t) => (t.enabled = false))
    estado.value = 'pausada'
  }

  async function retomar() {
    if (estado.value !== 'pausada') return
    erro.value = null
    try {
      if (!fluxo || fluxo.getAudioTracks()[0]?.readyState !== 'live') {
        fluxo?.getTracks().forEach((t) => t.stop())
        await pegarMicrofone(microfoneId.value)
        if (motor && fluxo) motor.trocarFluxo(fluxo)
        else {
          desligarTrechos()
          ligarTrechos()
        }
      } else {
        fluxo.getAudioTracks().forEach((t) => (t.enabled = true))
        if (modo.value === 'trechos') {
          if (!analisador) ligarTrechos()
          else {
            ultimaVoz = performance.now()
            gravador = novoGravador()
          }
        }
      }
      motor?.retomar()
      ultimoTique = performance.now()
      estado.value = 'ouvindo'
    } catch (e: any) {
      erro.value = mensagemDoMicrofone(e)
    }
  }

  async function trocarMicrofone(id: string) {
    microfoneId.value = id
    try {
      localStorage.setItem(CHAVE_MICROFONE, id)
    } catch {
      /* segue sem guardar */
    }
    if (!ativa.value || fonteExterna) return
    await religar()
  }

  /** Troca o som que a escuta ouve, sem parar a escuta (microfone novo, chamada que começou ou acabou). */
  async function religar() {
    const ouvindo = estado.value === 'ouvindo'
    if (modo.value === 'trechos') desligarTrechos()
    fluxo?.getTracks().forEach((t) => t.stop())
    fluxo = null
    try {
      await pegarMicrofone(microfoneId.value)
      if (motor && fluxo) motor.trocarFluxo(fluxo)
      else if (ouvindo) ligarTrechos()
      if (!ouvindo) (fluxo as MediaStream | null)?.getAudioTracks().forEach((t) => (t.enabled = false))
    } catch (e: any) {
      erro.value = mensagemDoMicrofone(e)
      motor?.pausar()
      estado.value = 'pausada'
    }
  }

  /**
   * Teleconsulta: a escuta passa a ouvir a chamada (os dois lados). Com
   * `null`, volta ao microfone. Se a escuta já estiver ligada, troca na hora.
   */
  async function definirFonte(f: FonteDeAudio | null) {
    fonteExterna = f
    ouvindoChamada.value = !!f
    if (ativa.value) await religar()
  }

  /**
   * Desliga o microfone, espera o que ainda está a caminho e devolve o texto
   * entendido. A escuta fica encerrada no servidor.
   */
  async function encerrar(): Promise<string> {
    if (!ativa.value) return texto.value
    estado.value = 'encerrando'
    const s = sessao
    const vivo = motor
    // O microfone solta já; o que foi captado até aqui ainda é entregue.
    desligarTrechos()
    fluxo?.getTracks().forEach((t) => t.stop())
    fecharFonte?.()
    fecharFonte = null
    if (vivo) await vivo.parar()
    // No modo por trechos o último trecho entra na fila no onstop do gravador, logo depois do stop().
    await new Promise((r) => setTimeout(r, 150))
    // Com o servidor fora, a fila tenta por mais 15 s; o que não for vira "não entendido".
    prazoFila = Date.now() + 15_000
    await fila
    if (s) {
      try {
        const res = await api.post<{ data?: { turnos?: TurnoVivo[] } }>(`/api/ia/escutas/${s.id}/encerrar`, {})
        if (vivo && motor === vivo) vivo.aplicarFinais(res.data?.turnos ?? [])
      } catch {
        // A escuta expira sozinha no servidor; o texto que já chegou fica.
        if (vivo && motor === vivo) vivo.aplicarFinais([])
      }
    }
    desligarMotores()
    soltarMicrofone()
    sessao = null
    estado.value = 'parada'
    return texto.value
  }

  function limpar() {
    fixas = []
    restaurado = false
    firmesDoMotor = []
    linhas.value = []
    provisorio.value = ''
    segundos.value = 0
    trechosPerdidos.value = 0
    aviso.value = null
  }

  /**
   * Texto da escuta gravada sem conexão, transcrita quando a conexão voltou
   * (modo contingência). Entra como o que foi ouvido, para organizar no SOAP.
   */
  function restaurar(textos: string[]) {
    // Só por cima do que veio daqui mesmo (mais trechos chegaram): nunca de uma escuta nova.
    if (estado.value !== 'parada' || !textos.length || (fixas.length && !restaurado)) return
    fixas = [...textos]
    restaurado = true
    publicar()
  }

  /** Para tudo e joga fora o que foi entendido. */
  async function descartar() {
    jogarFora = true
    await encerrar()
    limpar()
  }

  return {
    restaurar,
    estado,
    ativa,
    modo,
    soapAoVivo,
    parcialS,
    segundos,
    nivel,
    texto,
    linhas,
    provisorio,
    erro,
    aviso,
    trechosPerdidos,
    microfones,
    microfoneId,
    consentido,
    ouvindoChamada,
    definirFonte,
    iniciar,
    pausar,
    retomar,
    trocarMicrofone,
    encerrar,
    descartar,
    limpar,
    /** A tela está saindo: nada mais pode abrir o microfone. */
    destruir: () => {
      morta = true
    },
  }
}
