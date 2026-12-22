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
const erro = ref('')
const abrindoCamera = ref(false)
const videoLocal = ref<HTMLVideoElement | null>(null)
const videoRemoto = ref<HTMLVideoElement | null>(null)
const temVariasCameras = ref(false)
let trava: any = null
/** O navegador segurou o som (sem toque na tela depois de recarregar): pede um toque. */
const precisaToque = ref(false)
const agora = ref(Date.now())
let relogio: ReturnType<typeof setInterval> | null = null

// Página recarregada, aba fechada sem querer ou navegador que caiu no meio da
// consulta: quem estava na chamada há pouco volta direto, sem refazer os passos.
const CHAVE_NA_CHAMADA = () => `mb_sala_${token.value}`
const JANELA_RETOMADA_MS = 3 * 60_000
function marcarNaChamada(sim: boolean) {
  try {
    if (sim) localStorage.setItem(CHAVE_NA_CHAMADA(), String(Date.now()))
    else localStorage.removeItem(CHAVE_NA_CHAMADA())
  } catch {
    /* sem armazenamento: volta pelos passos normais */
  }
}
function estavaNaChamada(): boolean {
  try {
    return Date.now() - Number(localStorage.getItem(CHAVE_NA_CHAMADA()) || 0) < JANELA_RETOMADA_MS
  } catch {
    return false
  }
}
const retomando = ref(false)

async function carregar() {
  try {
    sala.value = (await api.mostrar()).data
  } catch (e: any) {
    erroCarga.value = e?.status === 404 ? 'Este link não existe ou foi trocado pelo médico. Peça o link novo.' : mensagemErro(e, 'Não foi possível abrir a sala.')
  } finally {
    carregando.value = false
  }
}
async function travarTela() {
  try {
    if (!trava || trava.released) trava = await (navigator as any).wakeLock?.request('screen')
  } catch {
    trava = null
  }
}
/** A trava de tela cai quando a aba some: ao voltar, pede de novo e garante o som. */
function aoVerAba() {
  if (document.visibilityState !== 'visible' || fase.value !== 'chamada') return
  void travarTela()
  void tocar()
}
onMounted(async () => {
  await carregar()
  relogio = setInterval(() => {
    agora.value = Date.now()
    // Marca de "estou na chamada", renovada a cada 20 s.
    if (fase.value === 'chamada' && Math.floor(agora.value / 1000) % 20 === 0) marcarNaChamada(true)
  }, 1000)
  document.addEventListener('visibilitychange', aoVerAba)
  if (sala.value && !sala.value.encerrada && sala.value.consentiu && estavaNaChamada()) {
    retomando.value = true
    await voltar()
    retomando.value = false
  }
})
onBeforeUnmount(() => {
  conexao.sair()
  if (relogio) clearInterval(relogio)
  document.removeEventListener('visibilitychange', aoVerAba)
  void trava?.release?.().catch(() => undefined)
})

