<script setup lang="ts">
/** Lista de marcação. O valor é a lista dos itens marcados. */
const props = defineProps<{
  opcoes: string[]
  modelValue: string[] | null | undefined
  travado?: boolean
}>()
const emit = defineEmits<{ 'update:modelValue': [valor: string[] | null] }>()

const marcados = computed(() => new Set(props.modelValue ?? []))
// Item marcado em um modelo anterior e que não está mais na lista continua aparecendo.
const itens = computed(() => [...props.opcoes, ...(props.modelValue ?? []).filter((m) => !props.opcoes.includes(m))])

function alternar(item: string) {
  if (props.travado) return
  const novo = new Set(marcados.value)
  if (novo.has(item)) novo.delete(item)
  else novo.add(item)
  const lista = itens.value.filter((i) => novo.has(i))
  emit('update:modelValue', lista.length ? lista : null)
}
</script>

<template>
  <div class="flex-1 min-h-0 overflow-y-auto px-3.5 pb-3 space-y-0.5">
    <label
      v-for="item in itens"
      :key="item"
      class="flex items-center gap-2.5 min-h-[30px] text-[13.5px] text-slate-800"
      :class="travado ? '' : 'cursor-pointer'"
    >
      <input
        type="checkbox"
        class="w-[17px] h-[17px] shrink-0 accent-marinho-900"
        :checked="marcados.has(item)"
        :disabled="travado"
        @change="alternar(item)"
      />
      <span class="leading-snug">{{ item }}</span>
    </label>
  </div>
</template>
