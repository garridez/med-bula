<script setup lang="ts">
import {
  useAppointments,
  useDoctors,
  type Appointment,
  type AppointmentStatus,
} from '~/composables/useAppointments'
import { usePatients, type Patient } from '~/composables/usePatients'
import { useInsurances, type InsuranceForDoctor } from '~/composables/useInsurances'
import { useAuthStore } from '~/stores/auth'
import { maskCPF, maskPhone } from '~/utils/format'
import {
  numeroOuNulo,
  dataLocalISO,
  horaLocal,
  cpfValido,
  telefoneValido,
  nascimentoValido,
} from '~/utils/mascaras'
import { mensagemErro } from '~/utils/erros'

/** Próximo horário redondo de 15 em 15 minutos (o próprio, se já for redondo). */
function proximoQuartoDeHora(agora = new Date()): Date {
  const d = new Date(agora)
  d.setSeconds(0, 0)
  const resto = d.getMinutes() % 15
  if (resto) d.setMinutes(d.getMinutes() + 15 - resto)
  return d
}

const confirmar = useConfirmar()

const props = defineProps<{
  open: boolean
  appointment?: Appointment | null
  initialSlot?: { date: string; doctorId?: number } | null
  initialPatient?: { id: number; fullName: string } | null
}>()

const emit = defineEmits<{
  close: []
  saved: [appointment: Appointment]
  cancelled: [id: number]
}>()

const appointments = useAppointments()
const doctorsApi = useDoctors()
const patientsApi = usePatients()
const insurancesApi = useInsurances()
const auth = useAuthStore()

const isEdit = computed(() => !!props.appointment)
const loading = ref(false)
const error = ref<string | null>(null)
const doctors = ref<{ id: number; fullName: string; consultationPrice?: number | null }[]>([])
const patients = ref<Patient[]>([])
const patientQuery = ref('')
const showPatientDropdown = ref(false)
const insuranceOptions = ref<InsuranceForDoctor[]>([])

const form = reactive({
  doctorId: 0,
  patientId: 0,
  patientName: '',
  /** 0 = Particular; senão = id do convênio */
  insuranceId: 0,
  date: '',
  time: '',
  durationMinutes: 30,
  reason: '',
  notes: '',
  price: null as number | null,
  copayAmount: null as number | null,
  status: 'scheduled' as AppointmentStatus,
})

/**
 * Cadastro rápido do paciente sem sair da agenda: só o que a recepção sabe
 * na hora do telefonema. O resto do cadastro fica na ficha do paciente.
 */
const novoPaciente = reactive({
  ativo: false,
  fullName: '',
  cpf: '',
  phone: '',
  birthDate: '',
  gender: '' as '' | 'M' | 'F' | 'O',
})
/** Paciente já existente com o CPF digitado (resposta 409 da API). */
const duplicado = ref<{ id: number; fullName: string } | null>(null)
/** Paciente criado nesta abertura do modal (para o aviso se o agendamento falhar). */
const pacienteCriado = ref(false)
const buscaFeita = ref('')
const hoje = dataLocalISO()

const so = (v: string) => v.replace(/\D/g, '')
const avisoCpfNovo = computed(() => {
  const d = so(novoPaciente.cpf)
  if (!d) return null
  if (d.length < 11) return 'CPF incompleto'
  return cpfValido(d) ? null : 'CPF inválido: confira os números'
})
const avisoTelNovo = computed(() => {
  const d = so(novoPaciente.phone)
  if (!d) return null
  if (d.length < 10) return 'Telefone incompleto: DDD + número'
  return telefoneValido(d) ? null : 'Telefone inválido'
})

function limparNovoPaciente() {
  novoPaciente.ativo = false
  novoPaciente.fullName = ''
  novoPaciente.cpf = ''
  novoPaciente.phone = ''
  novoPaciente.birthDate = ''
  novoPaciente.gender = ''
  duplicado.value = null
}

/** Abre o cadastro rápido aproveitando o que foi digitado na busca. */
function abrirNovoPaciente() {
  const q = patientQuery.value.trim()
  limparNovoPaciente()
  novoPaciente.ativo = true
  const d = so(q)
  if (/[a-zA-ZÀ-ÿ]/.test(q)) novoPaciente.fullName = q
  else if (d.length === 11 && cpfValido(d)) novoPaciente.cpf = d
  else if (d.length >= 10) novoPaciente.phone = d
  showPatientDropdown.value = false
  error.value = null
}

