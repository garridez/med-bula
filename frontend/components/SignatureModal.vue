<script setup lang="ts">
import {
  useSignature,
  type SignatureProviderMeta,
  type CreateSessionResult,
} from '~/composables/useSignature'
import { useAssinaturaAtiva } from '~/composables/useAssinaturaAtiva'

const props = defineProps<{
  open: boolean
  documentIds: string[]
  /** Pré-seleciona provider (vem do médico). */
  defaultProvider?: string | null
  /** Por que estes documentos pedem o QR code mesmo com a assinatura do dia. */
  motivo?: 'exige_aprovacao' | 'sessao_encerrada' | null
}>()

const emit = defineEmits<{
  close: []
  signed: [documentIds: string[]]
}>()

const sig = useSignature()
const assinatura = useAssinaturaAtiva()
const aviso = useAviso()

// "Manter a assinatura ativa hoje": já vem marcada. Se o médico desmarcar,
// este navegador lembra e a opção passa a vir desmarcada.
const CHAVE_MANTER = 'mb_assinatura_manter'
const manter = ref(true)
const podeOferecerManter = computed(
  () => assinatura.podeManter.value && !assinatura.ativa.value && providersDisponiveis.value.length > 0
)
watch(manter, (v) => {
  try {
    localStorage.setItem(CHAVE_MANTER, v ? '1' : '0')
  } catch {
    /* segue sem lembrar */
  }
})

const providers = ref<SignatureProviderMeta[]>([])
const providersCarregados = ref(false)
/** Só os que estão configurados no servidor. */
const providersDisponiveis = computed(() => providers.value.filter((p) => p.available))
const selectedProvider = ref<string>('')
const session = ref<CreateSessionResult | null>(null)
const status = ref<
  'idle' | 'pending' | 'authenticated' | 'signing' | 'signed' | 'failed' | 'expired'
>('idle')
const error = ref<string | null>(null)
const loading = ref(false)
let pollInterval: any = null
let popupRef: Window | null = null

/*
 | A página do VIDaaS abre DENTRO do modal (iframe), não em pop-up: o Safari
 | do iPhone bloqueia o window.open que vem depois de um await ("Pop-up
 | bloqueado pelo navegador"). O VIDaaS aceita ser incorporado (sem
 | X-Frame-Options nem frame-ancestors, conferido em 18/12/2026) e se adapta:
 | no computador mostra o QR code; no celular mostra "Autenticar com VIDaaS",
 | que abre o aplicativo direto, sem escanear nada. Aprovado no app, a página
 | volta para o nosso /api/signature/callback e o polling abaixo segue.
 | "Abrir em outra janela" continua como saída, aberto no próprio clique.
 */
const iframeVersao = ref(0)
const noCelular = computed(
  () => import.meta.client && /iPhone|iPad|iPod|Android/i.test(navigator.userAgent)
)

/*
 | Safari do iPhone/iPad: o botão "Autenticar com VIDaaS" usa o link
 | vidaas://, e o Safari não deixa um quadro de outro site abrir o app
 | (no Chrome do iPhone funcionou; no Safari não, 18/12). Nele a página do
 | VIDaaS abre numa ABA, que nasce no próprio toque em "Assinar agora"
 | (antes de qualquer await, senão o Safari bloqueia) e recebe o endereço
 | quando a sessão fica pronta. Aprovado no app, a aba volta para o nosso
 | /callback, que se fecha sozinha; o polling daqui conclui a assinatura.
 */
const abaSeparada = computed(() => {
  if (!import.meta.client) return false
  const ua = navigator.userAgent
  const outroNavegador = /CriOS|FxiOS|EdgiOS|OPiOS|GSA\//.test(ua)
  const iphone = /iPhone|iPod/.test(ua)
  const ipad = /iPad/.test(ua) || (/Macintosh/.test(ua) && (navigator.maxTouchPoints ?? 0) > 1)
  return (iphone || ipad) && /Safari\//.test(ua) && !outroNavegador
})
const abaBloqueada = ref(false)

watch(
  () => props.open,
  async (open) => {
    if (open) {
      reset()
      try {
        manter.value = localStorage.getItem(CHAVE_MANTER) !== '0'
      } catch {
        manter.value = true
      }
      await Promise.all([loadProviders(), assinatura.atualizar()])
    } else {
      stopPolling()
      closePopup()
    }
  }
)

