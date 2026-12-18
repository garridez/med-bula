<script setup lang="ts">
import { useApi } from '~/composables/useApi'
import { useSignature } from '~/composables/useSignature'
import {
  useMedicalRecords,
  type MedicalRecord,
  type Vitals,
} from '~/composables/useMedicalRecords'
import {
  useDocuments,
  type Document,
  type PrescriptionItem,
  type ExamItem,
} from '~/composables/useDocuments'
import { useAppointments, type Appointment } from '~/composables/useAppointments'
import { formatDateTimeBR, ageFromBirthDate, initials } from '~/utils/format'
import { mensagemErro } from '~/utils/erros'
import type { Patient } from '~/composables/usePatients'
import { ROTULO_CURTO_SNCR } from '~/utils/sncr'
import type { DadosEnvio } from '~/components/EnviarDocumentoModal.vue'
import type { EnvioWhatsApp } from '~/composables/useDocuments'

const route = useRoute()
const api = useApi()
const recordsApi = useMedicalRecords()
const docsApi = useDocuments()
const apptsApi = useAppointments()
const confirmar = useConfirmar()
const aviso = useAviso()
const atendimento = useAtendimento()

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
  } catch (e: any) {
    aviso.erro(mensagemErro(e, 'Não foi possível iniciar o atendimento.'))
  }
}

// Prontuário
const record = ref<MedicalRecord | null>(null)
const soap = reactive({
  subjective: '',
  objective: '',
  assessment: '',
  plan: '',
  notes: '',
})
const vitals = reactive<Vitals>({
  bp: '',
  hr: undefined,
  rr: undefined,
  temp: undefined,
  spo2: undefined,
  weight: undefined,
  height: undefined,
})
const recordSaved = ref(false)

// Documentos
const documents = ref<Document[]>([])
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
    signed: 'Assinado',
    delivered: 'Entregue',
    cancelled: 'Cancelado',
  } as any)[s] || s

const docStatusColor = (s: string) =>
  ({
    draft: 'bg-slate-100 text-slate-700',
    awaiting_signature: 'bg-amber-50 text-amber-700',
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
const examItems = ref<ExamItem[]>([{ name: '', notes: '' }])

// ---- Certificate form state ----
const certificate = reactive({
  reason: '',
  daysOff: 1 as number | null,
  cid: '',
  notes: '',
})

// --- Load appointment + record + documents ---
async function loadAll() {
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

    // Existing record (if any)
    const recordsRes = await recordsApi.listByAppointment(appointmentId.value)
    if (recordsRes.data.length > 0) {
      record.value = recordsRes.data[0]
      soap.subjective = record.value.subjective ?? ''
      soap.objective = record.value.objective ?? ''
      soap.assessment = record.value.assessment ?? ''
      soap.plan = record.value.plan ?? ''
      soap.notes = record.value.notes ?? ''
      Object.assign(vitals, record.value.vitals ?? {})
      recordSaved.value = true
    }

    // Existing documents
    const docsRes = await docsApi.listByAppointment(appointmentId.value)
    documents.value = docsRes.data.filter(
      (d: any) => d.appointmentId === appointmentId.value
    )
    restaurarRascunho()
  } catch (e: any) {
    error.value = mensagemErro(e, 'Erro ao carregar consulta')
  } finally {
    loading.value = false
  }
}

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

// --- Save record ---
async function saveRecord(): Promise<boolean> {
  if (!appointment.value) return false
  saving.value = true
  error.value = null
  try {
    const res = await recordsApi.upsert({
      patientId: appointment.value.patientId,
      appointmentId: appointment.value.id,
      subjective: soap.subjective || null,
      objective: soap.objective || null,
      assessment: soap.assessment || null,
      plan: soap.plan || null,
      notes: soap.notes || null,
      vitals: hasAnyVital() ? cleanVitals() : null,
    })
    record.value = res.data
    recordSaved.value = true
    return true
  } catch (e: any) {
    error.value = mensagemErro(e, 'Não foi possível salvar o prontuário. Confira a conexão.')
    return false
  } finally {
    saving.value = false
  }
}

function hasAnyVital() {
  return Object.values(vitals).some((v) => v !== '' && v !== undefined && v !== null)
}
function cleanVitals(): Vitals {
  const c: Vitals = {}
  if (vitals.bp) c.bp = vitals.bp
  if (vitals.hr !== undefined && vitals.hr !== null) c.hr = Number(vitals.hr)
  if (vitals.rr !== undefined && vitals.rr !== null) c.rr = Number(vitals.rr)
  if (vitals.temp !== undefined && vitals.temp !== null) c.temp = Number(vitals.temp)
  if (vitals.spo2 !== undefined && vitals.spo2 !== null) c.spo2 = Number(vitals.spo2)
  if (vitals.weight !== undefined && vitals.weight !== null) c.weight = Number(vitals.weight)
  if (vitals.height !== undefined && vitals.height !== null) c.height = Number(vitals.height)
  return c
}

// --- Auto-save record on field blur (debounced) ---
let saveTimer: any = null
watch([soap, vitals], () => {
  if (loading.value) return
  recordSaved.value = false
  clearTimeout(saveTimer)
  saveTimer = setTimeout(saveRecord, 1500)
}, { deep: true })

/** Salva já o que estiver pendente no prontuário (sem esperar o intervalo). */
function salvarPendente() {
  if (loading.value || !appointment.value || recordSaved.value) return
  clearTimeout(saveTimer)
  void saveRecord()
}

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
  atendimento.guardarRascunho(appointment.value.id, {
    aba: activeTab.value,
    itens: JSON.parse(JSON.stringify(prescriptionItems.value)),
    exames: JSON.parse(JSON.stringify(examItems.value)),
    atestado: { ...certificate },
  } satisfies Rascunho)
}