function voltarParaBusca() {
  limparNovoPaciente()
  error.value = null
}

function usarDuplicado() {
  if (!duplicado.value) return
  const p = duplicado.value
  limparNovoPaciente()
  form.patientId = p.id
  form.patientName = p.fullName
  patientQuery.value = p.fullName
  error.value = null
}

const isPaticular = computed(() => form.insuranceId === 0)

// Hydrate
watch(
  () => props.open,
  async (open) => {
    if (!open) return
    error.value = null
    limparNovoPaciente()
    pacienteCriado.value = false
    showPatientDropdown.value = false
    await loadDoctors()

    if (props.appointment) {
      const a = props.appointment
      const dt = new Date(a.scheduledAt)
      form.doctorId = a.doctorId
      form.patientId = a.patientId
      form.patientName = a.patient?.fullName ?? ''
      patientQuery.value = form.patientName
      form.insuranceId = a.insuranceId ?? 0
      // Data e hora locais: toISOString() é UTC e, depois das 21h, trocava o dia.
      form.date = dataLocalISO(dt)
      form.time = horaLocal(dt)
      form.durationMinutes = a.durationMinutes
      form.reason = a.reason ?? ''
      form.notes = a.notes ?? ''
      form.price = numeroOuNulo(a.price)
      form.copayAmount = numeroOuNulo(a.copayAmount)
      form.status = a.status
    } else {
      form.doctorId = props.initialSlot?.doctorId ?? doctors.value[0]?.id ?? 0
      form.patientId = props.initialPatient?.id ?? 0
      form.patientName = props.initialPatient?.fullName ?? ''
      patientQuery.value = form.patientName
      form.insuranceId = 0
      // Sem horário escolhido na agenda: o próximo quarto de hora (14:37 vira 14:45), não o minuto exato de agora.
      const slot = props.initialSlot?.date
        ? new Date(props.initialSlot.date)
        : proximoQuartoDeHora()
      form.date = dataLocalISO(slot)
      form.time = horaLocal(slot)
      form.durationMinutes = 30
      form.reason = ''
      form.notes = ''
      form.price = null
      form.copayAmount = null
      form.status = 'scheduled'
    }
    await loadInsurancesForDoctor()
    if (!isEdit.value) autoFillPrice()
  }
)

// Quando troca o médico (não na edição inicial), recarrega convênios e refaz auto-fill
watch(
  () => form.doctorId,
  async (newId, oldId) => {
    if (!props.open) return
    if (oldId === undefined || newId === oldId) return
    await loadInsurancesForDoctor()
    // Se convênio atual não pertence ao novo médico, volta pra particular
    if (form.insuranceId !== 0) {
      const exists = insuranceOptions.value.some(
        (i) => i.insuranceId === form.insuranceId
      )
      if (!exists) form.insuranceId = 0
    }
    autoFillPrice()
  }
)

watch(
  () => form.insuranceId,
  () => {
    if (!props.open) return
    autoFillPrice()
  }
)

async function loadDoctors() {
  try {
    const res = await doctorsApi.list()
    doctors.value = res.data as any
  } catch (e) {
    console.error(e)
  }
}

async function loadInsurancesForDoctor() {
  if (!form.doctorId) {
    insuranceOptions.value = []
    return
  }
  try {
    const res = await insurancesApi.byDoctor(form.doctorId)
    insuranceOptions.value = res.data
  } catch (e) {
    console.error(e)
    insuranceOptions.value = []
  }
}

/**
 * Preenche price+copay automaticamente quando muda médico/convênio.
 * Sempre sobreescreve o que tinha no form, pois é UX esperado: trocar
 * o tipo deve refletir no valor.
 */
function autoFillPrice() {
  if (form.insuranceId === 0) {
    // Particular
    const doc = doctors.value.find((d) => d.id === form.doctorId) as any
    const defaultPrice = numeroOuNulo(doc?.consultationPrice)
    form.price = defaultPrice
    form.copayAmount = defaultPrice
  } else {
    const opt = insuranceOptions.value.find((i) => i.insuranceId === form.insuranceId)
    if (opt) {
      form.price = numeroOuNulo(opt.price)
      form.copayAmount = 0
    }
  }
}

