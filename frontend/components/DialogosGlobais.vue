<script setup lang="ts">
import { useAviso, useEstadoDialogos } from '~/composables/useDialogo'

const { pedido, avisos, responder } = useEstadoDialogos()
const aviso = useAviso()
const botaoConfirmar = ref<HTMLButtonElement | null>(null)

watch(pedido, async (p) => {
  if (!p) return
  await nextTick()
  botaoConfirmar.value?.focus()
})

function tecla(e: KeyboardEvent) {
  if (pedido.value && e.key === 'Escape') {
    e.stopPropagation()
    responder(false)
  }
}
onMounted(() => document.addEventListener('keydown', tecla, true))
onBeforeUnmount(() => document.removeEventListener('keydown', tecla, true))
</script>

<template>
  <Teleport to="body">
    <Transition
      enter-active-class="transition duration-150 ease-out"
      enter-from-class="opacity-0"
      leave-active-class="transition duration-100 ease-in"
      leave-to-class="opacity-0"
    >
      <div
        v-if="pedido"
        class="fixed inset-0 z-[90] flex items-center justify-center p-4 bg-marinho-900/45 backdrop-blur-[2px]"
        @click.self="responder(false)"
      >
        <div
          role="alertdialog"
          aria-modal="true"
          :aria-label="pedido.titulo"
          class="w-full max-w-md bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden"
        >
          <div class="px-6 pt-6 pb-5">
            <h2 class="text-[17px] font-extrabold tracking-tight text-slate-900">{{ pedido.titulo }}</h2>
            <p v-if="pedido.mensagem" class="mt-2 text-sm leading-relaxed text-slate-600 whitespace-pre-line">
              {{ pedido.mensagem }}
            </p>
          </div>
          <div class="px-6 py-4 bg-slate-50 border-t border-slate-100 flex justify-end gap-2">
            <button type="button" class="btn-secondary" @click="responder(false)">
              {{ pedido.cancelar ?? 'Voltar' }}
            </button>
            <button
              ref="botaoConfirmar"
              type="button"
              :class="pedido.perigo ? 'btn-danger' : 'btn-primary'"
              @click="responder(true)"
            >
              {{ pedido.confirmar ?? 'Confirmar' }}
            </button>
          </div>
        </div>
      </div>
    </Transition>

    <div
      class="fixed z-[95] bottom-5 left-1/2 -translate-x-1/2 w-[min(92vw,460px)] flex flex-col gap-2 pointer-events-none"
      aria-live="polite"
    >
      <TransitionGroup
        enter-active-class="transition duration-200 ease-out"
        enter-from-class="opacity-0 translate-y-2"
        leave-active-class="transition duration-150 ease-in"
        leave-to-class="opacity-0"
      >
        <div
          v-for="a in avisos"
          :key="a.id"
          :role="a.tipo === 'erro' ? 'alert' : 'status'"
          class="pointer-events-auto flex items-start gap-3 rounded-2xl px-4 py-3 shadow-lg border text-sm font-semibold"
          :class="{
            'bg-marinho-900 border-marinho-900 text-white': a.tipo !== 'erro',
            'bg-white border-red-200 text-red-700': a.tipo === 'erro',
          }"
        >
          <svg v-if="a.tipo === 'sucesso'" class="w-5 h-5 shrink-0 text-emerald-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7" /></svg>
          <svg v-else-if="a.tipo === 'erro'" class="w-5 h-5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" /></svg>
          <svg v-else class="w-5 h-5 shrink-0 text-sky-300" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path stroke-linecap="round" d="M12 11v5m0-8h.01" /></svg>
          <span class="flex-1 leading-snug">{{ a.texto }}</span>
          <button type="button" class="shrink-0 opacity-70 hover:opacity-100" aria-label="Fechar aviso" @click="aviso.fechar(a.id)">
            <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path stroke-linecap="round" d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>
      </TransitionGroup>
    </div>
  </Teleport>
</template>
