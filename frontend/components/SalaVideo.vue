<script setup lang="ts">
import { useAuthStore } from '~/stores/auth'
import { useConexaoSala } from '~/composables/useConexaoSala'
import { useSalaMedico, type SalaMedico } from '~/composables/useSala'
import { ocuparCantoDireito } from '~/composables/useCantoDireito'
import type { FonteDeAudio } from '~/composables/useEscuta'
import { misturarAudio } from '~/utils/misturarAudio'
import { corEnvio, envioFalhou, rotuloEnvio } from '~/utils/envioWhatsapp'

/**
 * Sala de vídeo da teleconsulta, do lado do médico, flutuando sobre a tela
 * da consulta (o prontuário continua ao lado). O paciente entra pelo link.
 * Com a chamada de pé, a escuta da consulta passa a ouvir os dois lados.
 */
/** `doBula`: consulta de um pedido do bula. O paciente entra pela página do pedido (o link fica lá). */
const props = defineProps<{ consultaId: number; doBula?: boolean }>()
const emit = defineEmits<{ fonte: [FonteDeAudio | null]; fechar: [] }>()

const auth = useAuthStore()
const aviso = useAviso()
const confirmar = useConfirmar()
const salaApi = useSalaMedico(() => props.consultaId)
const conexao = useConexaoSala('medico', salaApi.canal)

const sala = ref<SalaMedico | null>(null)
const carregando = ref(true)
const tamanho = ref<'pequeno' | 'grande'>('pequeno')
const recolhida = ref(false)
const copiado = ref(false)
/** Conectado, o link some para o painel ficar baixo (o prontuário e a IA aparecem). */
const verLink = ref(false)
const mostrarLink = computed(() => conexao.estado.value !== 'conectada' || verLink.value)
const ocupado = ref(false)
const videoRemoto = ref<HTMLVideoElement | null>(null)
const videoLocal = ref<HTMLVideoElement | null>(null)
let laco: ReturnType<typeof setInterval> | null = null
let relogio: ReturnType<typeof setInterval> | null = null
const agora = ref(Date.now())
/** O navegador segurou o som (página recarregada sem clique): pede um clique. */
const precisaToque = ref(false)

// Página recarregada ou navegador que caiu no meio da chamada: o médico que
// estava na chamada há pouco volta direto, sem clicar em "Entrar na chamada".
const CHAVE_NA_CHAMADA = () => `mb_sala_med_${props.consultaId}`
const JANELA_RETOMADA_MS = 3 * 60_000
function marcarNaChamada(sim: boolean) {
  try {
    if (sim) localStorage.setItem(CHAVE_NA_CHAMADA(), String(Date.now()))
    else localStorage.removeItem(CHAVE_NA_CHAMADA())
  } catch {
    /* sem armazenamento: entra pelo botão */
  }
}
function estavaNaChamada(): boolean {
  try {
    return Date.now() - Number(localStorage.getItem(CHAVE_NA_CHAMADA()) || 0) < JANELA_RETOMADA_MS
  } catch {
    return false
  }
}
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

async function abrir() {
  try {
    sala.value = (await salaApi.abrir()).data
  } catch (e: any) {
    aviso.erro(mensagemErro(e, 'Não foi possível abrir a sala de vídeo.'))
    emit('fechar')
  } finally {
    carregando.value = false
  }
}
async function atualizar() {
  // Aba escondida: o estado do painel pode esperar (a chamada segue pelo WebRTC).
  if (document.visibilityState !== 'visible') return
  try {
    const r = (await salaApi.mostrar()).data
    if (r) sala.value = r
  } catch {
    /* o próximo giro tenta */
  }
}

onMounted(async () => {
  await abrir()
  laco = setInterval(atualizar, 4000)
  relogio = setInterval(() => {
    agora.value = Date.now()
    if (conexao.ativo() && Math.floor(agora.value / 1000) % 20 === 0) marcarNaChamada(true)
  }, 1000)
  if (sala.value && !sala.value.encerrada && estavaNaChamada()) await entrar()
})
onBeforeUnmount(() => {
  if (laco) clearInterval(laco)
  if (relogio) clearInterval(relogio)
  if (conexao.ativo()) {
    conexao.sair()
    emit('fonte', null)
  }
})