function restaurarRascunho() {
  if (!appointment.value || !emAtendimento.value) return
  const r = atendimento.pegarRascunho<Rascunho>(appointment.value.id)
  if (!r) return
  if (r.itens?.length) {
    prescriptionItems.value = r.itens
    versaoItens.value++
  }
  if (r.exames?.length) examItems.value = r.exames
  Object.assign(certificate, r.atestado ?? {})
  activeTab.value = r.aba ?? 'prontuario'
}

async function minimizar() {
  await navigateTo('/inicio')
}

function aoEsconderTela() {
  if (document.visibilityState === 'hidden') salvarPendente()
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

async function emitExam() {
  if (!appointment.value) return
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
    examItems.value = [{ name: '', notes: '' }]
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

// --- Finalizar o atendimento ---
async function finish() {
  if (!appointment.value) return
  clearTimeout(saveTimer)
  if (!recordSaved.value && !(await saveRecord())) return

  const semAssinatura = documents.value.filter((d) => d.status === 'awaiting_signature').length
  const ok = await confirmar({
    titulo: 'Finalizar o atendimento?',
    mensagem: semAssinatura
      ? `${semAssinatura === 1 ? 'Há 1 documento' : `Há ${semAssinatura} documentos`} sem assinatura. Sem a assinatura digital, o paciente não consegue abrir o documento pelo link. Você pode assinar depois, em Documentos.`
      : 'A consulta passa para "Realizada" e sai da fila de hoje. O prontuário continua disponível na ficha do paciente.',
    confirmar: 'Finalizar atendimento',
  })
  if (!ok) return
  saving.value = true
  try {
    await apptsApi.update(appointment.value.id, { status: 'completed' })
    appointment.value.status = 'completed'
    atendimento.limparRascunho(appointment.value.id)
    try {
      localStorage.removeItem(chaveInicio(appointment.value.id))
    } catch {
      /* segue */
    }
    aviso.sucesso('Atendimento finalizado.')
    await navigateTo('/inicio')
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
function addExamItem() {
  examItems.value.push({ name: '', notes: '' })
}
function removeExamItem(idx: number) {
  examItems.value.splice(idx, 1)
  if (examItems.value.length === 0) examItems.value.push({ name: '', notes: '' })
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
  <div v-if="loading" class="p-12 text-center text-slate-500">Carregando consulta…</div>
  <!-- Só erro de carga troca a tela. Erro de ação (emitir, salvar) aparece no
       aviso dentro da consulta, sem tirar o médico do atendimento. -->
  <div v-else-if="!appointment" class="p-12 text-center">
    <p class="text-red-600 font-medium">{{ error || 'Consulta não encontrada' }}</p>
    <NuxtLink to="/agenda" class="mt-3 inline-block text-bula-600 hover:underline text-sm">
      Voltar para a agenda
    </NuxtLink>
  </div>

  <div v-else class="flex flex-col h-screen">
    <!-- Cabeçalho do paciente (dez/2026) -->
    <header class="bg-white border-b border-slate-200 px-5 py-3.5 flex flex-wrap items-center gap-4 shrink-0">
      <BulaLogo variant="symbol" :height="30" class="hidden sm:block" />
      <NuxtLink
        to="/inicio"
        class="w-11 h-11 rounded-2xl border border-slate-200 text-slate-700 hover:bg-slate-50 flex items-center justify-center"
        :aria-label="emAtendimento ? 'Minimizar a consulta e ir para o início' : 'Voltar para o início'"
        :title="emAtendimento ? 'Minimizar a consulta' : 'Voltar para o início'"
      >
        <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>
      </NuxtLink>
      <div class="w-12 h-12 rounded-full bg-bula-100 text-bula-700 font-extrabold flex items-center justify-center shrink-0">
        {{ initials(appointment.patient?.fullName) }}
      </div>

      <div class="flex-1 min-w-[220px] flex flex-col gap-1.5">
        <div class="flex flex-wrap items-baseline gap-x-2.5">
          <NuxtLink :to="`/pacientes/${appointment.patientId}`" class="text-[22px] font-extrabold tracking-tight text-slate-900 hover:text-bula-700 truncate">
            {{ appointment.patient?.fullName }}
          </NuxtLink>
          <span class="text-sm text-slate-600">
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

      <div class="flex flex-wrap items-center gap-2.5">
        <span v-if="saving" class="text-[13px] text-slate-500">Salvando…</span>
        <span v-else-if="recordSaved" class="text-[13px] font-semibold text-emerald-700">Prontuário salvo</span>
        <AssinaturaAtiva />

        <template v-if="emAtendimento">
          <span class="flex items-center gap-2 text-sm font-bold text-emerald-700 bg-emerald-50 rounded-xl px-3.5 h-11 tabular-nums">
            <span class="w-2 h-2 rounded-full bg-emerald-700 animate-pulse" aria-hidden="true" />
            Em atendimento · {{ elapsedTime }}
          </span>
          <button
            type="button"
            class="btn-secondary"
            title="A consulta continua aberta. Você volta pela barra no canto da tela."
            @click="minimizar"
          >
            <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M5 19h14" /></svg>
            Minimizar
          </button>
          <button @click="finish" class="btn-primary" :disabled="saving">
            <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7" /></svg>
            Finalizar atendimento
          </button>
        </template>
        <template v-else-if="encerrada">
          <span class="flex items-center text-sm font-bold text-slate-700 bg-slate-100 rounded-xl px-3.5 h-11">
            {{ appointment.status === 'completed' ? 'Atendimento finalizado' : appointment.status === 'no_show' ? 'Paciente faltou' : 'Consulta cancelada' }}
            · {{ formatDateTimeBR(appointment.scheduledAt) }}
          </span>
          <NuxtLink to="/inicio" class="btn-secondary">Voltar ao início</NuxtLink>
        </template>
        <template v-else>
          <span class="flex items-center text-sm font-bold text-slate-700 bg-slate-100 rounded-xl px-3.5 h-11">
            Agendada para {{ formatDateTimeBR(appointment.scheduledAt) }}
          </span>
          <button @click="iniciarAtendimento" class="btn-primary">Iniciar atendimento</button>
        </template>
      </div>
    </header>

    <div class="flex-1 grid grid-cols-1 lg:grid-cols-[320px_1fr] overflow-hidden bg-[#f6f7f9]">
      <!-- Sidebar: paciente + sinais vitais + histórico -->
      <aside class="overflow-y-auto p-5 space-y-4 lg:border-r lg:border-slate-200">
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

        <!-- Sinais vitais -->
        <section class="card p-[18px]">
          <h2 class="section-title mb-3">Sinais vitais</h2>
          <div class="space-y-2">
            <div class="grid grid-cols-2 gap-2">
              <div>
                <label class="block text-xs font-semibold text-slate-600 mb-1">PA (mmHg)</label>
                <input v-model="vitals.bp" v-mask="'pa'" type="text" placeholder="120/80" class="input !py-2 font-bold placeholder:font-normal" />
              </div>
              <div>
                <label class="block text-xs font-semibold text-slate-600 mb-1">FC (bpm)</label>
                <CampoNumero v-model="vitals.hr" :inteiros="3" :max="300" placeholder="72" class="input !py-2 font-bold placeholder:font-normal" />
              </div>
              <div>
                <label class="block text-xs font-semibold text-slate-600 mb-1">FR (irpm)</label>
                <CampoNumero v-model="vitals.rr" :inteiros="2" :max="80" placeholder="16" class="input !py-2 font-bold placeholder:font-normal" />
              </div>
              <div>
                <label class="block text-xs font-semibold text-slate-600 mb-1">Temp (°C)</label>
                <CampoNumero v-model="vitals.temp" :casas="1" :inteiros="2" :max="45" placeholder="36,5" class="input !py-2 font-bold placeholder:font-normal" />
              </div>
              <div>
                <label class="block text-xs font-semibold text-slate-600 mb-1">SpO₂ (%)</label>
                <CampoNumero v-model="vitals.spo2" :inteiros="3" :max="100" placeholder="98" class="input !py-2 font-bold placeholder:font-normal" />
              </div>
              <div>
                <label class="block text-xs font-semibold text-slate-600 mb-1">Peso (kg)</label>
                <CampoNumero v-model="vitals.weight" :casas="2" :inteiros="3" :max="500" placeholder="70,5" class="input !py-2 font-bold placeholder:font-normal" />
              </div>
            </div>
          </div>
        </section>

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
      </aside>

      <!-- Main content -->
      <main class="overflow-y-auto p-5">
        <div class="card">
        <!-- Tabs -->
        <div class="flex flex-wrap gap-1 border-b border-slate-200 px-3 pt-2" role="tablist" aria-label="Partes da consulta">
          <button
            v-for="tab in tabs"
            :key="tab.id"
            @click="activeTab = tab.id"
            role="tab"
            :aria-selected="activeTab === tab.id"
            class="h-11 px-4 text-[14.5px] border-b-[2.5px] -mb-px transition"
            :class="
              activeTab === tab.id
                ? 'border-bula-500 text-bula-700 font-extrabold'
                : 'border-transparent text-slate-600 font-semibold hover:text-slate-900'
            "
          >
            {{ tab.label }}
          </button>
        </div>

        <div class="p-5 lg:p-6">
        <Transition name="fade" mode="out-in">
          <div :key="activeTab">
            <!-- Prontuário SOAP -->
            <div v-if="activeTab === 'prontuario'" class="space-y-4 max-w-6xl">
              <div>
                <label class="flex items-center gap-2.5 mb-2">
                  <span class="w-[26px] h-[26px] rounded-lg bg-marinho-900 text-white text-[13px] font-extrabold flex items-center justify-center" aria-hidden="true">S</span>
                  <span class="text-[14.5px] font-extrabold text-slate-900">Subjetivo</span>
                  <span class="text-[13px] text-slate-500">queixas, sintomas relatados</span>
                </label>
                <textarea v-model="soap.subjective" rows="3" class="input resize-y leading-relaxed" placeholder="Paciente refere…" />
              </div>
              <div>
                <label class="flex items-center gap-2.5 mb-2">
                  <span class="w-[26px] h-[26px] rounded-lg bg-marinho-900 text-white text-[13px] font-extrabold flex items-center justify-center" aria-hidden="true">O</span>
                  <span class="text-[14.5px] font-extrabold text-slate-900">Objetivo</span>
                  <span class="text-[13px] text-slate-500">exame físico, sinais clínicos</span>
                </label>
                <textarea v-model="soap.objective" rows="3" class="input resize-y leading-relaxed" placeholder="Ao exame: bom estado geral, …" />
              </div>
              <div>
                <label class="flex items-center gap-2.5 mb-2">
                  <span class="w-[26px] h-[26px] rounded-lg bg-marinho-900 text-white text-[13px] font-extrabold flex items-center justify-center" aria-hidden="true">A</span>
                  <span class="text-[14.5px] font-extrabold text-slate-900">Avaliação</span>
                  <span class="text-[13px] text-slate-500">hipótese diagnóstica</span>
                </label>
                <textarea v-model="soap.assessment" rows="2" class="input resize-y leading-relaxed" placeholder="Hipótese: …" />
              </div>
              <div>
                <label class="flex items-center gap-2.5 mb-2">
                  <span class="w-[26px] h-[26px] rounded-lg bg-marinho-900 text-white text-[13px] font-extrabold flex items-center justify-center" aria-hidden="true">P</span>
                  <span class="text-[14.5px] font-extrabold text-slate-900">Plano</span>
                  <span class="text-[13px] text-slate-500">conduta, tratamento, retorno</span>
                </label>
                <textarea v-model="soap.plan" rows="3" class="input resize-y leading-relaxed" placeholder="Solicitar exames, prescrever…" />
              </div>
              <div>
                <label class="label">Observações</label>
                <textarea v-model="soap.notes" rows="2" class="input resize-y leading-relaxed" placeholder="Anotações que não entram nos campos acima" />
              </div>
              <p class="text-xs text-slate-500">
                O prontuário é salvo automaticamente enquanto você escreve.
              </p>
            </div>

            <!-- Receita -->
            <div v-else-if="activeTab === 'prescription'" class="space-y-3 max-w-6xl">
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

              <div class="flex gap-2">
                <button @click="addPrescriptionItem" type="button" class="btn-secondary">
                  + Adicionar medicamento
                </button>
                <button @click="emitPrescription" type="button" class="btn-primary" :disabled="saving">
                  {{ saving ? 'Emitindo…' : assinatura.ativa.value ? 'Emitir e assinar' : 'Emitir receita' }}
                </button>
              </div>
            </div>

            <!-- Exame -->
            <div v-else-if="activeTab === 'exam_request'" class="space-y-4 max-w-6xl">
              <p class="text-sm text-slate-600">
                Liste os exames. Ao emitir, o pedido vai para a assinatura digital.
              </p>

              <div
                v-for="(item, idx) in examItems"
                :key="idx"
                class="card p-4 space-y-3"
              >
                <div class="flex items-center justify-between">
                  <span class="text-xs font-semibold text-slate-500 uppercase">
                    Exame {{ idx + 1 }}
                  </span>
                  <button
                    v-if="examItems.length > 1"
                    @click="removeExamItem(idx)"
                    type="button"
                    aria-label="Remover exame"
                    class="text-slate-400 hover:text-red-600"
                  >
                    <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                      <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                </div>
                <input v-model="item.name" type="text" maxlength="200" placeholder="Nome do exame (Hemograma completo, TSH…)" class="input" />
                <textarea v-model="item.notes" rows="2" maxlength="500" placeholder="Indicação clínica ou orientações (opcional)" class="input resize-none" />
              </div>

              <div class="flex gap-2">
                <button @click="addExamItem" type="button" class="btn-secondary">
                  + Adicionar exame
                </button>
                <button @click="emitExam" type="button" class="btn-primary" :disabled="saving">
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
                    <label class="label">CID-10 (opcional)</label>
                    <input v-model="certificate.cid" v-mask="'cid'" type="text" placeholder="J11" class="input uppercase" />
                  </div>
                </div>
                <div>
                  <label class="label">Observações</label>
                  <textarea v-model="certificate.notes" rows="2" maxlength="500" placeholder="Texto que sai no atestado, abaixo do CID" class="input resize-none" />
                </div>
              </div>

              <button @click="emitCertificate" type="button" class="btn-primary" :disabled="saving">
                {{ saving ? 'Emitindo…' : assinatura.ativa.value ? 'Emitir e assinar' : 'Emitir atestado' }}
              </button>
            </div>
          </div>
        </Transition>

        </div>
        </div>
      </main>
    </div>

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
