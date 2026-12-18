<script setup lang="ts">
import { useAssinaturaAtiva } from '~/composables/useAssinaturaAtiva'
import { useAuthStore } from '~/stores/auth'

/**
 * Aviso permanente de que a assinatura do dia está ativa, com o botão para
 * encerrar. Não aparece quando não há assinatura ativa.
 */
const auth = useAuthStore()
const assinatura = useAssinaturaAtiva()
const confirmar = useConfirmar()
const aviso = useAviso()
const encerrando = ref(false)
let relogio: ReturnType<typeof setInterval> | null = null

onMounted(() => {
  assinatura.atualizar()
  // Vence no fim do dia e cai depois de 30 minutos sem uso: confere de minuto
  // em minuto enquanto estiver ativa (esta consulta não conta como uso).
  relogio = setInterval(() => {
    if (assinatura.ativa.value) assinatura.atualizar()
  }, 60_000)
})
onBeforeUnmount(() => {
  if (relogio) clearInterval(relogio)
})
watch(
  () => auth.user?.id,
  () => assinatura.atualizar()
)

async function encerrar() {
  const sim = await confirmar({
    titulo: 'Encerrar a assinatura de hoje?',
    mensagem:
      'Os próximos documentos voltam a pedir a sua aprovação no aplicativo do certificado. Os que já foram assinados continuam valendo.',
    confirmar: 'Encerrar assinatura',
    cancelar: 'Manter ativa',
    perigo: true,
  })
  if (!sim) return
  encerrando.value = true
  try {
    await assinatura.encerrar()
    aviso.info('Assinatura encerrada. O próximo documento pede a aprovação no aplicativo.')
  } catch (e: any) {
    aviso.erro(mensagemErro(e, 'Não foi possível encerrar a assinatura.'))
  } finally {
    encerrando.value = false
  }
}
</script>

<template>
  <div
    v-if="assinatura.ativa.value"
    class="flex items-center gap-2 h-11 pl-3 pr-1.5 rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-900"
    role="status"
  >
    <svg class="w-[18px] h-[18px] shrink-0 text-emerald-700" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM9 12l2 2 4-4" />
    </svg>
    <span class="text-[13.5px] font-bold whitespace-nowrap">
      Assinatura ativa até {{ assinatura.ate.value }}
    </span>
    <button
      type="button"
      class="h-8 px-2.5 rounded-lg text-[13px] font-bold text-emerald-900 hover:bg-emerald-100 disabled:opacity-50"
      :disabled="encerrando"
      @click="encerrar"
    >
      Encerrar
    </button>
  </div>
</template>