let searchTimer: any = null
watch(patientQuery, (q) => {
  if (form.patientId && q === form.patientName) {
    showPatientDropdown.value = false
    return
  }
  // Digitou outra coisa depois de escolher: a escolha anterior não vale mais
  // (antes continuava agendando o paciente antigo).
  if (form.patientId) {
    form.patientId = 0
    form.patientName = ''
  }
  showPatientDropdown.value = !!q.trim()
  if (!q.trim()) {
    patients.value = []
    buscaFeita.value = ''
    return
  }
  clearTimeout(searchTimer)
  searchTimer = setTimeout(async () => {
    try {
      const res = await patientsApi.list(q.trim())
      patients.value = res.data
      buscaFeita.value = q
    } catch (e) {
      console.error(e)
    }
  }, 200)
})

function pickPatient(p: Patient) {
  form.patientId = p.id
  form.patientName = p.fullName
  patientQuery.value = p.fullName
  showPatientDropdown.value = false
}

/** Cria o paciente do cadastro rápido, se for o caso. */
async function garantirPaciente(): Promise<boolean> {
  if (form.patientId) return true
  if (!novoPaciente.ativo) {
    error.value = patientQuery.value.trim()
      ? 'Escolha o paciente na lista ou clique em "Cadastrar novo paciente".'
      : 'Selecione um paciente'
    return false
  }
  const fullName = novoPaciente.fullName.trim().replace(/\s+/g, ' ')
  if (fullName.length < 2) {
    error.value = 'Informe o nome do paciente'
    return false
  }
  if (avisoCpfNovo.value) {
    error.value = avisoCpfNovo.value
    return false
  }
  if (avisoTelNovo.value) {
    error.value = avisoTelNovo.value
    return false
  }
  if (!nascimentoValido(novoPaciente.birthDate)) {
    error.value = 'Data de nascimento inválida'
    return false
  }
  try {
    const res = await patientsApi.create({
      fullName,
      cpf: so(novoPaciente.cpf) || null,
      phone: so(novoPaciente.phone) || null,
      birthDate: novoPaciente.birthDate || null,
      gender: novoPaciente.gender || null,
    })
    form.patientId = res.data.id
    form.patientName = res.data.fullName
    patientQuery.value = res.data.fullName
    limparNovoPaciente()
    pacienteCriado.value = true
    return true
  } catch (e: any) {
    if (e?.data?.code === 'PACIENTE_DUPLICADO' && e.data.patient) {
      duplicado.value = { id: e.data.patient.id, fullName: e.data.patient.fullName }
    }
    error.value = mensagemErro(e, 'Não foi possível cadastrar o paciente.')
    return false
  }
}

async function submit() {
  error.value = null
  if (!form.patientId && !novoPaciente.ativo) {
    error.value = patientQuery.value.trim()
      ? 'Escolha o paciente na lista ou clique em "Cadastrar novo paciente".'
      : 'Selecione um paciente'
    return
  }
  if (!form.doctorId) {
    error.value = 'Selecione um médico'
    return
  }
  if (!form.date || !form.time) {
    error.value = 'Informe data e horário'
    return
  }

  const scheduledAt = new Date(`${form.date}T${form.time}:00`).toISOString()
  const payload = {
    doctorId: form.doctorId,
    patientId: form.patientId,
    insuranceId: form.insuranceId === 0 ? null : form.insuranceId,
    scheduledAt,
    durationMinutes: form.durationMinutes,
    reason: form.reason.trim() || null,
    notes: form.notes.trim() || null,
    price: numeroOuNulo(form.price),
    copayAmount: numeroOuNulo(form.copayAmount),
    status: form.status,
  }

  loading.value = true
  try {
    if (!(await garantirPaciente())) return
    payload.patientId = form.patientId
    let res
    if (isEdit.value && props.appointment) {
      res = await appointments.update(props.appointment.id, payload as any)
    } else {
      res = await appointments.create(payload as any)
    }
    emit('saved', res.data)
  } catch (e: any) {
    error.value = mensagemErro(e, 'Erro ao salvar a consulta')
    if (pacienteCriado.value) {
      error.value += ' O paciente já foi cadastrado: ajuste e clique em Agendar de novo.'
    }
  } finally {
    loading.value = false
  }
}

