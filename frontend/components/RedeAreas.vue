<script setup lang="ts">
import { useApi } from '~/composables/useApi'

/**
 * Áreas em que o médico recebe pedido do bula. A triagem classifica o relato
 * do paciente em uma área e a oferta vai primeiro para quem marcou aquela
 * área. "Clínica geral" recebe o que não tem área definida.
 */
const props = defineProps<{
  areas: string[]
  atendeGeral: boolean
  /** Ainda não escolheu: a lista veio das especialidades do cadastro. */
  escolhidas: boolean
  ocupado: boolean
}>()
const emit = defineEmits<{ salvar: [corpo: { areas: string[]; atendeGeral: boolean }] }>()

const MAX = 10
const api = useApi()
const catalogo = ref<Array<{ codigo: string; nome: string }>>([])
const marcadas = ref<string[]>([...props.areas])
const geral = ref(props.atendeGeral)
const busca = ref('')
const erroLista = ref(false)

// Só quando o que está SALVO muda. A tela de /rede troca o estado inteiro a
// cada ação (modalidade, chave Pix, disponibilidade): comparar por valor
// evita que isso apague uma escolha de áreas ainda não salva.
watch(
  () => `${props.atendeGeral}|${props.areas.join(',')}`,
  () => {
    marcadas.value = [...props.areas]
    geral.value = props.atendeGeral
  }
)

onMounted(async () => {
  try {
    catalogo.value = (await api.get<{ data: Array<{ codigo: string; nome: string }> }>('/api/especialidades')).data
  } catch {
    erroLista.value = true
  }
})

const semAcento = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
const nomeDe = (codigo: string) => catalogo.value.find((c) => c.codigo === codigo)?.nome ?? codigo
const sugestoes = computed(() => {
  const t = semAcento(busca.value.trim())
  if (t.length < 2) return []
  return catalogo.value.filter((c) => !marcadas.value.includes(c.codigo) && semAcento(c.nome).includes(t)).slice(0, 8)
})
const mudou = computed(
  () =>
    !props.escolhidas ||
    geral.value !== props.atendeGeral ||
    marcadas.value.length !== props.areas.length ||
    marcadas.value.some((c) => !props.areas.includes(c))
)
const vazio = computed(() => !geral.value && !marcadas.value.length)

function marcar(codigo: string) {
  if (marcadas.value.length >= MAX || marcadas.value.includes(codigo)) return
  marcadas.value = [...marcadas.value, codigo]
  busca.value = ''
}
function tirar(codigo: string) {
  marcadas.value = marcadas.value.filter((c) => c !== codigo)
}
</script>

<template>
  <div class="space-y-3 border-t border-slate-100 pt-4" data-rede-areas>
    <div>
      <h3 class="text-[14.5px] font-bold text-slate-900">Áreas em que você recebe pedidos</h3>
      <p class="text-[13px] text-slate-600 mt-0.5">
        O relato do paciente é classificado em uma área e o pedido chega primeiro a quem atende aquela área. Sem médico da área disponível, o pedido é aberto para toda a rede.
      </p>
    </div>

    <label class="flex items-start gap-3 rounded-xl border p-3.5 cursor-pointer" :class="geral ? 'border-bula-500 bg-bula-50/40' : 'border-slate-200'">
      <input v-model="geral" type="checkbox" class="w-5 h-5 mt-0.5 shrink-0 accent-bula-600" :disabled="ocupado" data-area-geral />
      <span>
        <span class="block text-[14px] font-bold text-slate-900">Clínica geral</span>
        <span class="block text-[13px] text-slate-600">Queixas comuns e pedidos sem área definida.</span>
      </span>
    </label>

    <div v-if="marcadas.length" class="flex flex-wrap gap-2" data-areas-marcadas>
      <button
        v-for="c in marcadas"
        :key="c"
        type="button"
        class="inline-flex items-center gap-1.5 rounded-full bg-bula-50 border border-bula-200 text-bula-800 text-[13px] font-semibold pl-3 pr-2 min-h-[36px]"
        :disabled="ocupado"
        :aria-label="`Tirar ${nomeDe(c)}`"
        @click="tirar(c)"
      >
        {{ nomeDe(c) }}
        <svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
      </button>
    </div>

    <div v-if="marcadas.length < MAX" class="relative">
      <label class="label" for="rede-area-busca">Adicionar área</label>
      <input
        id="rede-area-busca"
        v-model="busca"
        type="search"
        class="input"
        placeholder="Ex.: dermatologia, pediatria"
        autocomplete="off"
        :disabled="ocupado || erroLista"
        data-area-busca
      />
      <ul v-if="sugestoes.length" class="mt-1 rounded-xl border border-slate-200 bg-white divide-y divide-slate-100 overflow-hidden">
        <li v-for="s in sugestoes" :key="s.codigo">
          <button type="button" class="w-full text-left px-3.5 min-h-[44px] text-[14px] text-slate-800 hover:bg-slate-50" :data-area-opcao="s.codigo" @click="marcar(s.codigo)">
            {{ s.nome }}
          </button>
        </li>
      </ul>
      <p v-else-if="busca.trim().length >= 2 && catalogo.length" class="text-[13px] text-slate-500 mt-1">Nenhuma área com esse nome.</p>
      <p v-if="erroLista" class="text-[13px] text-red-700 mt-1">Não foi possível carregar a lista de áreas. Recarregue a página.</p>
    </div>
    <p v-else class="text-[13px] text-slate-500">Limite de {{ MAX }} áreas.</p>

    <p v-if="vazio" class="text-[13px] text-amber-800">Marque ao menos uma área ou "Clínica geral". Para parar de receber pedidos, use "Pausar".</p>
    <div class="flex flex-wrap items-center gap-3">
      <button type="button" class="btn-primary" :disabled="ocupado || vazio || !mudou" data-areas-salvar @click="emit('salvar', { areas: marcadas, atendeGeral: geral })">
        {{ escolhidas ? 'Salvar áreas' : 'Confirmar áreas' }}
      </button>
      <span v-if="!escolhidas" class="text-[13px] text-slate-500">Sugerimos as especialidades do seu cadastro. Confirme ou ajuste.</span>
    </div>
  </div>
</template>
