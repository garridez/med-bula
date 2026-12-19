<script setup lang="ts">
import { useConexaoSala, mensagemDaCamera } from '~/composables/useConexaoSala'
import { useSalaPaciente, type SalaPaciente } from '~/composables/useSala'

/**
 * Sala de vídeo do paciente (link que o médico mandou). Sem login: o token
 * do link é a chave. Antes de entrar: ver o médico, testar câmera e
 * microfone e aceitar o termo de telemedicina (e, à parte, a transcrição
 * por IA). A chamada não é gravada.
 */
definePageMeta({ layout: false })
useHead({ title: 'Teleconsulta · med.bula', meta: [{ name: 'robots', content: 'noindex, nofollow' }] })

const route = useRoute()
const token = computed(() => String(route.params.token ?? ''))
const api = useSalaPaciente(() => token.value)
const conexao = useConexaoSala('paciente', api.canal)

const sala = ref<SalaPaciente | null>(null)
const carregando = ref(true)
const erroCarga = ref('')
const fase = ref<'antes' | 'chamada' | 'saiu'>('antes')
const aceitaTele = ref(false)
const aceitaEscuta = ref(false)
const erro = ref('')
const abrindoCamera = ref(false)
const videoLocal = ref<HTMLVideoElement | null>(null)
const videoRemoto = ref<HTMLVideoElement | null>(null)
const temVariasCameras = ref(false)
let trava: any = null

async function carregar() {
  try {
    sala.value = (await api.mostrar()).data
    aceitaEscuta.value = sala.value.escutaConsentida
  } catch (e: any) {
    erroCarga.value = e?.status === 404 ? 'Este link não existe ou foi trocado pelo médico. Peça o link novo.' : mensagemErro(e, 'Não foi possível abrir a sala.')
  } finally {
    carregando.value = false
  }
}
onMounted(carregar)
onBeforeUnmount(() => {
  conexao.sair()
  void trava?.release?.().catch(() => undefined)
})

watch(
  () => conexao.local.value,
  async (s) => {
    await nextTick()
    if (videoLocal.value) videoLocal.value.srcObject = s
  }
)
watch(
  () => conexao.remoto.value,
  async (s) => {
    await nextTick()
    if (videoRemoto.value) videoRemoto.value.srcObject = s
  }
)
watch(fase, async () => {
  await nextTick()
  if (videoLocal.value) videoLocal.value.srcObject = conexao.local.value
  if (videoRemoto.value) videoRemoto.value.srcObject = conexao.remoto.value
})
watch(
  () => conexao.estado.value,
  (e) => {
    if (e === 'encerrada' && sala.value) sala.value.encerrada = true
  }
)

async function ligarCamera() {
  abrindoCamera.value = true
  erro.value = ''
  try {
    await conexao.prepararMidia()
    const dispositivos = await navigator.mediaDevices.enumerateDevices()
    temVariasCameras.value = dispositivos.filter((d) => d.kind === 'videoinput').length > 1
  } catch (e: any) {
    erro.value = mensagemDaCamera(e)
  } finally {
    abrindoCamera.value = false
  }
}

const podeEntrar = computed(() => !!conexao.local.value && (sala.value?.consentiu || aceitaTele.value))

async function entrar() {
  if (!sala.value || !podeEntrar.value) return
  erro.value = ''
  api.definirConsentimento({ consentimento: true, escuta: aceitaEscuta.value, versao: sala.value.termo.versao })
  const ok = await conexao.entrar()
  if (!ok) {
    erro.value = conexao.erro.value || 'Não foi possível entrar na sala.'
    return
  }
  sala.value.consentiu = true
  if (aceitaEscuta.value) sala.value.escutaConsentida = true
  fase.value = 'chamada'
  try {
    trava = await (navigator as any).wakeLock?.request('screen')
  } catch {
    trava = null
  }
}

function sair() {
  conexao.sair()
  fase.value = 'saiu'
  void trava?.release?.().catch(() => undefined)
}
async function voltar() {
  fase.value = 'antes'
  await ligarCamera()
  if (conexao.local.value) await entrar()
}
async function autorizarEscuta() {
  if (!sala.value) return
  try {
    await api.autorizarEscuta(sala.value.termo.versao)
    sala.value.escutaConsentida = true
  } catch (e: any) {
    erro.value = mensagemErro(e, 'Não foi possível registrar a autorização.')
  }
}