async function loadProviders() {
  try {
    const res = await sig.providers()
    providers.value = res.data
    providersCarregados.value = true
    const lista = providersDisponiveis.value
    selectedProvider.value =
      props.defaultProvider && lista.find((p) => p.id === props.defaultProvider)
        ? props.defaultProvider
        : lista[0]?.id ?? ''
  } catch (e: any) {
    error.value = mensagemErro(e, 'Não foi possível carregar a assinatura digital.')
  }
}

function reset() {
  session.value = null
  status.value = 'idle'
  error.value = null
}

function closePopup() {
  if (popupRef && !popupRef.closed) {
    try {
      popupRef.close()
    } catch {
      /* ignore */
    }
  }
  popupRef = null
}

async function startSession() {
  if (!selectedProvider.value) return
  loading.value = true
  error.value = null
  abaBloqueada.value = false
  // Safari do iPhone: a aba precisa nascer AGORA, no toque (ver abaSeparada).
  let aba: Window | null = null
  if (abaSeparada.value) {
    aba = window.open('', '_blank')
    if (aba) {
      try {
        aba.document.title = 'VIDaaS'
        aba.document.body.innerHTML =
          '<p style="font-family:-apple-system,sans-serif;padding:32px;color:#334155">Abrindo o VIDaaS…</p>'
      } catch {
        /* segue */
      }
    }
  }
  try {
    const res = await sig.createSession({
      provider: selectedProvider.value,
      documentIds: props.documentIds,
      manter: podeOferecerManter.value && manter.value,
    })
    session.value = res.data
    status.value = 'pending'
    iframeVersao.value++
    if (abaSeparada.value) {
      if (aba && !aba.closed) {
        aba.location.href = res.data.authorizeUrl
        popupRef = aba
      } else {
        abaBloqueada.value = true
      }
    }
    // A página do VIDaaS entra no iframe do modal (ver o comentário lá em cima).
    startPolling()
  } catch (e: any) {
    try {
      aba?.close()
    } catch {
      /* ignore */
    }
    error.value = mensagemErro(e, 'Erro ao iniciar sessão')
  } finally {
    loading.value = false
  }
}

/**
 * Saída manual: abre a página do VIDaaS em outra janela. Chamado direto no
 * clique (sem await antes), então o navegador não bloqueia. Se bloquear
 * mesmo assim, só avisa: o iframe continua valendo.
 */
function abrirEmOutraJanela() {
  if (!import.meta.client || !session.value) return
  const url = session.value.authorizeUrl
  if (noCelular.value) {
    popupRef = window.open(url, '_blank')
  } else {
    const w = 600
    const h = 720
    const left = Math.max(0, (window.screen.width - w) / 2)
    const top = Math.max(0, (window.screen.height - h) / 2)
    popupRef = window.open(
      url,
      'vidaas-auth',
      `width=${w},height=${h},left=${left},top=${top},toolbar=0,menubar=0,status=0,location=1`
    )
  }
  if (!popupRef || popupRef.closed) {
    aviso.erro(
      abaSeparada.value
        ? 'O Safari bloqueou a nova aba. Em Ajustes > Apps > Safari, desligue Bloquear Pop-ups.'
        : 'O navegador bloqueou a nova janela. Use o VIDaaS que está aqui no quadro.'
    )
  } else {
    abaBloqueada.value = false
  }
}

/** O QR code do VIDaaS vale 2 minutos: gera outro sem perder a sessão. */
function gerarNovoCodigo() {
  iframeVersao.value++
}

function startPolling() {
  stopPolling()
  pollInterval = setInterval(async () => {
    if (!session.value) return
    try {
      const res = await sig.getSession(session.value.sessionId)
      const s = res.data.status
      status.value = s
      if (res.data.error) error.value = res.data.error
      if (s === 'signed') {
        stopPolling()
        closePopup()
        await assinatura.atualizar()
        emit('signed', props.documentIds)
      } else if (s === 'failed' || s === 'expired') {
        stopPolling()
        closePopup()
      }
    } catch (e: any) {
      console.error(e)
    }
  }, 2000)
}

function stopPolling() {
  if (pollInterval) clearInterval(pollInterval)
  pollInterval = null
}

onBeforeUnmount(() => {
  stopPolling()
  closePopup()
})

const statusLabel = computed(() => {
  switch (status.value) {
    case 'idle':
      return ''
    case 'pending':
      return 'Aguardando a sua aprovação no VIDaaS…'
    case 'authenticated':
      return 'Certificado autorizado'
    case 'signing':
      return props.documentIds.length === 1 ? 'Assinando o documento…' : 'Assinando os documentos…'
    case 'signed':
      return props.documentIds.length === 1 ? 'Documento assinado.' : 'Documentos assinados.'
    case 'failed':
      return 'A assinatura não foi concluída'
    case 'expired':
      return 'O tempo para assinar acabou'
  }
})

