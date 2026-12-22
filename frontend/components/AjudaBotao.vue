<script setup lang="ts">
import { usePainelAjuda } from '~/composables/useAjuda'

/**
 * Botão "Suporte", no canto de baixo à direita de todas as telas logadas.
 * Sobe quando outra coisa ocupa o canto (consulta minimizada, pedido do bula,
 * chamada de vídeo). Aberto, vira o "fechar"; no celular some, porque o
 * suporte ocupa a tela e tem o próprio "fechar".
 *
 * `topo`: na consulta o canto é do painel da IA e do prontuário, então o botão
 * fica no cabeçalho, ao lado das ações (o suporte abre do mesmo jeito).
 */
const props = defineProps<{ bottom?: number; escondido?: boolean; topo?: boolean }>()
const { aberto, abrir, fechar } = usePainelAjuda()
</script>

<template>
  <button
    v-if="props.topo"
    type="button"
    class="h-11 rounded-xl inline-flex items-center justify-center gap-2 text-[14px] font-bold shrink-0 max-sm:w-11 sm:px-3.5 transition-colors"
    :class="aberto ? 'border border-slate-300 bg-slate-100 text-slate-900' : 'border border-slate-200 bg-white text-slate-800 hover:bg-slate-50'"
    :aria-expanded="aberto"
    :aria-label="aberto ? 'Fechar o suporte' : 'Abrir o suporte do med.bula'"
    title="Suporte: tutoriais, vídeos e perguntas sobre o med.bula"
    data-ajuda-botao
    data-ajuda-botao-topo
    @click="aberto ? fechar() : abrir()"
  >
    <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" /></svg>
    <span class="hidden sm:inline">Suporte</span>
  </button>
  <button
    v-else
    v-show="!props.escondido"
    type="button"
    class="fixed z-[39] right-4 sm:right-6 h-[52px] sm:h-14 min-w-[52px] sm:min-w-[56px] rounded-full bg-marinho-900 text-white flex items-center justify-center gap-2.5 shadow-[0_12px_28px_-6px_rgba(11,31,75,0.5)] ring-2 ring-white hover:bg-marinho-700 transition-[bottom,background-color] duration-200 print:hidden"
    :class="[aberto ? 'max-sm:hidden sm:z-[66]' : 'sm:px-5']"
    :style="{ bottom: `${props.bottom ?? 24}px` }"
    :aria-expanded="aberto"
    :aria-label="aberto ? 'Fechar o suporte' : 'Abrir o suporte do med.bula'"
    title="Suporte: tutoriais, vídeos e perguntas sobre o med.bula"
    data-ajuda-botao
    @click="aberto ? fechar() : abrir()"
  >
    <svg v-if="aberto" class="w-[22px] h-[22px]" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
    <template v-else>
      <svg class="w-[22px] h-[22px]" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" /></svg>
      <span class="hidden sm:inline text-[15px] font-extrabold">Suporte</span>
    </template>
  </button>
</template>
