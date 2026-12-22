<script setup lang="ts">
import { usePainelAjuda } from '~/composables/useAjuda'

/** Botão "?" que abre e fecha o painel de ajuda (topo do app e da consulta). */
const { aberto, abrir, fechar } = usePainelAjuda()
</script>

<template>
  <button
    type="button"
    class="w-11 h-11 rounded-xl border border-slate-200 text-slate-700 hover:bg-slate-50 flex items-center justify-center shrink-0"
    :class="aberto ? 'bg-slate-100 border-slate-300' : 'bg-white'"
    :aria-expanded="aberto"
    aria-label="Ajuda"
    title="Ajuda: tutoriais e perguntas sobre o med.bula"
    data-ajuda-botao
    @click="aberto ? fechar() : abrir()"
  >
    <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" /><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6M12 17h.01" />
    </svg>
  </button>
</template>
