<script setup lang="ts">
import type { ValorSistemas } from '~/utils/prontuario'

/** Exame por sistemas: cada item fica normal ou alterado; alterado pede a nota. */
const props = defineProps<{
  opcoes: string[]
  modelValue: ValorSistemas | null | undefined
  travado?: boolean
}>()
const emit = defineEmits<{ 'update:modelValue': [valor: ValorSistemas | null] }>()

const itens = computed(() => [...props.opcoes, ...Object.keys(props.modelValue ?? {}).filter((k) => !props.opcoes.includes(k))])

function gravar(novo: ValorSistemas) {
  emit('update:modelValue', Object.keys(novo).length ? novo : null)
}
function marcar(nome: string, e: 'n' | 'a') {
  if (props.travado) return
  const novo: ValorSistemas = { ...(props.modelValue ?? {}) }
  if (novo[nome]?.e === e) delete novo[nome]
  else novo[nome] = e === 'a' ? { e, nota: novo[nome]?.nota } : { e }
  gravar(novo)
}
function anotar(nome: string, nota: string) {
  if (props.travado) return
  gravar({ ...(props.modelValue ?? {}), [nome]: { e: 'a', nota } })
}
function tudoNormal() {
  if (props.travado) return
  const novo: ValorSistemas = { ...(props.modelValue ?? {}) }
  for (const nome of props.opcoes) if (!novo[nome]) novo[nome] = { e: 'n' }
  gravar(novo)
}
defineExpose({ tudoNormal })
</script>

<template>
  <div class="flex-1 min-h-0 overflow-y-auto px-3.5 pb-3 space-y-1">
    <div v-for="nome in itens" :key="nome" class="flex items-center gap-2 min-h-[32px]">
      <span class="w-[38%] max-w-[170px] shrink-0 text-[13.5px] font-semibold text-slate-800 leading-snug">{{ nome }}</span>
      <button
        type="button"
        class="estado"
        :class="modelValue?.[nome]?.e === 'n' ? 'bg-marinho-900 text-white border-marinho-900' : 'bg-white text-slate-700 border-slate-300'"
        :aria-pressed="modelValue?.[nome]?.e === 'n'"
        :disabled="travado"
        @click="marcar(nome, 'n')"
      >
        Normal
      </button>
      <button
        type="button"
        class="estado"
        :class="modelValue?.[nome]?.e === 'a' ? 'bg-amber-100 text-amber-900 border-amber-600' : 'bg-white text-slate-700 border-slate-300'"
        :aria-pressed="modelValue?.[nome]?.e === 'a'"
        :disabled="travado"
        @click="marcar(nome, 'a')"
      >
        Alterado
      </button>
      <input
        v-if="modelValue?.[nome]?.e === 'a'"
        :value="modelValue[nome].nota ?? ''"
        :readonly="travado"
        type="text"
        maxlength="300"
        placeholder="O que foi encontrado"
        :aria-label="`Achado em ${nome}`"
        class="flex-1 min-w-0 h-8 rounded-lg border border-slate-300 px-2 text-[13px] text-slate-900"
        @change="anotar(nome, ($event.target as HTMLInputElement).value)"
      />
    </div>
  </div>
</template>

<style scoped>
.estado {
  @apply shrink-0 h-7 px-2.5 rounded-full border text-[12px] font-bold transition-colors disabled:cursor-default;
}
</style>
