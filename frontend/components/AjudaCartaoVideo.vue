<script setup lang="ts">
import { capaDoVideo, tempoCurto, type VideoDaResposta } from '~/composables/useAjuda'
import AjudaVideo from '~/components/AjudaVideo.vue'

/**
 * O vídeo dentro da resposta do chat. Parado: a capa, o momento do passo e a
 * frase que a narração diz ali. Tocando: o próprio vídeo, já no passo.
 */
const props = defineProps<{ video: VideoDaResposta }>()
const emit = defineEmits<{ trechos: [inicio: number]; artigo: [slug: string] }>()

const tocando = ref(false)
const semCapa = ref(false)
const tempo = ref(props.video.inicio)
</script>

<template>
  <div class="rounded-2xl border border-slate-200 bg-white overflow-hidden" :data-ajuda-cartao-video="video.slug" :data-ajuda-inicio="video.inicio">
    <AjudaVideo v-if="tocando" :slug="video.slug" :titulo="video.titulo" :inicio="video.inicio" tocar class="[&_[data-ajuda-video]]:rounded-none" @tempo="tempo = $event" />
    <button
      v-else
      type="button"
      class="relative block w-full aspect-video bg-slate-900 group"
      :aria-label="`Assistir o vídeo ${video.titulo}${video.inicio > 0 ? ` a partir de ${tempoCurto(video.inicio)}` : ''}`"
      data-ajuda-tocar
      @click="tocando = true"
    >
      <img
        v-if="!semCapa"
        :src="capaDoVideo(video.slug)"
        alt=""
        class="absolute inset-0 w-full h-full object-cover opacity-90 group-hover:opacity-100"
        loading="lazy"
        @error="semCapa = true"
      >
      <span class="absolute inset-0 bg-gradient-to-t from-slate-900/75 via-slate-900/10 to-transparent" aria-hidden="true" />
      <span class="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-14 h-14 rounded-full bg-bula-500 text-white flex items-center justify-center shadow-xl group-hover:scale-105 transition" aria-hidden="true">
        <svg class="w-6 h-6 ml-0.5" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>
      </span>
      <span v-if="video.inicio > 0" class="absolute left-2.5 top-2.5 rounded-md bg-marinho-900/90 text-white text-[11.5px] font-bold px-2 py-1">Começa em {{ tempoCurto(video.inicio) }}</span>
      <span v-if="video.duracao" class="absolute right-2.5 bottom-2.5 rounded-md bg-slate-900/80 text-white text-[11.5px] font-bold px-1.5 py-0.5 tabular-nums">{{ tempoCurto(video.duracao) }}</span>
      <span v-if="video.trecho" class="absolute left-3 right-16 bottom-2.5 text-left text-white text-[12.5px] font-semibold leading-snug line-clamp-2 [text-shadow:0_1px_2px_rgba(0,0,0,.6)]">{{ video.trecho }}</span>
    </button>
    <div class="flex items-center gap-2 px-3 py-2">
      <div class="min-w-0 flex-1">
        <p class="text-[13.5px] font-bold text-slate-900 truncate">{{ video.titulo }}</p>
        <p class="text-[12px] text-slate-600">
          Vídeo com narração e legenda ·
          <button type="button" class="font-bold text-marinho-900 underline-offset-2 hover:underline" :data-ajuda-citado-video="video.slug" @click="emit('artigo', video.slug)">ler o artigo</button>
        </p>
      </div>
      <button
        type="button"
        class="shrink-0 h-8 px-2.5 rounded-lg border border-slate-300 text-[12.5px] font-bold text-slate-800 hover:bg-slate-50"
        title="Abre o vídeo maior, com o que a narração diz em cada passo"
        data-ajuda-ver-trechos
        @click="emit('trechos', tocando ? tempo : video.inicio)"
      >
        Trechos
      </button>
    </div>
  </div>
</template>
