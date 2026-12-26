<script setup lang="ts">
import { useApi } from '~/composables/useApi'
import { useAuthStore } from '~/stores/auth'
import { useSignature } from '~/composables/useSignature'
import { useMedicalRecords } from '~/composables/useMedicalRecords'
import { useProntuarioRegistro, esperarProntuarioPendente } from '~/composables/useProntuarioRegistro'
import { useProntuarioModelos, type ListaDeModelos, type ModeloProntuario } from '~/composables/useProntuarioModelos'
import { usePatientHistory } from '~/composables/usePatientHistory'
import { useIa, type SugestaoIa } from '~/composables/useIa'
import { useEscuta, escutaDisponivel } from '~/composables/useEscuta'
import type { PreferenciasIa } from '~/composables/useIa'
import {
  clonar,
  todosOsBlocos,
  validarEstrutura,
  registroTemConteudo,
  BASE_DA_LETRA,
  type Estrutura,
  type LetraSoap,
  type RegistroLegivel,
} from '~/utils/prontuario'
import {
  useDocuments,
  type Document,
  type PrescriptionItem,
  type ExamItem,
} from '~/composables/useDocuments'
import { useAppointments, type Appointment } from '~/composables/useAppointments'
import { formatDateTimeBR, ageFromBirthDate, initials } from '~/utils/format'
import { mensagemErro, erroTransitorio } from '~/utils/erros'
import type { Patient } from '~/composables/usePatients'
import { ROTULO_CURTO_SNCR } from '~/utils/sncr'
import type { DadosEnvio } from '~/components/EnviarDocumentoModal.vue'
import type { EnvioWhatsApp } from '~/composables/useDocuments'
import { urlDoPdf } from '~/utils/contingencia/papel'

const route = useRoute()
const api = useApi()
const recordsApi = useMedicalRecords()
const docsApi = useDocuments()
const apptsApi = useAppointments()
const confirmar = useConfirmar()
const aviso = useAviso()
const atendimento = useAtendimento()
const modelosApi = useProntuarioModelos()
const historicoApi = usePatientHistory()
const auth = useAuthStore()
const contingencia = useContingencia()

const appointmentId = computed(() => Number(route.params.id))

// State
const loading = ref(true)
const saving = ref(false)
const error = ref<string | null>(null)
const appointment = ref<Appointment | null>(null)
const startedAt = ref<Date | null>(null)
const elapsedTime = ref('00:00')

// Situação do atendimento. O cronômetro só corre com a consulta em
// atendimento; consulta finalizada abre sem contar tempo de novo.
const emAtendimento = computed(() => appointment.value?.status === 'in_progress')
const encerrada = computed(() =>
  ['completed', 'cancelled', 'no_show', 'expired'].includes(appointment.value?.status ?? '')
)
const chaveInicio = (id: number) => `mb_consulta_inicio_${id}`

function ehHoje(iso: string | null | undefined) {
  if (!iso) return false
  const d = new Date(iso)
  const h = new Date()
  return d.getFullYear() === h.getFullYear() && d.getMonth() === h.getMonth() && d.getDate() === h.getDate()
}

/**
 * Liga o cronômetro. O início vem do servidor (vale em qualquer aba ou
 * computador); sem ele, do que este navegador guardou.
 */
function ligarCronometro(id: number) {
  const doServidor = appointment.value?.atendimentoIniciadoEm
  if (doServidor) {
    startedAt.value = new Date(doServidor)
    return
  }
  let inicio = 0
  try {
    inicio = Number(localStorage.getItem(chaveInicio(id)) ?? 0)
  } catch {
    /* sem localStorage, conta a partir de agora */
  }
  // Início guardado há mais de 12 horas é de outro dia: recomeça.
  if (!inicio || Date.now() - inicio > 12 * 3600 * 1000 || inicio > Date.now()) {
    inicio = Date.now()
    try {
      localStorage.setItem(chaveInicio(id), String(inicio))
    } catch {
      /* segue sem guardar */
    }
  }
  startedAt.value = new Date(inicio)
}

async function iniciarAtendimento() {
  if (!appointment.value) return
  try {
    const res = await apptsApi.update(appointment.value.id, { status: 'in_progress' })
    appointment.value.status = 'in_progress'
    appointment.value.atendimentoIniciadoEm = res.data?.atendimentoIniciadoEm ?? null
    ligarCronometro(appointment.value.id)
    atendimento.carregar()
    atendimentoComecouAqui = true
    // Pelo botão (consulta de outro dia), a tela já está montada: a escuta automática liga agora.
    if (!loading.value) void ouvirSozinha()
  } catch (e: any) {
    aviso.erro(mensagemErro(e, 'Não foi possível iniciar o atendimento.'))
  }
}

// Prontuário em blocos: estado do registro e salvamento por bloco.
const reg = useProntuarioRegistro(() => appointmentId.value)
const record = reg.record
const recordSaved = reg.salvo
const travado = reg.travado
// Consulta encerrada (finalizada, cancelada, falta) não aceita escrita, com ou sem registro.
watch(
  () => ['completed', 'cancelled', 'no_show', 'expired'].includes(appointment.value?.status ?? ''),
  (v) => (reg.bloqueado.value = v),
  { immediate: true }
)

// ---- Modelo de prontuário (como a tela é montada) ----
const modelos = ref<ListaDeModelos | null>(null)
const modeloAtual = computed<ModeloProntuario | null>(() => {
  const m = modelos.value
  if (!m) return null
  const todos = [...m.meus, ...m.prontos]
  return (
    todos.find((x) => x.ref === reg.modeloRef.value) ??
    todos.find((x) => x.ref === m.padrao) ??
    m.prontos.find((x) => x.ref === 'p:soap') ??
    todos[0] ??
    null
  )
})

// Personalizar: trabalha em uma cópia; nada muda até "Salvar modelo".
const editando = ref(false)
const rascunhoModelo = reactive({ nome: '', estrutura: { linhas: [] } as Estrutura, ref: '', padrao: true, original: '' })
const blocoSelecionado = ref<string | null>(null)
const salvandoModelo = ref(false)
const estruturaNaTela = computed<Estrutura>(() =>
  editando.value ? rascunhoModelo.estrutura : (modeloAtual.value?.estrutura ?? { linhas: [] })
)
const modeloMudou = computed(
  () => JSON.stringify({ n: rascunhoModelo.nome, e: rascunhoModelo.estrutura }) !== rascunhoModelo.original
)

async function carregarModelos() {
  const res = await modelosApi.listar()
  modelos.value = res.data
}

// Não chamar variável de `ref`: o auto-import do Nuxt vê o nome declarado no
// arquivo, deixa de importar o ref() do Vue e a página quebra ("ref is not defined").
function trocarModelo(refModelo: string) {
  if (!refModelo || refModelo === reg.modeloRef.value) return
  reg.mudarModelo(refModelo)
}

async function tornarPadrao() {
  const refModelo = modeloAtual.value?.ref
  if (!refModelo || !modelos.value) return
  try {
    const res = await modelosApi.definirPadrao(refModelo)
    modelos.value.padrao = res.padrao
    aviso.sucesso(`"${modeloAtual.value?.nome}" agora é o seu modelo padrão.`)
  } catch (e: any) {
    aviso.erro(mensagemErro(e, 'Não foi possível definir o modelo padrão.'))
  }
}

async function personalizar() {
  const m = modeloAtual.value
  if (!m) return
  await reg.salvar()
  rascunhoModelo.nome = m.ref.startsWith('m:') ? m.nome : `${m.nome} (meu)`
  rascunhoModelo.estrutura = clonar(m.estrutura)
  rascunhoModelo.ref = m.ref
  rascunhoModelo.padrao = true
  rascunhoModelo.original = JSON.stringify({ n: rascunhoModelo.nome, e: rascunhoModelo.estrutura })
  blocoSelecionado.value = null
  activeTab.value = 'prontuario'
  editando.value = true
}

async function descartarModelo() {
  if (modeloMudou.value) {
    const ok = await confirmar({
      titulo: 'Descartar as mudanças do modelo?',
      mensagem: 'O modelo volta a ser como estava. O prontuário do paciente não é afetado.',
      confirmar: 'Descartar',
      cancelar: 'Continuar editando',
    })
    if (!ok) return
  }
  editando.value = false
}

async function salvarModelo() {
  const nome = rascunhoModelo.nome.trim()
  if (nome.length < 2) return aviso.erro('Dê um nome ao modelo.')
  const problema = validarEstrutura(rascunhoModelo.estrutura)
  if (problema) return aviso.erro(problema)
  salvandoModelo.value = true
  try {
    const corpo = { nome, estrutura: rascunhoModelo.estrutura, padrao: rascunhoModelo.padrao }
    const res = rascunhoModelo.ref.startsWith('m:')
      ? await modelosApi.alterar(Number(rascunhoModelo.ref.slice(2)), corpo)
      : await modelosApi.criar(corpo)
    await carregarModelos()
    editando.value = false
    // O registro passa a carregar a fotografia do modelo salvo.
    if (reg.modeloRef.value === res.data.ref) {
      reg.modeloRef.value = ''
    }
    reg.mudarModelo(res.data.ref)
    aviso.sucesso('Modelo salvo.')
  } catch (e: any) {
    aviso.erro(mensagemErro(e, 'Não foi possível salvar o modelo.'))
  } finally {
    salvandoModelo.value = false
  }
}

async function apagarModelo() {
  if (!rascunhoModelo.ref.startsWith('m:')) return
  const ok = await confirmar({
    titulo: 'Apagar este modelo?',
    mensagem: 'Os prontuários já escritos com ele continuam iguais: cada registro guarda os próprios blocos.',
    confirmar: 'Apagar modelo',
    perigo: true,
  })
  if (!ok) return
  try {
    await modelosApi.apagar(Number(rascunhoModelo.ref.slice(2)))
    await carregarModelos()
    editando.value = false
    if (modelos.value) reg.mudarModelo(modelos.value.padrao)
    aviso.sucesso('Modelo apagado.')
  } catch (e: any) {
    aviso.erro(mensagemErro(e, 'Não foi possível apagar o modelo.'))
  }
}

async function comecarDeUmPronto(m: ModeloProntuario) {
  if (modeloMudou.value) {
    const ok = await confirmar({
      titulo: `Trocar o desenho pelo de "${m.nome}"?`,
      mensagem: 'As mudanças que você fez neste modelo e ainda não salvou serão substituídas.',
      confirmar: 'Trocar',
    })
    if (!ok) return
  }
  rascunhoModelo.estrutura = clonar(m.estrutura)
  blocoSelecionado.value = null
}

/** "+ frase" no atendimento: guarda a frase no modelo do médico (cria a cópia dele, se o modelo for um pronto). */
async function guardarFrase(blocoId: string, frase: string) {
  const m = modeloAtual.value
  if (!m) return
  const estrutura = clonar(m.estrutura)
  const bloco = todosOsBlocos(estrutura).find((b) => b.id === blocoId)
  if (!bloco) return
  if ((bloco.frases ?? []).includes(frase)) return
  bloco.frases = [...(bloco.frases ?? []), frase]
  try {
    if (m.ref.startsWith('m:')) {
      await modelosApi.alterar(Number(m.ref.slice(2)), { nome: m.nome, estrutura })
      await carregarModelos()
      aviso.sucesso('Frase guardada neste bloco.')
    } else {
      const nome = `${m.nome} (meu)`
      const res = await modelosApi.criar({ nome, estrutura, padrao: true })
      await carregarModelos()
      reg.mudarModelo(res.data.ref)
      aviso.sucesso(`Frase guardada. Criei o modelo "${nome}" para você, já como padrão.`)
    }
  } catch (e: any) {
    aviso.erro(mensagemErro(e, 'Não foi possível guardar a frase.'))
  }
}

