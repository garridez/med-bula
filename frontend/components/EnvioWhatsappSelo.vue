<script setup lang="ts">
import { corEnvio, rotuloEnvio } from '~/utils/envioWhatsapp'
import { formatDateTimeBR } from '~/utils/format'
import type { EnvioWhatsApp } from '~/composables/useDocuments'

/** Selo do último envio do documento pelo WhatsApp (ícone + situação curta). */
const props = defineProps<{ envio: EnvioWhatsApp }>()

const dica = computed(() => {
  const e = props.envio
  const partes = [`WhatsApp ${e.telefone}`]
  if (e.criadoEm) partes.push(`enviado em ${formatDateTimeBR(e.criadoEm)}`)
  if (e.motivo) partes.push(e.motivo)
  return partes.join(' · ')
})
</script>

<template>
  <span
    class="badge inline-flex items-center gap-1 whitespace-nowrap"
    :class="corEnvio(envio.status)"
    :title="dica"
  >
    <svg class="w-3 h-3 shrink-0" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8s-.4-.1-.6.1-.7.8-.8 1-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.3-.4.7-1.3a.5.5 0 0 0 0-.5c0-.1-.6-1.4-.8-1.9s-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.8 11.8 0 0 0 4.5 4c1.7.7 2.3.8 3.2.6a2.7 2.7 0 0 0 1.8-1.3 2.2 2.2 0 0 0 .2-1.3c-.1-.1-.3-.2-.5-.3Z" />
    </svg>
    <span class="sr-only">WhatsApp: </span>{{ rotuloEnvio(envio.status) }}
  </span>
</template>