/** Toca o vídeo do médico; se o navegador barrar o som, a tela pede um toque. */
async function tocar() {
  const v = videoRemoto.value
  if (!v || !v.srcObject) return
  try {
    await v.play()
    precisaToque.value = false
  } catch (e: any) {
    if (e?.name === 'NotAllowedError') precisaToque.value = true
  }
}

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
    void tocar()
  }
)
watch(fase, async () => {
  await nextTick()
  if (videoLocal.value) videoLocal.value.srcObject = conexao.local.value
  if (videoRemoto.value) videoRemoto.value.srcObject = conexao.remoto.value
  void tocar()
})
watch(
  () => conexao.estado.value,
  (e) => {
    if (e === 'encerrada' && sala.value) sala.value.encerrada = true
    if (e === 'encerrada' || e === 'erro') marcarNaChamada(false)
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
  api.definirConsentimento({ consentimento: true, versao: sala.value.termo.versao })
  const ok = await conexao.entrar()
  if (!ok) {
    erro.value = conexao.erro.value || 'Não foi possível entrar na sala.'
    return
  }
  sala.value.consentiu = true
  fase.value = 'chamada'
  marcarNaChamada(true)
  await travarTela()
}

function sair() {
  conexao.sair()
  fase.value = 'saiu'
  marcarNaChamada(false)
  void trava?.release?.().catch(() => undefined)
}
async function voltar() {
  fase.value = 'antes'
  await ligarCamera()
  if (conexao.local.value) await entrar()
}
const SEM_INTERNET = 'Você está sem internet. A consulta continua aberta: a chamada volta sozinha quando a conexão voltar.'
const MEDICO_CAIU = 'O médico perdeu a conexão. Fique nesta tela: a chamada volta sozinha.'
const legenda = computed(() => {
  const e = conexao.estado.value
  if (conexao.rede.value === 'sem_internet' && ['aguardando', 'conectando', 'reconectando'].includes(e)) return SEM_INTERNET
  switch (e) {
    case 'abrindo':
      return 'Entrando…'
    case 'aguardando':
      if (conexao.caiuEm.value) return MEDICO_CAIU
      return conexao.jaConectou.value ? 'O médico saiu da chamada. Aguarde nesta tela: ele pode voltar.' : 'Você está na sala. Aguardando o médico entrar.'
    case 'conectando':
      return 'Conectando com o médico…'
    case 'reconectando':
      return conexao.outroOnline.value ? 'A conexão caiu. Reconectando…' : MEDICO_CAIU
    case 'encerrada':
      return 'O médico encerrou a consulta.'
    case 'erro':
      return conexao.erro.value || 'A conexão falhou.'
    default:
      return ''
  }
})
/** Segundos desde a queda, para a tela mostrar que está tentando. */
const caidaHa = computed(() => (conexao.caiuEm.value ? Math.max(0, Math.round((agora.value - conexao.caiuEm.value) / 1000)) : 0))
const tentando = computed(() => ['conectando', 'reconectando'].includes(conexao.estado.value) || (conexao.estado.value === 'aguardando' && !!conexao.caiuEm.value))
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
      <!-- Fora do ar: por cima da última imagem (no reinício leve o vídeo fica parado, não some). -->
      <div v-if="conexao.estado.value !== 'conectada'" class="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center bg-slate-950/75" data-sala-fora>
        <span v-if="conexao.estado.value !== 'encerrada' && conexao.estado.value !== 'erro'" class="w-3 h-3 rounded-full bg-emerald-400 animate-ping" aria-hidden="true" />
        <p class="text-[16px] font-semibold text-white/90 max-w-sm" role="status" data-sala-legenda>{{ legenda }}</p>
        <p v-if="tentando && caidaHa >= 5" class="text-[13px] text-white/60 tabular-nums">Sem conexão há {{ caidaHa }} s</p>
        <p v-else class="text-[13px] text-white/60">{{ sala?.medico.nome }}</p>
        <template v-if="tentando && caidaHa >= 20">
          <p class="text-[13px] text-white/75 max-w-xs">Se puder, troque de rede (Wi-Fi ou dados móveis) ou chegue mais perto do roteador. Não precisa sair desta tela.</p>
          <button type="button" class="h-11 px-5 rounded-full bg-white/15 text-[14px] font-bold" data-sala-tentar @click="conexao.tentarAgora()">Tentar agora</button>
        </template>
        <a v-if="conexao.estado.value === 'encerrada'" href="/" class="mt-2 text-[13px] font-semibold text-white/70 underline">Fechar</a>
      </div>
      <button
        v-else-if="precisaToque"
        type="button"
        class="absolute inset-0 flex items-center justify-center bg-slate-950/60 text-[16px] font-bold"
        data-sala-toque
        @click="tocar"
      >
        Toque para ouvir o médico
      </button>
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
        <p v-if="conexao.estado.value === 'conectada' && conexao.qualidade.value === 'fraca'" class="inline-block rounded-full bg-amber-500/90 px-2.5 py-1 text-[12px] font-bold text-slate-950" data-sala-fraca>
          Internet fraca{{ conexao.camLigada.value ? ': desligar a sua câmera ajuda a manter o som' : '' }}
        </p>
      </div>
      <p v-if="conexao.estado.value === 'conectada' && conexao.erro.value" class="absolute bottom-3 left-3 right-3 rounded-xl bg-slate-950/80 px-3 py-2 text-[13px] text-white" role="alert" data-sala-aviso>
        {{ conexao.erro.value }}
      </p>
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

          <section v-else-if="retomando" class="card p-8 text-center space-y-2" data-sala-retomando>
            <span class="inline-block w-3 h-3 rounded-full bg-emerald-500 animate-ping" aria-hidden="true" />
            <p class="text-[15px] font-semibold text-slate-800">Voltando para a consulta…</p>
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
            </section>
            <p class="text-[12.5px] text-slate-500">
              Como tratamos os seus dados:
              <a href="/privacidade" target="_blank" rel="noopener" class="font-semibold text-slate-600 underline underline-offset-2">Política de privacidade</a>
              ·
              <a href="/termos" target="_blank" rel="noopener" class="font-semibold text-slate-600 underline underline-offset-2">Termos de uso</a>
            </p>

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