// Blocos com valor gravado que o modelo em uso não mostra (vieram de outro modelo).
const blocosDeOutroModelo = computed(() => {
  const naTela = new Set(todosOsBlocos(modeloAtual.value?.estrutura).map((b) => b.id))
  return Object.keys(reg.blocos).filter((id) => !naTela.has(id)).length
})
const soapAberto = ref(false)
const registroNaTela = computed<RegistroLegivel>(() => ({
  ...reg.campos,
  vitals: reg.vitais,
  blocks: reg.blocos,
  cids: reg.cids.value,
  layoutSnapshot: {
    modelo: { ref: modeloAtual.value?.ref ?? '', nome: modeloAtual.value?.nome ?? '' },
    blocos: [
      ...todosOsBlocos(modeloAtual.value?.estrutura),
      ...(record.value?.layoutSnapshot?.blocos ?? []).filter(
        (b) => !todosOsBlocos(modeloAtual.value?.estrutura).some((x) => x.id === b.id)
      ),
    ],
  },
}))

// Consulta anterior: "Última consulta" de cada bloco e os sinais vitais de antes.
const anterior = ref<{ data: string; registro: RegistroLegivel } | null>(null)
async function carregarAnterior() {
  if (!appointment.value) return
  try {
    const res = await historicoApi.fetch(appointment.value.patientId, { limit: 8, excludeAppointmentId: appointment.value.id })
    const limite = new Date(appointment.value.scheduledAt).getTime()
    const item = res.data.find((c) => new Date(c.scheduledAt).getTime() < limite && c.record && registroTemConteudo(c.record))
    anterior.value = item?.record
      ? { data: new Date(item.scheduledAt).toLocaleDateString('pt-BR'), registro: item.record }
      : null
  } catch {
    anterior.value = null
  }
}

const pacienteAdulto = computed(() => {
  const idade = ageFromBirthDate(appointment.value?.patient?.birthDate || null)
  return idade !== null && idade >= 18
})

// Atalhos: Alt + S, O, A, P leva o cursor ao bloco.
const grade = ref<{ focarLetra: (l: LetraSoap) => void; inserirNaLetra: (l: LetraSoap, t: string) => void } | null>(null)
function aoTeclarNaTela(e: KeyboardEvent) {
  if (!e.altKey || e.ctrlKey || e.metaKey || editando.value || activeTab.value !== 'prontuario') return
  const letra = e.key.toUpperCase()
  if (letra === 'S' || letra === 'O' || letra === 'A' || letra === 'P') {
    e.preventDefault()
    grade.value?.focarLetra(letra)
  }
}
onMounted(() => window.addEventListener('keydown', aoTeclarNaTela))
onBeforeUnmount(() => window.removeEventListener('keydown', aoTeclarNaTela))

// ---- Coluna da direita: Paciente | IA ----
const abaLateral = ref<'paciente' | 'ia'>('paciente')
const avisosIa = ref(0)

// ---- Escuta pelo microfone ----
// Mora aqui, e não na aba da IA, para continuar ouvindo quando a coluna da
// direita vira a biblioteca (Personalizar).
const iaApi = useIa()
const escuta = reactive(useEscuta(() => appointment.value?.id ?? 0))

// ---- Teleconsulta: sala de vídeo flutuando sobre a consulta ----
const videoAberto = ref(false)
const salaApi = useSalaMedico(() => appointment.value?.id ?? 0)
/** Consulta a distância ou com sala aberta: a tela já abre o painel do vídeo. */
async function verificarSala() {
  if (!appointment.value || !auth.isDoctor) return
  // Veio de "Iniciar teleconsulta" (ficha do paciente): o painel abre e a sala nasce.
  if (route.query.video === '1' && !['completed', 'cancelled', 'no_show', 'expired'].includes(appointment.value.status)) {
    videoAberto.value = true
    void navigateTo({ query: { ...route.query, video: undefined } }, { replace: true })
    return
  }
  try {
    const r = (await salaApi.mostrar()).data
    if (r && !r.encerrada) videoAberto.value = true
  } catch {
    /* sem sala: o médico abre no botão */
  }
}
// ---- Ouvir com IA (botão do topo) ----
const iaAtiva = ref(false)
const podeOuvir = ref(false)
/** Escolhas do médico (valem em qualquer computador). `escutaAutomatica` nula: nunca foi perguntado. */
const prefsIa = ref<PreferenciasIa>({ escutaAutomatica: null, ganchos: true })
const ganchosDisponiveis = ref(false)
let iaPronta: Promise<void> = Promise.resolve()
onMounted(() => {
  podeOuvir.value = escutaDisponivel()
  iaPronta = iaApi
    .status()
    .then((r) => {
      iaAtiva.value = r.data.ativa
      ganchosDisponiveis.value = r.data.ganchosDisponiveis === true
      if (r.data.preferencias) prefsIa.value = r.data.preferencias
    })
    .catch(() => void (iaAtiva.value = false))
})
async function salvarPreferenciaIa(p: Partial<{ escutaAutomatica: boolean; ganchos: boolean }>) {
  const antes = { ...prefsIa.value }
  prefsIa.value = { ...prefsIa.value, ...p }
  try {
    prefsIa.value = (await iaApi.salvarPreferencias(p)).data
  } catch (e: any) {
    prefsIa.value = antes
    aviso.erro(mensagemErro(e, 'Não foi possível salvar a preferência.'))
  }
}
async function ouvirComIa() {
  if (escuta.ativa || escuta.estado === 'pedindo') return
  abaLateral.value = 'ia'
  await escuta.iniciar(true)
}

// ---- Escuta automática no presencial (preferência do médico) ----
// Liga quando o atendimento COMEÇA nesta tela. Voltar a uma consulta já em
// andamento não liga sozinha: a tela não sabe se o paciente ainda está na sala
// e gravaria a conversa de outro paciente neste prontuário. A exceção é
// recarregar a página com a escuta automática ligada (a marca fica na aba).
// Se o médico parar a escuta, ela não volta sozinha nesta consulta.
let atendimentoComecouAqui = false
let salaVerificada: Promise<void> = Promise.resolve()
let saindoDaTela = false
/** A escuta em curso ligou pela preferência: a tela lembra o médico de avisar o paciente. */
const escutaSozinha = ref(false)
const lembreteVisto = ref(false)
const chaveEscutaAuto = () => `mb_escuta_auto_${appointment.value?.id ?? 0}`
function marcaEscutaAuto(): string | null {
  try {
    return sessionStorage.getItem(chaveEscutaAuto())
  } catch {
    return null
  }
}
function marcarEscutaAuto(v: 'ligada' | 'parada' | null) {
  try {
    if (v) sessionStorage.setItem(chaveEscutaAuto(), v)
    else sessionStorage.removeItem(chaveEscutaAuto())
  } catch {
    /* sem sessionStorage: recarregar a página não religa */
  }
}
/** Teleconsulta tem caminho próprio: a escuta liga quando a chamada conecta. */
const ehPresencial = () => !videoAberto.value && !escuta.ouvindoChamada
async function ouvirSozinha() {
  if (!auth.isDoctor || !appointment.value) return
  await Promise.all([iaPronta, salaVerificada])
  if (saindoDaTela || prefsIa.value.escutaAutomatica !== true || !ehPresencial()) return
  if (!iaAtiva.value || !podeOuvir.value || !emAtendimento.value || encerrada.value || travado.value) return
  if (escuta.ativa || escuta.estado !== 'parada') return
  const marca = marcaEscutaAuto()
  if (marca === 'parada' || (!atendimentoComecouAqui && marca !== 'ligada')) return
  atendimentoComecouAqui = false
  escutaSozinha.value = true
  lembreteVisto.value = false
  if (await escuta.iniciar(true, { automatica: true })) return
  escutaSozinha.value = false
  if (escuta.erro) aviso.erro(`A escuta automática não ligou. ${escuta.erro}`)
}
/** Primeira vez que o médico liga a escuta numa consulta presencial: a tela pergunta uma vez. */
let perguntandoEscuta = false
async function perguntarEscutaAutomatica() {
  if (perguntandoEscuta || !auth.isDoctor || prefsIa.value.escutaAutomatica !== null || !ehPresencial()) return
  perguntandoEscuta = true
  const sim = await confirmar({
    titulo: 'Ligar a escuta sozinha nas próximas consultas?',
    mensagem:
      'Em toda consulta presencial, a IA começa a ouvir quando o atendimento inicia, sem você apertar o botão. Avisar o paciente continua com você. Dá para mudar quando quiser, na aba IA.',
    confirmar: 'Sim, em todas',
    cancelar: 'Não, só quando eu apertar',
  })
  perguntandoEscuta = false
  await salvarPreferenciaIa({ escutaAutomatica: sim })
  if (sim && prefsIa.value.escutaAutomatica === true) {
    if (escuta.ativa) marcarEscutaAuto('ligada')
    aviso.sucesso('Combinado. A escuta liga sozinha quando você iniciar um atendimento presencial.')
  }
}
/** Ligar ou desligar pela aba IA. Desligar não interrompe a escuta em curso. */
async function alternarEscutaAutomatica(ligar: boolean) {
  await salvarPreferenciaIa({ escutaAutomatica: ligar })
  if (!ligar) marcarEscutaAuto(null)
  else if (escuta.ativa && ehPresencial()) marcarEscutaAuto('ligada')
}
/** Assuntos novos que a escuta sugeriu: o cartão do paciente é relido. */
const versaoGanchos = ref(0)
// Na teleconsulta a escuta liga sozinha quando a chamada conecta (o paciente
// aceitou o termo, que já fala da transcrição). Uma vez por tela: se o médico
// desligar, ela não volta sozinha na reconexão.
let escutaAutomaticaFeita = false
async function aoMudarFonte(f: Parameters<typeof escuta.definirFonte>[0]) {
  await escuta.definirFonte(f)
  if (!f || escutaAutomaticaFeita) return
  // A chamada pode conectar antes de a tela saber se a IA está ligada.
  await iaPronta
  if (!iaAtiva.value || !podeOuvir.value || encerrada.value || travado.value) return
  if (escuta.ativa || escuta.estado !== 'parada') return
  escutaAutomaticaFeita = true
  await ouvirComIa()
}

const versaoIa = ref(0)
const organizandoEscuta = ref(false)
const relogioEscuta = computed(() => {
  const s = Math.floor(escuta.segundos)
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
})

/**
 * Encerra a escuta (se estiver ligada) e manda o que foi ouvido virar sugestão
 * por bloco. Devolve quantas sugestões novas; -1 se falhou (o texto fica na
 * tela para tentar de novo).
 */
