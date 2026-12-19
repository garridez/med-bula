import { useMedicalRecords, type MedicalRecord, type PatchRegistro, type CampoSoap, type Cid } from '~/composables/useMedicalRecords'
import { mensagemErro } from '~/utils/erros'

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

  async function enviar(): Promise<boolean> {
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
      const res = await api.patch(appointmentId(), body)
      record.value = res.data
      salvo.value = !haPendencia()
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
      erro.value = mensagemErro(e, 'Não foi possível salvar o prontuário. Confira a conexão.')
      return false
    } finally {
      salvando.value = false
    }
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

  onBeforeUnmount(() => {
    if (timer) clearTimeout(timer)
  })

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