watch(
  () => conexao.remoto.value,
  async (s) => {
    await nextTick()
    if (videoRemoto.value) videoRemoto.value.srcObject = s
    void tocar()
  }
)
watch(
  () => conexao.local.value,
  async (s) => {
    await nextTick()
    if (videoLocal.value) videoLocal.value.srcObject = s
  }
)
// Mudou o tamanho ou voltou de recolhida: garante a imagem nos dois vídeos.
watch([recolhida, tamanho], async () => {
  await nextTick()
  if (videoRemoto.value) videoRemoto.value.srcObject = conexao.remoto.value
  if (videoLocal.value) videoLocal.value.srcObject = conexao.local.value
})

async function entrar() {
  // A escuta ouve a mistura da chamada (médico + paciente). Refeita a cada
  // conexão nova e quando o microfone é trocado no meio (fone que caiu).
  const ligarEscuta = () => emit('fonte', async () => misturarAudio(conexao.local.value, conexao.remoto.value))
  const ok = await conexao.entrar({
    aoConectar: ligarEscuta,
    aoMudarMidia: () => {
      if (conexao.estado.value === 'conectada') ligarEscuta()
    },
    aoTique: (s) => {
      if (s % 15 === 1) void salaApi.conexao(s).catch(() => undefined)
    },
  })
  if (ok) {
    marcarNaChamada(true)
    await atualizar()
  }
}
function sairDaChamada() {
  void salaApi.conexao(conexao.segundos.value).catch(() => undefined)
  conexao.sair()
  marcarNaChamada(false)
  emit('fonte', null)
}
async function encerrarSala() {
  const ok = await confirmar({
    titulo: 'Encerrar a sala de vídeo?',
    mensagem: 'O link deixa de funcionar. Para outra chamada nesta consulta, abra uma sala nova.',
    confirmar: 'Encerrar sala',
    perigo: true,
  })
  if (!ok) return
  ocupado.value = true
  try {
    if (conexao.ativo()) sairDaChamada()
    await salaApi.encerrar()
    emit('fechar')
  } catch (e: any) {
    aviso.erro(mensagemErro(e, 'Não foi possível encerrar a sala.'))
  } finally {
    ocupado.value = false
  }
}
async function trocarLink() {
  const ok = await confirmar({ titulo: 'Gerar um link novo?', mensagem: 'O link anterior para de funcionar.', confirmar: 'Gerar link novo' })
  if (!ok) return
  try {
    sala.value = (await salaApi.novoLink()).data
    aviso.sucesso('Link novo gerado. Mande para o paciente.')
  } catch (e: any) {
    aviso.erro(mensagemErro(e, 'Não foi possível trocar o link.'))
  }
}
async function copiar() {
  if (!sala.value?.link) return
  try {
    await navigator.clipboard.writeText(sala.value.link)
    copiado.value = true
    setTimeout(() => (copiado.value = false), 2500)
  } catch {
    aviso.erro('Não deu para copiar. Selecione o link e copie à mão.')
  }
}
// Envio pelo número do bula (template). "Aceito" não é entrega: o status
// anda sozinho pelo repasse do webhook e chega no giro de 4 s.
const enviando = ref(false)
const envio = computed(() => sala.value?.whatsapp?.ultimo ?? null)
const podeEnviarPeloBula = computed(() => !!sala.value?.whatsapp?.disponivel && !!sala.value?.link && !!sala.value?.paciente?.fone)
async function enviarPeloBula() {
  if (enviando.value || !sala.value) return
  enviando.value = true
  try {
    const e = (await salaApi.enviarWhatsapp()).data
    if (sala.value.whatsapp) sala.value.whatsapp.ultimo = e
    if (envioFalhou(e)) aviso.erro(e.motivo ?? 'A Meta recusou o envio. Copie o link e mande por outro canal.')
    else aviso.sucesso('Link enviado pelo WhatsApp do bula.')
  } catch (e: any) {
    aviso.erro(mensagemErro(e, 'Não foi possível enviar o link.'))
  } finally {
    enviando.value = false
  }
}
const linkWhatsapp = computed(() => {
  const fone = String(sala.value?.paciente?.fone ?? '').replace(/\D/g, '')
  if (!sala.value?.link || fone.length < 10) return null
  const nome = sala.value.paciente?.nome.split(' ')[0] ?? ''
  const medico = auth.user?.fullName ?? 'seu médico'
  const texto = `Olá, ${nome}. Sua teleconsulta com ${medico} é por este link: ${sala.value.link}\nAbra no celular ou no computador, com câmera e microfone.`
  return `https://wa.me/55${fone}?text=${encodeURIComponent(texto)}`
})

