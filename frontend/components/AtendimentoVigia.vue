<script setup lang="ts">
import { useAuthStore } from '~/stores/auth'
import { useAtendimento, tempoDecorrido, horaOuDia } from '~/composables/useAtendimento'
import type { AtendimentoAberto } from '~/composables/useAtendimento'
import { ocuparCantoDireito } from '~/composables/useCantoDireito'

/**
 * Fica em app.vue, fora das páginas:
 *  - barra da consulta minimizada, para o médico voltar com um clique;
 *  - pergunta sobre consulta que ficou aberta sem movimento.
 */
const auth = useAuthStore()
const route = useRoute()
const atendimento = useAtendimento()
const aviso = useAviso()

onMounted(() => atendimento.ligarVigia())
onBeforeUnmount(() => atendimento.desligarVigia())

// Entrou ou saiu da conta: recomeça do zero.
watch(
  () => auth.token,
  (t) => (t ? atendimento.carregar() : atendimento.limpar())
)

const logado = computed(() => auth.isDoctor && !!auth.token)
const telaPublica = computed(
  () =>
    route.path === '/' ||
    route.path.startsWith('/login') ||
    route.path.startsWith('/r/') ||
    route.path.startsWith('/medico-online') ||
    route.path.startsWith('/rede/oferta') ||
    route.path.startsWith('/sala/')
)

/**
 * Consultas abertas que não são a que está na tela. No Início, a consulta de
 * hoje em andamento já aparece na agenda de hoje com "Continuar": a barra não
 * repete.
 */
const minimizadas = computed(() => {
  if (!logado.value || telaPublica.value) return []
  const noInicio = route.path === '/inicio'
  return atendimento.abertos.value.filter(
    (a) => a.id !== atendimento.consultaNaTela.value && !(noInicio && !a.parado && a.agendadaHoje)
  )
})

// ---- Pergunta sobre consulta parada ----
const parada = computed<AtendimentoAberto | null>(() =>
  logado.value && !telaPublica.value ? atendimento.paraPerguntar.value : null
)
const ocupado = ref(false)
const botaoContinuar = ref<HTMLButtonElement | null>(null)
watch(parada, async (p) => {
  if (!p) return
  await nextTick()
  botaoContinuar.value?.focus()
})

async function continuar(a: AtendimentoAberto) {
  if (ocupado.value) return
  ocupado.value = true
  try {
    await atendimento.continuar(a.id)
    if (atendimento.consultaNaTela.value !== a.id) await navigateTo(`/consulta/${a.id}`)
  } catch (e: any) {
    aviso.erro(mensagemErro(e, 'Não foi possível retomar a consulta.'))
    await atendimento.carregar()
  } finally {
    ocupado.value = false
  }
}

async function finalizar(a: AtendimentoAberto) {
  if (ocupado.value) return
  ocupado.value = true
  try {
    const fim = await atendimento.finalizar(a.id)
    aviso.sucesso(`Atendimento de ${a.patientName} finalizado${fim ? `, com o horário de ${horaOuDia(fim)}` : ''}.`)
    if (atendimento.consultaNaTela.value === a.id) await navigateTo('/inicio')
  } catch (e: any) {
    aviso.erro(mensagemErro(e, 'Não foi possível finalizar o atendimento.'))
    await atendimento.carregar()
  } finally {
    ocupado.value = false
  }
}

// O botão do suporte sobe para não cobrir a consulta minimizada.
const cantoEl = ref<HTMLElement | null>(null)
ocuparCantoDireito('consulta-minimizada', cantoEl)

function depois(a: AtendimentoAberto) {
  atendimento.adiar(a.id)
}
</script>

