<script setup lang="ts">
import { useAuthStore } from '~/stores/auth'
import { quemDaOferta, reais, ROTULO_MODALIDADE_REDE, type OfertaMedico } from '~/composables/useRede'
import { ocuparCantoDireito } from '~/composables/useCantoDireito'

/**
 * Fica em app.vue: pedido do bula aberto para o médico aparece num cartão no
 * canto, em qualquer tela do painel (menos em /rede, que mostra a lista).
 * Aceitar aqui vale o mesmo que pelo WhatsApp: o primeiro aceite ganha.
 */
const auth = useAuthStore()
const route = useRoute()
const ofertas = useOfertas()
const aviso = useAviso()

const agora = ref(Date.now())
let relogio: ReturnType<typeof setInterval> | null = null

onMounted(() => {
  if (auth.token && auth.podeAtenderRede) ofertas.ligar()
  relogio = setInterval(() => (agora.value = Date.now()), 1000)
})
onBeforeUnmount(() => {
  ofertas.desligar()
  if (relogio) clearInterval(relogio)
})
watch(
  () => [auth.token, auth.podeAtenderRede] as const,
  ([t, pode]) => (t && pode ? ofertas.ligar() : ofertas.desligar())
)

const telaSemCartao = computed(
  () =>
    route.path === '/' ||
    route.path.startsWith('/login') ||
    route.path.startsWith('/r/') ||
    route.path.startsWith('/medico-online') ||
    route.path.startsWith('/sala/') ||
    route.path === '/rede' ||
    route.path.startsWith('/rede/') ||
    route.path.startsWith('/consulta/')
)
const vivas = computed(() => ofertas.lista.value.filter((o) => !o.expiraEm || new Date(o.expiraEm).getTime() > agora.value))
const primeira = computed(() => (auth.token && !telaSemCartao.value ? vivas.value[0] ?? null : null))

function resta(o: OfertaMedico) {
  const s = Math.max(0, Math.floor((new Date(o.expiraEm ?? 0).getTime() - agora.value) / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

const ocupado = ref(false)
async function aceitar(o: OfertaMedico) {
  if (ocupado.value) return
  ocupado.value = true
  try {
    await ofertas.aceitar(o)
    aviso.sucesso('Pedido aceito. O paciente tem alguns minutos para pagar o Pix.')
    await navigateTo('/rede')
  } catch (e: any) {
    aviso.erro(mensagemErro(e, 'Não foi possível aceitar.'))
    ofertas.tirar(o)
  } finally {
    ocupado.value = false
  }
}
async function recusar(o: OfertaMedico) {
  if (ocupado.value) return
  ocupado.value = true
  try {
    await ofertas.recusar(o)
  } catch {
    // Já respondida ou vencida: o cartão sai de qualquer jeito.
  } finally {
    ocupado.value = false
  }
}

// O botão do suporte sobe para não cobrir o pedido.
const cantoEl = ref<HTMLElement | null>(null)
ocuparCantoDireito('oferta-do-bula', cantoEl)
</script>

<template>
  <Transition
    enter-active-class="transition duration-200 ease-out"
    enter-from-class="opacity-0 translate-y-3"
    leave-active-class="transition duration-150 ease-in"
    leave-to-class="opacity-0 translate-y-3"
  >
    <div
      v-if="primeira"
      ref="cantoEl"
      class="fixed z-40 bottom-4 left-4 right-4 sm:left-auto sm:right-6 sm:bottom-6 sm:w-[360px] rounded-2xl bg-white border border-slate-200 shadow-soft-lg p-4 space-y-3"
      role="alertdialog"
      aria-live="assertive"
      aria-label="Pedido de consulta do bula"
    >
      <div class="flex items-start justify-between gap-3">
        <div class="min-w-0">
          <p class="text-[12px] font-bold uppercase tracking-wide text-bula-600">Pedido do bula{{ vivas.length > 1 ? ` · mais ${vivas.length - 1}` : '' }}</p>
          <p class="text-[16px] font-extrabold text-slate-900">{{ ROTULO_MODALIDADE_REDE[primeira.modalidade] }} · {{ reais(primeira.honorarioCentavos) }}</p>
          <p class="text-[13px] text-slate-600">{{ quemDaOferta(primeira) }}</p>
        </div>
        <span class="badge bg-amber-50 text-amber-800 tabular-nums shrink-0">{{ resta(primeira) }}</span>
      </div>
      <div class="flex gap-2">
        <button type="button" class="btn-primary flex-1 h-10" :disabled="ocupado" @click="aceitar(primeira)">Aceitar</button>
        <button type="button" class="btn-secondary h-10" :disabled="ocupado" @click="recusar(primeira)">Recusar</button>
        <NuxtLink to="/rede" class="btn-ghost h-10 inline-flex items-center">Ver</NuxtLink>
      </div>
      <NuxtLink to="/rede/horarios" class="block text-center text-[12.5px] font-semibold text-bula-700 hover:text-bula-800" data-vigia-horarios>
        Definir meus horários
      </NuxtLink>
    </div>
  </Transition>
</template>
