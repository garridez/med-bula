<script setup lang="ts">
import { usePatients, type Patient, type PatientDiagnosis } from '~/composables/usePatients'
import { useAppointments } from '~/composables/useAppointments'
import { useDocuments } from '~/composables/useDocuments'
import { useAuthStore } from '~/stores/auth'
import { maskCPF, maskPhone, initials, diaRelativo, plural } from '~/utils/format'

definePageMeta({ layout: 'default' })

const SEXO: Record<string, string> = { M: 'Masculino', F: 'Feminino', O: 'Outro' }

const route = useRoute()
const auth = useAuthStore()
const patientsApi = usePatients()
const apptsApi = useAppointments()
const docsApi = useDocuments()

interface AppointmentLite {
  id: number
  scheduledAt: string
  status: string
  doctorId: number
}
interface DocLite {
  id: string
  type: string
  status: string
  appointmentId: number | null
  createdAt: string
}

const patient = ref<Patient | null>(null)
// Editar nome, CPF, nascimento, telefone e endereço sem voltar para a lista.
const editando = ref(false)
async function aoSalvarCadastro() {
  editando.value = false
  useAviso().sucesso('Cadastro do paciente salvo.')
  await load()
}
const appointments = ref<AppointmentLite[]>([])
const allDocs = ref<DocLite[]>([])
const loading = ref(true)
const error = ref('')

const activeTab = ref<'resumo' | 'timeline' | 'documentos' | 'emitir'>('resumo')

const canSeeClinical = computed(
  () => auth.isDoctor || auth.isAdmin || auth.isSuperAdmin
)
const canEditClinical = computed(
  () => auth.isDoctor || auth.isAdmin || auth.isSuperAdmin
)
const canIssueDoc = computed(() => auth.isDoctor)

const patientId = computed(() => Number(route.params.id))

async function load() {
  loading.value = true
  error.value = ''
  try {
    const pRes = await patientsApi.get(patientId.value)
    patient.value = pRes.data
    // Carregamentos opcionais (não bloqueiam render se falhar)
    try {
      const aRes: any = await apptsApi.list({ patientId: patientId.value })
      appointments.value = aRes.data ?? []
    } catch (e) {
      console.warn('Falha ao carregar consultas:', e)
    }
    try {
      const dRes: any = await docsApi.listByPatient(patientId.value)
      allDocs.value = dRes.data ?? []
    } catch (e) {
      console.warn('Falha ao carregar documentos:', e)
    }
  } catch (e: any) {
    error.value = mensagemErro(e, 'Erro ao carregar paciente')
    console.error('Erro Patient360:', e)
  } finally {
    loading.value = false
  }
}

onMounted(load)

// KPIs
const totalAppointments = computed(() => appointments.value.length)

const nextAppointment = computed(() => {
  const now = Date.now()
  return appointments.value
    .filter((a) => new Date(a.scheduledAt).getTime() > now && a.status !== 'cancelled')
    .sort(
      (a, b) =>
        new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime()
    )[0]
})

const lastAppointment = computed(() => {
  const now = Date.now()
  return appointments.value
    .filter(
      (a) => new Date(a.scheduledAt).getTime() <= now && a.status === 'completed'
    )
    .sort(
      (a, b) =>
        new Date(b.scheduledAt).getTime() - new Date(a.scheduledAt).getTime()
    )[0]
})

const docCounts = computed(() => {
  const c = { prescription: 0, exam_request: 0, medical_certificate: 0 }
  for (const d of allDocs.value) {
    if (d.type in c) (c as any)[d.type]++
  }
  return c
})

const totalDocs = computed(
  () =>
    docCounts.value.prescription +
    docCounts.value.exam_request +
    docCounts.value.medical_certificate
)

// Save callbacks (one per field, fixa ref pra evitar gambis no template)
async function saveClinicalHistory(v: string | null) {
  return savePatientField('clinicalHistory' as any, v)
}
async function saveSurgicalHistory(v: string | null) {
  return savePatientField('surgicalHistory' as any, v)
}
async function saveFamilyHistory(v: string | null) {
  return savePatientField('familyHistory' as any, v)
}
async function saveHabits(v: string | null) {
  return savePatientField('habits' as any, v)
}
async function saveAllergies(v: string | null) {
  return savePatientField('allergies' as any, v)
}
async function saveMedicationsInUse(v: string | null) {
  return savePatientField('medicationsInUse' as any, v)
}
async function savePatientField(field: string, value: any) {
  if (!patient.value) return
  await patientsApi.update(patient.value.id, { [field]: value } as any)
  ;(patient.value as any)[field] = value
}