async function cancelAppointment() {
  if (!props.appointment) return
  const ok = await confirmar({
    titulo: 'Cancelar esta consulta?',
    mensagem: 'O horário volta a ficar livre na agenda.',
    confirmar: 'Cancelar consulta',
    perigo: true,
  })
  if (!ok) return
  loading.value = true
  try {
    await appointments.cancel(props.appointment.id)
    emit('cancelled', props.appointment.id)
  } catch (e: any) {
    error.value = mensagemErro(e, 'Não foi possível cancelar a consulta.')
  } finally {
    loading.value = false
  }
}

async function startConsultation() {
  if (!props.appointment) return
  loading.value = true
  try {
    await appointments.update(props.appointment.id, { status: 'in_progress' })
    emit('close')
    await navigateTo(`/consulta/${props.appointment.id}`)
  } catch (e: any) {
    error.value = mensagemErro(e, 'Não foi possível iniciar o atendimento.')
    loading.value = false
  }
}

function openConsultation() {
  if (!props.appointment) return
  emit('close')
  navigateTo(`/consulta/${props.appointment.id}`)
}

const canStart = computed(() => {
  if (!props.appointment) return false
  if (!auth.canStartConsultation) return false
  return ['scheduled', 'confirmed'].includes(props.appointment.status)
})
const canContinue = computed(() => auth.canStartConsultation)
const isInProgress = computed(() => props.appointment?.status === 'in_progress')

const statusOptions: { value: AppointmentStatus; label: string }[] = [
  { value: 'scheduled', label: 'Agendada' },
  { value: 'confirmed', label: 'Confirmada' },
  { value: 'in_progress', label: 'Em atendimento' },
  { value: 'completed', label: 'Realizada' },
  { value: 'no_show', label: 'Faltou' },
]
</script>