async function organizarEscuta(): Promise<number> {
  if (!appointment.value || organizandoEscuta.value) return 0
  organizandoEscuta.value = true
  try {
    if (contingencia.estado.value === 'contingencia') {
      // Sem conexão a IA não organiza: a escuta fica gravada neste computador e
      // vira texto quando a conexão voltar (aparece aqui, para organizar no SOAP).
      await escuta.encerrar()
      const guardado = await contingencia.textosDaEscuta(appointment.value.id)
      if (guardado.aguardando) {
        escuta.limpar()
        aviso.info(
          guardado.aguardandoAqui
            ? 'Sem conexão: parte da escuta ainda não virou texto. A IA deste computador transcreve assim que voltar; o áudio não sai daqui. Organize no SOAP depois.'
            : 'Sem conexão: a escuta ficou gravada neste computador, cifrada, e vira texto quando a conexão voltar. Organize no SOAP depois.'
        )
        return 0
      }
    }
    const t = (await escuta.encerrar()).trim()
    if (t.length < 20) {
      escuta.limpar()
      aviso.info('A escuta não entendeu nenhuma fala.')
      return 0
    }
    await saveRecord()
    const res = await iaApi.transcricao(appointment.value.id, t, 'microfone')
    escuta.limpar()
    if ((res.data as any).local) {
      // IA deste computador: as sugestões ficam para o médico revisar, nenhuma entra sozinha.
      void contingencia.esquecerTextosDaEscuta(appointment.value.id)
      versaoIa.value++
      abaLateral.value = 'ia'
      aviso.info(
        res.data.novas
          ? 'A IA deste computador organizou o que foi ouvido. Revise as sugestões na aba IA: elas entram no registro só quando você aceita.'
          : 'A IA deste computador não encontrou conteúdo clínico no que foi ouvido.'
      )
      return res.data.novas
    }
    // Texto da escuta gravada sem conexão já organizado: sai do cofre deste computador.
    void contingencia.esquecerTextosDaEscuta(appointment.value.id)
    // Fim da escuta: entra mesmo que o médico tenha acabado de digitar.
    const escritas = await aplicarAutomatico(res.data.sugestoes, true)
    versaoIa.value++
    if (res.data.ganchos) {
      versaoGanchos.value++
      aviso.info(
        res.data.ganchos === 1
          ? 'A IA anotou 1 assunto para retomar a conversa. Veja na aba Paciente.'
          : `A IA anotou ${res.data.ganchos} assuntos para retomar a conversa. Veja na aba Paciente.`
      )
    }
    // Com o SOAP se formando durante a escuta, o fim costuma não trazer nada novo: não é "nada encontrado".
    if (!res.data.novas)
      aviso.info(
        soapAtualizadoEm.value
          ? 'Nada novo para acrescentar: o SOAP já tinha o que foi ouvido.'
          : 'A IA não encontrou conteúdo clínico no que foi ouvido.'
      )
    return res.data.novas + escritas
  } catch (e: any) {
    aviso.erro(mensagemErro(e, 'A IA não conseguiu organizar o que foi ouvido. O texto continua na aba IA: tente de novo.'))
    return -1
  } finally {
    organizandoEscuta.value = false
  }
}

// ---- SOAP se formando durante a escuta ----
// Enquanto ouve, a cada intervalo (e só se houver fala nova) o que já foi
// entendido é organizado em S, O, A e P. As sugestões antigas da escuta dão
// lugar às novas; o que o médico já aceitou fica no registro e não se repete.
const soapAtualizadoEm = ref<string | null>(null)
let parcialEmCurso = false
let ultimaParcial = 0
let tamanhoNaUltimaParcial = 0
async function organizarParcial() {
  const id = appointment.value?.id
  if (!id || parcialEmCurso || organizandoEscuta.value) return
  if (!escuta.ativa || !escuta.soapAoVivo || encerrada.value || travado.value) return
  const firme = escuta.linhas.join('\n').trim()
  if (Date.now() - ultimaParcial < escuta.parcialS * 1000) return
  // Basta uma frase nova para refazer: o SOAP acompanha a conversa.
  if (firme.length < 40 || firme.length - tamanhoNaUltimaParcial < 30) return
  parcialEmCurso = true
  ultimaParcial = Date.now()
  try {
    await saveRecord()
    if (!escuta.ativa) return
    const res = await iaApi.transcricao(id, firme, 'microfone', true)
    tamanhoNaUltimaParcial = firme.length
    if (escuta.ativa) {
      adiadas = res.data.sugestoes
      await aplicarAutomatico(adiadas)
    }
    soapAtualizadoEm.value = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
    versaoIa.value++
  } catch {
    // Parcial que falha não incomoda o médico: a próxima tenta de novo e o fim da escuta organiza tudo.
  } finally {
    parcialEmCurso = false
  }
}
// ---- SOAP automático ----
// Ligado (padrão), o que a escuta entende vai direto para os blocos, sem o
// clique de aceitar: o médico só revisa e finaliza. Desligado, as sugestões
// ficam na aba IA para aceitar bloco a bloco. CID e "conferir com o paciente"
// nunca entram sozinhos. A escolha fica neste navegador.
const CHAVE_SOAP_AUTO = 'mb_soap_auto'
const soapAutomatico = ref(true)
onMounted(() => {
  try {
    soapAutomatico.value = localStorage.getItem(CHAVE_SOAP_AUTO) !== '0'
  } catch {
    /* sem localStorage, fica ligado */
  }
})
function alternarSoapAutomatico(ligar: boolean) {
  soapAutomatico.value = ligar
  try {
    localStorage.setItem(CHAVE_SOAP_AUTO, ligar ? '1' : '0')
  } catch {
    /* só vale nesta tela */
  }
}
/**
 * O médico digitou num bloco nos últimos segundos: a escrita automática espera
 * ele parar (o cursor parado dentro de um bloco não segura nada) e entra em
 * seguida, sem esperar a próxima rodada da IA.
 */
let ultimaTecla = 0
function aoDigitarNoProntuario(ev: Event) {
  const el = ev.target as HTMLElement | null
  if (el?.closest?.('[data-bloco]')) ultimaTecla = Date.now()
}
onMounted(() => document.addEventListener('input', aoDigitarNoProntuario, true))
onBeforeUnmount(() => document.removeEventListener('input', aoDigitarNoProntuario, true))
const digitandoNoProntuario = () => Date.now() - ultimaTecla < 4000
/** Sugestões da última rodada que ainda não entraram (o médico estava digitando). */
let adiadas: SugestaoIa[] = []
let aplicando = false
/** Escreve nos blocos o que a escuta sugeriu. Devolve quantas entraram. */
async function aplicarAutomatico(sugestoes: SugestaoIa[], mesmoDigitando = false): Promise<number> {
  if (!soapAutomatico.value || aplicando || travado.value || encerrada.value) return 0
  if (!mesmoDigitando && digitandoNoProntuario()) return 0
  aplicando = true
  let n = 0
  try {
    for (const s of sugestoes) {
      if (s.status !== 'pendente' || s.origem !== 'transcricao') continue
      // Da IA deste computador (modelo menor): o médico aceita uma a uma.
      if (s.onde === 'computador') continue
      if (s.tipo !== 'texto' && s.tipo !== 'orientacao' && s.tipo !== 'vitais') continue
      if (!aplicarSugestao(s)) continue
      s.status = 'aceita'
      try {
        await iaApi.decidir(s.id, 'aceita', true)
        n++
      } catch {
        // Trocada no meio: o texto já está no bloco; a próxima rodada vê o registro e não repete.
      }
    }
    if (n) await saveRecord()
  } finally {
    aplicando = false
  }
  return n
}

let vigiaDaParcial: ReturnType<typeof setInterval> | null = null
watch(
  () => escuta.ativa,
  (ligada) => {
    if (vigiaDaParcial) clearInterval(vigiaDaParcial)
    vigiaDaParcial = null
    if (saindoDaTela) return
    if (!ligada) {
      // O médico parou (encerrou, descartou): nesta consulta ela não volta sozinha.
      if (marcaEscutaAuto()) marcarEscutaAuto('parada')
      escutaSozinha.value = false
    } else if (ehPresencial()) {
      if (prefsIa.value.escutaAutomatica === true) marcarEscutaAuto('ligada')
      else if (!escutaSozinha.value) void perguntarEscutaAutomatica()
    }
    if (ligada) {
      // Ligou a escuta: a coluna da direita mostra a IA.
      abaLateral.value = 'ia'
      // A primeira organização sai uns 6 s depois das primeiras frases.
      ultimaParcial = Date.now() - Math.max(0, escuta.parcialS - 6) * 1000
      tamanhoNaUltimaParcial = 0
      adiadas = []
      soapAtualizadoEm.value = null
      vigiaDaParcial = setInterval(async () => {
        // O que ficou esperando o médico parar de digitar entra primeiro.
        if (adiadas.some((s) => s.status === 'pendente') && !digitandoNoProntuario()) {
          if (await aplicarAutomatico(adiadas)) versaoIa.value++
        }
        void organizarParcial()
      }, 2000)
    }
  }
)
onBeforeUnmount(() => vigiaDaParcial && clearInterval(vigiaDaParcial))

// Fechar ou recarregar a aba com a escuta ligada perde o que foi ouvido.
function aoFecharComEscuta(ev: BeforeUnloadEvent) {
  if (!escuta.ativa && escuta.texto.trim().length < 20) return
  ev.preventDefault()
  ev.returnValue = ''
}
onMounted(() => window.addEventListener('beforeunload', aoFecharComEscuta))
// Saiu da consulta (Minimizar, menu): o microfone desliga na hora e o que foi
// ouvido vira sugestão, esperando na aba IA desta consulta.
onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', aoFecharComEscuta)
  // Saiu da consulta: na volta, a escuta só liga pelo botão.
  saindoDaTela = true
  marcarEscutaAuto(null)
  escuta.destruir()
  const id = appointment.value?.id
  const ligada = escuta.ativa
  if (!id || (!ligada && escuta.texto.trim().length < 20)) return
  if (ligada) aviso.info('A escuta foi desligada. O que foi ouvido fica como sugestão na aba IA desta consulta.')
  void escuta
    .encerrar()
    .then((t) => (t.trim().length >= 20 ? iaApi.transcricao(id, t.trim(), 'microfone') : undefined))
    .catch(() => undefined)
})
const versaoDocumentos = ref(0)
const rascunhoDaReceita = computed(() =>
  prescriptionItems.value
    .map((i: any) => [i.medicationTitle, i.activeIngredient, i.freeText].filter(Boolean).join('\n'))
    .filter((t: string) => t.trim())
)
const especialidadeDoMedico = computed(() => appointment.value?.doctor?.specialty || auth.user?.specialty || null)

/** A IA só propõe; isto escreve no bloco quando o médico aceita. */
function aplicarSugestao(s: SugestaoIa): boolean {
  if (travado.value) return false
  if (s.tipo === 'cid') {
    const code = String(s.dados?.code ?? '').toUpperCase()
    if (!code) return false
    if (!reg.cids.value.some((c) => c.code === code)) {
      reg.mudarCids([...reg.cids.value, { code, description: String(s.dados?.description ?? '') }])
    }
    return true
  }
  if (s.tipo === 'vitais') {
    for (const [k, v] of Object.entries(s.dados ?? {})) reg.mudarVital(k, v as string | number)
    return true
  }
  const letra: LetraSoap | null = s.tipo === 'orientacao' ? 'P' : s.bloco
  if (!letra) return false
  const base = BASE_DA_LETRA[letra] as 'subjective' | 'objective' | 'assessment' | 'plan'
  const texto = s.tipo === 'orientacao' ? `Orientações ao paciente: ${s.texto}` : s.texto
  const atual = reg.campos[base]
  reg.mudarCampo(base, atual.trim() ? `${atual.replace(/\s+$/, '')}\n${texto}` : texto)
  return true
}

// ---- Retorno: o prazo escolhido no Plano abre a agenda já preenchida ----
const retorno = ref<{ date: string; doctorId?: number } | null>(null)
function marcarRetorno(dias: number) {
  const quando = new Date()
  quando.setDate(quando.getDate() + dias)
  const base = appointment.value ? new Date(appointment.value.scheduledAt) : new Date()
  quando.setHours(base.getHours(), base.getMinutes(), 0, 0)
  retorno.value = { date: quando.toISOString(), doctorId: appointment.value?.doctorId }
}
function retornoMarcado(a: Appointment) {
  retorno.value = null
  aviso.sucesso(`Retorno marcado para ${formatDateTimeBR(a.scheduledAt)}.`)
}

// Documentos
const documents = ref<Document[]>([])
watch(
  () => documents.value.map((d) => `${d.id}:${d.status}`).join(','),
  () => versaoDocumentos.value++
)
const activeTab = ref<'prontuario' | 'prescription' | 'exam_request' | 'medical_certificate'>(
  'prontuario'
)

