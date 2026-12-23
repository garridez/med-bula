import { useMedicalRecords, type MedicalRecord, type PatchRegistro, type CampoSoap, type Cid } from '~/composables/useMedicalRecords'
import { mensagemErro, erroTransitorio, esperar } from '~/utils/erros'

/**
 * Salvamentos de telas que já saíram com o servidor fora (deploy, rede): seguem
 * tentando enquanto a aba estiver aberta. A próxima tela da mesma consulta
 * espera o envio terminar antes de ler o registro, para não mostrar texto velho
 * e o envio atrasado não passar por cima do que for escrito depois.
 */
const enviosDeTelasQueSairam = new Map<number, Promise<boolean>>()

export async function esperarProntuarioPendente(appointmentId: number): Promise<void> {
  const p = enviosDeTelasQueSairam.get(appointmentId)
  if (p) await p.catch(() => false)
}

if (import.meta.client) {
  // Fechar a aba com salvamento atrasado perde o texto: o navegador pergunta.
  window.addEventListener('beforeunload', (ev) => {
    if (!enviosDeTelasQueSairam.size) return
    ev.preventDefault()
    ev.returnValue = ''
  })
}

/**
 * Espera entre as tentativas quando o servidor está fora: 1 s, 2 s, 4 s e depois
 * a cada 5 s. Um deploy fica fora de 20 a 60 s; com teto de 5 s o texto sobe
 * logo que ele volta, e o custo é um PATCH pequeno a cada 5 s.
 */
const espera = (n: number) => Math.min(5_000, 1000 * 2 ** n)

/**
 * Estado do registro da consulta e o salvamento por bloco.
 *
 * Cada alteração marca só o pedaço que mudou; o salvamento manda só esses
 * pedaços (o servidor não toca no resto). Assim um bloco nunca apaga o outro,
 * nem com duas abas abertas.
 *
 * Nada daqui vai para o disco do computador: o que não foi salvo fica na
 * memória da aba até o próximo salvamento.
 */
