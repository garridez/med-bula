<script setup lang="ts">
import { useAuthStore } from '~/stores/auth'

const auth = useAuthStore()
const instalacao = useInstalarApp()
async function instalarApp() {
  if (await instalacao.instalar()) useAviso().sucesso('med.bula instalado. Abra pelo ícone na área de trabalho ou no menu Iniciar.')
}
const route = useRoute()
const router = useRouter()

interface NavItem {
  label: string
  path: string
  icon: string
  show: () => boolean
}

// Ícones de traço (24x24, stroke 1.9) no padrão dos mockups de dez/2026.
const I = {
  inicio: 'M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
  agenda: 'M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM16 3v4M8 3v4M3 10h18',
  pacientes: 'M13 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0zM2 21a7 7 0 0 1 14 0M17 4a4 4 0 0 1 0 8M22 21a7 7 0 0 0-4-6.3',
  documentos: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 13h6M9 17h6',
  financeiro: 'M12 2v20M17 6.5C17 4.6 14.8 3.5 12 3.5S7 4.6 7 6.5 9.2 9.3 12 10s5 1.6 5 3.5-2.2 3-5 3-5-1.1-5-3',
  convenios: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM9 12l2 2 4-4',
  medicos: 'M6 3v6a4 4 0 0 0 8 0V3M10 13v2a5 5 0 0 0 10 0v-1M20 12a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
  secretarias: 'M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0zM5 21a7 7 0 0 1 14 0',
  clinicas: 'M4 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16M16 9h2a2 2 0 0 1 2 2v10M3 21h18M8 7h4M8 11h4M8 15h4',
  metricas: 'M3 3v18h18M7 15l4-4 3 3 5-6',
  ia: 'M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM5 11a7 7 0 0 0 14 0M12 18v3M8 21h8',
  planos: 'M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8zM7.5 7.5h.01',
  rede: 'M3 12h4l3-8 4 16 3-8h4',
  integridade: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM7 12h2.5l1.5-3 2 6 1.5-3H17',
  sncr: 'M9 3h6a1 1 0 0 1 1 1v2H8V4a1 1 0 0 1 1-1zM8 5H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2M9 13l2 2 4-4',
  contatos: 'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM22 6l-10 7L2 6',
  ajuda: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6M12 17h.01',
  instalar: 'M12 3v12M7 10l5 5 5-5M4 19h16',
  semConexao: 'M2 2l20 20M8.5 16.4a5 5 0 0 1 7 0M5 12.9a10 10 0 0 1 5.2-2.8M19 12.9a10 10 0 0 0-2.2-1.6M2 8.8a15 15 0 0 1 4.2-2.6M22 8.8A15 15 0 0 0 10.7 5M12 20h.01',
  config: 'M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.9 1.2V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-2.9-1.2l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.7 1.7 0 0 0 3 15.1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.2-2.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.7 1.7 0 0 0 10 4.2V4a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 2.9 1.2l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0 1.2 2.9h.1a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
}

const principal = computed<NavItem[]>(() => [
  // Médico só da rede: a rede é a casa dele, vem primeiro.
  { label: 'Pacientes do bula', path: '/rede', icon: I.rede, show: () => auth.isPortal && auth.podeAtenderRede },
  { label: 'Início', path: '/inicio', icon: I.inicio, show: () => auth.canAccessAgenda },
  { label: 'Agenda', path: '/agenda', icon: I.agenda, show: () => auth.canAccessAgenda },
  { label: 'Pacientes', path: '/pacientes', icon: I.pacientes, show: () => !auth.isSuperAdmin },
  { label: 'Documentos', path: '/documentos', icon: I.documentos, show: () => auth.canAccessDocumentos },
  { label: 'Pacientes do bula', path: '/rede', icon: I.rede, show: () => !auth.isPortal && auth.podeAtenderRede },
  { label: 'Controlados', path: '/sncr', icon: I.sncr, show: () => auth.isDoctor && !auth.isPortal },
])