async function saveDiagnoses(next: PatientDiagnosis[]) {
  await savePatientField('diagnoses', next)
}

function onDocCreated(doc: any) {
  allDocs.value.unshift(doc)
}

// ---------- Iniciar / Marcar consulta ----------
const showApptModal = ref(false)
const starting = ref(false)

const canBookAppointment = computed(
  () => auth.isDoctor || auth.isSecretary || auth.isAdmin
)
const canStartConsultation = computed(() => auth.isDoctor)

/** Com `tele`, a consulta abre já com a sala de vídeo (link para o paciente). */
async function iniciarConsulta(tele = false) {
  if (!patient.value || !auth.user) return
  const destino = (id: number) => `/consulta/${id}${tele ? '?video=1' : ''}`
  // Já há consulta deste paciente hoje (agendada ou em atendimento)? Abre
  // essa, em vez de criar outra e deixar a agendada sobrando na fila.
  const hoje = new Date()
  const deHoje = appointments.value.find((a: any) => {
    if (!['scheduled', 'confirmed', 'in_progress'].includes(a.status)) return false
    if (a.doctorId && a.doctorId !== auth.user!.id) return false
    const d = new Date(a.scheduledAt)
    return d.getFullYear() === hoje.getFullYear() && d.getMonth() === hoje.getMonth() && d.getDate() === hoje.getDate()
  })
  if (deHoje) {
    await navigateTo(destino(deHoje.id))
    return
  }
  starting.value = true
  error.value = ''
  try {
    const res = await apptsApi.create({
      doctorId: auth.user.id, // é o médico logado
      patientId: patient.value.id,
      insuranceId: null,
      scheduledAt: new Date().toISOString(),
      durationMinutes: 30,
      status: 'in_progress',
      reason: tele ? 'Teleconsulta sem agendamento' : 'Atendimento sem agendamento',
    })
    await navigateTo(destino(res.data.id))
  } catch (e: any) {
    error.value =
      e?.data?.error ||
      e?.data?.errors?.[0]?.message ||
      'Não foi possível iniciar o atendimento.'
  } finally {
    starting.value = false
  }
}

function marcarConsulta() {
  showApptModal.value = true
}

function onAppointmentSaved(newAppt: any) {
  appointments.value.unshift(newAppt)
  showApptModal.value = false
}

// Filtros documentos
const docTypeFilter = ref('all')
const docContextFilter = ref('all')
const filteredDocs = computed(() => {
  return allDocs.value.filter((d) => {
    if (docTypeFilter.value !== 'all' && d.type !== docTypeFilter.value)
      return false
    if (docContextFilter.value === 'appointment' && !d.appointmentId)
      return false
    if (docContextFilter.value === 'standalone' && d.appointmentId)
      return false
    return true
  })
})

const docTypeLabels: Record<string, string> = {
  prescription: 'Receita',
  exam_request: 'Pedido de exame',
  medical_certificate: 'Atestado',
}
const docStatusLabels: Record<string, string> = {
  draft: 'Rascunho',
  awaiting_signature: 'Aguardando assinatura',
  papel: 'Em papel, assinado à mão',
  signed: 'Assinado',
  delivered: 'Entregue',
  cancelled: 'Cancelado',
  failed: 'Falhou',
}
const docStatusClasses: Record<string, string> = {
  signed: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  delivered: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  awaiting_signature: 'bg-amber-50 text-amber-700 border-amber-200',
  papel: 'bg-slate-100 text-slate-700 border-slate-200',
  draft: 'bg-slate-100 text-slate-600 border-slate-200',
  cancelled: 'bg-slate-100 text-slate-500 border-slate-200',
  failed: 'bg-red-50 text-red-700 border-red-200',
}

async function openDoc(doc: DocLite) {
  try {
    await docsApi.openPdf(doc.id)
  } catch (e: any) {
    error.value = mensagemErro(e, 'Erro ao abrir PDF')
  }
}

function fmtDateTime(iso: string): string {
  return new Date(iso).toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function fmtDate(iso: string): string {
  return new Date(iso).toLocaleDateString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
  })
}

function ageOf(iso: string | null): number | null {
  if (!iso) return null
  const d = new Date(iso)
  if (isNaN(d.getTime())) return null
  const diff = Date.now() - d.getTime()
  return Math.floor(diff / (365.25 * 86400000))
}


