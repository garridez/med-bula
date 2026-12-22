<script setup lang="ts">
import { useAjuda, tempoCurto, type TrechoVideo, type VideoAjuda } from '~/composables/useAjuda'
import { useApi } from '~/composables/useApi'

/**
 * Vídeo do tutorial com legenda. A URL vale 15 min: se vencer com o vídeo
 * aberto, pede outra e continua do mesmo ponto.
 *
 * `inicio`: o segundo do passo que a pessoa perguntou (o chat manda); o vídeo
 * já abre ali. `trechos`: mostra embaixo o que a narração diz, frase por
 * frase, para pular direto a um passo.
 */
const props = defineProps<{ slug: string; titulo: string; admin?: boolean; inicio?: number; tocar?: boolean; trechos?: boolean }>()
const emit = defineEmits<{ tempo: [segundos: number]; carregou: [video: VideoAjuda] }>()

const ajuda = useAjuda()
const api = useApi()
const { apiBase } = useRuntimeConfig().public
const video = ref<HTMLVideoElement | null>(null)
const dados = ref<VideoAjuda | null>(null)
const src = ref('')
const legendaUrl = ref('')
const erro = ref('')
const agora = ref(0)
const comecou = ref(false)
let pedidaEm = 0
let tentouDeNovo = false

const lista = computed<TrechoVideo[]>(() => dados.value?.trechos ?? [])
const atual = computed(() => {
  let i = -1
  lista.value.forEach((t, k) => {
    if (t.inicio <= agora.value + 0.05) i = k
  })
  return i
})

function absoluta(url: string) {
  return url.startsWith('/') ? `${apiBase}${url}` : url
}

async function carregar(continuarEm = props.inicio ?? 0, tocarAoAbrir = !!props.tocar) {
  erro.value = ''
  try {
    // O suporte confere o vídeo pelo admin (os artigos não são do papel dele).
    const r = props.admin ? await api.get<{ data: VideoAjuda }>(`/api/admin/ajuda/videos/${props.slug}`) : await ajuda.video(props.slug)
    dados.value = r.data
    emit('carregou', r.data)
    pedidaEm = Date.now()
    // #t: o navegador já mostra o quadro do passo (ou o cartão do tutorial, em 0.1) em vez de uma tela preta.
    src.value = `${absoluta(r.data.url)}#t=${continuarEm > 0 ? continuarEm : 0.1}`
    agora.value = continuarEm
    if (legendaUrl.value) URL.revokeObjectURL(legendaUrl.value)
    legendaUrl.value = r.data.legenda ? URL.createObjectURL(new Blob([r.data.legenda], { type: 'text/vtt' })) : ''
    await nextTick()
    const v = video.value
    if (v && (continuarEm > 0 || tocarAoAbrir)) {
      v.addEventListener(
        'loadedmetadata',
        () => {
          if (continuarEm > 0) v.currentTime = continuarEm
          if (tocarAoAbrir) v.play().catch(() => {})
        },
        { once: true }
      )
    }
  } catch {
    erro.value = 'Não foi possível abrir o vídeo agora.'
  }
}

function aoFalhar() {
  // Link vencido (ou rede caiu): uma nova tentativa do mesmo ponto.
  const v = video.value
  if (!tentouDeNovo || Date.now() - pedidaEm > 60_000) {
    tentouDeNovo = true
    carregar(v?.currentTime ?? 0, !!v && !v.paused)
    return
  }
  erro.value = 'O vídeo não carregou. Tente de novo em instantes.'
}

function aoTocar() {
  comecou.value = true
  // A legenda começa ligada (o vídeo tem narração, e muita gente assiste sem som).
  const t = video.value?.textTracks?.[0]
  if (t && t.mode === 'disabled') t.mode = 'showing'
}

function aoAndar() {
  agora.value = video.value?.currentTime ?? 0
  emit('tempo', agora.value)
}

/** Pula para um trecho e toca. */
function irPara(s: number) {
  const v = video.value
  if (!v) return
  v.currentTime = s
  agora.value = s
  v.play().catch(() => {})
}

defineExpose({ irPara })

watch(() => props.slug, () => carregar(), { immediate: true })
onBeforeUnmount(() => {
  if (legendaUrl.value) URL.revokeObjectURL(legendaUrl.value)
})
</script>

<template>
  <div class="space-y-3">
    <div class="rounded-xl overflow-hidden bg-slate-900 aspect-video relative" data-ajuda-video :data-ajuda-inicio="inicio ?? 0">
      <video
        v-if="src"
        ref="video"
        :key="src"
        class="w-full h-full"
        :src="src"
        controls
        playsinline
        preload="metadata"
        :aria-label="`Vídeo: ${titulo}`"
        @error="aoFalhar"
        @play="aoTocar"
        @timeupdate="aoAndar"
        @seeked="aoAndar"
      >
        <track v-if="legendaUrl" kind="captions" srclang="pt-BR" label="Português" :src="legendaUrl" default />
      </video>
      <span
        v-if="(inicio ?? 0) > 0 && !comecou && !erro"
        class="absolute left-2.5 top-2.5 rounded-md bg-marinho-900/90 text-white text-[11.5px] font-bold px-2 py-1 pointer-events-none"
      >Começa em {{ tempoCurto(inicio) }}</span>
      <div v-if="erro" class="absolute inset-0 flex flex-col items-center justify-center gap-3 p-4 text-center text-white">
        <p class="text-sm">{{ erro }}</p>
        <button type="button" class="h-9 px-3.5 rounded-lg bg-white text-slate-900 text-[13px] font-bold" @click="carregar()">Tentar de novo</button>
      </div>
    </div>

    <section v-if="trechos && lista.length" aria-label="O que o vídeo diz" data-ajuda-trechos>
      <h3 class="text-[12px] font-bold uppercase tracking-[0.08em] text-slate-500 mb-1.5">O que o vídeo diz</h3>
      <ol class="space-y-0.5">
        <li v-for="(t, k) in lista" :key="t.inicio">
          <button
            type="button"
            class="w-full flex items-start gap-2.5 text-left rounded-lg px-2 py-1.5 hover:bg-slate-50"
            :class="k === atual ? 'bg-bula-50 hover:bg-bula-50' : ''"
            :aria-current="k === atual ? 'true' : undefined"
            :data-ajuda-trecho="t.inicio"
            @click="irPara(t.inicio)"
          >
            <span class="shrink-0 w-10 pt-px text-[12px] font-bold tabular-nums" :class="k === atual ? 'text-bula-700' : 'text-marinho-900'">{{ tempoCurto(t.inicio) }}</span>
            <span class="text-[13.5px] leading-snug" :class="k === atual ? 'text-slate-900 font-semibold' : 'text-slate-700'">{{ t.texto }}</span>
          </button>
        </li>
      </ol>
    </section>
  </div>
</template>
