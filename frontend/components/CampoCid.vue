<script setup lang="ts">
import { useCid, type ItemCid } from '~/composables/useCid'

/**
 * Campo de CID-10 de formulário (atestado da consulta e atestado avulso):
 * busca na tabela oficial por nome ou código; escolhido, mostra código e
 * descrição com "Trocar" e "Tirar". `sugeridos` são os CIDs da Avaliação da
 * consulta, em botões de um toque.
 */
const props = withDefaults(
  defineProps<{
    modelValue: string
    sugeridos?: Array<{ code: string; description?: string }>
    id?: string
  }>(),
  { sugeridos: () => [], id: undefined }
)
const emit = defineEmits<{ 'update:modelValue': [codigo: string] }>()

const cid = useCid()
const descricao = ref('')
const trocando = ref(false)
const busca = ref<{ focar: () => void } | null>(null)

// Código posto de fora (botão da Avaliação, rascunho): busca a descrição oficial.
watch(
  () => props.modelValue,
  async (codigo) => {
    trocando.value = false
    if (!codigo) return (descricao.value = '')
    const daAvaliacao = props.sugeridos.find((c) => c.code === codigo)?.description
    if (daAvaliacao) return (descricao.value = daAvaliacao)
    try {
      const r = await cid.buscar(codigo, 1)
      if (props.modelValue === codigo) descricao.value = r.data[0]?.codigo === codigo ? r.data[0].descricao : ''
    } catch {
      descricao.value = ''
    }
  },
  { immediate: true }
)

function escolher(item: ItemCid) {
  descricao.value = item.descricao
  emit('update:modelValue', item.codigo)
}
function trocar() {
  trocando.value = true
  nextTick(() => busca.value?.focar())
}
function tirar() {
  emit('update:modelValue', '')
}
</script>

<template>
  <div class="space-y-1.5" data-campo-cid>
    <div v-if="modelValue && !trocando" class="flex items-start gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2" data-campo-cid-escolhido>
      <div class="min-w-0 flex-1 text-[13.5px] leading-snug">
        <span class="font-extrabold text-marinho-900 tabular-nums">{{ modelValue }}</span>
        <span v-if="descricao" class="text-slate-700"> {{ descricao }}</span>
      </div>
      <button type="button" class="shrink-0 text-[12.5px] font-bold text-bula-700 hover:text-bula-800" @click="trocar">Trocar</button>
      <button type="button" class="shrink-0 text-[12.5px] font-bold text-slate-500 hover:text-red-700" @click="tirar">Tirar</button>
    </div>
    <BuscaCid
      v-else
      ref="busca"
      :id="id"
      tamanho="campo"
      rotulo="CID-10 do atestado"
      placeholder="Buscar por nome ou código (ex.: insônia, G47)"
      :autofocus="trocando"
      @escolher="escolher"
      @fechar="trocando = false"
    />
    <div v-if="sugeridos.length" class="flex flex-wrap gap-1.5" data-atestado-cids>
      <button
        v-for="c in sugeridos"
        :key="c.code"
        type="button"
        class="chip"
        :class="modelValue === c.code ? 'chip-ativo' : ''"
        :title="c.description"
        @click="modelValue === c.code ? tirar() : emit('update:modelValue', c.code)"
      >
        {{ modelValue === c.code ? `${c.code} no atestado` : `Usar ${c.code} da avaliação` }}
      </button>
    </div>
  </div>
</template>

<style scoped>
/* O chip do CID sugerido (mesmo desenho dos chips do bloco do prontuário). */
.chip {
  @apply inline-flex items-center h-8 px-3 rounded-full bg-slate-100 text-slate-700 text-[12.5px] font-semibold hover:bg-slate-200 transition-colors;
}
.chip-ativo {
  @apply bg-marinho-900 text-white hover:bg-marinho-800;
}
</style>
