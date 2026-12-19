<script setup lang="ts">
/**
 * 4-digit OTP input, usado pelo paciente pra acessar receita via WhatsApp.
 * Os 4 dígitos = últimos 4 do telefone cadastrado.
 *
 * v(emit('complete', code)) dispara quando os 4 são preenchidos.
 */
const props = defineProps<{
  modelValue?: string
  length?: number
  disabled?: boolean
  error?: boolean
}>()
const emit = defineEmits<{
  'update:modelValue': [v: string]
  complete: [v: string]
}>()

const len = computed(() => props.length ?? 4)
const digits = ref<string[]>(Array(len.value).fill(''))
const inputs = ref<HTMLInputElement[]>([])

watch(
  () => props.modelValue,
  (v, antes) => {
    const incoming = (v || '').slice(0, len.value).split('')
    digits.value = Array.from({ length: len.value }, (_, i) => incoming[i] || '')
    // Código recusado: a tela limpa o campo. Volta o cursor para a 1ª casa.
    if (!v && antes) nextTick(() => inputs.value[0]?.focus())
  },
  { immediate: true }
)

function syncOut() {
  const v = digits.value.join('')
  emit('update:modelValue', v)
  // v é string: includes('') é sempre true e travava o envio. Casa vazia some
  // no join, então o tamanho já diz se as 4 foram preenchidas.
  if (v.length === len.value) emit('complete', v)
}

function onInput(e: Event, idx: number) {
  const el = e.target as HTMLInputElement
  const raw = el.value.replace(/\D/g, '').slice(-1)
  digits.value[idx] = raw
  if (raw && idx < len.value - 1) inputs.value[idx + 1]?.focus()
  syncOut()
}

function onKeydown(e: KeyboardEvent, idx: number) {
  if (e.key === 'Backspace' && !digits.value[idx] && idx > 0) {
    inputs.value[idx - 1]?.focus()
  }
  if (e.key === 'ArrowLeft' && idx > 0) inputs.value[idx - 1]?.focus()
  if (e.key === 'ArrowRight' && idx < len.value - 1) inputs.value[idx + 1]?.focus()
}

function onPaste(e: ClipboardEvent) {
  const text = (e.clipboardData?.getData('text') || '').replace(/\D/g, '')
  if (!text) return
  e.preventDefault()
  for (let i = 0; i < len.value; i++) digits.value[i] = text[i] || ''
  inputs.value[Math.min(text.length, len.value - 1)]?.focus()
  syncOut()
}
</script>

<template>
  <div class="flex justify-center" :class="len > 4 ? 'gap-2' : 'gap-2.5'" @paste="onPaste">
    <input
      v-for="(_, i) in len"
      :key="i"
      :ref="(el) => el && (inputs[i] = el as HTMLInputElement)"
      :value="digits[i]"
      :disabled="disabled"
      inputmode="numeric"
      maxlength="1"
      autocomplete="one-time-code"
      class="text-center font-bold rounded-lg border-2
             bg-white text-slate-900 transition-all
             focus:outline-none focus:ring-4 focus:ring-bula-500/15"
      :class="[
        len > 4 ? 'flex-1 min-w-0 max-w-[52px] h-14 text-xl' : 'w-14 h-16 text-2xl',
        error ? 'border-red-400 focus:border-red-500' : 'border-slate-200 focus:border-bula-500',
      ]"
      @input="onInput($event, i)"
      @keydown="onKeydown($event, i)"
    />
  </div>
</template>
