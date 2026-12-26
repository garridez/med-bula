<script setup lang="ts">
/**
 * Faixa do modo contingência, no topo do app logado
 * (claude/medbula-contingencia-modelo.md, seção 1).
 */
const c = useContingencia()

const voltandoAgora = computed(() => c.estado.value === 'online' && (c.pendentes.value > 0 || c.sincronizando.value))
const atencao = computed(() => c.problemas.value + c.pendenciasServidor.value)

const mostrar = computed(
  () =>
    c.usaContingencia() &&
    (c.estado.value === 'contingencia' || voltandoAgora.value || c.appAntigo.value || c.revogado.value || atencao.value > 0)
)

const itens = (n: number) => `${n} ${n === 1 ? 'item' : 'itens'}`

function recarregar() {
  location.reload()
}
</script>

<template>
  <div v-if="mostrar" role="status" aria-live="polite">
    <div
      v-if="c.estado.value === 'contingencia'"
      class="flex flex-wrap items-center gap-x-3 gap-y-1 bg-amber-100 border-b border-amber-300 text-amber-950 px-3 sm:px-5 py-2 text-[14px] leading-snug"
      data-contingencia="sem-conexao"
    >
      <span class="inline-block w-2 h-2 rounded-full bg-amber-600 shrink-0" aria-hidden="true" />
      <span class="font-semibold">Sem conexão com o servidor.</span>
      <span v-if="c.aberto.value">
        Você está no modo contingência: o que fizer fica neste computador e é enviado quando a conexão voltar.
        <template v-if="c.pendentes.value"> ({{ itens(c.pendentes.value) }} esperando)</template>
      </span>
      <span v-else-if="c.fechado.value">Entre com a sua senha para abrir o que está neste computador.</span>
      <span v-else>Este computador ainda não guardou nada para usar sem conexão. Tentando de novo sozinho.</span>
    </div>

    <div
      v-else-if="voltandoAgora"
      class="flex flex-wrap items-center gap-x-3 gap-y-1 bg-sky-50 border-b border-sky-200 text-sky-950 px-3 sm:px-5 py-2 text-[14px] leading-snug"
      data-contingencia="enviando"
    >
      <span class="inline-block w-2 h-2 rounded-full bg-sky-600 animate-pulse shrink-0" aria-hidden="true" />
      <span>Conexão de volta. Enviando o que foi feito sem conexão ({{ itens(c.pendentes.value) }}).</span>
    </div>

    <div
      v-if="c.appAntigo.value"
      class="flex flex-wrap items-center gap-3 bg-slate-900 text-white px-3 sm:px-5 py-2 text-[14px]"
      data-contingencia="app-antigo"
    >
      <span>Há uma versão nova do med.bula. Recarregue para enviar o que foi feito sem conexão: nada se perde.</span>
      <button type="button" class="rounded-lg bg-white text-slate-900 font-semibold px-3 py-1" @click="recarregar">Recarregar</button>
    </div>

    <div
      v-if="c.revogado.value"
      class="flex flex-wrap items-center gap-3 bg-rose-50 border-b border-rose-200 text-rose-950 px-3 sm:px-5 py-2 text-[14px]"
      data-contingencia="revogado"
    >
      <span>Este computador foi desligado do modo contingência pela clínica e o que estava guardado nele foi apagado.</span>
      <button type="button" class="font-semibold underline" @click="c.revogado.value = false">Entendi</button>
    </div>

    <div
      v-if="c.estado.value !== 'contingencia' && atencao > 0"
      class="flex flex-wrap items-center gap-3 bg-white border-b border-slate-200 text-slate-800 px-3 sm:px-5 py-2 text-[14px]"
      data-contingencia="pendencias"
    >
      <span class="inline-block w-2 h-2 rounded-full bg-rose-500 shrink-0" aria-hidden="true" />
      <span>{{ itens(atencao) }} do que foi feito sem conexão {{ atencao === 1 ? 'precisa' : 'precisam' }} da sua atenção.</span>
      <NuxtLink to="/contingencia" class="font-semibold text-bula-700 hover:underline">Ver</NuxtLink>
    </div>
  </div>
</template>