// Assinatura: com a assinatura do dia ativa, sai direto. O que sobrar (ou
// tudo, sem ela) vai para o QR code.
const assinatura = useAssinaturaAtiva()
const sigModalOpen = ref(false)
const sigDocumentIds = ref<string[]>([])
const sigMotivo = ref<'exige_aprovacao' | 'sessao_encerrada' | null>(null)

async function openSignature(docIds: string[]) {
  if (!docIds.length || assinatura.assinando.value) return
  const r = await assinatura.assinar(docIds)
  if (r.assinados.length) {
    aviso.sucesso(textoAssinados(r.assinados.length))
    await recarregarDocumentos()
  }
  for (const f of r.falhas) aviso.erro(f.error)
  if (!r.pendentes.length) return
  sigDocumentIds.value = r.pendentes
  sigMotivo.value = r.motivoPendente
  sigModalOpen.value = true
}

async function onSigned(ids: string[] = []) {
  sigModalOpen.value = false
  aviso.sucesso(textoAposQr(ids.length, assinatura.ativa.value ? assinatura.ate.value : ''))
  await recarregarDocumentos()
}

async function recarregarDocumentos() {
  // recarrega lista pra refletir status 'signed'
  if (!appointment.value) return
  const docsRes = await docsApi.listByAppointment(appointment.value.id)
  // Guardrail: backend já filtra mas reforça pra evitar leak de docs de outra consulta
  documents.value = docsRes.data.filter(
    (d: any) => d.appointmentId === appointment.value?.id
  )
}

const sig = useSignature()
const sendingWa = ref<string | null>(null)

async function openPdf(doc: Document) {
  try {
    await docsApi.openPdf(doc.id)
  } catch (e: any) {
    aviso.erro(mensagemErro(e, 'Não foi possível abrir o PDF.'))
  }
}

// Envio ao paciente
const envio = ref<DadosEnvio | null>(null)

async function sendWhatsApp(doc: Document) {
  sendingWa.value = doc.id
  try {
    const res = await sig.sendToWhatsApp(doc.id)
    if (res.data.envio) doc.whatsapp = res.data.envio
    envio.value = { ...res.data, pacienteNome: appointment.value?.patient?.fullName, documentId: doc.id }
  } catch (e: any) {
    aviso.erro(mensagemErro(e, 'Não foi possível enviar.'))
  } finally {
    sendingWa.value = null
  }
}

/** O modal acompanhou o envio: o cartão do documento mostra o mesmo status. */
function envioAtualizado(e: EnvioWhatsApp) {
  const doc = documents.value.find((d) => d.id === envio.value?.documentId)
  if (doc) doc.whatsapp = e
}

const docStatusLabel = (s: string) =>
  ({
    draft: 'Rascunho',
    awaiting_signature: 'Aguardando assinatura',
    papel: 'Em papel, assinado à mão',
    signed: 'Assinado',
    delivered: 'Entregue',
    cancelled: 'Cancelado',
  } as any)[s] || s

const docStatusColor = (s: string) =>
  ({
    draft: 'bg-slate-100 text-slate-700',
    awaiting_signature: 'bg-amber-50 text-amber-700',
    papel: 'bg-slate-100 text-slate-700',
    signed: 'bg-emerald-50 text-emerald-700',
    delivered: 'bg-blue-50 text-blue-700',
    cancelled: 'bg-slate-50 text-slate-400',
  } as any)[s] || 'bg-slate-100'

// ---- Prescription form state ----
const prescriptionItems = ref<PrescriptionItem[]>([emptyPrescriptionItem()])
// Muda a key dos editores quando a lista é refeita (emissão, remoção). Com a
// key só pelo índice, o editor guardava o item antigo na tela depois de
// emitir, e um segundo clique emitia de novo (com controlado, gastando outro
// número do SNCR).
const versaoItens = ref(0)
function emptyPrescriptionItem(): PrescriptionItem {
  return {
    medicationId: null,
    medicationTitle: null,
    activeIngredient: null,
    laboratoryName: null,
    category: null,
    freeText: null,
    posology: null,
    prescriptionType: 'simples',
    usageType: 'nao_informada',
  }
}

// ---- Exam form state ----
const examItems = ref<ExamItem[]>([])

// ---- Certificate form state ----
const certificate = reactive({
  reason: '',
  daysOff: 1 as number | null,
  cid: '',
  notes: '',
})

// --- Load appointment + record + documents ---
// Servidor fora ao abrir a consulta (deploy reiniciando, rede caindo): a tela
// fica em "Carregando" e tenta de novo sozinha, em vez de mostrar erro. Até 10
// minutos; depois disso é falha de verdade e aparece a mensagem.
const esperandoServidor = ref(false)
let tentativasDeCarga = 0
let esperandoDesde = 0
let timerDeCarga: ReturnType<typeof setTimeout> | null = null

function tentarCarregarDeNovo(e: any): boolean {
  if (saindoDaTela || !erroTransitorio(e)) return false
  if (!esperandoDesde) esperandoDesde = Date.now()
  if (Date.now() - esperandoDesde > 10 * 60_000) return false
  esperandoServidor.value = true
  timerDeCarga = setTimeout(() => void loadAll(), Math.min(5000, 1000 * 2 ** tentativasDeCarga++))
  return true
}

async function loadAll() {
  timerDeCarga = null
  if (saindoDaTela) return
  let deNovo = false
  // Até o registro chegar, uma queda refaz a carga inteira. Depois dele, a tela
  // já está de pé e só os documentos são buscados de novo.
  let registroNaTela = false
  loading.value = true
  error.value = null
  try {
    const apptRes = await api.get<{ data: Appointment }>(
      `/api/appointments/${appointmentId.value}`
    )
    appointment.value = apptRes.data

    // Consulta de hoje ainda não iniciada: abrir a tela inicia o atendimento
    // (é o que os botões "Atender" fazem). De outro dia, só pelo botão.
    const st = apptRes.data.status
    if (st === 'in_progress') {
      ligarCronometro(apptRes.data.id)
    } else if ((st === 'scheduled' || st === 'confirmed') && ehHoje(apptRes.data.scheduledAt)) {
      await iniciarAtendimento()
    }

    // Modelos do médico e o registro da consulta (se já existir). Se a tela
    // anterior desta consulta saiu com texto não salvo (servidor fora), espera
    // esse envio: senão o registro viria sem ele.
    await esperarProntuarioPendente(appointmentId.value)
    const [, recordsRes] = await Promise.all([
      carregarModelos(),
      recordsApi.listByAppointment(appointmentId.value),
    ])
    reg.carregar(recordsRes.data[0] ?? null)
    registroNaTela = true
    esperandoServidor.value = false
    tentativasDeCarga = 0
    esperandoDesde = 0
    if (!reg.modeloRef.value && modelos.value) reg.modeloRef.value = modelos.value.padrao
    void carregarAnterior()
    salaVerificada = verificarSala()
    // Atendimento iniciado ao abrir a tela, ou tela recarregada com a escuta automática ligada.
    void ouvirSozinha()
    await restaurarRascunho()
    loading.value = false
    await carregarDocumentos()
  } catch (e: any) {
    if (!registroNaTela) deNovo = tentarCarregarDeNovo(e)
    if (!deNovo) error.value = mensagemErro(e, 'Erro ao carregar consulta')
  } finally {
    if (!deNovo) loading.value = false
  }
}

/** Documentos da consulta; com o servidor fora, tenta de novo sem atrapalhar a tela. */
async function carregarDocumentos(tentativa = 0): Promise<void> {
  try {
    const docsRes = await docsApi.listByAppointment(appointmentId.value)
    documents.value = docsRes.data.filter(
      (d: any) => d.appointmentId === appointmentId.value
    )
  } catch (e: any) {
    if (saindoDaTela || !erroTransitorio(e) || tentativa >= 120) throw e
    await new Promise((r) => setTimeout(r, Math.min(5000, 1000 * 2 ** tentativa)))
    return carregarDocumentos(tentativa + 1)
  }
}
onBeforeUnmount(() => {
  if (timerDeCarga) clearTimeout(timerDeCarga)
})

onMounted(loadAll)