<template>
  <Modal
    :open="open"
    :title="isEdit ? 'Editar consulta' : 'Nova consulta'"
    size="lg"
    @close="emit('close')"
  >
    <form @submit.prevent="submit" class="p-6 space-y-5">
      <!-- Paciente -->
      <div class="relative">
        <div class="flex items-center justify-between">
          <label class="label">Paciente *</label>
          <button
            v-if="!isEdit && !novoPaciente.ativo"
            type="button"
            class="mb-1.5 text-xs font-medium text-bula-600 hover:text-bula-700"
            :disabled="loading"
            @click="abrirNovoPaciente"
          >
            + Cadastrar novo paciente
          </button>
        </div>

        <!-- Busca -->
        <template v-if="!novoPaciente.ativo">
          <input
            v-model="patientQuery"
            type="text"
            maxlength="200"
            autocomplete="off"
            placeholder="Digite o nome, CPF ou telefone…"
            class="input"
            :disabled="loading || isEdit"
            @focus="showPatientDropdown = !!patientQuery.trim() && !form.patientId"
            @blur="showPatientDropdown = false"
            @keydown.esc="showPatientDropdown = false"
          />
          <div
            v-if="showPatientDropdown"
            class="absolute z-10 mt-1 w-full bg-white border border-slate-200
                   rounded-lg shadow-soft-lg max-h-64 overflow-auto"
          >
            <!-- mousedown.prevent: escolhe sem o campo perder o foco antes do clique -->
            <button
              v-for="p in patients"
              :key="p.id"
              type="button"
              @mousedown.prevent="pickPatient(p)"
              class="w-full text-left px-4 py-2.5 hover:bg-bula-50/50
                     border-b border-slate-50"
            >
              <div class="font-medium text-slate-900 text-sm">{{ p.fullName }}</div>
              <div class="text-xs text-slate-500">
                {{ p.cpf ? maskCPF(p.cpf) : 'sem CPF' }} ·
                {{ p.phone ? maskPhone(p.phone) : 'sem telefone' }}
              </div>
            </button>
            <p
              v-if="buscaFeita && patients.length === 0"
              class="px-4 py-2.5 text-xs text-slate-500"
            >
              Nenhum paciente encontrado com “{{ patientQuery.trim() }}”.
            </p>
            <button
              type="button"
              @mousedown.prevent="abrirNovoPaciente"
              class="w-full text-left px-4 py-2.5 text-sm font-medium text-bula-600
                     hover:bg-bula-50/50"
            >
              + Cadastrar “{{ patientQuery.trim() }}” como novo paciente
            </button>
          </div>
        </template>

        <!-- Cadastro rápido -->
        <div
          v-else
          class="rounded-lg border border-bula-100 bg-bula-50/40 p-4 space-y-3"
        >
          <div class="flex items-center justify-between">
            <p class="text-xs font-semibold uppercase tracking-wide text-slate-600">
              Novo paciente
            </p>
            <button
              type="button"
              class="text-xs font-medium text-slate-500 hover:text-slate-800"
              :disabled="loading"
              @click="voltarParaBusca"
            >
              Buscar paciente existente
            </button>
          </div>
          <div>
            <label class="label">Nome completo *</label>
            <input
              v-model="novoPaciente.fullName"
              type="text"
              maxlength="200"
              autocomplete="off"
              placeholder="Ex: João da Silva"
              class="input"
              :disabled="loading"
            />
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label class="label">CPF</label>
              <input
                v-model="novoPaciente.cpf"
                v-mask="'cpf'"
                type="text"
                placeholder="000.000.000-00"
                class="input"
                :disabled="loading"
              />
              <p v-if="avisoCpfNovo" class="mt-1 text-[11px] text-red-600">{{ avisoCpfNovo }}</p>
            </div>
            <div>
              <label class="label">Telefone (WhatsApp)</label>
              <input
                v-model="novoPaciente.phone"
                v-mask="'telefone'"
                type="tel"
                placeholder="(00) 00000-0000"
                class="input"
                :disabled="loading"
              />
              <p v-if="avisoTelNovo" class="mt-1 text-[11px] text-red-600">{{ avisoTelNovo }}</p>
            </div>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label class="label">Data de nascimento</label>
              <input
                v-model="novoPaciente.birthDate"
                type="date"
                min="1900-01-01"
                :max="hoje"
                class="input"
                :disabled="loading"
              />
              <p v-if="!nascimentoValido(novoPaciente.birthDate)" class="mt-1 text-[11px] text-red-600">
                Data de nascimento inválida
              </p>
            </div>
            <div>
              <label class="label">Sexo</label>
              <select v-model="novoPaciente.gender" class="input" :disabled="loading">
                <option value="">Não informado</option>
                <option value="M">Masculino</option>
                <option value="F">Feminino</option>
                <option value="O">Outro</option>
              </select>
            </div>
          </div>
          <div
            v-if="duplicado"
            class="flex flex-wrap items-center justify-between gap-2 rounded-md bg-amber-50
                   border border-amber-200 px-3 py-2 text-xs text-amber-800"
          >
            <span>Esse CPF já é de {{ duplicado.fullName }}.</span>
            <button
              type="button"
              class="font-semibold text-amber-900 underline"
              @click="usarDuplicado"
            >
              Agendar para {{ duplicado.fullName }}
            </button>
          </div>
          <p class="text-[11px] text-slate-500">
            O paciente é cadastrado junto com o agendamento. E-mail, peso, endereço e
            histórico você completa depois na ficha dele.
          </p>
        </div>

        <p
          v-if="form.patientId"
          class="mt-1 text-xs text-emerald-700 flex items-center gap-1"
        >
          <svg class="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 20 20">
            <path
              fill-rule="evenodd"
              d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z"
              clip-rule="evenodd"
            />
          </svg>
          {{ form.patientName }} selecionado
        </p>
      </div>

      <!-- Médico -->
      <div>
        <label class="label">Médico *</label>
        <select v-model.number="form.doctorId" class="input" :disabled="loading">
          <option :value="0">Selecione</option>
          <option v-for="d in doctors" :key="d.id" :value="d.id">
            {{ d.fullName }}
          </option>
        </select>
      </div>

      <!-- Data, hora, duração -->
      <div class="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div>
          <label class="label">Data *</label>
          <input
            v-model="form.date"
            type="date"
            min="2020-01-01"
            max="2099-12-31"
            class="input"
            :disabled="loading"
          />
        </div>
        <div>
          <label class="label">Horário *</label>
          <input v-model="form.time" type="time" class="input" :disabled="loading" />
        </div>
        <div>
          <label class="label">Duração</label>
          <select
            v-model.number="form.durationMinutes"
            class="input"
            :disabled="loading"
          >
            <option :value="15">15 min</option>
            <option :value="30">30 min</option>
            <option :value="45">45 min</option>
            <option :value="60">60 min</option>
            <option :value="90">90 min</option>
          </select>
        </div>
      </div>

      <!-- Tipo + Valor + Copay -->
      <div class="grid grid-cols-1 sm:grid-cols-12 gap-4">
        <div class="sm:col-span-6">
          <label class="label">Tipo de atendimento *</label>
          <select
            v-model.number="form.insuranceId"
            class="input"
            :disabled="loading"
          >
            <option :value="0">Particular</option>
            <option
              v-for="opt in insuranceOptions"
              :key="opt.insuranceId"
              :value="opt.insuranceId"
            >
              {{ opt.insuranceName }}
            </option>
          </select>
          <p
            v-if="!isPaticular && insuranceOptions.length === 0"
            class="mt-1 text-[11px] text-amber-700"
          >
            O médico ainda não tem convênios cadastrados.
          </p>
        </div>
        <div class="sm:col-span-3">
          <label class="label">Valor (R$)</label>
          <CampoNumero
            v-model="form.price"
            :casas="2"
            :inteiros="5"
            moeda
            placeholder="0,00"
            class="input"
            :disabled="loading"
          />
        </div>
        <div class="sm:col-span-3">
          <label class="label">
            {{ isPaticular ? 'Paciente paga' : 'Suplemento (R$)' }}
          </label>
          <CampoNumero
            v-model="form.copayAmount"
            :casas="2"
            :inteiros="5"
            moeda
            placeholder="0,00"
            class="input"
            :disabled="loading"
          />
          <p v-if="!isPaticular" class="mt-1 text-[11px] text-slate-500">
            Valor que o paciente paga em mãos além do convênio.
          </p>
        </div>
      </div>

      <!-- Motivo -->
      <div>
        <label class="label">Motivo</label>
        <input
          v-model="form.reason"
          type="text"
          maxlength="300"
          placeholder="Consulta de rotina, retorno…"
          class="input"
          :disabled="loading"
        />
      </div>

      <!-- Status (edição) -->
      <div v-if="isEdit">
        <label class="label">Status</label>
        <div class="flex flex-wrap gap-2">
          <button
            v-for="s in statusOptions"
            :key="s.value"
            type="button"
            @click="form.status = s.value"
            class="px-3 py-1.5 text-xs font-medium rounded-full transition"
            :class="
              form.status === s.value
                ? 'bg-bula-500 text-white shadow-sm'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            "
          >
            {{ s.label }}
          </button>
        </div>
      </div>

      <!-- Pagamento manual (edição) -->
      <div v-if="isEdit && appointment">
        <PaymentButtons
          :appointment-id="appointment.id"
          :initial-status="appointment.paymentStatus"
          :initial-method="appointment.paymentMethod"
        />
      </div>

      <!-- Notas -->
      <div>
        <label class="label">Observações</label>
        <textarea
          v-model="form.notes"
          rows="2"
          placeholder="Anotações sobre essa consulta"
          class="input resize-none"
          :disabled="loading"
        />
      </div>

      <Transition name="fade">
        <div
          v-if="error"
          class="p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700"
        >
          {{ error }}
        </div>
      </Transition>
    </form>

    <template #footer>
      <button
        v-if="isEdit"
        type="button"
        @click="cancelAppointment"
        class="btn-ghost text-red-600 hover:bg-red-50 hover:text-red-700"
        :disabled="loading"
      >
        Cancelar consulta
      </button>
      <div class="flex-1" />
      <button
        type="button"
        @click="emit('close')"
        class="btn-secondary"
        :disabled="loading"
      >
        Fechar
      </button>
      <button
        v-if="isEdit && isInProgress && canContinue"
        type="button"
        @click="openConsultation"
        class="btn-primary"
        :disabled="loading"
      >
        <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
            d="M9 5l7 7-7 7" />
        </svg>
        Continuar atendimento
      </button>
      <button
        v-else-if="isEdit && appointment?.status === 'completed' && canContinue"
        type="button"
        class="btn-secondary"
        :disabled="loading"
        data-ver-consulta
        @click="openConsultation"
      >
        Ver a consulta
      </button>
      <button
        v-else-if="isEdit && canStart"
        type="button"
        @click="startConsultation"
        class="btn-primary"
        :disabled="loading"
      >
        <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
            d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
        </svg>
        Iniciar atendimento
      </button>
      <button
        type="button"
        @click="submit"
        :class="isEdit ? 'btn-secondary' : 'btn-primary'"
        :disabled="loading"
        data-agendar
      >
        {{ loading ? 'Salvando…' : isEdit ? 'Salvar alterações' : 'Agendar' }}
      </button>
    </template>
  </Modal>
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
