<script setup lang="ts">
import { useAuthStore } from '~/stores/auth'
import { useAppointments, type Appointment, type AppointmentStatus } from '~/composables/useAppointments'

// Painel do dia (dez/2026): o que médico e secretária precisam ao abrir o
// sistema. Só leitura; tudo vem de GET /api/appointments do dia.
definePageMeta({ layout: 'default' })

const auth = useAuthStore()
const appointmentsApi = useAppointments()

const lista = ref<Appointment[]>([])
const carregando = ref(true)
const erro = ref<string | null>(null)
const agora = ref(new Date())

// Médico que ainda não disse a especialidade: o Início pede (ela define o
// modelo de prontuário sugerido e o que a IA olha).
const faltaEspecialidade = ref(false)
async function conferirEspecialidade() {
  if (!auth.isDoctor) return
  try {
    const res = await useProfile().me()
    faltaEspecialidade.value = res.data.especialidadeInformada === false
  } catch {
    faltaEspecialidade.value = false
  }
}
onMounted(conferirEspecialidade)

async function carregar() {
  carregando.value = true
  erro.value = null
  const ini = new Date()
  ini.setHours(0, 0, 0, 0)
  const fim = new Date(ini)
  fim.setDate(fim.getDate() + 1)
  try {
    const res = await appointmentsApi.listInRange(ini.toISOString(), fim.toISOString())
    lista.value = [...res.data].sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt))
  } catch (e: any) {
    erro.value = mensagemErro(e, 'Não foi possível carregar a agenda de hoje.')
  } finally {
    carregando.value = false
  }
}

let relogio: ReturnType<typeof setInterval> | null = null
onMounted(() => {
  carregar()
  relogio = setInterval(() => (agora.value = new Date()), 60_000)
})
onBeforeUnmount(() => relogio && clearInterval(relogio))

const doDia = computed(() => lista.value.filter((a) => a.status !== 'cancelled'))
const pendentes = (s: AppointmentStatus) => s === 'scheduled' || s === 'confirmed' || s === 'in_progress'

const kpis = computed(() => {
  const d = doDia.value
  const aReceber = d
    .filter((a) => a.paymentStatus !== 'paid' && a.status !== 'no_show')
    .reduce((t, a) => t + (Number(a.price) || 0), 0)
  return [
    { label: 'Consultas hoje', valor: String(d.length), cls: 'text-slate-900' },
    { label: 'Confirmadas', valor: String(d.filter((a) => a.status === 'confirmed').length), cls: 'text-emerald-700' },
    { label: 'Atendidas', valor: String(d.filter((a) => a.status === 'completed').length), cls: 'text-marinho-900' },
    { label: 'A receber hoje', valor: formatBRL(aReceber), cls: 'text-slate-900' },
  ]
})

// Próximo: em atendimento; senão o primeiro pendente a partir de 30 min atrás.
const proximo = computed<Appointment | null>(() => {
  const d = doDia.value
  const emAtendimento = d.find((a) => a.status === 'in_progress')
  if (emAtendimento) return emAtendimento
  const corte = agora.value.getTime() - 30 * 60_000
  return d.find((a) => pendentes(a.status) && new Date(a.scheduledAt).getTime() >= corte)
    ?? d.find((a) => pendentes(a.status))
    ?? null
})

const STATUS: Record<AppointmentStatus, { label: string; cls: string }> = {
  scheduled: { label: 'A confirmar', cls: 'bg-amber-50 text-amber-800' },
  confirmed: { label: 'Confirmado', cls: 'bg-emerald-50 text-emerald-700' },
  in_progress: { label: 'Em atendimento', cls: 'bg-bula-100 text-bula-700' },
  completed: { label: 'Atendido', cls: 'bg-slate-100 text-slate-700' },
  no_show: { label: 'Faltou', cls: 'bg-slate-100 text-slate-700' },
  cancelled: { label: 'Cancelada', cls: 'bg-slate-100 text-slate-700' },
}

const saudacao = computed(() => {
  const h = agora.value.getHours()
  const base = h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite'
  const nome = (auth.user?.fullName || '').split(' ').filter(Boolean)
  const primeiro = /^dr[a]?\.?$/i.test(nome[0] || '') ? nome.slice(0, 2).join(' ') : nome[0]
  return primeiro ? `${base}, ${primeiro}` : base
})