const gestao = computed<NavItem[]>(() => [
  { label: 'Financeiro', path: '/financeiro', icon: I.financeiro, show: () => auth.isClinicAdmin },
  { label: 'Convênios', path: '/convenios', icon: I.convenios, show: () => auth.isClinicAdmin },
  { label: 'Médicos', path: '/medicos', icon: I.medicos, show: () => auth.isAdmin },
  {
    label: 'Secretárias',
    path: '/secretarias',
    icon: I.secretarias,
    show: () => auth.isAdmin || (auth.isDoctor && auth.isConsultorio),
  },
  // Modo contingência: pendências, recusas e os computadores que guardam dados.
  { label: 'Feito sem conexão', path: '/contingencia', icon: I.semConexao, show: () => (auth.isDoctor || auth.isSecretary || auth.isAdmin) && !auth.isPortal },
])

const plataforma = computed<NavItem[]>(() => [
  { label: 'Clínicas', path: '/admin/clinicas', icon: I.clinicas, show: () => auth.isSuperAdmin },
  { label: 'Planos', path: '/admin/planos', icon: I.planos, show: () => auth.isSuperAdmin },
  { label: 'Rede bula', path: '/admin/rede', icon: I.rede, show: () => auth.isSuperAdmin },
  { label: 'Contatos', path: '/admin/contatos', icon: I.contatos, show: () => auth.isSuperAdmin },
  { label: 'Métricas', path: '/admin/metricas', icon: I.metricas, show: () => auth.isSuperAdmin },
  { label: 'IA', path: '/admin/ia', icon: I.ia, show: () => auth.isSuperAdmin },
  { label: 'Integridade', path: '/admin/integridade', icon: I.integridade, show: () => auth.isSuperAdmin },
  { label: 'Central de ajuda', path: '/admin/ajuda', icon: I.ajuda, show: () => auth.isSuperAdmin },
])

const grupos = computed(() =>
  [
    { titulo: '', itens: principal.value.filter((n) => n.show()) },
    { titulo: 'Gestão', itens: gestao.value.filter((n) => n.show()) },
    { titulo: 'Plataforma', itens: plataforma.value.filter((n) => n.show()) },
  ].filter((g) => g.itens.length > 0)
)

// ---- Menu ----
// Computador (>= 1024 px): menu fixo ao lado, recolhível, estado guardado por
// navegador. Celular e tablet: o menu vira gaveta que abre pelo botão do topo
// e fecha ao navegar, ao tocar fora ou com Esc.
const telaLarga = useMidia('(min-width: 1024px)', true)
const recolhido = useState('mb_menu_recolhido', () => false)
const menuAberto = ref(false)
/** Menu só com ícones: só no computador, com o menu recolhido. */
const compacto = computed(() => telaLarga.value && recolhido.value)
onMounted(() => {
  try {
    recolhido.value = localStorage.getItem('mb_menu_recolhido') === '1'
  } catch {}
})
function alternarMenu() {
  recolhido.value = !recolhido.value
  try {
    localStorage.setItem('mb_menu_recolhido', recolhido.value ? '1' : '0')
  } catch {}
}

// ---- Busca de paciente na barra superior ----
// No celular a busca fica atrás de um ícone e abre numa linha própria.
const busca = ref('')
const buscaAberta = ref(false)
const campoBusca = ref<HTMLInputElement | null>(null)
async function abrirBusca() {
  buscaAberta.value = true
  await nextTick()
  campoBusca.value?.focus()
}
function buscar() {
  const q = busca.value.trim()
  buscaAberta.value = false
  router.push({ path: '/pacientes', query: q ? { q } : {} })
}

watch(
  () => route.fullPath,
  () => {
    menuAberto.value = false
    buscaAberta.value = false
  }
)
watch(telaLarga, (larga) => {
  if (larga) menuAberto.value = false
})
// Com a gaveta aberta a página de trás não rola.
watch(menuAberto, (aberto) => {
  if (import.meta.client) document.documentElement.style.overflow = aberto ? 'hidden' : ''
})
function aoTeclar(e: KeyboardEvent) {
  if (e.key !== 'Escape') return
  if (menuAberto.value) menuAberto.value = false
  else if (buscaAberta.value) buscaAberta.value = false
}
onMounted(() => document.addEventListener('keydown', aoTeclar))
onBeforeUnmount(() => {
  document.removeEventListener('keydown', aoTeclar)
  document.documentElement.style.overflow = ''
})