const escutaOk = computed(() => !!sala.value?.escutaConsentida || conexao.escutaConsentida.value)
const legenda = computed(() => {
  switch (conexao.estado.value) {
    case 'abrindo':
      return 'Entrando…'
    case 'aguardando':
      return 'Você está na sala. Aguardando o médico entrar.'
    case 'conectando':
      return 'Conectando com o médico…'
    case 'reconectando':
      return 'A conexão caiu. Reconectando…'
    case 'encerrada':
      return 'O médico encerrou a consulta.'
    case 'erro':
      return conexao.erro.value || 'A conexão falhou.'
    default:
      return ''
  }
})
const medicoLinha = computed(() => {
  const m = sala.value?.medico
  if (!m) return ''
  return [m.crm ? `CRM ${m.crm}${m.crmUf ? `/${m.crmUf}` : ''}` : null, m.especialidade].filter(Boolean).join(' · ')
})
</script>

<template>
  <!-- Chamada: tela cheia, escura -->
  <div v-if="fase === 'chamada'" class="fixed inset-0 bg-slate-950 text-white flex flex-col">
    <div class="relative flex-1 min-h-0">
      <video ref="videoRemoto" autoplay playsinline class="absolute inset-0 w-full h-full object-cover sm:object-contain" :class="conexao.remoto.value ? '' : 'invisible'" />
      <div v-if="conexao.estado.value !== 'conectada'" class="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center">
        <span v-if="conexao.estado.value !== 'encerrada'" class="w-3 h-3 rounded-full bg-emerald-400 animate-ping" aria-hidden="true" />
        <p class="text-[16px] font-semibold text-white/90" role="status">{{ legenda }}</p>
        <p class="text-[13px] text-white/60">{{ sala?.medico.nome }}</p>
        <a v-if="conexao.estado.value === 'encerrada'" href="/" class="mt-2 text-[13px] font-semibold text-white/70 underline">Fechar</a>
      </div>
      <video
        v-show="conexao.camLigada.value"
        ref="videoLocal"
        autoplay
        playsinline
        muted
        class="absolute top-3 right-3 w-[28%] max-w-[180px] aspect-[3/4] sm:aspect-video object-cover rounded-xl border border-white/25 bg-slate-800 -scale-x-100"
      />
      <div class="absolute top-3 left-3 right-[34%] space-y-1">
        <p class="text-[13px] font-bold drop-shadow">{{ sala?.medico.nome }}</p>
        <button v-if="!escutaOk && conexao.estado.value !== 'encerrada'" type="button" class="text-[12px] font-semibold text-white/80 underline" @click="autorizarEscuta">Autorizar a transcrição por IA</button>
      </div>
    </div>
    <div class="shrink-0 flex items-center justify-center gap-3 px-4 py-4 bg-slate-950/90">
      <button type="button" class="w-14 h-14 rounded-full flex items-center justify-center" :class="conexao.micLigado.value ? 'bg-white/15' : 'bg-red-600'" :aria-label="conexao.micLigado.value ? 'Desligar microfone' : 'Ligar microfone'" @click="conexao.alternarMic()">
        <svg class="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /><path v-if="!conexao.micLigado.value" d="M4 4l16 16" /></svg>
      </button>
      <button type="button" class="w-14 h-14 rounded-full flex items-center justify-center disabled:opacity-40" :disabled="conexao.semCamera.value" :class="conexao.camLigada.value ? 'bg-white/15' : 'bg-red-600'" :aria-label="conexao.camLigada.value ? 'Desligar câmera' : 'Ligar câmera'" @click="conexao.alternarCam()">
        <svg class="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="7" width="13" height="10" rx="2" /><path d="M16 11l5-3v8l-5-3z" /><path v-if="!conexao.camLigada.value" d="M3 4l18 16" /></svg>
      </button>
      <button v-if="temVariasCameras" type="button" class="w-14 h-14 rounded-full bg-white/15 flex items-center justify-center" aria-label="Trocar de câmera" @click="conexao.virarCamera()">
        <svg class="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h3l2-2h6l2 2h3v12H4z" /><path d="M9 13a3 3 0 0 1 5-2.2M15 13a3 3 0 0 1-5 2.2" /><path d="M14 9v2h-2M10 17v-2h2" /></svg>
      </button>
      <button type="button" class="h-14 px-6 rounded-full bg-red-600 font-bold text-[15px]" @click="sair">Sair</button>
    </div>
  </div>

  <!-- Antes de entrar / depois de sair -->
  <div v-else class="min-h-screen bg-slate-50 flex flex-col">
    <header class="bg-white border-b border-slate-200 px-5 py-4">
      <div class="max-w-md mx-auto flex items-center gap-3">
        <BulaLogo :height="28" />
        <span class="text-xs text-slate-500 border-l border-slate-200 pl-3">Teleconsulta</span>
      </div>
    </header>

    <main class="flex-1 px-4 py-6 sm:py-10">
      <div class="max-w-md mx-auto space-y-4">
        <div v-if="carregando" class="card p-12 text-center text-slate-500">Carregando…</div>
        <div v-else-if="erroCarga" class="card p-8 text-center space-y-1">
          <h1 class="text-base font-semibold text-slate-900">Link indisponível</h1>
          <p class="text-sm text-slate-600">{{ erroCarga }}</p>
        </div>

        <template v-else-if="sala">
          <section class="card p-5 space-y-1">
            <p class="text-[12.5px] font-bold uppercase tracking-wide text-bula-600">Teleconsulta{{ sala.paciente ? ` de ${sala.paciente}` : '' }}</p>
            <h1 class="text-[20px] font-extrabold text-marinho-900">{{ sala.medico.nome }}</h1>
            <p v-if="medicoLinha" class="text-[13.5px] text-slate-600">{{ medicoLinha }}</p>
            <p v-if="sala.agendadaPara" class="text-[13px] text-slate-500">Marcada para {{ formatDateTimeBR(sala.agendadaPara) }}</p>
          </section>

          <section v-if="sala.encerrada" class="card p-5 text-center space-y-1">
            <h2 class="text-[17px] font-extrabold text-slate-900">Consulta encerrada</h2>
            <p class="text-[14px] text-slate-600">Esta sala não está mais aberta. Se precisar, fale com o consultório.</p>
          </section>

          <section v-else-if="fase === 'saiu'" class="card p-5 space-y-3 text-center">
            <h2 class="text-[17px] font-extrabold text-slate-900">Você saiu da consulta</h2>
            <p class="text-[14px] text-slate-600">Se saiu sem querer, volte. O médico continua na sala.</p>
            <button type="button" class="btn-primary h-12 w-full" @click="voltar">Voltar para a consulta</button>
          </section>

          <template v-else>
            <section class="card overflow-hidden">
              <div class="relative bg-slate-900 aspect-video">
                <video v-show="conexao.local.value" ref="videoLocal" autoplay playsinline muted class="absolute inset-0 w-full h-full object-cover -scale-x-100" />
                <div v-if="!conexao.local.value" class="absolute inset-0 flex flex-col items-center justify-center gap-3 p-4 text-center">
                  <p class="text-[13.5px] text-white/80">Teste a câmera e o microfone antes de entrar.</p>
                  <button type="button" class="btn-primary h-11" :disabled="abrindoCamera" @click="ligarCamera">{{ abrindoCamera ? 'Abrindo…' : 'Ligar câmera e microfone' }}</button>
                </div>
                <p v-else-if="conexao.semCamera.value" class="absolute inset-0 flex items-center justify-center text-[13.5px] text-white/80 p-4 text-center">
                  Sem câmera neste aparelho: a consulta segue só com áudio.
                </p>
              </div>
            </section>

            <section class="card divide-y divide-slate-100">
              <label v-if="!sala.consentiu" class="flex items-start gap-3 px-4 py-3.5 cursor-pointer">
                <input v-model="aceitaTele" type="checkbox" class="mt-0.5 w-5 h-5 shrink-0 accent-[#c62828]" />
                <span class="space-y-0.5">
                  <span class="block text-[14.5px] font-bold text-slate-900">Consulta a distância</span>
                  <span class="block text-[13px] leading-relaxed text-slate-600">{{ sala.termo.telemedicina }}</span>
                </span>
              </label>
              <label class="flex items-start gap-3 px-4 py-3.5 cursor-pointer">
                <input v-model="aceitaEscuta" type="checkbox" :disabled="sala.escutaConsentida" class="mt-0.5 w-5 h-5 shrink-0 accent-[#c62828]" />
                <span class="space-y-0.5">
                  <span class="block text-[14.5px] font-bold text-slate-900">Transcrição por IA (opcional)</span>
                  <span class="block text-[13px] leading-relaxed text-slate-600">{{ sala.termo.escuta }}</span>
                </span>
              </label>
            </section>

            <p v-if="erro" class="text-sm text-red-700" role="alert">{{ erro }}</p>
            <button type="button" class="btn-primary h-12 w-full" :disabled="!podeEntrar || conexao.estado.value === 'abrindo'" @click="entrar">
              {{ conexao.estado.value === 'abrindo' ? 'Entrando…' : 'Entrar na consulta' }}
            </button>
            <p class="text-[12.5px] text-slate-500 text-center">A chamada não é gravada. Use fones de ouvido se estiver em lugar com barulho.</p>
          </template>
        </template>
      </div>
    </main>
  </div>
</template>