// Lista das tabs (computed pra deixar reativa ao role)
const tabs = computed(() => {
  const base: Array<{ key: 'resumo' | 'timeline' | 'documentos' | 'emitir'; label: string }> = [
    { key: 'resumo', label: 'Resumo' },
    { key: 'timeline', label: 'Histórico' },
    { key: 'documentos', label: 'Documentos' },
  ]
  if (canIssueDoc.value) {
    base.push({ key: 'emitir', label: 'Emitir documento' })
  }
  return base
})
</script>

<template>
  <div class="px-4 pt-3 pb-8 sm:p-6 lg:p-8">
    <div class="max-w-7xl mx-auto">
      <NuxtLink
        to="/pacientes"
        class="inline-flex items-center gap-1 -ml-1 min-h-[40px] pr-2 text-[13px] font-semibold text-slate-500 hover:text-slate-800"
      >
        <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>
        Pacientes
      </NuxtLink>

      <div v-if="loading" class="py-20 text-center text-slate-500">
        Carregando paciente…
      </div>
      <div
        v-else-if="error"
        class="mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-sm"
      >
        {{ error }}
      </div>

      <template v-else-if="patient">
        <!-- Cabeçalho: no celular as ações descem para baixo dos dados, em
             grade de 2 colunas; a partir de 1024 px ficam à direita. -->
        <div class="mt-1 card p-4 sm:p-6 flex flex-col lg:flex-row lg:items-start gap-4 lg:gap-5">
          <div class="flex items-start gap-3.5 sm:gap-5 flex-1 min-w-0">
            <div
              class="w-12 h-12 sm:w-16 sm:h-16 rounded-full bg-bula-50 text-bula-700 flex items-center justify-center text-base sm:text-xl font-bold flex-shrink-0"
            >
              {{ initials(patient.fullName) }}
            </div>
            <div class="flex-1 min-w-0">
              <h1 class="page-title text-xl leading-tight sm:text-2xl break-words">
                {{ patient.fullName }}
              </h1>
              <div
                class="mt-1 text-sm text-slate-600 flex flex-wrap items-center gap-x-1.5 gap-y-0.5"
              >
                <span v-if="patient.birthDate && ageOf(patient.birthDate) !== null">
                  {{ ageOf(patient.birthDate) === 1 ? '1 ano' : `${ageOf(patient.birthDate)} anos` }}
                </span>
                <span v-if="patient.gender">
                  <span v-if="patient.birthDate" class="text-slate-400" aria-hidden="true">· </span>{{ SEXO[patient.gender] ?? patient.gender }}
                </span>
                <!-- No celular o CPF vai para a linha de baixo, sem o ponto na frente -->
                <span v-if="patient.cpf" class="whitespace-nowrap basis-full sm:basis-auto">
                  <span v-if="patient.birthDate || patient.gender" class="hidden sm:inline text-slate-400" aria-hidden="true">· </span>CPF {{ maskCPF(patient.cpf) }}
                </span>
              </div>
              <!-- Contato: no celular cada item numa linha; telefone e e-mail abrem o discador e o e-mail -->
              <div
                v-if="patient.phone || patient.email || patient.address || patient.city"
                class="mt-2.5 flex flex-col sm:flex-row sm:flex-wrap gap-x-4 gap-y-1 text-[13px] text-slate-600"
              >
                <a v-if="patient.phone" :href="`tel:+55${patient.phone.replace(/\D/g, '')}`" class="inline-flex items-center gap-1.5 min-h-[28px] w-fit font-semibold text-slate-800 hover:text-bula-700">
                  <svg class="w-3.5 h-3.5 text-slate-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M3 5a2 2 0 012-2h2.3a1 1 0 01.95.68l1.2 3.6a1 1 0 01-.5 1.2L7.4 9.3a11 11 0 005.3 5.3l.82-1.55a1 1 0 011.2-.5l3.6 1.2a1 1 0 01.68.95V19a2 2 0 01-2 2h-1C9.4 21 3 14.6 3 7V5z" /></svg>
                  {{ maskPhone(patient.phone) }}
                </a>
                <a v-if="patient.email" :href="`mailto:${patient.email}`" class="inline-flex items-center gap-1.5 min-h-[28px] min-w-0 max-w-full hover:text-bula-700">
                  <svg class="w-3.5 h-3.5 text-slate-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M3 7l9 6 9-6M5 5h14a2 2 0 012 2v10a2 2 0 01-2 2H5a2 2 0 01-2-2V7a2 2 0 012-2z" /></svg>
                  <span class="truncate">{{ patient.email }}</span>
                </a>
                <span v-if="patient.address || patient.city" class="inline-flex items-start gap-1.5 py-1">
                  <svg class="w-3.5 h-3.5 mt-0.5 text-slate-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M12 21s7-6.1 7-11.5A7 7 0 005 9.5C5 14.9 12 21 12 21z" /><circle cx="12" cy="9.5" r="2.5" /></svg>
                  <span>{{ [patient.address, [patient.city, patient.state].filter(Boolean).join('/')].filter(Boolean).join(' · ') }}</span>
                </span>
              </div>
            </div>
          </div>

          <!-- Ações: iniciar / marcar consulta / editar -->
          <div class="grid grid-cols-2 gap-2 lg:flex lg:flex-col lg:w-[210px] lg:shrink-0">
            <button
              v-if="canStartConsultation"
              type="button"
              @click="iniciarConsulta(false)"
              :disabled="starting"
              class="btn-primary col-span-2"
            >
              <svg class="w-[18px] h-[18px]" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M14 5l7 7m0 0l-7 7m7-7H3" />
              </svg>
              {{ starting ? 'Iniciando…' : 'Iniciar atendimento' }}
            </button>
            <button
              v-if="canStartConsultation"
              type="button"
              @click="iniciarConsulta(true)"
              :disabled="starting"
              class="btn-secondary col-span-2 lg:justify-start"
              data-iniciar-teleconsulta
            >
              <svg class="w-[18px] h-[18px] shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="3" y="7" width="13" height="10" rx="2" /><path d="M16 11l5-3v8l-5-3z" />
              </svg>
              <span>Iniciar teleconsulta</span>
            </button>
            <button
              v-if="canBookAppointment"
              type="button"
              @click="marcarConsulta"
              class="btn-secondary lg:justify-start"
            >
              <svg class="w-[18px] h-[18px] shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
              </svg>
              <span>Agendar<span class="hidden sm:inline">&nbsp;consulta</span></span>
            </button>
            <button
              type="button"
              @click="editando = true"
              class="btn-secondary lg:justify-start"
              :class="canBookAppointment ? '' : 'col-span-2'"
            >
              <svg class="w-[18px] h-[18px] shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4" />
              </svg>
              <span>Editar<span class="hidden sm:inline">&nbsp;cadastro</span></span>
            </button>
          </div>

        </div>

        <!-- KPIs -->
        <div class="mt-3 sm:mt-4 grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3">
          <div class="bg-white rounded-2xl border border-slate-200 p-3.5 sm:p-4">
            <div
              class="text-[10px] uppercase tracking-wide text-slate-500 font-semibold"
            >
              Consultas
            </div>
            <div class="mt-1 text-2xl font-bold text-slate-900">
              {{ totalAppointments }}
            </div>
            <div class="mt-0.5 text-[11px] text-slate-500">no histórico</div>
          </div>

          <div class="bg-white rounded-2xl border border-slate-200 p-3.5 sm:p-4">
            <div
              class="text-[10px] uppercase tracking-wide text-slate-500 font-semibold"
            >
              Próxima consulta
            </div>
            <div
              v-if="nextAppointment"
              class="mt-1 text-base font-semibold text-slate-900 first-letter:uppercase"
            >
              {{ diaRelativo(nextAppointment.scheduledAt) }}
            </div>
            <div v-else class="mt-1 text-base font-semibold text-slate-400">
              -
            </div>
            <div
              v-if="nextAppointment"
              class="mt-0.5 text-[11px] text-slate-500"
            >
              {{ fmtDate(nextAppointment.scheduledAt) }}
            </div>
          </div>

          <div class="bg-white rounded-2xl border border-slate-200 p-3.5 sm:p-4">
            <div
              class="text-[10px] uppercase tracking-wide text-slate-500 font-semibold"
            >
              Última consulta
            </div>
            <div
              v-if="lastAppointment"
              class="mt-1 text-base font-semibold text-slate-900 first-letter:uppercase"
            >
              {{ diaRelativo(lastAppointment.scheduledAt) }}
            </div>
            <div v-else class="mt-1 text-base font-semibold text-slate-400">
              -
            </div>
            <div
              v-if="lastAppointment"
              class="mt-0.5 text-[11px] text-slate-500"
            >
              {{ fmtDate(lastAppointment.scheduledAt) }}
            </div>
          </div>

          <div class="bg-white rounded-2xl border border-slate-200 p-3.5 sm:p-4">
            <div
              class="text-[10px] uppercase tracking-wide text-slate-500 font-semibold"
            >
              Documentos
            </div>
            <div class="mt-1 text-2xl font-bold text-slate-900">
              {{ totalDocs }}
            </div>
            <div class="mt-0.5 text-[11px] text-slate-500">
              {{ plural(docCounts.prescription, 'receita', 'receitas') }} ·
              {{ plural(docCounts.exam_request, 'exame', 'exames') }} ·
              {{ plural(docCounts.medical_certificate, 'atestado', 'atestados') }}
            </div>
          </div>
        </div>

        <!-- Tabs -->
        <!-- No celular as abas rolam de lado, sem quebrar o texto -->
        <div
          class="mt-5 sm:mt-6 -mx-4 px-4 sm:mx-0 sm:px-0 flex gap-1 border-b border-slate-200 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          role="tablist"
          aria-label="Ficha do paciente"
        >
          <button
            v-for="t in tabs"
            :key="t.key"
            type="button"
            role="tab"
            :aria-selected="activeTab === t.key"
            @click="activeTab = t.key"
            class="shrink-0 whitespace-nowrap px-3 min-h-[44px] text-sm transition border-b-2"
            :class="
              activeTab === t.key
                ? 'border-bula-500 text-bula-700 font-semibold'
                : 'border-transparent text-slate-500 hover:text-slate-700'
            "
          >
            {{ t.label }}
          </button>
        </div>

        <!-- Resumo -->
        <div v-if="activeTab === 'resumo'" class="mt-4 sm:mt-5 space-y-3 sm:space-y-4">
          <template v-if="canSeeClinical">
            <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              <PatientEditableNote
                label="Antecedentes clínicos"
                :model-value="patient.clinicalHistory"
                :can-edit="canEditClinical"
                :on-save="saveClinicalHistory"
              />
              <PatientEditableNote
                label="Antecedentes cirúrgicos"
                :model-value="patient.surgicalHistory"
                :can-edit="canEditClinical"
                :on-save="saveSurgicalHistory"
              />
              <PatientEditableNote
                label="Antecedentes familiares"
                :model-value="patient.familyHistory"
                :can-edit="canEditClinical"
                :on-save="saveFamilyHistory"
              />
              <PatientEditableNote
                label="Hábitos"
                :model-value="patient.habits"
                :can-edit="canEditClinical"
                :on-save="saveHabits"
              />
              <PatientEditableNote
                label="Alergias"
                :model-value="patient.allergies"
                :can-edit="canEditClinical"
                :on-save="saveAllergies"
              />
              <PatientEditableNote
                label="Medicamentos em uso"
                :model-value="patient.medicationsInUse"
                :can-edit="canEditClinical"
                :on-save="saveMedicationsInUse"
              />
            </div>

            <PatientDiagnosesCard
              :model-value="patient.diagnoses"
              :can-edit="canEditClinical"
              :on-save="saveDiagnoses"
            />
            <PacienteGanchos v-if="auth.isDoctor" :paciente-id="patient.id" />
          </template>
          <p v-else class="text-sm text-slate-400 italic">
            Os dados clínicos são restritos ao médico.
          </p>
        </div>

        <!-- Timeline -->
        <div v-else-if="activeTab === 'timeline'" class="mt-4 sm:mt-5">
          <PatientHistoryList
            v-if="canSeeClinical"
            :patient-id="patient.id"
            :limit="50"
          />
          <p v-else class="text-sm text-slate-400 italic">
            Histórico clínico restrito ao médico.
          </p>
        </div>

        <!-- Documentos -->
        <div v-else-if="activeTab === 'documentos'" class="mt-4 sm:mt-5 space-y-3 sm:space-y-4">
          <div class="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 sm:gap-3">
            <select
              v-model="docTypeFilter"
              aria-label="Tipo de documento"
              class="h-11 sm:h-9 px-3 border border-slate-200 bg-white rounded-lg text-base sm:text-xs min-w-0"
            >
              <option value="all">Todos os tipos</option>
              <option value="prescription">Receita</option>
              <option value="exam_request">Pedido de exame</option>
              <option value="medical_certificate">Atestado</option>
            </select>
            <select
              v-model="docContextFilter"
              aria-label="Origem do documento"
              class="h-11 sm:h-9 px-3 border border-slate-200 bg-white rounded-lg text-base sm:text-xs min-w-0"
            >
              <option value="all">Consultas + avulsos</option>
              <option value="appointment">Só de consultas</option>
              <option value="standalone">Só avulsos</option>
            </select>
          </div>

          <div
            v-if="filteredDocs.length === 0"
            class="bg-white border border-slate-200 rounded-xl p-12 text-center text-sm text-slate-400 italic"
          >
            Nenhum documento.
          </div>
          <template v-else>
          <!-- Celular: um cartão por documento -->
          <ul class="sm:hidden card divide-y divide-slate-100 overflow-hidden">
            <li v-for="d in filteredDocs" :key="d.id">
              <button
                type="button"
                class="w-full flex items-center gap-3 px-4 py-3 text-left active:bg-slate-50"
                @click="openDoc(d)"
              >
                <div class="flex-1 min-w-0">
                  <div class="flex items-center gap-2">
                    <span class="font-semibold text-[14.5px] text-slate-900">{{ docTypeLabels[d.type] ?? d.type }}</span>
                    <span
                      class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium border"
                      :class="docStatusClasses[d.status] ?? docStatusClasses.draft"
                    >{{ docStatusLabels[d.status] ?? d.status }}</span>
                  </div>
                  <div class="mt-0.5 text-[12.5px] text-slate-500">
                    {{ fmtDateTime(d.createdAt) }} · {{ d.appointmentId ? 'Consulta' : 'Avulso' }}
                  </div>
                </div>
                <span class="shrink-0 text-[13px] font-bold text-bula-700">PDF</span>
              </button>
            </li>
          </ul>
          <div
            class="hidden sm:block bg-white rounded-2xl border border-slate-200 overflow-hidden"
          >
            <table class="w-full text-sm">
              <thead class="bg-slate-50 border-b border-slate-200">
                <tr
                  class="text-left text-slate-500 text-[11px] uppercase tracking-wide"
                >
                  <th class="px-4 py-2.5 font-semibold">Data</th>
                  <th class="px-4 py-2.5 font-semibold">Tipo</th>
                  <th class="px-4 py-2.5 font-semibold">Origem</th>
                  <th class="px-4 py-2.5 font-semibold">Status</th>
                  <th class="px-4 py-2.5 font-semibold w-20"></th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-100">
                <tr
                  v-for="d in filteredDocs"
                  :key="d.id"
                  class="hover:bg-slate-50 cursor-pointer"
                  @click="openDoc(d)"
                >
                  <td class="px-4 py-3 text-slate-600 whitespace-nowrap">
                    {{ fmtDateTime(d.createdAt) }}
                  </td>
                  <td class="px-4 py-3 font-medium text-slate-900">
                    {{ docTypeLabels[d.type] ?? d.type }}
                  </td>
                  <td class="px-4 py-3 text-slate-500 text-xs">
                    {{
                      d.appointmentId
                        ? `Consulta #${d.appointmentId}`
                        : 'Avulso'
                    }}
                  </td>
                  <td class="px-4 py-3">
                    <span
                      class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium border"
                      :class="
                        docStatusClasses[d.status] ?? docStatusClasses.draft
                      "
                    >
                      {{ docStatusLabels[d.status] ?? d.status }}
                    </span>
                  </td>
                  <td class="px-4 py-3 text-right">
                    <button
                      @click.stop="openDoc(d)"
                      class="text-xs text-bula-600 hover:text-bula-700 font-medium"
                    >
                      PDF
                    </button>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          </template>
        </div>

        <!-- Emitir documento avulso -->
        <div
          v-else-if="activeTab === 'emitir' && canIssueDoc"
          class="mt-4 sm:mt-5"
        >
          <PatientStandaloneDocEmitter
            :patient="patient"
            @created="onDocCreated"
          />
        </div>
      </template>
    </div>

    <!-- Modal de agendamento (Marcar consulta) -->
    <AppointmentModal
      v-if="patient"
      :open="showApptModal"
      :initial-patient="{ id: patient.id, fullName: patient.fullName }"
      @close="showApptModal = false"
      @saved="onAppointmentSaved"
    />

    <PatientEditModal
      :open="editando"
      :patient-id="patient?.id ?? null"
      @close="editando = false"
      @saved="aoSalvarCadastro"
    />
  </div>
</template>