const naChamada = computed(() => ['abrindo', 'aguardando', 'conectando', 'conectada', 'reconectando'].includes(conexao.estado.value))
const SEM_INTERNET = 'Você está sem internet. A sala continua aberta: a chamada volta sozinha quando a conexão voltar.'
const PACIENTE_CAIU = 'O paciente perdeu a conexão. A chamada volta sozinha quando ele reconectar.'
const legenda = computed(() => {
  const e = conexao.estado.value
  if (conexao.rede.value === 'sem_internet' && ['aguardando', 'conectando', 'reconectando'].includes(e)) return SEM_INTERNET
  switch (e) {
    case 'abrindo':
      return 'Abrindo câmera e microfone…'
    case 'aguardando':
      if (conexao.caiuEm.value) return PACIENTE_CAIU
      return sala.value?.pacienteEntrouEm ? 'O paciente saiu da sala. Aguardando voltar.' : 'Aguardando o paciente entrar pelo link.'
    case 'conectando':
      return 'Paciente na sala. Conectando…'
    case 'reconectando':
      return conexao.outroOnline.value ? 'A conexão caiu. Reconectando…' : PACIENTE_CAIU
    case 'encerrada':
      return 'Sala encerrada.'
    case 'erro':
      return conexao.erro.value || 'A conexão falhou.'
    default:
      return ''
  }
})
/** Na chamada vale o que a conexão vê a cada giro (o painel só atualiza de 4 em 4 s e contradizia o aviso de queda). */
const pacienteNaSala = computed(() => (naChamada.value ? conexao.outroOnline.value : !!sala.value?.pacienteOnline))
const caidaHa = computed(() => (conexao.caiuEm.value ? Math.max(0, Math.round((agora.value - conexao.caiuEm.value) / 1000)) : 0))
const tentando = computed(() => ['conectando', 'reconectando'].includes(conexao.estado.value) || (conexao.estado.value === 'aguardando' && !!conexao.caiuEm.value))
const tempo = computed(() => {
  const s = conexao.segundos.value
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
})

// O botão do suporte sobe para não cobrir a chamada.
const pilulaEl = ref<HTMLElement | null>(null)
const salaEl = ref<HTMLElement | null>(null)
ocuparCantoDireito('sala-pilula', pilulaEl)
ocuparCantoDireito('sala-video', salaEl)
</script>

