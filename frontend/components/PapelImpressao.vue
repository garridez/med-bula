<script setup lang="ts">
/**
 * Papel do modo contingência: o médico vê o documento antes de imprimir.
 * Imprimir é um clique dele (o navegador só deixa abrir a impressão assim).
 */
const props = defineProps<{ url: string; titulo: string; nomeArquivo: string }>()
const emit = defineEmits<{ fechar: [] }>()
const quadro = ref<HTMLIFrameElement | null>(null)

function imprimir() {
  try {
    quadro.value?.contentWindow?.focus()
    quadro.value?.contentWindow?.print()
  } catch {
    window.open(props.url, '_blank')
  }
}
</script>

<template>
  <div class="fixed inset-0 z-[85] bg-slate-900/60 flex items-center justify-center p-3 sm:p-6" data-papel-impressao role="dialog" aria-modal="true">
    <div class="bg-white rounded-2xl shadow-xl w-full max-w-3xl h-[92vh] flex flex-col overflow-hidden">
      <div class="flex flex-wrap items-center gap-2 px-4 py-3 border-b border-slate-200">
        <div class="flex-1 min-w-[12rem]">
          <p class="font-bold text-slate-900">{{ titulo }}</p>
          <p class="text-[13px] text-slate-600">Sem conexão: imprima, assine e carimbe à mão. O documento vai para o histórico quando a conexão voltar.</p>
        </div>
        <button type="button" class="btn-primary" data-papel-imprimir @click="imprimir">Imprimir</button>
        <a :href="url" :download="nomeArquivo" class="btn-secondary">Baixar PDF</a>
        <button type="button" class="btn-secondary" @click="emit('fechar')">Fechar</button>
      </div>
      <iframe ref="quadro" :src="url" class="flex-1 w-full bg-slate-100" title="Documento para imprimir" />
    </div>
  </div>
</template>
