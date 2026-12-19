<script setup lang="ts">
import {
  CHAVE_PEDIDO_SNCR,
  trocarSessaoSncr,
  useSncr,
  type LoteSncr,
} from '~/composables/useSncr'
import { mensagemErro } from '~/utils/erros'

/**
 * Volta do login gov.br do SNCR (?session_id=...).
 *
 * Corrida contra o relógio: o session_id vale 30 s e uma vez só, e o token
 * também vale 30 s. Por isso a troca e o pedido acontecem assim que a página
 * abre, sem clique. O token nunca vai para storage: passa direto para o
 * backend, que chama o SNCR e grava os números.
 */
const route = useRoute()
const sncr = useSncr()

const etapa = ref<'trocando' | 'pedindo' | 'pronto' | 'erro'>('trocando')
const erro = ref('')
const lote = ref<LoteSncr | null>(null)
const recebidos = ref(0)

function limparUrl() {
  if (import.meta.client) {
    window.history.replaceState({}, document.title, window.location.pathname)
  }
}

function lerPedidoGuardado(): { id: string; apiUrl: string } | null {
  try {
    const p = JSON.parse(sessionStorage.getItem(CHAVE_PEDIDO_SNCR) || 'null')
    return p && typeof p.id === 'string' && typeof p.apiUrl === 'string' ? p : null
  } catch {
    return null
  }
}

onMounted(async () => {
  const sessionId = String(route.query.session_id ?? '')
  const guardado = lerPedidoGuardado()
  const loteId = String(route.query.state ?? '') || guardado?.id || ''
  limparUrl()
  sessionStorage.removeItem(CHAVE_PEDIDO_SNCR)

  if (route.query.error) {
    etapa.value = 'erro'
    erro.value = `O gov.br não concluiu o login (${String(route.query.error)}). Nada foi pedido ao SNCR.`
    return
  }
  if (!sessionId || !/^[0-9a-f-]{36}$/i.test(loteId)) {
    etapa.value = 'erro'
    erro.value = 'Não achei o pedido desta volta do gov.br. Faça o pedido de novo na tela do SNCR.'
    return
  }

  try {
    // A URL da API veio guardada antes do login: evita uma ida ao backend
    // dentro dos 30 segundos do session_id.
    const apiUrl = guardado?.apiUrl || (await sncr.config()).data.apiUrl
    const token = await trocarSessaoSncr(apiUrl, sessionId)
    etapa.value = 'pedindo'
    const res = await sncr.executarPedido(loteId, token)
    lote.value = res.data.lote
    recebidos.value = res.data.recebidos
    etapa.value = 'pronto'
  } catch (e: any) {
    etapa.value = 'erro'
    erro.value = e?.data ? mensagemErro(e) : String(e?.message ?? e)
  }
})

const ok = computed(() => lote.value?.status === 'concluido' && recebidos.value > 0)
</script>

<template>
  <div class="px-4 py-5 sm:p-6 lg:p-8">
    <div class="max-w-5xl mx-auto">
      <h1 class="page-title">Receituário controlado · SNCR</h1>

      <div class="card p-6 mt-6 max-w-xl">
        <p v-if="etapa === 'trocando'" class="text-sm text-slate-600">
          Confirmando o login no gov.br…
        </p>
        <p v-else-if="etapa === 'pedindo'" class="text-sm text-slate-600">
          Pedindo os números à Anvisa. Não feche esta página.
        </p>

        <template v-else-if="etapa === 'pronto' && lote">
          <p class="section-title" :class="ok ? 'text-emerald-700' : 'text-amber-700'">
            {{ ok ? `${recebidos} números recebidos` : 'O SNCR não entregou números' }}
          </p>
          <p class="text-sm text-slate-600 mt-1">{{ lote.rotulo }}</p>
          <p v-if="lote.mensagem" class="text-sm text-slate-700 mt-3">{{ lote.mensagem }}</p>
          <p v-if="!ok && lote.status === 'sem_saldo'" class="text-sm text-slate-600 mt-3">
            Não peça de novo agora: confira com a vigilância sanitária quanto da sua numeração
            eletrônica ainda está livre. Número já puxado por outro sistema fica nele.
          </p>
          <details v-if="!ok && lote.respostaCrua" class="mt-3">
            <summary class="text-xs font-semibold text-slate-600 cursor-pointer">Ver a resposta do SNCR</summary>
            <code class="block mt-1 p-2 rounded-lg bg-slate-50 border border-slate-200 text-[11px] text-slate-700 break-all whitespace-pre-wrap">{{ lote.respostaCrua }}</code>
          </details>
          <p v-if="lote.ambiente === 'hmg'" class="text-xs text-amber-700 mt-3">
            Ambiente de treinamento da Anvisa: estes números não valem em receita real.
          </p>
        </template>

        <template v-else>
          <p class="section-title text-red-700">Não deu certo</p>
          <p class="text-sm text-slate-700 mt-2">{{ erro }}</p>
        </template>

        <div v-if="etapa === 'pronto' || etapa === 'erro'" class="mt-6">
          <NuxtLink to="/sncr" class="btn-secondary">Voltar para o SNCR</NuxtLink>
        </div>
      </div>
    </div>
  </div>
</template>