<template>
  <Teleport to="body">
    <!-- Consulta minimizada -->
    <div
      v-if="minimizadas.length"
      ref="cantoEl"
      class="fixed z-[60] left-3 right-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] sm:left-auto sm:right-5 sm:bottom-5 flex flex-col items-stretch sm:items-end gap-2 sm:max-w-[calc(100vw-2.5rem)] print:hidden"
      aria-label="Consultas em andamento"
    >
      <div
        v-for="a in minimizadas"
        :key="a.id"
        data-teste="consulta-minimizada"
        class="flex items-center gap-3 pl-4 pr-2 py-2 rounded-2xl bg-marinho-900 text-white shadow-xl shadow-marinho-900/25 max-w-full"
      >
        <span
          class="w-2.5 h-2.5 rounded-full shrink-0"
          :class="a.parado ? 'bg-amber-400' : 'bg-emerald-400 animate-pulse'"
          aria-hidden="true"
        />
        <div class="flex-1 sm:flex-none min-w-0 leading-tight">
          <p class="text-[11px] font-bold uppercase tracking-wide" :class="a.parado ? 'text-amber-300' : 'text-emerald-300'">
            <template v-if="a.parado">Consulta aberta desde {{ horaOuDia(a.iniciadoEm ?? a.atividadeEm) }}</template>
            <template v-else>
              Em atendimento<template v-if="a.iniciadoEm"> · <span class="tabular-nums">{{ tempoDecorrido(a.iniciadoEm, atendimento.agora.value) }}</span></template>
            </template>
          </p>
          <p class="text-sm font-bold truncate sm:max-w-[220px]">{{ a.patientName }}</p>
        </div>
        <NuxtLink
          v-if="!a.parado"
          :to="`/consulta/${a.id}`"
          class="ml-1 shrink-0 whitespace-nowrap h-10 px-4 rounded-xl bg-white text-marinho-900 text-sm font-extrabold flex items-center gap-1.5 hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
        >
          Voltar à consulta
        </NuxtLink>
        <template v-else>
          <button
            type="button"
            class="ml-1 h-10 px-3.5 rounded-xl bg-white text-marinho-900 text-sm font-extrabold hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-white disabled:opacity-60"
            :disabled="ocupado"
            @click="continuar(a)"
          >
            Continuar
          </button>
          <button
            type="button"
            class="h-10 px-3.5 rounded-xl border border-white/30 text-white text-sm font-bold hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-white disabled:opacity-60"
            :disabled="ocupado"
            @click="finalizar(a)"
          >
            Finalizar
          </button>
        </template>
      </div>
    </div>

    <!-- Consulta que ficou aberta sem movimento -->
    <Transition
      enter-active-class="transition duration-150 ease-out"
      enter-from-class="opacity-0"
      leave-active-class="transition duration-100 ease-in"
      leave-to-class="opacity-0"
    >
      <div
        v-if="parada"
        class="fixed inset-0 z-[85] flex items-center justify-center p-4 bg-marinho-900/45 backdrop-blur-[2px]"
        data-teste="consulta-parada"
      >
        <div
          role="alertdialog"
          aria-modal="true"
          aria-label="Esta consulta continua?"
          class="w-full max-w-md bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden"
          @keydown.esc.stop="depois(parada)"
        >
          <div class="px-6 pt-6 pb-5">
            <h2 class="text-[17px] font-extrabold tracking-tight text-slate-900">Esta consulta continua?</h2>
            <p class="mt-2 text-sm leading-relaxed text-slate-600">
              A consulta de <strong class="text-slate-900">{{ parada.patientName }}</strong>
              <template v-if="parada.iniciadoEm"> começou às {{ horaOuDia(parada.iniciadoEm) }} e</template>
              está aberta, sem movimento desde {{ horaOuDia(parada.atividadeEm) }}.
            </p>
            <p class="mt-2 text-sm leading-relaxed text-slate-600">
              Se ela já terminou, finalize com o horário do último movimento. O prontuário está salvo.
              <template v-if="parada.semAssinatura">
                {{ parada.semAssinatura === 1 ? 'Há 1 documento sem assinatura' : `Há ${parada.semAssinatura} documentos sem assinatura` }}:
                dá para assinar depois, em Documentos.
              </template>
            </p>
          </div>
          <div class="px-6 py-4 bg-slate-50 border-t border-slate-100 flex flex-col gap-2">
            <button ref="botaoContinuar" type="button" class="btn-primary w-full" :disabled="ocupado" @click="continuar(parada)">
              Continuar a consulta
            </button>
            <button type="button" class="btn-secondary w-full" :disabled="ocupado" @click="finalizar(parada)">
              Finalizar com o horário de {{ horaOuDia(parada.atividadeEm) }}
            </button>
            <button type="button" class="btn-ghost w-full" :disabled="ocupado" @click="depois(parada)">
              Decidir depois
            </button>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
