<script setup lang="ts">
/**
 * BulaLogo — marca do med.bula (dez/2026).
 *
 * Usa os SVGs de public/:
 *   medbula-logo.svg         símbolo do bula + "med.bula" em azul-marinho
 *   medbula-logo-branco.svg  mesmo, com o nome em branco (fundo escuro)
 *   medbula-simbolo.svg      só o símbolo (menu recolhido, ícone, favicon)
 *
 * Uso:
 *   <BulaLogo />                          -> logo completa, 36px de altura
 *   <BulaLogo variant="symbol" />         -> só o símbolo
 *   <BulaLogo tone="dark" :height="40" /> -> nome em branco, para fundo escuro
 */
defineOptions({ name: 'BulaLogo' })

const props = withDefaults(
  defineProps<{
    variant?: 'full' | 'symbol'
    tone?: 'light' | 'dark'
    /** altura em px; a largura segue a proporção do SVG */
    height?: number
  }>(),
  { variant: 'full', tone: 'light', height: 36 }
)

const src = computed(() => {
  if (props.variant === 'symbol') return '/medbula-simbolo.svg'
  return props.tone === 'dark' ? '/medbula-logo-branco.svg' : '/medbula-logo.svg'
})
</script>

<template>
  <img
    :src="src"
    alt="med.bula"
    :style="{ height: `${height}px`, width: 'auto' }"
    class="block select-none"
    draggable="false"
  />
</template>