const isFinished = computed(() => ['signed', 'failed', 'expired'].includes(status.value))
const inProgress = computed(() =>
  ['pending', 'authenticated', 'signing'].includes(status.value)
)
</script>

<template>
  <Modal
    :open="open"
    title="Assinar com certificado digital"
    subtitle="ICP-Brasil"
    size="md"
    :close-on-backdrop="!session || isFinished"
    @close="emit('close')"
  >
    <div class="p-6">
      <!-- Estado inicial: escolher provider -->
      <div v-if="!session" class="space-y-4">
        <p class="text-sm text-slate-600">
          Você vai assinar
          <strong>{{ documentIds.length }} documento{{ documentIds.length === 1 ? '' : 's' }}</strong>
          com seu certificado digital.
        </p>

        <div v-if="providersDisponiveis.length > 1">
          <label class="label">Certificado</label>
          <select v-model="selectedProvider" class="input" :disabled="loading">
            <option v-for="p in providersDisponiveis" :key="p.id" :value="p.id">
              {{ p.name }}
            </option>
          </select>
        </div>
        <p v-if="providersDisponiveis.length" class="text-sm text-slate-600">
          O <strong>{{ providersDisponiveis.find((p) => p.id === selectedProvider)?.name ?? 'certificado' }}</strong>
          {{ abaSeparada ? 'abre em outra aba' : 'abre aqui mesmo' }}. Você aprova a assinatura no aplicativo do seu celular.
        </p>
        <p
          v-if="motivo === 'exige_aprovacao' && providersDisponiveis.length"
          class="p-3 rounded-xl bg-slate-50 border border-slate-200 text-sm text-slate-700"
        >
          Notificação de receita (azul, amarela, retinoide ou talidomida) pede a sua aprovação
          no aplicativo a cada receita, mesmo com a assinatura de hoje ativa.
        </p>
        <p
          v-else-if="motivo === 'sessao_encerrada' && providersDisponiveis.length"
          class="p-3 rounded-xl bg-slate-50 border border-slate-200 text-sm text-slate-700"
        >
          A assinatura de hoje não está mais ativa. Aprove de novo no aplicativo.
        </p>

        <label
          v-if="podeOferecerManter"
          class="flex items-start gap-3 p-3 rounded-xl border border-slate-200 cursor-pointer hover:bg-slate-50"
        >
          <input v-model="manter" type="checkbox" class="mt-0.5 w-5 h-5 rounded border-slate-300 text-bula-600 focus:ring-bula-500" :disabled="loading" />
          <span class="text-sm text-slate-700">
            <strong class="block text-slate-900">Manter a assinatura ativa hoje</strong>
            Os próximos documentos saem assinados sem novo QR code, até o fim do dia ou até você
            ficar {{ assinatura.estado.value.inatividadeMin }} minutos sem usar o sistema.
            Notificação de receita (azul e amarela) sempre pede o aplicativo.
          </span>
        </label>

        <p
          v-if="!providersDisponiveis.length && providersCarregados"
          class="p-3 rounded-xl bg-amber-50 border border-amber-200 text-sm text-amber-900"
        >
          A assinatura digital ainda não está ligada neste ambiente. Os documentos ficam em
          "Aguardando assinatura" e podem ser assinados depois, em Documentos. Avise o suporte do med.bula.
        </p>

        <div
          v-if="error"
          class="p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700"
        >
          {{ error }}
        </div>
      </div>

      <!-- Estado: aguardando a aprovação no VIDaaS (página dele aqui dentro) -->
      <div v-else-if="status === 'pending'" class="space-y-3">
        <div v-if="abaSeparada" class="space-y-4 py-2">
          <p class="text-sm text-slate-600">
            <template v-if="abaBloqueada">
              Toque em <strong>Abrir o VIDaaS</strong>. Na página que abrir, toque em
              <strong>Autenticar com VIDaaS</strong>, aprove no aplicativo e volte para esta aba.
            </template>
            <template v-else>
              O VIDaaS abriu em outra aba do Safari. Lá, toque em <strong>Autenticar com VIDaaS</strong>,
              aprove no aplicativo e volte para esta aba. A assinatura termina sozinha.
            </template>
          </p>
          <button type="button" class="btn-primary w-full justify-center !py-3" @click="abrirEmOutraJanela">
            {{ abaBloqueada ? 'Abrir o VIDaaS' : 'Abrir o VIDaaS de novo' }}
          </button>
          <p class="flex items-center justify-center gap-2 text-xs text-slate-500">
            <span class="w-2 h-2 rounded-full bg-bula-500 animate-pulse" aria-hidden="true"></span>
            Aguardando a aprovação
          </p>
        </div>
        <template v-else>
        <p class="text-sm text-slate-600">
          <template v-if="noCelular">
            Toque em <strong>Autenticar com VIDaaS</strong>, aprove no aplicativo e volte para esta tela.
          </template>
          <template v-else>
            Abra o aplicativo <strong>VIDaaS</strong> no celular e escaneie o QR code.
          </template>
        </p>
        <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-slate-500">
          <span class="inline-flex items-center gap-2 whitespace-nowrap">
            <span class="w-2 h-2 rounded-full bg-bula-500 animate-pulse" aria-hidden="true"></span>
            Aguardando a aprovação
          </span>
          <span class="flex gap-3">
            <button type="button" class="underline whitespace-nowrap hover:text-slate-900" @click="gerarNovoCodigo">
              Gerar de novo
            </button>
            <button type="button" class="underline whitespace-nowrap hover:text-slate-900" @click="abrirEmOutraJanela">
              Abrir em outra janela
            </button>
          </span>
        </div>
        <div class="rounded-xl border border-slate-200 overflow-hidden bg-white">
          <iframe
            :key="iframeVersao"
            :src="session.authorizeUrl"
            title="Autorização da assinatura no VIDaaS"
            class="block w-full"
            style="height: min(560px, 55vh)"
            frameborder="0"
          />
        </div>
        </template>
      </div>

      <!-- Estado: autorizado, assinando -->
      <div v-else-if="inProgress" class="space-y-5 text-center py-4">
        <div class="relative w-16 h-16 mx-auto">
          <div class="absolute inset-0 rounded-full border-4 border-slate-100"></div>
          <div
            class="absolute inset-0 rounded-full border-4 border-bula-500 border-t-transparent animate-spin"
          ></div>
        </div>

        <div>
          <h3 class="font-semibold text-slate-900 text-base">{{ statusLabel }}</h3>
          <p v-if="status === 'authenticated'" class="text-sm text-slate-600 mt-2">
            Certificado autorizado. Assinando…
          </p>
          <p v-else-if="status === 'signing'" class="text-sm text-slate-600 mt-2">
            Aplicando a assinatura ICP-Brasil.
          </p>
        </div>

      </div>

      <!-- Estado: sucesso/erro -->
      <div v-else class="space-y-4 text-center py-6">
        <div
          v-if="status === 'signed'"
          class="w-16 h-16 mx-auto rounded-full bg-emerald-100 flex items-center justify-center"
        >
          <svg class="w-8 h-8 text-emerald-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="3" d="M5 13l4 4L19 7" />
          </svg>
        </div>
        <div
          v-else
          class="w-16 h-16 mx-auto rounded-full bg-red-100 flex items-center justify-center"
        >
          <svg class="w-8 h-8 text-red-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="3" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </div>
        <h3 class="text-lg font-semibold text-slate-900">{{ statusLabel }}</h3>
        <p v-if="status === 'signed' && session.manter && assinatura.ativa.value" class="text-sm text-slate-600 px-4">
          A assinatura fica ativa até {{ assinatura.ate.value }}. Os próximos documentos saem
          assinados sem novo QR code.
        </p>
        <p v-else-if="status === 'signed' && session.manter" class="text-sm text-slate-600 px-4">
          O certificado não liberou a assinatura para os próximos documentos. O próximo pede o
          QR code de novo.
        </p>
        <p v-if="error" class="text-sm text-red-600 px-4">{{ error }}</p>
      </div>
    </div>

    <template #footer>
      <button
        v-if="!session"
        type="button"
        @click="emit('close')"
        class="btn-secondary"
        :disabled="loading"
      >
        Assinar depois
      </button>
      <button
        v-if="!session"
        type="button"
        @click="startSession"
        class="btn-primary"
        :disabled="loading || !selectedProvider || !providersDisponiveis.length"
      >
        {{ loading ? 'Abrindo…' : 'Assinar agora' }}
      </button>

      <button v-else-if="inProgress" type="button" @click="emit('close')" class="btn-secondary">
        Cancelar
      </button>

      <button
        v-else-if="status === 'signed'"
        type="button"
        @click="emit('close')"
        class="btn-primary"
      >
        Concluir
      </button>
      <button v-else type="button" @click="reset" class="btn-primary">
        Tentar de novo
      </button>
    </template>
  </Modal>
</template>
