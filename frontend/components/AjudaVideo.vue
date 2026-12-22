<script setup lang="ts">
import { useAjuda, type VideoAjuda } from '~/composables/useAjuda'
import { useApi } from '~/composables/useApi'

/**
 * Vídeo do tutorial com legenda. A URL vale 15 min: se vencer com o vídeo
 * aberto, pede outra e continua do mesmo ponto.
 */
const props = defineProps<{ slug: string; titulo: string; admin?: boolean }>()

const ajuda = useAjuda()
const api = useApi()
const { apiBase } = useRuntimeConfig().public
const video = ref<HTMLVideoElement | null>(null)
const dados = ref<VideoAjuda | null>(null)
const src = ref('')
const legendaUrl = ref('')
const erro = ref('')
let pedidaEm = 0
let tentouDeNovo = false

function absoluta(url: string) {
  return url.startsWith('/') ? `${apiBase}${url}` : url
}

async function carregar(continuarEm = 0) {
  erro.value = ''
  try {
    // O suporte confere o vídeo pelo admin (os artigos não são do papel dele).
    const r = props.admin ? await api.get<{ data: VideoAjuda }>(`/api/admin/ajuda/videos/${props.slug}`) : await ajuda.video(props.slug)
    dados.value = r.data
    pedidaEm = Date.now()
    // #t=0.1: o navegador mostra o primeiro quadro (o cartão do tutorial) em vez de uma tela preta.
    src.value = `${absoluta(r.data.url)}#t=0.1`
    if (legendaUrl.value) URL.revokeObjectURL(legendaUrl.value)
    legendaUrl.value = r.data.legenda ? URL.createObjectURL(new Blob([r.data.legenda], { type: 'text/vtt' })) : ''
    if (continuarEm > 0) {
      await nextTick()
      const v = video.value
      if (v) {
        v.addEventListener('loadedmetadata', () => {
          v.currentTime = continuarEm
          v.play().catch(() => {})
        }, { once: true })
      }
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
    carregar(v?.currentTime ?? 0)
    return
  }
  erro.value = 'O vídeo não carregou. Tente de novo em instantes.'
}

function aoTocar() {
  // A legenda começa ligada (o vídeo tem narração, e muita gente assiste sem som).
  const t = video.value?.textTracks?.[0]
  if (t && t.mode === 'disabled') t.mode = 'showing'
}

watch(() => props.slug, () => carregar(), { immediate: true })
onBeforeUnmount(() => {
  if (legendaUrl.value) URL.revokeObjectURL(legendaUrl.value)
})
</script>

<template>
  <div class="rounded-xl overflow-hidden bg-slate-900 aspect-video relative" data-ajuda-video>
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
    >
      <track v-if="legendaUrl" kind="captions" srclang="pt-BR" label="Português" :src="legendaUrl" default />
    </video>
    <div v-if="erro" class="absolute inset-0 flex flex-col items-center justify-center gap-3 p-4 text-center text-white">
      <p class="text-sm">{{ erro }}</p>
      <button type="button" class="h-9 px-3.5 rounded-lg bg-white text-slate-900 text-[13px] font-bold" @click="carregar()">Tentar de novo</button>
    </div>
  </div>
</template>