<template>
  <!-- Recolhida: só a pílula -->
  <button
    v-if="recolhida"
    ref="pilulaEl"
    type="button"
    class="fixed z-40 bottom-4 right-4 flex items-center gap-2 rounded-full bg-marinho-900 text-white px-4 h-11 text-[13.5px] font-bold shadow-soft-lg"
    @click="recolhida = false"
  >
    <span class="w-2 h-2 rounded-full" :class="conexao.estado.value === 'conectada' ? 'bg-emerald-400 animate-pulse' : 'bg-slate-400'" aria-hidden="true" />
    Teleconsulta<template v-if="conexao.estado.value === 'conectada'"> · {{ tempo }}</template>
  </button>

  <!-- v-show, não v-if: recolhida, a chamada continua tocando o som do paciente. -->
  <section
    v-show="!recolhida"
    ref="salaEl"
    class="fixed z-40 bottom-2 left-2 right-2 sm:left-auto sm:bottom-4 sm:right-4 rounded-2xl bg-white border border-slate-200 shadow-soft-lg overflow-hidden flex flex-col"
    :class="tamanho === 'grande' ? 'sm:w-[640px]' : 'sm:w-[380px]'"
    aria-label="Sala de vídeo da teleconsulta"
  >
    <header class="flex items-center justify-between gap-2 px-3 h-10 border-b border-slate-100">
      <p class="text-[13px] font-bold text-slate-800 truncate">
        Teleconsulta
        <span v-if="conexao.estado.value === 'conectada'" class="text-emerald-700 tabular-nums"> · {{ tempo }}</span>
        <span v-if="conexao.estado.value === 'conectada' && conexao.usandoTurn.value" class="text-slate-500 font-semibold"> · via TURN</span>
      </p>
      <div class="flex items-center gap-1">
        <button type="button" class="w-8 h-8 rounded-lg text-slate-500 hover:bg-slate-100 hidden sm:flex items-center justify-center" :title="tamanho === 'grande' ? 'Diminuir' : 'Aumentar'" @click="tamanho = tamanho === 'grande' ? 'pequeno' : 'grande'">
          <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path v-if="tamanho === 'grande'" d="M9 4v5H4M15 20v-5h5M4 9l5-5M20 15l-5 5" />
            <path v-else d="M15 4h5v5M9 20H4v-5M20 4l-6 6M4 20l6-6" />
          </svg>
        </button>
        <button type="button" class="w-8 h-8 rounded-lg text-slate-500 hover:bg-slate-100 flex items-center justify-center" title="Recolher" @click="recolhida = true">
          <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M5 19h14" /></svg>
        </button>
        <button v-if="!naChamada" type="button" class="w-8 h-8 rounded-lg text-slate-500 hover:bg-slate-100 flex items-center justify-center" title="Fechar o painel (a sala continua aberta)" @click="emit('fechar')">
          <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
      </div>
    </header>

    <div v-if="carregando" class="p-6 text-center text-[13.5px] text-slate-500">Abrindo a sala…</div>

    <template v-else-if="sala">
      <!-- Vídeo -->
      <div class="relative bg-slate-900 aspect-video">
        <video ref="videoRemoto" autoplay playsinline class="absolute inset-0 w-full h-full object-cover" :class="conexao.remoto.value ? '' : 'invisible'" />
        <!-- Fora do ar: por cima da última imagem (no reinício leve o vídeo fica parado, não some). -->
        <div v-if="!conexao.remoto.value || conexao.estado.value !== 'conectada'" class="absolute inset-0 flex flex-col items-center justify-center gap-2 p-4 text-center bg-slate-900/80" data-sala-fora>
          <p class="text-[13.5px] font-semibold text-white/85" role="status" data-sala-legenda>{{ naChamada ? legenda : 'Entre na chamada quando quiser. O paciente entra pelo link.' }}</p>
          <template v-if="naChamada && tentando && caidaHa >= 5">
            <p class="text-[12px] text-white/60 tabular-nums">Sem conexão há {{ caidaHa }} s</p>
            <template v-if="caidaHa >= 20">
              <p class="text-[12px] text-white/70">O paciente pode voltar pelo mesmo link. Se precisar, reenvie abaixo.</p>
              <button type="button" class="h-8 px-3 rounded-full bg-white/15 text-[12.5px] font-bold text-white" data-sala-tentar @click="conexao.tentarAgora()">Tentar agora</button>
            </template>
          </template>
        </div>
        <button v-else-if="precisaToque" type="button" class="absolute inset-0 flex items-center justify-center bg-slate-900/60 text-[14px] font-bold text-white" data-sala-toque @click="tocar">
          Clique para ouvir o paciente
        </button>
        <p v-if="conexao.estado.value === 'conectada' && conexao.qualidade.value === 'fraca'" class="absolute top-2 left-2 rounded-full bg-amber-400 px-2.5 py-0.5 text-[11.5px] font-bold text-slate-900" data-sala-fraca>
          Internet fraca
        </p>
        <video
          v-show="conexao.local.value && conexao.camLigada.value"
          ref="videoLocal"
          autoplay
          playsinline
          muted
          class="absolute bottom-2 right-2 w-1/4 aspect-video object-cover rounded-lg border border-white/30 -scale-x-100 bg-slate-800"
        />
      </div>

      <div class="p-3 space-y-3">
        <p v-if="conexao.erro.value" class="text-[12.5px] text-red-700" role="alert">{{ conexao.erro.value }}</p>

        <!-- Controles -->
        <div class="flex items-center gap-2">
          <template v-if="naChamada">
            <button type="button" class="w-10 h-10 rounded-full flex items-center justify-center border" :class="conexao.micLigado.value ? 'border-slate-200 text-slate-700 hover:bg-slate-50' : 'bg-red-600 border-red-600 text-white'" :title="conexao.micLigado.value ? 'Desligar microfone' : 'Ligar microfone'" @click="conexao.alternarMic()">
              <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /><path v-if="!conexao.micLigado.value" d="M4 4l16 16" /></svg>
            </button>
            <button type="button" class="w-10 h-10 rounded-full flex items-center justify-center border disabled:opacity-50" :disabled="conexao.semCamera.value" :class="conexao.camLigada.value ? 'border-slate-200 text-slate-700 hover:bg-slate-50' : 'bg-red-600 border-red-600 text-white'" :title="conexao.camLigada.value ? 'Desligar câmera' : 'Ligar câmera'" @click="conexao.alternarCam()">
              <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="7" width="13" height="10" rx="2" /><path d="M16 11l5-3v8l-5-3z" /><path v-if="!conexao.camLigada.value" d="M3 4l18 16" /></svg>
            </button>
            <button type="button" class="btn-danger h-10 flex-1" @click="sairDaChamada">Sair da chamada</button>
          </template>
          <button v-else type="button" class="btn-primary h-10 flex-1" :disabled="sala.encerrada" @click="entrar">Entrar na chamada</button>
        </div>

        <!-- Paciente -->
        <div class="flex flex-wrap items-center gap-1.5 text-[12px]">
          <span class="badge" :class="pacienteNaSala ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'">
            {{ pacienteNaSala ? 'Paciente na sala' : sala.pacienteEntrouEm ? 'Paciente fora da sala' : 'Paciente ainda não entrou' }}
          </span>
          <span v-if="sala.pacienteConsentiu" class="badge bg-slate-100 text-slate-700">Aceitou a teleconsulta</span>
          <span v-if="sala.pacienteConsentiu && !sala.escutaConsentida" class="badge bg-amber-50 text-amber-800">Termo antigo: sem transcrição por IA</span>
        </div>

        <!-- Link -->
        <div v-if="mostrarLink" class="space-y-2">
          <div class="flex items-center gap-1.5">
            <input :value="sala.link ?? ''" readonly class="input !h-9 text-[12px] font-mono flex-1 min-w-0" aria-label="Link do paciente" @focus="($event.target as HTMLInputElement).select()" />
            <button type="button" class="btn-secondary h-9 !px-3 text-[13px]" @click="copiar">{{ copiado ? 'Copiado' : 'Copiar' }}</button>
          </div>
          <template v-if="podeEnviarPeloBula">
            <button type="button" data-enviar-whatsapp-bula class="w-full h-9 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-[13px] font-bold" :disabled="enviando" @click="enviarPeloBula">
              {{ enviando ? 'Enviando…' : envio ? 'Enviar de novo pelo WhatsApp do bula' : 'Enviar pelo WhatsApp do bula' }}
            </button>
            <div v-if="envio" data-envio-sala class="flex flex-wrap items-center gap-1.5 text-[12px]">
              <span class="badge" :class="corEnvio(envio.status)">{{ rotuloEnvio(envio.status) }}</span>
              <span class="text-slate-500">para {{ envio.telefone }}</span>
            </div>
            <p v-if="envio && envioFalhou(envio) && envio.motivo" class="text-[12px] text-red-700">{{ envio.motivo }}</p>
            <p v-else-if="envio?.status === 'incerto' && envio.motivo" class="text-[12px] text-amber-800">{{ envio.motivo }}</p>
            <p v-if="envio?.linkTrocado" class="text-[12px] text-amber-800">O link mudou depois desse envio. Envie de novo.</p>
          </template>
          <a v-if="linkWhatsapp" :href="linkWhatsapp" target="_blank" rel="noopener" class="block text-[13px] font-bold text-emerald-700 hover:text-emerald-800">{{ podeEnviarPeloBula ? 'Ou mande pelo seu WhatsApp' : 'Mandar o link no WhatsApp do paciente' }}</a>
          <p v-else-if="props.doBula" class="text-[12px] text-slate-500" data-sala-link-bula>O paciente entra pela página do pedido no bula. Não precisa mandar o link.</p>
          <p v-else class="text-[12px] text-slate-500">Sem celular no cadastro: copie o link e mande ao paciente.</p>
        </div>
        <div class="flex items-center justify-between gap-3 text-[12px] font-semibold">
          <button v-if="conexao.estado.value === 'conectada'" type="button" class="text-slate-500 hover:text-slate-800" @click="verLink = !verLink">
            {{ verLink ? 'Esconder o link' : 'Link do paciente' }}
          </button>
          <span v-else />
          <div class="flex items-center gap-3">
            <button type="button" class="text-slate-500 hover:text-slate-800" @click="trocarLink">Novo link</button>
            <button type="button" class="text-slate-500 hover:text-red-700" :disabled="ocupado" @click="encerrarSala">Encerrar sala</button>
          </div>
        </div>
      </div>
    </template>
  </section>
</template>