// Timer
let timerInterval: any = null
onMounted(() => {
  timerInterval = setInterval(() => {
    if (!startedAt.value || !emAtendimento.value) return
    const ms = Math.max(0, Date.now() - startedAt.value.getTime())
    const h = Math.floor(ms / 3600000)
    const min = Math.floor((ms % 3600000) / 60000)
    const sec = Math.floor((ms % 60000) / 1000)
    const mmss = `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
    elapsedTime.value = h > 0 ? `${h}:${mmss}` : mmss
  }, 1000)
})
onBeforeUnmount(() => timerInterval && clearInterval(timerInterval))

// --- Salvar o prontuário ---
// O salvamento é por bloco e automático (useProntuarioRegistro). Estes dois
// são para quem precisa do registro gravado agora (finalizar, sair da tela).
async function saveRecord(): Promise<boolean> {
  return reg.salvar()
}
function salvarPendente() {
  if (loading.value || !appointment.value || !reg.haPendencia()) return
  void reg.salvar()
}
watch(reg.erro, (msg) => {
  if (!msg) return
  aviso.erro(msg)
  reg.erro.value = null
})

// --- Minimizar a consulta ---
// O médico sai da tela, usa o resto do sistema e volta pela barra do rodapé.
// O que ainda não foi emitido fica na memória da aba (não vai para o disco).
interface Rascunho {
  aba: typeof activeTab.value
  itens: PrescriptionItem[]
  exames: ExamItem[]
  atestado: { reason: string; daysOff: number | null; cid: string; notes: string }
}

function guardarRascunho() {
  if (!appointment.value || !emAtendimento.value) return
  const dados: Rascunho = {
    aba: activeTab.value,
    itens: JSON.parse(JSON.stringify(prescriptionItems.value)),
    exames: JSON.parse(JSON.stringify(examItems.value)),
    atestado: { ...certificate },
  }
  atendimento.guardarRascunho(appointment.value.id, dados)
  // Também no cofre deste computador (cifrado): sobrevive a recarregar sem servidor.
  void contingencia.guardarRascunho(appointment.value.id, dados)
}

async function restaurarRascunho() {
  if (!appointment.value || !emAtendimento.value) return
  const r = atendimento.pegarRascunho<Rascunho>(appointment.value.id) ?? (await contingencia.rascunho<Rascunho>(appointment.value.id))
  if (!r || !appointment.value) return
  if (r.itens?.length) {
    prescriptionItems.value = r.itens
    versaoItens.value++
  }
  if (r.exames?.length) examItems.value = r.exames.filter((i) => i.name?.trim() || i.tuss)
  Object.assign(certificate, r.atestado ?? {})
  activeTab.value = r.aba ?? 'prontuario'
}

async function minimizar() {
  await navigateTo('/inicio')
}

function aoEsconderTela() {
  if (document.visibilityState === 'hidden') {
    salvarPendente()
    guardarRascunho()
  }
}
onMounted(() => document.addEventListener('visibilitychange', aoEsconderTela))
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', aoEsconderTela)
  salvarPendente()
  guardarRascunho()
  atendimento.carregar()
})

// --- Document emission ---
async function emitPrescription() {
  if (!appointment.value) return
  // Item válido = tem medicamento do catálogo OU texto livre preenchido
  const valid = prescriptionItems.value.filter((i: any) => {
    if (i.medicationId && i.medicationTitle) return true
    if (i.freeText && i.freeText.trim()) return true
    return false
  })
  if (valid.length === 0) {
    error.value = 'Adicione pelo menos um medicamento à receita.'
    return
  }
  if (semConexao.value) return emitirEmPapel('prescription', { items: valid })
  saving.value = true
  error.value = null
  try {
    const res = await docsApi.create({
      type: 'prescription',
      patientId: appointment.value.patientId,
      appointmentId: appointment.value.id,
      medicalRecordId: record.value?.id ?? null,
      payload: { items: valid },
    })
    // Com item controlado a receita vem dividida: um documento por controlado
    // (com o seu número do SNCR) e um com os itens comuns. Assina tudo junto.
    const novos = res.documentos?.length ? res.documentos : [res.data]
    documents.value.unshift(...novos)
    prescriptionItems.value = [emptyPrescriptionItem()]
    versaoItens.value++
    // Drop C, abre modal de assinatura imediatamente com a receita recém-emitida
    openSignature(novos.map((d) => d.id))
  } catch (e: any) {
    // Falta dado na ficha do paciente (CPF, endereço, nascimento, sexo): abre
    // o cadastro dele aqui mesmo, e a receita sai assim que for salvo.
    const faltaNoPaciente: string[] = e?.data?.pendenciasPaciente ?? []
    if (e?.data?.code === 'SNCR_PENDENCIAS' && faltaNoPaciente.length) {
      const outros = ((e.data.problemas ?? []) as string[]).filter(
        (t) => !t.startsWith('Complete o cadastro do paciente')
      )
      if (outros.length) error.value = outros.join(' ')
      abrirCadastroDoPaciente(faltaNoPaciente)
    } else {
      error.value = mensagemErro(e, 'Não foi possível emitir a receita.')
    }
  } finally {
    saving.value = false
  }
}

// --- Completar o cadastro do paciente sem sair da consulta ---
const cadastroAberto = ref(false)
const cadastroFaltas = ref<string[]>([])

function abrirCadastroDoPaciente(faltas: string[]) {
  cadastroFaltas.value = faltas
  cadastroAberto.value = true
}

async function aoSalvarCadastro(salvo: Patient) {
  if (appointment.value?.patient) Object.assign(appointment.value.patient, salvo)
  cadastroAberto.value = false
  aviso.sucesso('Cadastro do paciente salvo.')
  await emitPrescription()
}

// --- Modo contingência: receita simples e atestado em papel, para assinar à mão ---
const semConexao = computed(() => contingencia.estado.value === 'contingencia')
const papelNaTela = ref<{ url: string; titulo: string; nomeArquivo: string } | null>(null)
function fecharPapel() {
  if (papelNaTela.value) URL.revokeObjectURL(papelNaTela.value.url)
  papelNaTela.value = null
}
onBeforeUnmount(fecharPapel)

async function emitirEmPapel(tipo: 'prescription' | 'medical_certificate', payload: any) {
  if (!appointment.value) return
  saving.value = true
  error.value = null
  try {
    const { documento, bytes } = await contingencia.emitirPapel(appointment.value.id, tipo, payload)
    documents.value.unshift(documento as any)
    fecharPapel()
    const nome = appointment.value.patient?.fullName ?? 'paciente'
    papelNaTela.value = {
      url: urlDoPdf(bytes),
      titulo: tipo === 'prescription' ? `Receita de ${nome}` : `Atestado de ${nome}`,
      nomeArquivo: `${tipo === 'prescription' ? 'receita' : 'atestado'}-${documento.id.slice(0, 6)}.pdf`,
    }
    if (tipo === 'prescription') {
      prescriptionItems.value = [emptyPrescriptionItem()]
      versaoItens.value++
    } else {
      certificate.reason = ''
      certificate.daysOff = 1
      certificate.cid = ''
      certificate.notes = ''
    }
    guardarRascunho()
  } catch (e: any) {
    error.value = mensagemErro(e, 'Não foi possível preparar o papel.')
  } finally {
    saving.value = false
  }
}

async function emitExam() {
  if (!appointment.value) return
  if (semConexao.value) {
    error.value = 'O pedido de exames sai quando a conexão voltar. Ele continua aqui, guardado neste computador.'
    return
  }
  const valid = examItems.value.filter((i) => i.name.trim())
  if (valid.length === 0) {
    error.value = 'Adicione pelo menos um exame.'
    return
  }
  saving.value = true
  error.value = null
  try {
    const res = await docsApi.create({
      type: 'exam_request',
      patientId: appointment.value.patientId,
      appointmentId: appointment.value.id,
      medicalRecordId: record.value?.id ?? null,
      payload: { items: valid },
    })
    documents.value.unshift(res.data)
    examItems.value = []
    openSignature([res.data.id])
  } catch (e: any) {
    error.value = mensagemErro(e, 'Não foi possível emitir o pedido de exames.')
  } finally {
    saving.value = false
  }
}

async function emitCertificate() {
  if (!appointment.value) return
  if (certificate.daysOff === null) {
    error.value = 'Informe os dias de afastamento (0 para atestar só o comparecimento).'
    return
  }
  if (semConexao.value) {
    return emitirEmPapel('medical_certificate', {
      reason: certificate.reason.trim() || null,
      daysOff: Number(certificate.daysOff),
      cid: certificate.cid || null,
      notes: certificate.notes || null,
    })
  }
  saving.value = true
  error.value = null
  try {
    const res = await docsApi.create({
      type: 'medical_certificate',
      patientId: appointment.value.patientId,
      appointmentId: appointment.value.id,
      medicalRecordId: record.value?.id ?? null,
      payload: {
        reason: certificate.reason.trim() || null,
        daysOff: Number(certificate.daysOff),
        cid: certificate.cid || null,
        notes: certificate.notes || null,
      },
    })
    documents.value.unshift(res.data)
    certificate.reason = ''
    certificate.daysOff = 1
    certificate.cid = ''
    certificate.notes = ''
    openSignature([res.data.id])
  } catch (e: any) {
    error.value = mensagemErro(e, 'Não foi possível emitir o atestado.')
  } finally {
    saving.value = false
  }
}

async function cancelDocument(doc: Document) {
  const assinado = doc.status === 'signed' || doc.status === 'delivered'
  const partes: string[] = []
  if (assinado) partes.push('O documento já está assinado: o link do paciente deixa de abrir.')
  if (doc.sncrNumero) {
    partes.push(`O número ${doc.sncrNumero} do SNCR fica inutilizado e não volta para o seu saldo.`)
  }
  const ok = await confirmar({
    titulo: `Cancelar ${docTypeLabel(doc.type).toLowerCase()}?`,
    mensagem: partes.join(' ') || 'O documento sai da lista desta consulta.',
    confirmar: 'Cancelar documento',
    perigo: true,
  })
  if (!ok) return
  try {
    await docsApi.cancel(doc.id)
    documents.value = documents.value.filter((d) => d.id !== doc.id)
    aviso.sucesso('Documento cancelado.')
  } catch (e: any) {
    aviso.erro(mensagemErro(e, 'Não foi possível cancelar o documento.'))
  }
}

// --- Pedido do bula (a consulta veio da rede de atendimento) ---
const pedidoBula = ref<{
  vivo: boolean
  pedido: { pacienteEntrouEm: string | null } | null
  recarregar: () => Promise<void>
  pedirDesfecho: (semAssinatura?: number) => Promise<'resolvido' | 'presencial' | null>
  concluir: (d: 'resolvido' | 'presencial') => Promise<void>
} | null>(null)
/** O médico marcou a falta do paciente: a consulta fechou no servidor. */
async function pacienteAusente() {
  if (!appointment.value) return
  appointment.value.status = 'no_show'
  videoAberto.value = false
  atendimento.limparRascunho(appointment.value.id)
  aviso.info('Falta registrada. O bula vai falar com o paciente.')
}
async function aposFinalizar(mensagem = 'Atendimento finalizado.') {
  if (!appointment.value) return
  appointment.value.status = 'completed'
  // A consulta acabou: a sala de vídeo fecha junto (o link para de valer).
  if (auth.isDoctor) await salaApi.encerrar().catch(() => undefined)
  videoAberto.value = false
  atendimento.limparRascunho(appointment.value.id)
  void contingencia.esquecerTextosDaEscuta(appointment.value.id)
  void contingencia.apagarRascunho(appointment.value.id)
  try {
    localStorage.removeItem(chaveInicio(appointment.value.id))
  } catch {
    /* segue */
  }
  aviso.sucesso(mensagem)
  await navigateTo('/inicio')
}

// --- Finalizar o atendimento ---
async function finish() {
  if (!appointment.value) return
  if (contingencia.estado.value === 'contingencia') {
    // Sem conexão a IA não organiza a escuta: o áudio fica neste computador e
    // vira texto na volta. Finalizar fecha o prontuário, então o médico escolhe.
    if (escuta.ativa) await escuta.encerrar()
    const guardado = await contingencia.textosDaEscuta(appointment.value.id)
    if (guardado.aguardando > 0) {
      const ok = await confirmar({
        titulo: 'Finalizar sem a escuta?',
        mensagem: `A escuta gravada sem conexão (${guardado.aguardando} ${guardado.aguardando === 1 ? 'trecho' : 'trechos'}) ainda não virou texto, e o prontuário fecha ao finalizar. Finalizar agora apaga esse áudio. Para usar a escuta, espere a conexão voltar e organize no SOAP antes.`,
        confirmar: 'Apagar o áudio e finalizar',
        perigo: true,
      })
      if (!ok) return
      await contingencia.descartarAudioDaConsulta(appointment.value.id)
    }
  } else if (escuta.ativa || escuta.texto.trim().length >= 20) {
    // Escuta ligada (ou texto ouvido ainda solto): primeiro vira sugestão, e o
    // médico revisa antes de fechar o prontuário.
    const novas = await organizarEscuta()
    if (novas !== 0) {
      abaLateral.value = 'ia'
      if (novas > 0)
        aviso.info(
          soapAutomatico.value
            ? 'A escuta foi encerrada e o SOAP foi completado. Revise o registro e finalize em seguida.'
            : 'A escuta foi encerrada. Revise as sugestões na aba IA e finalize em seguida.'
        )
      return
    }
  }
  if (!(await saveRecord())) return

  const semAssinatura = documents.value.filter((d) => d.status === 'awaiting_signature').length
  // Consulta de um pedido do bula: finaliza pelo pedido, com o desfecho (libera o honorário).
  if (pedidoBula.value?.vivo) {
    // O paciente pode ter entrado há instantes: confere antes de barrar.
    if (!pedidoBula.value.pedido?.pacienteEntrouEm) await pedidoBula.value.recarregar()
    if (!pedidoBula.value.pedido?.pacienteEntrouEm) {
      aviso.info('O paciente ainda não entrou na sala de vídeo. Se ele não aparecer, use "Paciente não apareceu".')
      return
    }
    const desfecho = await pedidoBula.value.pedirDesfecho(semAssinatura)
    if (!desfecho) return
    saving.value = true
    try {
      await pedidoBula.value.concluir(desfecho)
      // Concluir o pedido libera o honorário no servidor (o envio do Pix segue sozinho).
      await aposFinalizar('Atendimento finalizado. O honorário foi liberado.')
    } catch (e: any) {
      aviso.erro(mensagemErro(e, 'Não foi possível finalizar o atendimento.'))
      saving.value = false
    }
    return
  }
  const ok = await confirmar({
    titulo: 'Finalizar o atendimento?',
    mensagem: contingencia.estado.value === 'contingencia'
      ? 'Sem conexão: a consulta sai da fila deste computador agora e é finalizada no servidor quando a conexão voltar. Se algum trecho do prontuário precisar de conferência, ela espera por você.'
      : semAssinatura
        ? `${semAssinatura === 1 ? 'Há 1 documento' : `Há ${semAssinatura} documentos`} sem assinatura. Sem a assinatura digital, o paciente não consegue abrir o documento pelo link. Você pode assinar depois, em Documentos.`
        : 'A consulta passa para "Realizada" e sai da fila de hoje. O prontuário continua disponível na ficha do paciente.',
    confirmar: 'Finalizar atendimento',
  })
  if (!ok) return
  saving.value = true
  try {
    await apptsApi.update(appointment.value.id, { status: 'completed' })
    await aposFinalizar()
  } catch (e: any) {
    aviso.erro(mensagemErro(e, 'Não foi possível finalizar o atendimento.'))
    saving.value = false
  }
}

// Erro de ação aparece como aviso flutuante: fica visível em qualquer ponto
// da tela, sem tirar o médico do que está fazendo.
watch(error, (msg) => {
  if (!msg || !appointment.value) return
  aviso.erro(msg)
  error.value = null
})

/** O que da ficha importa na hora de atender e prescrever. */
const resumoPaciente = computed(() => {
  const p: any = appointment.value?.patient ?? {}
  const diagnosticos = Array.isArray(p.diagnoses)
    ? p.diagnoses.map((d: any) => [d.code, d.description].filter(Boolean).join(' ')).filter(Boolean).join('\n')
    : ''
  return [
    { rotulo: 'Alergias', valor: p.allergies, alerta: true },
    { rotulo: 'Medicamentos em uso', valor: p.medicationsInUse },
    { rotulo: 'Diagnósticos', valor: diagnosticos },
    { rotulo: 'Antecedentes clínicos', valor: p.clinicalHistory },
    { rotulo: 'Antecedentes cirúrgicos', valor: p.surgicalHistory },
    { rotulo: 'Antecedentes familiares', valor: p.familyHistory },
    { rotulo: 'Hábitos', valor: p.habits },
  ].filter((c) => typeof c.valor === 'string' && c.valor.trim()) as Array<{
    rotulo: string
    valor: string
    alerta?: boolean
  }>
})

// Receita controlada: "Receita · Azul (B)" e, embaixo, o medicamento (o título
// gravado é "<nome oficial do receituário> · <medicamento>", longo para a lateral).
function tituloDoDocumento(doc: Document): string {
  if (!doc.sncrTipo) return docTypeLabel(doc.type)
  return `Receita · ${ROTULO_CURTO_SNCR[doc.sncrTipo as keyof typeof ROTULO_CURTO_SNCR] ?? doc.sncrTipo}`
}
function medicamentoDoDocumento(doc: Document): string {
  const partes = (doc.title ?? '').split(' · ')
  return partes.length > 1 ? partes.slice(1).join(' · ') : ''
}

const generoLabel = (g: string | null | undefined) =>
  g === 'M' ? 'Masculino' : g === 'F' ? 'Feminino' : g === 'O' ? 'Outro' : ''

// --- Helpers de view ---
const docTypeLabel = (t: string) =>
  ({
    prescription: 'Receita',
    exam_request: 'Pedido de exame',
    medical_certificate: 'Atestado',
  } as any)[t] || t

const docTypeIcon = (t: string) => {
  switch (t) {
    case 'prescription':
      return 'M19.428 15.428a2 2 0 00-1.022-.547l-2.387-.477a6 6 0 00-3.86.517l-.318.158a6 6 0 01-3.86.517L6.05 15.21a2 2 0 00-1.806.547M8 4h8l-1 1v5.172a2 2 0 00.586 1.414l5 5c1.26 1.26.367 3.414-1.415 3.414H4.828c-1.782 0-2.674-2.154-1.414-3.414l5-5A2 2 0 009 10.172V5L8 4z'
    case 'exam_request':
      return 'M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z'
    default:
      return 'M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4'
  }
}

function addPrescriptionItem() {
  prescriptionItems.value.push(emptyPrescriptionItem())
}
function removePrescriptionItem(idx: number) {
  prescriptionItems.value.splice(idx, 1)
  versaoItens.value++
  if (prescriptionItems.value.length === 0) prescriptionItems.value.push(emptyPrescriptionItem())
}

const tabs = [
  { id: 'prontuario', label: 'Prontuário' },
  { id: 'prescription', label: 'Receita' },
  { id: 'exam_request', label: 'Exames' },
  { id: 'medical_certificate', label: 'Atestado' },
] as const

definePageMeta({ layout: false })
</script>

<template>
  <div v-if="loading" class="p-12 text-center text-slate-500">
    <p>Carregando consulta…</p>
    <p v-if="esperandoServidor" class="mt-2 text-[13px] text-amber-700" data-consulta-esperando>Sem conexão com o servidor agora. A tela tenta de novo sozinha.</p>
  </div>
  <!-- Só erro de carga troca a tela. Erro de ação (emitir, salvar) aparece no
       aviso dentro da consulta, sem tirar o médico do atendimento. -->
  <div v-else-if="!appointment" class="p-12 text-center">
    <p class="text-red-600 font-medium">{{ error || 'Consulta não encontrada' }}</p>
    <NuxtLink to="/agenda" class="mt-3 inline-block text-bula-600 hover:underline text-sm">
      Voltar para a agenda
    </NuxtLink>
  </div>

  <!-- Computador: a consulta ocupa a janela e cada coluna rola por dentro.
       Celular e tablet: a página rola inteira (o cabeçalho sai de cena e o
       teclado fica com mais tela) e a barra de abas gruda no topo. -->
  <div v-else class="flex flex-col min-h-screen lg:h-screen">
    <!-- Modo contingência: a consulta segue sem servidor, gravando neste computador. -->
    <ClientOnly><ContingenciaFaixa /></ClientOnly>
    <PapelImpressao v-if="papelNaTela" v-bind="papelNaTela" @fechar="fecharPapel" />
    <!-- Cabeçalho do paciente (dez/2026). No celular: voltar + nome numa linha,
         estado e ações na linha de baixo, ocupando a largura. -->
    <header class="bg-white border-b border-slate-200 px-3 py-2.5 sm:px-5 sm:py-3.5 flex flex-wrap items-center gap-x-3 gap-y-2.5 sm:gap-4 shrink-0">
      <BulaLogo variant="symbol" :height="30" class="hidden sm:block" />
      <NuxtLink
        to="/inicio"
        class="w-11 h-11 rounded-2xl border border-slate-200 text-slate-700 hover:bg-slate-50 flex items-center justify-center"
        :aria-label="emAtendimento ? 'Minimizar a consulta e ir para o início' : 'Voltar para o início'"
        :title="emAtendimento ? 'Minimizar a consulta' : 'Voltar para o início'"
      >
        <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>
      </NuxtLink>
      <div class="hidden sm:flex w-12 h-12 rounded-full bg-bula-100 text-bula-700 font-extrabold items-center justify-center shrink-0">
        {{ initials(appointment.patient?.fullName) }}
      </div>

      <div class="flex-1 min-w-0 basis-[calc(100%-56px)] sm:basis-auto sm:min-w-[220px] flex flex-col gap-1 sm:gap-1.5">
        <div class="flex flex-wrap items-baseline gap-x-2.5 min-w-0">
          <NuxtLink :to="`/pacientes/${appointment.patientId}`" class="max-w-full text-lg leading-tight sm:text-[22px] font-extrabold tracking-tight text-slate-900 hover:text-bula-700 truncate">
            {{ appointment.patient?.fullName }}
          </NuxtLink>
          <span class="text-[13px] sm:text-sm text-slate-600">
            <template v-if="ageFromBirthDate(appointment.patient?.birthDate || null)">{{ ageFromBirthDate(appointment.patient?.birthDate || null) }} anos · </template>
            <template v-if="appointment.patient?.gender">{{ generoLabel(appointment.patient?.gender) }} · </template>
            {{ appointment.insurance?.name || 'Particular' }}<template v-if="appointment.reason"> · {{ appointment.reason }}</template>
          </span>
        </div>
        <div class="flex flex-wrap gap-2">
          <span v-if="appointment.patient?.allergies" class="badge bg-bula-100 text-bula-700">Alergias: {{ appointment.patient.allergies }}</span>
          <span v-else class="badge bg-slate-100 text-slate-600">Sem alergias registradas</span>
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-2 sm:gap-2.5 w-full sm:w-auto">
        <!-- Largura fixa: o aviso troca ao sair do campo (Salvando… / Prontuário salvo) e,
             se mudasse de tamanho, empurraria os botões no meio do clique e o toque se perdia. -->
        <span class="inline-flex justify-end shrink-0 min-w-[9.5rem] text-[13px] whitespace-nowrap" aria-live="polite" data-estado-registro>
          <span v-if="reg.semServidor.value && !travado" class="font-semibold text-amber-700" title="O servidor não respondeu. O texto continua aqui e é salvo sozinho assim que ele voltar." data-registro-sem-servidor>Aguardando conexão</span>
          <span v-else-if="saving || reg.salvando.value" class="text-slate-600">Salvando…</span>
          <span v-else-if="travado" class="font-semibold text-slate-700">Prontuário finalizado</span>
          <span v-else-if="recordSaved && record && contingencia.estado.value === 'contingencia'" class="font-semibold text-amber-700" title="Sem conexão: o texto está guardado neste computador, cifrado, e vai para o servidor quando a conexão voltar." data-registro-local>Salvo neste computador</span>
          <span v-else-if="recordSaved && record" class="font-semibold text-emerald-700">Prontuário salvo</span>
        </span>
        <AssinaturaAtiva />
        <AjudaBotao topo />
        <button
          v-if="auth.isDoctor && !encerrada"
          type="button"
          class="btn-secondary max-sm:w-11 max-sm:!px-0"
          :class="videoAberto ? '!border-emerald-300 !bg-emerald-50 !text-emerald-800' : ''"
          :aria-pressed="videoAberto"
          title="Teleconsulta: abre a sala de vídeo e o link para o paciente"
          data-botao-video
          @click="videoAberto = !videoAberto"
        >
          <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="7" width="13" height="10" rx="2" /><path d="M16 11l5-3v8l-5-3z" /></svg>
          <span class="hidden sm:inline">Vídeo</span>
        </button>
        <button
          v-if="auth.isDoctor && !escuta.ativa && iaAtiva && podeOuvir && !encerrada && !travado"
          type="button"
          class="btn-secondary max-sm:w-11 max-sm:!px-0"
          :disabled="escuta.estado === 'pedindo' || organizandoEscuta"
          title="A IA ouve a consulta e preenche o SOAP. Avise o paciente."
          data-ouvir-ia
          @click="ouvirComIa"
        >
          <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></svg>
          <span class="hidden sm:inline">{{ escuta.estado === 'pedindo' ? 'Abrindo…' : 'Ouvir com IA' }}</span>
        </button>
        <button
          v-if="escuta.ativa"
          type="button"
          class="flex items-center gap-2 text-sm font-bold rounded-xl px-3.5 h-11 tabular-nums"
          :class="escuta.estado === 'ouvindo' ? 'text-red-700 bg-red-50 hover:bg-red-100' : 'text-slate-700 bg-slate-100 hover:bg-slate-200'"
          title="Abrir a escuta na aba IA"
          data-escuta-selo
          @click="abaLateral = 'ia'"
        >
          <span class="w-2 h-2 rounded-full" :class="escuta.estado === 'ouvindo' ? 'bg-red-600 animate-pulse' : 'bg-slate-400'" aria-hidden="true" />
          {{ escuta.estado === 'ouvindo' ? 'Ouvindo' : 'Escuta em pausa' }} · {{ relogioEscuta }}
        </button>

        <template v-if="emAtendimento">
          <span class="flex items-center gap-2 text-sm font-bold text-emerald-700 bg-emerald-50 rounded-xl px-3 sm:px-3.5 h-11 tabular-nums">
            <span class="w-2 h-2 rounded-full bg-emerald-700 animate-pulse" aria-hidden="true" />
            <span class="hidden sm:inline">Em atendimento ·</span> {{ elapsedTime }}
          </span>
          <button
            type="button"
            class="btn-secondary max-sm:w-11 max-sm:!px-0"
            title="A consulta continua aberta. Você volta pela barra no canto da tela."
            aria-label="Minimizar a consulta"
            @click="minimizar"
          >
            <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M5 19h14" /></svg>
            <span class="hidden sm:inline">Minimizar</span>
          </button>
          <button @click="finish" class="btn-primary flex-1 sm:flex-none" :disabled="saving">
            <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7" /></svg>
            Finalizar atendimento
          </button>
        </template>
        <template v-else-if="encerrada">
          <span class="flex items-center text-[13px] sm:text-sm font-bold text-slate-700 bg-slate-100 rounded-xl px-3 sm:px-3.5 min-h-[44px] py-1">
            {{ appointment.status === 'completed' ? 'Atendimento finalizado' : appointment.status === 'no_show' ? 'Paciente faltou' : 'Consulta cancelada' }}
            · {{ formatDateTimeBR(appointment.scheduledAt) }}
          </span>
          <NuxtLink to="/inicio" class="btn-secondary max-sm:flex-1">Voltar ao início</NuxtLink>
        </template>
        <template v-else>
          <span class="flex items-center text-[13px] sm:text-sm font-bold text-slate-700 bg-slate-100 rounded-xl px-3 sm:px-3.5 min-h-[44px] py-1">
            Agendada para {{ formatDateTimeBR(appointment.scheduledAt) }}
          </span>
          <button @click="iniciarAtendimento" class="btn-primary flex-1 sm:flex-none">Iniciar atendimento</button>
        </template>
      </div>
    </header>

    <!-- Em tela larga a consulta ocupa a janela, sem rolagem de página. Em tela
         estreita (tablet, celular) os blocos empilham e a página rola. -->
    <div class="flex-1 lg:min-h-0 grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_348px] lg:grid-rows-[minmax(0,1fr)] content-start bg-[#f6f7f9] lg:overflow-hidden">
      <main class="min-w-0 lg:min-h-0 flex flex-col">
        <RedePedidoConsulta v-if="auth.isDoctor" ref="pedidoBula" :consulta-id="appointment.id" @ausente="pacienteAusente" />
        <!-- A escuta ligou sozinha: o médico precisa avisar o paciente -->
        <div
          v-if="escuta.ativa && escutaSozinha && !lembreteVisto && !escuta.ouvindoChamada"
          class="shrink-0 bg-red-50 border-b border-red-200 px-4 lg:px-5 py-2.5 flex flex-wrap items-center gap-x-3 gap-y-2"
          role="status"
          data-escuta-lembrete
        >
          <span class="w-2 h-2 rounded-full bg-red-600 animate-pulse" aria-hidden="true" />
          <p class="flex-1 min-w-[12rem] text-[13.5px] leading-snug font-semibold text-red-900">A IA está ouvindo esta consulta. Avise o paciente de que a conversa é transcrita.</p>
          <button type="button" class="h-9 px-3 rounded-lg bg-white border border-red-300 text-red-800 text-[13px] font-bold hover:bg-red-100" data-lembrete-avisei @click="lembreteVisto = true">Já avisei</button>
          <button type="button" class="h-9 px-3 rounded-lg bg-white border border-slate-300 text-slate-700 text-[13px] font-bold hover:bg-slate-50" data-lembrete-parar @click="escuta.descartar()">O paciente não quer: parar</button>
        </div>
        <!-- Personalizar o modelo: nada do paciente muda aqui -->
        <div v-if="editando" class="shrink-0 bg-marinho-900 text-white px-4 lg:px-5 py-2.5 flex flex-wrap items-center gap-x-3 gap-y-2">
          <h2 class="text-[15px] font-extrabold">Personalizando o modelo</h2>
          <label class="flex items-center gap-2 text-[13px] text-marinho-100">
            Nome
            <input v-model="rascunhoModelo.nome" type="text" maxlength="80" class="h-9 w-48 rounded-lg border border-marinho-600 bg-marinho-700 px-3 text-sm font-semibold text-white placeholder:text-marinho-100" placeholder="Nome do modelo" />
          </label>
          <label class="flex items-center gap-2 text-[13px] text-white cursor-pointer">
            <input v-model="rascunhoModelo.padrao" type="checkbox" class="w-[17px] h-[17px] accent-white" />
            Usar como meu padrão
          </label>
          <span class="flex-1 min-w-[4px] text-[12.5px] leading-tight text-marinho-100"><span class="hidden min-[1700px]:inline">Mudar o modelo não altera nenhum prontuário já escrito.</span></span>
          <button v-if="rascunhoModelo.ref.startsWith('m:')" type="button" class="h-9 px-3 rounded-lg text-[13px] font-bold text-marinho-100 hover:text-white hover:bg-marinho-700" @click="apagarModelo">Apagar modelo</button>
          <button type="button" class="h-9 px-4 rounded-lg border border-marinho-100 text-[13.5px] font-bold text-white hover:bg-marinho-700" @click="descartarModelo">Descartar</button>
          <button type="button" class="h-9 px-4 rounded-lg bg-white text-[13.5px] font-extrabold text-marinho-900 hover:bg-marinho-50 disabled:opacity-60" :disabled="salvandoModelo" @click="salvarModelo">
            {{ salvandoModelo ? 'Salvando…' : 'Salvar modelo' }}
          </button>
        </div>

        <!-- Abas da consulta -->
        <div v-else class="shrink-0 bg-white border-b border-slate-200 px-3 lg:px-4 flex flex-wrap items-center gap-x-1 max-lg:sticky max-lg:top-0 max-lg:z-20">
          <div class="flex sm:flex-wrap gap-1 max-sm:w-full max-sm:-mx-3 max-sm:px-3 max-sm:overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="tablist" aria-label="Partes da consulta">
            <button
              v-for="tab in tabs"
              :key="tab.id"
              @click="activeTab = tab.id"
              role="tab"
              :aria-selected="activeTab === tab.id"
              class="shrink-0 whitespace-nowrap h-12 px-3 sm:px-3.5 text-[14.5px] border-b-[3px] sm:-mb-px transition"
              :class="
                activeTab === tab.id
                  ? 'border-bula-500 text-bula-700 font-extrabold'
                  : 'border-transparent text-slate-600 font-semibold hover:text-slate-900'
              "
            >
              {{ tab.label }}
            </button>
          </div>
          <span class="flex-1" />
          <div v-if="activeTab === 'prontuario'" class="flex flex-wrap items-center gap-2 py-1.5">
            <span v-if="!travado" class="hidden 2xl:inline text-[12.5px] text-slate-600">Alt + S, O, A, P pula entre os blocos · / abre suas frases</span>
            <button v-if="blocosDeOutroModelo && !travado" type="button" class="h-9 px-3 rounded-lg bg-amber-50 border border-amber-300 text-[12.5px] font-bold text-amber-900 hover:bg-amber-100" @click="soapAberto = true">
              {{ blocosDeOutroModelo === 1 ? '1 campo de outro modelo' : `${blocosDeOutroModelo} campos de outro modelo` }}
            </button>
            <button type="button" class="h-9 px-3 rounded-lg border border-slate-300 bg-white text-[13px] font-semibold text-slate-800 hover:bg-slate-50" @click="soapAberto = true">Ver como SOAP corrido</button>
            <template v-if="!travado && modelos">
              <label class="sr-only" for="modelo-prontuario">Modelo de prontuário</label>
              <select id="modelo-prontuario" :value="modeloAtual?.ref" class="h-9 max-w-[220px] rounded-lg border border-slate-300 bg-white px-2.5 text-[13px] font-semibold text-slate-900" @change="trocarModelo(($event.target as HTMLSelectElement).value)">
                <optgroup v-if="modelos.meus.length" label="Meus modelos">
                  <option v-for="m in modelos.meus" :key="m.ref" :value="m.ref">{{ m.nome }}{{ m.ref === modelos.padrao ? ' (padrão)' : '' }}</option>
                </optgroup>
                <optgroup label="Modelos prontos">
                  <option v-for="m in modelos.prontos" :key="m.ref" :value="m.ref">{{ m.nome }}{{ m.ref === modelos.padrao ? ' (padrão)' : '' }}</option>
                </optgroup>
              </select>
              <button v-if="modeloAtual && modeloAtual.ref !== modelos.padrao" type="button" class="h-9 px-3 rounded-lg text-[13px] font-bold text-bula-700 hover:bg-bula-50" @click="tornarPadrao">Tornar padrão</button>
              <button type="button" class="h-9 px-3.5 rounded-lg bg-marinho-900 text-[13px] font-bold text-white hover:bg-marinho-800" @click="personalizar">Personalizar</button>
            </template>
          </div>
        </div>

        <!-- Prontuário em blocos: ocupa a tela, sem rolagem de página -->
        <div v-if="activeTab === 'prontuario'" class="p-3.5 lg:p-4 lg:flex-1 lg:min-h-0 lg:overflow-y-auto">
          <div class="lg:h-full lg:min-h-[540px]">
            <ProntuarioGrade
              ref="grade"
              v-model:selecionado="blocoSelecionado"
              :estrutura="estruturaNaTela"
              :registro="reg"
              @update:estrutura="rascunhoModelo.estrutura = $event"
              :editando="editando"
              :anterior="anterior"
              :altura-da-ficha="appointment.patient?.heightCm ?? null"
              :adulto="pacienteAdulto"
              :biblioteca="modelos?.biblioteca ?? []"
              @aba="activeTab = $event"
              @retorno="marcarRetorno"
              @nova-frase="guardarFrase"
              @aviso="aviso.erro($event)"
            />
          </div>
        </div>

        <div v-else class="p-3.5 sm:p-4 lg:p-5 lg:flex-1 lg:min-h-0 lg:overflow-y-auto">
          <div class="card p-4 sm:p-5 lg:p-6">
            <!-- Receita -->
            <div v-if="activeTab === 'prescription'" class="space-y-3 max-w-6xl">
              <p class="text-sm text-slate-600">
                Busque o medicamento pelo nome ou escreva em texto livre. Ao emitir, a receita vai para a
                assinatura digital. Medicamento controlado sai em receita própria.
              </p>

              <PrescriptionItemEditor
                v-for="(item, idx) in prescriptionItems"
                :key="`${versaoItens}-${idx}`"
                v-model="prescriptionItems[idx]"
                :index="idx"
                @remove="removePrescriptionItem(idx)"
              />

              <div class="flex flex-col-reverse sm:flex-row gap-2">
                <button @click="addPrescriptionItem" type="button" class="btn-secondary">
                  + Adicionar medicamento
                </button>
                <button @click="emitPrescription" type="button" class="btn-primary" :disabled="saving">
                  {{ saving ? 'Emitindo…' : semConexao ? 'Imprimir para assinar à mão' : assinatura.ativa.value ? 'Emitir e assinar' : 'Emitir receita' }}
                </button>
              </div>
            </div>

            <!-- Exame -->
            <div v-else-if="activeTab === 'exam_request'" class="space-y-4 max-w-6xl">
              <p class="text-sm text-slate-600">
                Busque pelo nome, pela sigla ou pelo código TUSS, ou use um modelo seu. Ao emitir, o pedido vai para a assinatura digital.
              </p>

              <ExamesPedido v-model="examItems" />

              <div class="flex flex-col-reverse sm:flex-row gap-2">
                <p v-if="semConexao" class="text-[13px] text-amber-800 self-center" data-exames-sem-conexao>Sem conexão: o pedido de exames sai quando a conexão voltar.</p>
                <button @click="emitExam" type="button" class="btn-primary" :disabled="saving || semConexao">
                  {{ saving ? 'Emitindo…' : assinatura.ativa.value ? 'Emitir e assinar' : 'Emitir pedido' }}
                </button>
              </div>
            </div>

            <!-- Atestado -->
            <div v-else-if="activeTab === 'medical_certificate'" class="space-y-4 max-w-2xl">
              <p class="text-sm text-slate-600">
                Ao emitir, o atestado vai para a assinatura digital.
              </p>

              <div class="card p-5 space-y-4">
                <div>
                  <label class="label">Motivo (opcional)</label>
                  <input v-model="certificate.reason" type="text" maxlength="300" placeholder="Ex.: tratamento de saúde" class="input" />
                  <p class="text-xs text-slate-500 mt-1.5">
                    Diagnóstico e CID só entram no atestado com autorização do paciente (Resolução CFM 1.658/2002).
                  </p>
                </div>
                <div class="grid grid-cols-2 gap-3">
                  <div>
                    <label class="label">Dias de afastamento *</label>
                    <CampoNumero v-model="certificate.daysOff" :inteiros="3" :max="365" placeholder="1" class="input" />
                  </div>
                  <div>
                    <label class="label" for="atestado-cid">CID-10 (opcional)</label>
                    <CampoCid id="atestado-cid" v-model="certificate.cid" :sugeridos="reg.cids.value" />
                  </div>
                </div>
                <div>
                  <label class="label">Observações</label>
                  <textarea v-model="certificate.notes" rows="2" maxlength="500" placeholder="Texto que sai no atestado, abaixo do CID" class="input resize-none" />
                </div>
              </div>

              <button @click="emitCertificate" type="button" class="btn-primary max-sm:w-full" :disabled="saving">
                {{ saving ? 'Emitindo…' : semConexao ? 'Imprimir para assinar à mão' : assinatura.ativa.value ? 'Emitir e assinar' : 'Emitir atestado' }}
              </button>
            </div>
          </div>
        </div>
      </main>

      <!-- Coluna da direita: biblioteca (personalizando) ou Paciente | IA -->
      <aside class="lg:min-h-0 flex flex-col gap-3 p-3.5 pt-0 lg:p-4 lg:pl-0 lg:overflow-hidden">
        <ProntuarioBiblioteca
          v-if="editando"
          v-model:estrutura="rascunhoModelo.estrutura"
          v-model:selecionado="blocoSelecionado"
          :biblioteca="modelos?.biblioteca ?? []"
          :prontos="modelos?.prontos ?? []"
          @carregar-pronto="comecarDeUmPronto"
          @aviso="aviso.erro($event)"
        />
        <template v-else>
          <div class="shrink-0 grid grid-cols-2 gap-1 rounded-xl bg-slate-200 p-1" role="tablist" aria-label="Painel lateral">
            <button type="button" role="tab" :aria-selected="abaLateral === 'paciente'" class="h-9 rounded-lg text-[13.5px] font-bold transition-colors" :class="abaLateral === 'paciente' ? 'bg-white text-slate-900' : 'text-slate-700 hover:text-slate-900'" @click="abaLateral = 'paciente'">Paciente</button>
            <button type="button" role="tab" :aria-selected="abaLateral === 'ia'" class="h-9 rounded-lg text-[13.5px] font-bold transition-colors" :class="abaLateral === 'ia' ? 'bg-marinho-900 text-white' : 'text-slate-700 hover:text-slate-900'" @click="abaLateral = 'ia'">
              IA<template v-if="avisosIa"> · {{ avisosIa === 1 ? '1 aviso' : `${avisosIa} avisos` }}</template>
            </button>
          </div>

          <div v-show="abaLateral === 'paciente'" class="lg:flex-1 lg:min-h-0 lg:overflow-y-auto space-y-3 pr-0.5">
            <ProntuarioAdendos
              v-if="travado || appointment.status === 'completed'"
              :adendos="record?.adendos ?? []"
              :finalizado-em="record?.finalizadoEm ?? null"
              :pode-escrever="appointment.status === 'completed'"
              :enviar="reg.registrarAdendo"
            />
        <!-- Resumo clínico da ficha -->
        <section class="card p-[18px]">
          <div class="flex items-center justify-between mb-2.5">
            <h2 class="section-title">Resumo do paciente</h2>
            <NuxtLink :to="`/pacientes/${appointment.patientId}`" class="text-[13px] font-bold text-bula-700 hover:text-bula-800">
              Abrir ficha
            </NuxtLink>
          </div>
          <dl class="space-y-2.5 text-[13px] leading-snug">
            <div v-for="campo in resumoPaciente" :key="campo.rotulo">
              <dt class="font-semibold text-slate-500">{{ campo.rotulo }}</dt>
              <dd class="text-slate-900 whitespace-pre-line" :class="{ 'font-bold text-bula-700': campo.alerta }">{{ campo.valor }}</dd>
            </div>
            <p v-if="!resumoPaciente.length" class="text-slate-500">
              Ficha sem antecedentes, alergias ou medicamentos em uso registrados.
            </p>
          </dl>
        </section>

        <PacienteGanchos v-if="auth.isDoctor" :paciente-id="appointment.patientId" :versao="versaoGanchos" />

        <!-- Documentos emitidos -->
        <section v-if="documents.length" class="card p-[18px]">
          <div class="flex items-center justify-between gap-3 mb-3">
            <h2 class="section-title">Documentos ({{ documents.length }})</h2>
            <button
              v-if="documents.some((d) => d.status === 'awaiting_signature')"
              type="button"
              @click="openSignature(documents.filter((d) => d.status === 'awaiting_signature').map((d) => d.id))"
              class="text-[13px] font-bold text-bula-700 hover:text-bula-800 whitespace-nowrap"
            >
              Assinar todos
            </button>
          </div>
          <div class="space-y-2.5">
            <div
              v-for="doc in documents"
              :key="doc.id"
              class="p-3 bg-white rounded-2xl border border-slate-200"
            >
              <div class="flex items-start gap-2">
                <svg class="w-4 h-4 mt-0.5 text-bula-500 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" :d="docTypeIcon(doc.type)" />
                </svg>
                <div class="flex-1 min-w-0">
                  <p class="text-sm font-bold text-slate-900 leading-snug">
                    {{ tituloDoDocumento(doc) }}
                  </p>
                  <p v-if="doc.sncrTipo" class="text-xs text-slate-600 mt-0.5 leading-snug">
                    {{ medicamentoDoDocumento(doc) }}
                    <span class="block font-semibold text-slate-800">
                      {{ doc.sncrNumero ? `N.º ${doc.sncrNumero}` : 'Sem número do SNCR (transição)' }}
                      <span v-if="doc.sncrAmbiente === 'hmg'" class="text-amber-700"> · treinamento</span>
                    </span>
                  </p>
                  <div class="flex flex-wrap gap-1.5 mt-1.5">
                    <span class="badge" :class="docStatusColor(doc.status)">
                      {{ docStatusLabel(doc.status) }}
                    </span>
                    <EnvioWhatsappSelo v-if="doc.whatsapp" :envio="doc.whatsapp" />
                  </div>
                </div>
                <button
                  type="button"
                  @click="cancelDocument(doc)"
                  class="w-7 h-7 -mr-1 -mt-1 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 flex items-center justify-center shrink-0"
                  title="Cancelar documento"
                  aria-label="Cancelar documento"
                >
                  <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
              <div class="flex items-center gap-2 mt-2.5">
                <button
                  @click="openPdf(doc)"
                  type="button"
                  class="flex-1 text-center text-[13px] font-bold text-slate-800 bg-white border border-slate-300 rounded-lg px-2 h-9 hover:bg-slate-50"
                >
                  Ver PDF
                </button>
                <button
                  v-if="doc.status === 'awaiting_signature'"
                  type="button"
                  @click="openSignature([doc.id])"
                  :disabled="assinatura.assinando.value"
                  class="flex-1 text-[13px] font-bold text-white bg-bula-500 rounded-lg px-2 h-9 hover:bg-bula-600 disabled:opacity-60"
                >
                  {{ assinatura.assinando.value ? 'Assinando…' : 'Assinar' }}
                </button>
                <button
                  v-if="doc.status === 'signed' || doc.status === 'delivered'"
                  type="button"
                  @click="sendWhatsApp(doc)"
                  :disabled="sendingWa === doc.id"
                  class="flex-1 text-[13px] font-bold text-emerald-800 bg-emerald-50 rounded-lg px-2 h-9 hover:bg-emerald-100 disabled:opacity-50"
                >
                  {{ sendingWa === doc.id ? 'Enviando…' : doc.whatsapp ? 'Reenviar' : 'Enviar' }}
                </button>
              </div>
            </div>
          </div>
        </section>

        <!-- Histórico de consultas anteriores -->
        <section class="card p-[18px]">
          <h2 class="section-title mb-3">Consultas anteriores</h2>
          <PatientHistoryList
            v-if="appointment?.patientId"
            :patient-id="appointment.patientId"
            :exclude-appointment-id="Number(route.params.id)"
            :limit="10"
            somente-passadas
          />
        </section>
          </div>

          <div v-show="abaLateral === 'ia'" class="lg:flex-1 lg:min-h-0">
            <ProntuarioPainelIa
              :consulta-id="appointment.id"
              :rascunho="rascunhoDaReceita"
              :versao-documentos="versaoDocumentos"
              :encerrada="encerrada || travado"
              :visivel="abaLateral === 'ia'"
              :especialidade="especialidadeDoMedico"
              :antes-de-pedir="saveRecord"
              :aplicar="aplicarSugestao"
              :escuta="escuta"
              :organizar-escuta="organizarEscuta"
              :organizando-escuta="organizandoEscuta"
              :soap-atualizado-em="soapAtualizadoEm"
              :versao-ia="versaoIa"
              :soap-automatico="soapAutomatico"
              :preferencias="prefsIa"
              :ganchos-disponiveis="ganchosDisponiveis"
              @soap-automatico="alternarSoapAutomatico"
              @escuta-automatica="alternarEscutaAutomatica"
              @ganchos="salvarPreferenciaIa({ ganchos: $event })"
              @avisos="avisosIa = $event"
              @alerta="abaLateral = 'ia'"
              @abrir-receita="activeTab = 'prescription'"
            />
          </div>
        </template>
      </aside>
    </div>

    <SalaVideo
      v-if="videoAberto && appointment && !encerrada"
      :consulta-id="appointment.id"
      :do-bula="!!pedidoBula?.pedido"
      @fonte="aoMudarFonte($event)"
      @fechar="videoAberto = false"
    />

    <!-- O registro lido como SOAP corrido -->
    <Modal :open="soapAberto" title="Prontuário como SOAP corrido" size="lg" @close="soapAberto = false">
      <p class="text-[13px] text-slate-600 mb-4">Cada bloco aparece debaixo da sua letra, na ordem S, O, A, P. É assim que o registro é lido fora desta tela.</p>
      <ProntuarioSoapCorrido :registro="registroNaTela" :adendos="record?.adendos" />
    </Modal>

    <AppointmentModal
      :open="!!retorno"
      :initial-slot="retorno"
      :initial-patient="appointment.patient ? { id: appointment.patientId, fullName: appointment.patient.fullName } : null"
      @close="retorno = null"
      @saved="retornoMarcado"
    />

    <SignatureModal
      :open="sigModalOpen"
      :document-ids="sigDocumentIds"
      :default-provider="appointment?.doctor?.signatureProvider ?? 'vidaas'"
      :motivo="sigMotivo"
      @close="sigModalOpen = false"
      @signed="onSigned"
    />
    <EnviarDocumentoModal :open="!!envio" :dados="envio" @close="envio = null" @atualizado="envioAtualizado" />

    <PatientEditModal
      :open="cadastroAberto"
      :patient-id="appointment?.patientId ?? null"
      :faltas="cadastroFaltas"
      texto-salvar="Salvar e emitir a receita"
      @close="cadastroAberto = false"
      @saved="aoSalvarCadastro"
    />
  </div>
</template>

<style scoped>
.fade-enter-active,
.fade-leave-active {
  transition: opacity 200ms ease;
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}
</style>