const dataHoje = computed(() =>
  agora.value.toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' })
)

const subtitulo = (a: Appointment) =>
  [a.reason, a.insurance?.name || 'Particular', auth.isClinica ? a.doctor?.fullName : null]
    .filter(Boolean)
    .join(' · ')
</script>

<template>
  <div class="px-4 py-5 sm:px-5 sm:py-7 lg:px-8 flex flex-col gap-4 sm:gap-6 max-w-[1360px]">
    <div>
      <h1 class="page-title text-[22px] sm:text-[28px]">{{ saudacao }}</h1>
      <p class="text-sm sm:text-[15px] text-slate-600 first-letter:uppercase">
        {{ dataHoje }} · {{ doDia.length }} {{ doDia.length === 1 ? 'consulta' : 'consultas' }} na agenda
      </p>
    </div>

    <div v-if="erro" role="alert" class="p-3 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">{{ erro }}</div>

    <section v-if="faltaEspecialidade" class="rounded-2xl border border-marinho-100 bg-[#f4f6fb] p-5 flex flex-wrap items-center gap-4">
      <div class="flex-[1_1_320px]">
        <h2 class="section-title text-[17px]">Qual é a sua especialidade?</h2>
        <p class="text-sm text-slate-600 mt-1">Ela define o modelo de prontuário sugerido, suas frases prontas e os insights da IA. Leva um minuto.</p>
      </div>
      <NuxtLink to="/configuracoes#especialidade" class="btn-dark">Informar a especialidade</NuxtLink>
    </section>

    <div class="grid gap-2.5 sm:gap-3.5 grid-cols-2 sm:grid-cols-[repeat(auto-fit,minmax(190px,1fr))]">
      <div v-for="k in kpis" :key="k.label" class="card p-3.5 sm:p-[18px] flex flex-col gap-1.5">
        <span class="text-[12.5px] sm:text-[13px] font-semibold text-slate-600">{{ k.label }}</span>
        <span class="text-[26px] sm:text-[30px] leading-none font-extrabold tracking-tight" :class="k.cls">{{ carregando ? '…' : k.valor }}</span>
      </div>
    </div>

    <div class="flex flex-wrap gap-4 sm:gap-5 items-start">
      <!-- Agenda de hoje -->
      <section class="card flex-[2_1_520px] min-w-0 p-3 sm:p-5 flex flex-col gap-1 sm:gap-2">
        <div class="flex items-center justify-between gap-3 px-1 sm:px-0 pb-2">
          <h2 class="section-title text-[17px]">Agenda de hoje</h2>
          <NuxtLink to="/agenda" class="text-sm font-bold text-bula-700 hover:text-bula-800">Ver agenda completa</NuxtLink>
        </div>

        <div v-if="carregando" class="py-10 text-center text-sm text-slate-500">Carregando…</div>
        <div v-else-if="doDia.length === 0" class="py-10 text-center flex flex-col items-center gap-3">
          <span class="text-sm text-slate-600">Nenhuma consulta marcada para hoje.</span>
          <NuxtLink :to="{ path: '/agenda', query: { nova: '1' } }" class="btn-secondary">Marcar consulta</NuxtLink>
        </div>

        <template v-else>
        <!-- No celular o status desce para baixo do nome e o botão fica na mesma linha -->
        <div
          v-for="a in doDia"
          :key="a.id"
          class="flex items-center gap-3 sm:gap-4 rounded-xl p-2.5 sm:p-3"
          :class="proximo?.id === a.id ? 'border-[1.5px] border-bula-500 bg-bula-50' : ''"
        >
          <span class="w-[42px] sm:w-[46px] shrink-0 text-sm font-bold" :class="a.status === 'completed' ? 'text-slate-500' : 'text-slate-900'">{{ formatTimeBR(a.scheduledAt) }}</span>
          <div class="flex-1 min-w-0">
            <div class="text-[14.5px] truncate" :class="a.status === 'completed' ? 'font-semibold text-slate-500 line-through' : 'font-semibold text-slate-900'">
              {{ a.patient?.fullName || 'Paciente' }}
            </div>
            <div class="text-[12.5px] text-slate-500 truncate">{{ subtitulo(a) }}</div>
            <span class="badge sm:hidden mt-1 !px-2 !py-0.5 text-[11px]" :class="STATUS[a.status].cls">{{ STATUS[a.status].label }}</span>
          </div>
          <span class="badge hidden sm:inline-flex shrink-0" :class="STATUS[a.status].cls">{{ STATUS[a.status].label }}</span>
          <NuxtLink
            v-if="auth.canStartConsultation && pendentes(a.status)"
            :to="`/consulta/${a.id}`"
            class="shrink-0"
            :class="proximo?.id === a.id ? 'btn-primary !min-h-[40px] !px-3.5 text-[13.5px]' : 'btn-secondary !min-h-[40px] !px-3.5 text-[13.5px]'"
          >{{ a.status === 'in_progress' ? 'Continuar' : 'Atender' }}</NuxtLink>
        </div>
        </template>
      </section>

      <!-- Lateral -->
      <div class="flex-[1_1_300px] min-w-0 flex flex-col gap-4 sm:gap-5">
        <section v-if="proximo" class="rounded-[18px] bg-marinho-900 text-white p-5 flex flex-col gap-3.5">
          <span class="flex items-center gap-2 text-[12.5px] font-bold uppercase tracking-[0.08em] text-[#ff8a80]">
            <IconeEcg class="w-5 h-5 shrink-0" />
            {{ proximo.status === 'in_progress' ? 'Em atendimento' : 'Próximo paciente' }} · {{ formatTimeBR(proximo.scheduledAt) }}
          </span>
          <div class="flex items-center gap-3">
            <span class="w-11 h-11 rounded-full bg-marinho-600 font-bold flex items-center justify-center shrink-0">{{ initials(proximo.patient?.fullName) }}</span>
            <div class="min-w-0">
              <div class="text-base font-bold truncate">{{ proximo.patient?.fullName }}</div>
              <div class="text-[13px] text-marinho-100">
                <template v-if="ageFromBirthDate(proximo.patient?.birthDate) !== null">{{ ageFromBirthDate(proximo.patient?.birthDate) }} anos · </template>{{ proximo.insurance?.name || 'Particular' }}
              </div>
            </div>
          </div>
          <p v-if="proximo.reason" class="text-[13.5px] leading-relaxed text-slate-200">Motivo: {{ proximo.reason }}</p>
          <p v-if="proximo.patient?.allergies" class="text-[13.5px] leading-relaxed font-semibold text-[#ffb4ae]">Alergias: {{ proximo.patient.allergies }}</p>
          <div class="flex flex-wrap gap-2.5">
            <NuxtLink :to="`/pacientes/${proximo.patientId}`" class="btn flex-[1_1_120px] bg-white text-slate-900 hover:bg-slate-100">Abrir ficha</NuxtLink>
            <NuxtLink v-if="auth.canStartConsultation" :to="`/consulta/${proximo.id}`" class="btn-primary flex-[1_1_120px]">
              {{ proximo.status === 'in_progress' ? 'Continuar' : 'Iniciar' }}
            </NuxtLink>
          </div>
        </section>

        <section class="card p-5 flex flex-col gap-3">
          <h2 class="section-title text-[17px]">Ações rápidas</h2>
          <div class="grid grid-cols-2 gap-2.5">
            <NuxtLink :to="{ path: '/agenda', query: { nova: '1' } }" class="btn min-h-[64px] border border-slate-200 bg-slate-50 text-slate-900 hover:bg-slate-100 text-[13.5px]">Nova consulta</NuxtLink>
            <NuxtLink to="/pacientes" class="btn min-h-[64px] border border-slate-200 bg-slate-50 text-slate-900 hover:bg-slate-100 text-[13.5px]">Pacientes</NuxtLink>
            <NuxtLink to="/agenda" class="btn min-h-[64px] border border-slate-200 bg-slate-50 text-slate-900 hover:bg-slate-100 text-[13.5px]">Agenda da semana</NuxtLink>
            <NuxtLink v-if="auth.canAccessDocumentos" to="/documentos" class="btn min-h-[64px] border border-slate-200 bg-slate-50 text-slate-900 hover:bg-slate-100 text-[13.5px]">Documentos</NuxtLink>
            <NuxtLink v-else to="/configuracoes" class="btn min-h-[64px] border border-slate-200 bg-slate-50 text-slate-900 hover:bg-slate-100 text-[13.5px]">Configurações</NuxtLink>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>
