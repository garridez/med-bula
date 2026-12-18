<script setup lang="ts">
import { VITAIS, ORDEM_VITAIS, calcularImc, numeroBr } from '~/utils/prontuario'

/**
 * Sinais vitais em quadradinhos: o valor de hoje, o da consulta anterior
 * embaixo e o IMC calculado sozinho.
 */
const props = defineProps<{
  campos: string[]
  valores: Record<string, string | number | null>
  travado?: boolean
  /** Sinais vitais da consulta anterior. */
  anterior?: { vitais: Record<string, unknown> | null; data: string } | null
  /** Altura da ficha (cm), usada no IMC quando a de hoje não foi medida. */
  alturaDaFicha?: number | null
  adulto?: boolean
}>()
const emit = defineEmits<{ mudar: [chave: string, valor: string | number | null] }>()

const lista = computed(() => ORDEM_VITAIS.filter((k) => props.campos.includes(k)).map((k) => VITAIS[k]))

const imc = computed(() =>
  calcularImc(props.valores.weight, props.valores.height ?? props.alturaDaFicha ?? null, props.adulto !== false)
)

function antes(chave: string): string {
  const v = props.anterior?.vitais?.[chave]
  if (v === null || v === undefined || v === '') {
    if (chave === 'height' && props.alturaDaFicha && !props.valores.height) return `ficha: ${numeroBr(props.alturaDaFicha, 1)}`
    return ''
  }
  const dia = props.anterior!.data.slice(0, 5)
  return `${dia}: ${typeof v === 'number' ? numeroBr(v, 2) : v}`
}
</script>

<template>
  <div class="flex-1 min-h-0 grid gap-2.5 content-start overflow-y-auto vitais" role="group" aria-label="Sinais vitais">
    <template v-for="c in lista" :key="c.chave">
      <div v-if="c.chave === 'imc'" class="quadro rounded-2xl bg-marinho-900 px-3 py-2 flex flex-col justify-center min-w-0">
        <span class="text-[11.5px] font-bold text-marinho-100 truncate">IMC <span class="font-medium">automático</span></span>
        <span class="text-[20px] leading-tight font-extrabold text-white tabular-nums">{{ imc?.valor ?? '-' }}</span>
        <span class="text-[11px] text-marinho-100 truncate">{{ imc ? imc.faixa || 'kg/m²' : 'peso e altura' }}</span>
      </div>
      <label v-else class="quadro rounded-2xl border border-slate-200 bg-white px-3 py-2 flex flex-col justify-center min-w-0 focus-within:border-marinho-900 focus-within:ring-2 focus-within:ring-marinho-900/10" :class="{ 'cursor-text': !travado }">
        <span class="text-[11.5px] font-bold text-slate-600 truncate">{{ c.rotulo }} <span class="font-medium">{{ c.unidade }}</span></span>
        <input
          v-if="c.chave === 'bp'"
          v-mask="'pa'"
          :value="valores.bp ?? ''"
          :readonly="travado"
          type="text"
          inputmode="numeric"
          :placeholder="travado ? '-' : c.exemplo"
          class="campo"
          @input="emit('mudar', 'bp', ($event.target as HTMLInputElement).value)"
        />
        <CampoNumero
          v-else
          :model-value="valores[c.chave] ?? null"
          :inteiros="c.inteiros"
          :casas="c.casas ?? 0"
          :max="c.max"
          :readonly="travado"
          :placeholder="travado ? '-' : c.exemplo"
          class="campo"
          @update:model-value="emit('mudar', c.chave, $event)"
        />
        <span class="text-[11px] text-slate-600 truncate h-[15px]">{{ antes(c.chave) }}</span>
      </label>
    </template>
  </div>
</template>

<style scoped>
.vitais {
  grid-template-columns: repeat(auto-fit, minmax(100px, 1fr));
  grid-auto-rows: minmax(80px, 1fr);
}
.quadro {
  min-height: 80px;
}
.campo {
  @apply w-full min-w-0 border-0 bg-transparent p-0 text-[20px] leading-tight font-extrabold text-slate-900 tabular-nums placeholder:font-semibold placeholder:text-slate-300;
}
</style>