export function useProntuarioRegistro(appointmentId: () => number) {
  const api = useMedicalRecords()

  const record = ref<MedicalRecord | null>(null)
  const campos = reactive<Record<CampoSoap, string>>({ subjective: '', objective: '', assessment: '', plan: '', notes: '' })
  const vitais = reactive<Record<string, string | number | null>>({})
  const blocos = reactive<Record<string, unknown>>({})
  const cids = ref<Cid[]>([])
  /** Modelo em uso ('m:..' ou 'p:..'). */
  const modeloRef = ref<string | null>(null)

  const salvando = ref(false)
  const salvo = ref(true)
  const erro = ref<string | null>(null)
  /** O último envio não chegou ao servidor (fora do ar ou sem rede): o texto está aqui e o envio se repete sozinho. */
  const semServidor = ref(false)
  let tentativasSemServidor = 0
  let timerNovaTentativa: ReturnType<typeof setTimeout> | null = null
  /** A tela já saiu: quem repete o envio é o laço do onBeforeUnmount, com o id certo. */
  let saiu = false
  /** Consulta encerrada sem registro: a tela também não escreve. */
  const bloqueado = ref(false)
  const travado = computed(() => bloqueado.value || !!record.value?.finalizadoEm)

  const sujo = {
    campos: new Set<CampoSoap>(),
    vitais: new Set<string>(),
    blocos: new Set<string>(),
    cids: false,
    modelo: false,
  }
  const haPendencia = () => sujo.campos.size > 0 || sujo.vitais.size > 0 || sujo.blocos.size > 0 || sujo.cids || sujo.modelo

  let timer: ReturnType<typeof setTimeout> | null = null
  let emCurso: Promise<boolean> | null = null

  function agendar() {
    salvo.value = false
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => void salvar(), 1200)
  }

  /** Preenche a tela com o que está gravado (ao abrir a consulta). */
  function carregar(r: MedicalRecord | null) {
    record.value = r
    for (const k of Object.keys(campos) as CampoSoap[]) campos[k] = r?.[k] ?? ''
    for (const k of Object.keys(vitais)) delete vitais[k]
    Object.assign(vitais, r?.vitals ?? {})
    for (const k of Object.keys(blocos)) delete blocos[k]
    Object.assign(blocos, JSON.parse(JSON.stringify(r?.blocks ?? {})))
    cids.value = (r?.cids ?? []).map((c) => ({ code: c.code, description: c.description ?? '' }))
    if (r?.templateRef) modeloRef.value = r.templateRef
    sujo.campos.clear()
    sujo.vitais.clear()
    sujo.blocos.clear()
    sujo.cids = false
    sujo.modelo = false
    salvo.value = true
  }

  function mudarCampo(campo: CampoSoap, valor: string) {
    if (travado.value || campos[campo] === valor) return
    campos[campo] = valor
    sujo.campos.add(campo)
    agendar()
  }
  function mudarVital(chave: string, valor: string | number | null) {
    const v = valor === '' ? null : valor
    if (travado.value || (vitais[chave] ?? null) === v) return
    if (v === null) delete vitais[chave]
    else vitais[chave] = v
    sujo.vitais.add(chave)
    agendar()
  }
  function mudarBloco(id: string, valor: unknown) {
    if (travado.value) return
    if (valor === null || valor === undefined) delete blocos[id]
    else blocos[id] = valor
    sujo.blocos.add(id)
    agendar()
  }
  function mudarCids(lista: Cid[]) {
    if (travado.value) return
    cids.value = lista
    sujo.cids = true
    agendar()
  }
  /** Troca o modelo em uso. Só grava no registro se ele já existir ou tiver algo escrito. */
  // O parâmetro não se chama `ref`: com esse nome o auto-import do Nuxt deixa
  // de importar o ref() do Vue neste arquivo.
  function mudarModelo(novoModelo: string) {
    if (modeloRef.value === novoModelo) return
    modeloRef.value = novoModelo
    if (travado.value || !record.value) return
    sujo.modelo = true
    agendar()
  }

  async function enviar(id: number = appointmentId()): Promise<boolean> {
    if (travado.value || !haPendencia()) {
      salvo.value = !haPendencia()
      return true
    }
    // Tira a fotografia do que está pendente; o que mudar durante o envio fica para a próxima.
    const lote = {
      campos: [...sujo.campos],
      vitais: [...sujo.vitais],
      blocos: [...sujo.blocos],
      cids: sujo.cids,
      modelo: sujo.modelo,
    }
    sujo.campos.clear()
    sujo.vitais.clear()
    sujo.blocos.clear()
    sujo.cids = false
    sujo.modelo = false

    const body: PatchRegistro = {}
    if (modeloRef.value) body.modelo = modeloRef.value
    if (lote.campos.length) {
      body.campos = {}
      for (const c of lote.campos) body.campos[c] = campos[c].trim() ? campos[c] : null
    }
    if (lote.vitais.length) {
      const v: Record<string, unknown> = {}
      for (const k of lote.vitais) v[k] = vitais[k] ?? null
      body.vitals = v
    }
    if (lote.blocos.length) {
      body.blocks = {}
      for (const id of lote.blocos) body.blocks[id] = blocos[id] ?? null
    }
    if (lote.cids) body.cids = cids.value

    salvando.value = true
    erro.value = null
    try {
      const res = await api.patch(id, body)
      record.value = res.data
      salvo.value = !haPendencia()
      if (semServidor.value) semServidor.value = false
      tentativasSemServidor = 0
      return true
    } catch (e: any) {
      if (e?.data?.code === 'PRONTUARIO_FINALIZADO') {
        // Fechado em outra aba ou pelo aviso de consulta esquecida: relê e trava a tela.
        try {
          const atual = await api.listByAppointment(appointmentId())
          carregar(atual.data[0] ?? null)
        } catch {
          /* a mensagem abaixo já explica */
        }
        erro.value = mensagemErro(e, 'Este prontuário foi finalizado.')
        return false
      }
      // Devolve o lote à fila para a próxima tentativa.
      lote.campos.forEach((c) => sujo.campos.add(c))
      lote.vitais.forEach((k) => sujo.vitais.add(k))
      lote.blocos.forEach((id) => sujo.blocos.add(id))
      sujo.cids = sujo.cids || lote.cids
      sujo.modelo = sujo.modelo || lote.modelo
      if (erroTransitorio(e)) {
        // Servidor reiniciando ou rede fora: o texto fica aqui e o envio se repete
        // sozinho. Avisa uma vez só, não a cada tentativa.
        if (!semServidor.value) erro.value = 'Sem conexão com o servidor agora. O texto continua aqui e é salvo sozinho assim que ele voltar.'
        semServidor.value = true
        agendarNovaTentativa()
        return false
      }
      // Erro de verdade (o servidor respondeu e recusou): sai do "Aguardando conexão"
      // e o envio de fundo para.
      semServidor.value = false
      erro.value = mensagemErro(e, 'Não foi possível salvar o prontuário. Confira a conexão.')
      return false
    } finally {
      salvando.value = false
    }
  }

  function agendarNovaTentativa() {
    // Já saiu da tela: quem repete é o envio de fundo.
    if (saiu) return seguirNoFundo(idAoSair ?? appointmentId())
    if (timerNovaTentativa) clearTimeout(timerNovaTentativa)
    timerNovaTentativa = setTimeout(() => {
      timerNovaTentativa = null
      if (haPendencia()) void salvar()
    }, espera(tentativasSemServidor++))
  }

  /** A rede voltou: tenta na hora, sem esperar a próxima rodada. */
  function aoVoltarRede() {
    if (semServidor.value && haPendencia()) void salvar()
  }

  /** Salva já o que estiver pendente. Chamadas simultâneas esperam a que está em curso. */
  async function salvar(): Promise<boolean> {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    while (emCurso) await emCurso
    emCurso = enviar().finally(() => {
      emCurso = null
    })
    const ok = await emCurso
    if (ok && haPendencia()) agendar()
    return ok
  }

  async function registrarAdendo(texto: string): Promise<boolean> {
    try {
      const res = await api.adendo(appointmentId(), texto)
      record.value = res.data
      return true
    } catch (e: any) {
      erro.value = mensagemErro(e, 'Não foi possível registrar o adendo.')
      return false
    }
  }

  // Fechar ou recarregar a aba com texto ainda não salvo: o navegador pergunta.
  function aoFecharAba(ev: BeforeUnloadEvent) {
    if (!haPendencia() && !salvando.value) return
    ev.preventDefault()
    ev.returnValue = ''
  }
  if (import.meta.client) {
    onMounted(() => {
      window.addEventListener('online', aoVoltarRede)
      window.addEventListener('beforeunload', aoFecharAba)
    })
  }

  /** A consulta desta tela no momento em que ela saiu (a rota já pode ser outra). */
  let idAoSair: number | null = null
  onBeforeUnmount(() => {
    idAoSair = appointmentId()
    saiu = true
    if (timer) clearTimeout(timer)
    if (timerNovaTentativa) clearTimeout(timerNovaTentativa)
    window.removeEventListener('online', aoVoltarRede)
    window.removeEventListener('beforeunload', aoFecharAba)
    // Saiu da tela (Minimizar, menu) com texto não salvo, ou com um envio ainda
    // no ar (o da própria saída): o envio segue tentando sozinho, para a
    // consulta certa, enquanto a aba estiver aberta.
    if (travado.value || (!haPendencia() && !emCurso)) return
    seguirNoFundo(idAoSair)
  })

  /**
   * Envio de fundo de uma tela que já saiu. Fica registrado por consulta, para a
   * tela reaberta esperar por ele antes de ler o registro do banco. Uma vez só
   * por tela: as falhas dentro dele não abrem outro.
   */
  let noFundo: Promise<boolean> | null = null
  function seguirNoFundo(id: number) {
    if (noFundo) return
    const anterior = enviosDeTelasQueSairam.get(id) ?? Promise.resolve(true)
    const envio = anterior
      .catch(() => false)
      .then(async () => {
        for (let n = 0; n < 240; n++) {
          while (emCurso) await emCurso
          if (!haPendencia()) return true
          const ok = await enviar(id)
          if (ok && !haPendencia()) return true
          // Erro de verdade (sem permissão, consulta finalizada): não adianta repetir.
          if (!ok && !semServidor.value) return false
          await esperar(espera(Math.min(n, 4)))
        }
        return !haPendencia()
      })
    noFundo = envio
    enviosDeTelasQueSairam.set(id, envio)
    void envio.finally(() => {
      if (enviosDeTelasQueSairam.get(id) === envio) enviosDeTelasQueSairam.delete(id)
    })
  }

  return {
    record,
    campos,
    vitais,
    blocos,
    cids,
    modeloRef,
    salvando,
    salvo,
    erro,
    semServidor,
    travado,
    bloqueado,
    carregar,
    mudarCampo,
    mudarVital,
    mudarBloco,
    mudarCids,
    mudarModelo,
    salvar,
    haPendencia,
    registrarAdendo,
  }
}