const initials = (nome?: string | null) =>
  (nome || '?')
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((s) => s[0]?.toUpperCase())
    .join('')

const clinicaNome = computed(() => auth.user?.clinic?.name || 'med.bula')
const planoLabel = computed(() => {
  if (auth.isSuperAdmin) return 'Plataforma'
  if (auth.isPortal) return 'Rede bula'
  return auth.isConsultorio ? 'Plano Consultório' : auth.isClinica ? 'Plano Clínica' : ''
})

const roleLabel = computed(() => {
  if (auth.role === 'super_admin') return 'Super Admin'
  if (auth.role === 'admin') return 'Administrador'
  if (auth.role === 'doctor') return auth.user?.specialty || 'Médico'
  if (auth.role === 'secretary') return 'Secretária'
  return ''
})

const isActive = (path: string) =>
  path === '/inicio'
    ? route.path.startsWith('/inicio')
    : route.path.startsWith(path)

const linkClass = (path: string) => [
  'flex items-center gap-3 rounded-[10px] text-[14.5px] min-h-[44px] transition-colors',
  compacto.value ? 'justify-center px-0' : 'px-3',
  isActive(path)
    ? 'bg-bula-50 text-bula-700 font-bold'
    : 'text-slate-700 font-semibold hover:bg-slate-100 hover:text-slate-900',
]
</script>

<template>
  <div class="min-h-screen flex bg-[#f6f7f9]">
    <!-- Fundo escuro da gaveta (celular e tablet) -->
    <Transition
      enter-active-class="transition-opacity duration-200 ease-out"
      enter-from-class="opacity-0"
      leave-active-class="transition-opacity duration-150 ease-in"
      leave-to-class="opacity-0"
    >
      <div
        v-if="menuAberto"
        class="fixed inset-0 z-40 bg-slate-900/40 lg:hidden"
        aria-hidden="true"
        @click="menuAberto = false"
      />
    </Transition>

    <aside
      id="menu-principal"
      class="fixed inset-y-0 left-0 z-50 h-[100dvh] w-[min(288px,86vw)] px-3.5 shadow-2xl
             transition-[transform,visibility] duration-200 ease-out
             lg:sticky lg:top-0 lg:bottom-auto lg:z-auto lg:h-screen lg:shadow-none
             lg:visible lg:translate-x-0 lg:transition-[width]
             shrink-0 bg-white border-r border-slate-200 flex flex-col gap-5 py-5"
      :class="[
        menuAberto ? 'translate-x-0 visible' : '-translate-x-full invisible',
        compacto ? 'lg:w-[76px] lg:px-2.5' : 'lg:w-[248px] lg:px-3.5',
      ]"
      aria-label="Menu principal"
    >
      <div class="flex items-center gap-2" :class="compacto ? 'justify-center' : 'justify-between pl-2'">
        <NuxtLink to="/" class="flex" aria-label="Início do med.bula">
          <BulaLogo v-if="!compacto" :height="34" />
          <BulaLogo v-else variant="symbol" :height="34" />
        </NuxtLink>
        <button
          type="button"
          class="lg:hidden w-11 h-11 -mr-1.5 rounded-xl text-slate-500 hover:text-slate-900 hover:bg-slate-100 flex items-center justify-center"
          aria-label="Fechar menu"
          @click="menuAberto = false"
        >
          <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
      </div>

      <div
        class="flex items-center gap-2.5 rounded-xl border border-slate-200 min-h-[44px]"
        :class="compacto ? 'justify-center p-1.5' : 'p-2.5'"
        :title="clinicaNome"
      >
        <span class="w-8 h-8 rounded-lg bg-bula-100 text-bula-700 font-extrabold text-[13px] flex items-center justify-center shrink-0">
          {{ initials(clinicaNome) }}
        </span>
        <span v-if="!compacto" class="min-w-0">
          <span class="block text-[13.5px] font-bold text-slate-900 truncate">{{ clinicaNome }}</span>
          <span class="block text-xs text-slate-500 truncate">{{ planoLabel }}</span>
        </span>
      </div>

      <nav class="flex-1 overflow-y-auto overscroll-contain flex flex-col gap-4 -mx-1 px-1">
        <div v-for="g in grupos" :key="g.titulo || 'principal'" class="flex flex-col gap-0.5">
          <span
            v-if="g.titulo && !compacto"
            class="px-3 pb-1.5 text-[11.5px] font-bold uppercase tracking-[0.08em] text-slate-500"
          >{{ g.titulo }}</span>
          <span v-else-if="g.titulo" class="mx-2.5 mb-2 h-px bg-slate-200" />
          <NuxtLink
            v-for="item in g.itens"
            :key="item.path"
            :to="item.path"
            :class="linkClass(item.path)"
            :title="compacto ? item.label : undefined"
            :aria-label="compacto ? item.label : undefined"
            :aria-current="isActive(item.path) ? 'page' : undefined"
          >
            <svg class="w-5 h-5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path :d="item.icon" />
            </svg>
            <span v-if="!compacto">{{ item.label }}</span>
          </NuxtLink>
        </div>
      </nav>

      <div class="flex flex-col gap-2.5">
        <!-- Instalar o med.bula: ícone na área de trabalho e janela própria. -->
        <ClientOnly>
          <button
            v-if="instalacao.podeInstalar.value"
            type="button"
            :class="linkClass('/__instalar')"
            :title="compacto ? 'Instalar o med.bula' : undefined"
            :aria-label="compacto ? 'Instalar o med.bula' : undefined"
            data-instalar-app
            @click="instalarApp"
          >
            <svg class="w-5 h-5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path :d="I.instalar" />
            </svg>
            <span v-if="!compacto">Instalar o med.bula</span>
          </button>
        </ClientOnly>
        <NuxtLink
          v-if="!auth.isSuperAdmin"
          to="/ajuda"
          :class="linkClass('/ajuda')"
          :title="compacto ? 'Central de ajuda' : undefined"
          :aria-label="compacto ? 'Central de ajuda' : undefined"
          :aria-current="isActive('/ajuda') ? 'page' : undefined"
        >
          <svg class="w-5 h-5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path :d="I.ajuda" />
          </svg>
          <span v-if="!compacto">Central de ajuda</span>
        </NuxtLink>
        <NuxtLink
          to="/configuracoes"
          :class="linkClass('/configuracoes')"
          :title="compacto ? 'Configurações' : undefined"
          :aria-label="compacto ? 'Configurações' : undefined"
        >
          <svg class="w-5 h-5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path :d="I.config" />
          </svg>
          <span v-if="!compacto">Configurações</span>
        </NuxtLink>

        <div
          class="flex items-center gap-2.5 border-t border-slate-200 pt-3"
          :class="compacto ? 'flex-col' : 'px-1.5'"
        >
          <span class="w-9 h-9 rounded-full bg-marinho-900 text-white font-bold text-[13px] flex items-center justify-center shrink-0" :title="auth.user?.fullName || ''">
            {{ initials(auth.user?.fullName) }}
          </span>
          <span v-if="!compacto" class="flex-1 min-w-0">
            <span class="block text-[13.5px] font-bold text-slate-900 truncate">{{ auth.user?.fullName }}</span>
            <span class="block text-xs text-slate-500 truncate">{{ roleLabel }}</span>
          </span>
          <button
            type="button"
            @click="auth.logout()"
            class="w-11 h-11 lg:w-9 lg:h-9 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 flex items-center justify-center"
            aria-label="Sair"
            title="Sair"
          >
            <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M15 17l5-5-5-5M20 12H9M12 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7" />
            </svg>
          </button>
        </div>
      </div>
    </aside>

    <div class="flex-1 min-w-0 flex flex-col">
      <div class="sticky top-0 z-30">
      <!-- Modo contingência: sem servidor, o que se faz fica neste computador. -->
      <ClientOnly><ContingenciaFaixa /></ClientOnly>
      <header class="flex flex-wrap items-center gap-2 sm:gap-3 bg-white border-b border-slate-200 px-3 py-2.5 sm:px-5 sm:py-3 lg:pr-8">
        <!-- Celular e tablet: abre a gaveta -->
        <button
          type="button"
          class="lg:hidden w-11 h-11 rounded-xl border border-slate-200 text-slate-700 hover:bg-slate-50 flex items-center justify-center shrink-0"
          aria-label="Abrir menu"
          aria-controls="menu-principal"
          :aria-expanded="menuAberto"
          @click="menuAberto = true"
        >
          <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
        </button>
        <!-- Computador: recolhe e expande o menu -->
        <button
          type="button"
          @click="alternarMenu"
          class="hidden lg:flex w-11 h-11 rounded-xl border border-slate-200 text-slate-700 hover:bg-slate-50 items-center justify-center"
          :aria-label="recolhido ? 'Expandir menu' : 'Recolher menu'"
          :title="recolhido ? 'Expandir menu' : 'Recolher menu'"
        >
          <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM9 4v16" />
          </svg>
        </button>

        <!-- Símbolo da marca no topo quando o menu está escondido (o nome
             inteiro fica na gaveta) -->
        <NuxtLink :to="auth.homeRoute" class="lg:hidden flex items-center shrink-0" aria-label="med.bula, início">
          <BulaLogo variant="symbol" :height="30" />
        </NuxtLink>

        <form
          v-if="!auth.isSuperAdmin"
          role="search"
          class="items-center gap-2.5 h-11 px-3.5 rounded-xl border border-slate-200 bg-[#f6f7f9] text-slate-500 focus-within:border-bula-500 focus-within:ring-2 focus-within:ring-bula-500/15"
          :class="buscaAberta ? 'flex order-last basis-full' : 'hidden sm:flex flex-1 min-w-[200px] max-w-[520px]'"
          @submit.prevent="buscar"
        >
          <svg class="w-[18px] h-[18px] shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
            <circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" />
          </svg>
          <label for="busca-paciente" class="sr-only">Buscar paciente</label>
          <input
            id="busca-paciente"
            ref="campoBusca"
            v-model="busca"
            type="search"
            enterkeyhint="search"
            placeholder="Buscar paciente por nome, CPF ou telefone"
            class="flex-1 min-w-0 bg-transparent text-base sm:text-[14.5px] text-slate-900 placeholder:text-slate-500"
          />
          <button
            v-if="buscaAberta"
            type="button"
            class="sm:hidden -mr-2 w-9 h-9 rounded-lg text-slate-500 hover:text-slate-900 flex items-center justify-center"
            aria-label="Fechar busca"
            @click="buscaAberta = false"
          >
            <svg class="w-[18px] h-[18px]" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </form>

        <div class="ml-auto flex items-center gap-2 sm:gap-2.5">
          <AssinaturaAtiva v-if="auth.isDoctor" />
          <button
            v-if="!auth.isSuperAdmin"
            type="button"
            class="sm:hidden w-11 h-11 rounded-xl border border-slate-200 text-slate-700 hover:bg-slate-50 flex items-center justify-center"
            :class="buscaAberta ? 'bg-slate-100' : ''"
            aria-label="Abrir busca de paciente"
            :aria-expanded="buscaAberta"
            @click="buscaAberta ? (buscaAberta = false) : abrirBusca()"
          >
            <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
              <circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" />
            </svg>
          </button>
          <NuxtLink
            v-if="auth.canAccessAgenda && !route.path.startsWith('/agenda')"
            :to="{ path: '/agenda', query: { nova: '1' } }"
            class="btn-primary max-md:w-11 max-md:!px-0"
            aria-label="Nova consulta"
          >
            <svg class="w-5 h-5 md:w-[18px] md:h-[18px] shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
            <span class="hidden md:inline">Nova consulta</span>
          </NuxtLink>
        </div>
      </header>
      </div>

      <!-- Folga no pé: o fim da página rola para cima do botão "Suporte" do canto. -->
      <main class="flex-1 min-w-0 pb-24">
        <slot />
      </main>
    </div>
  </div>
</template>
