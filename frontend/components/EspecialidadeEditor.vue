<script setup lang="ts">
import { useApi } from '~/composables/useApi'

/**
 * Especialidade do médico: lista do CFM, mais de uma com uma principal, RQE
 * opcional, ou "generalista". Define o modelo de prontuário sugerido e o que
 * a IA olha. Não é validada aqui: sem RQE, fica como declarada pelo médico.
 */
export interface EspecialidadeEscolhida {
  codigo: string
  rqe: string | null
  principal: boolean
}
const props = withDefaults(
  defineProps<{
    especialidades: EspecialidadeEscolhida[]
    generalista: boolean
    /** De onde vem a lista do CFM. Sem login (convite da rede): a rota pública. */
    fonte?: string
  }>(),
  { fonte: '/api/especialidades' }
)
const emit = defineEmits<{
  'update:especialidades': [lista: EspecialidadeEscolhida[]]
  'update:generalista': [v: boolean]
}>()

const api = useApi()
const catalogo = ref<Array<{ codigo: string; nome: string }>>([])
const busca = ref('')
const todas = ref(false)
const MAIS_COMUNS = [
  'clinica_medica',
  'pediatria',
  'ginecologia_e_obstetricia',
  'cardiologia',
  'dermatologia',
  'psiquiatria',
  'ortopedia_e_traumatologia',
  'medicina_de_familia_e_comunidade',
  'endocrinologia_e_metabologia',
  'neurologia',
  'oftalmologia',
  'otorrinolaringologia',
]
const MAXIMO = 5

onMounted(async () => {
  try {
    catalogo.value = (await api.get<{ data: Array<{ codigo: string; nome: string }> }>(props.fonte)).data
  } catch {
    catalogo.value = []
  }
})

const semAcento = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
const escolhidos = computed(() => new Set(props.especialidades.map((e) => e.codigo)))
const nomeDe = (codigo: string) => catalogo.value.find((e) => e.codigo === codigo)?.nome ?? codigo

const visiveis = computed(() => {
  const f = semAcento(busca.value.trim())
  if (f) return catalogo.value.filter((e) => semAcento(e.nome).includes(f))
  if (todas.value) return catalogo.value
  // As mais comuns, mais as que o médico já marcou.
  return catalogo.value.filter((e) => MAIS_COMUNS.includes(e.codigo) || escolhidos.value.has(e.codigo))
})

function alternar(codigo: string) {
  let lista = [...props.especialidades]
  if (escolhidos.value.has(codigo)) {
    lista = lista.filter((e) => e.codigo !== codigo)
    if (lista.length && !lista.some((e) => e.principal)) lista[0] = { ...lista[0], principal: true }
  } else {
    if (lista.length >= MAXIMO) return
    lista.push({ codigo, rqe: null, principal: lista.length === 0 })
  }
  emit('update:especialidades', lista)
  if (lista.length && props.generalista) emit('update:generalista', false)
}
function tornarPrincipal(codigo: string) {
  emit('update:especialidades', props.especialidades.map((e) => ({ ...e, principal: e.codigo === codigo })))
}
function mudarRqe(codigo: string, valor: string) {
  const rqe = valor.replace(/\D/g, '').slice(0, 8) || null
  emit('update:especialidades', props.especialidades.map((e) => (e.codigo === codigo ? { ...e, rqe } : e)))
}
function marcarGeneralista(v: boolean) {
  emit('update:generalista', v)
  if (v) emit('update:especialidades', [])
}
</script>

<template>
  <div class="space-y-3">
    <p class="text-[13px] leading-snug text-slate-600">
      Define o modelo de prontuário sugerido, suas frases prontas e os insights da IA. Pode marcar até {{ MAXIMO }}.
    </p>
    <input v-model="busca" type="search" class="input" placeholder="Buscar na lista de especialidades do CFM" aria-label="Buscar especialidade" />
    <div class="flex flex-wrap gap-2">
      <button
        v-for="e in visiveis"
        :key="e.codigo"
        type="button"
        :aria-pressed="escolhidos.has(e.codigo)"
        class="min-h-[40px] px-3.5 rounded-full border text-[13.5px] font-bold transition-colors"
        :class="escolhidos.has(e.codigo) ? 'bg-marinho-900 border-marinho-900 text-white' : 'bg-white border-slate-300 text-slate-900 hover:bg-slate-50'"
        @click="alternar(e.codigo)"
      >
        {{ e.nome }}
      </button>
      <button v-if="!busca.trim()" type="button" class="min-h-[40px] px-3.5 rounded-full border border-dashed border-slate-400 bg-white text-[13.5px] font-bold text-slate-700 hover:bg-slate-50" @click="todas = !todas">
        {{ todas ? 'Ver só as mais comuns' : 'Ver todas' }}
      </button>
      <p v-if="busca.trim() && !visiveis.length" class="text-[13px] text-slate-600">Nenhuma especialidade com esse nome na lista do CFM.</p>
    </div>

    <label class="flex items-start gap-3 rounded-xl border border-slate-200 p-3.5 cursor-pointer">
      <input type="checkbox" class="w-5 h-5 mt-0.5 accent-marinho-900" :checked="generalista" @change="marcarGeneralista(($event.target as HTMLInputElement).checked)" />
      <span>
        <span class="block text-[14px] font-bold text-slate-900">Sou generalista, sem especialidade registrada</span>
        <span class="block text-[13px] text-slate-600 mt-0.5">Para recém-formado e residente. Você começa com o modelo SOAP padrão e troca quando quiser.</span>
      </span>
    </label>

    <div v-if="especialidades.length" class="space-y-2">
      <span class="label !mb-0">Suas especialidades</span>
      <div v-for="e in especialidades" :key="e.codigo" class="flex flex-wrap items-center gap-2.5 rounded-xl border border-slate-200 px-3.5 py-2.5">
        <span class="flex-1 basis-48 text-[14.5px] font-bold text-slate-900">{{ nomeDe(e.codigo) }}</span>
        <input
          :value="e.rqe ?? ''"
          type="text"
          inputmode="numeric"
          maxlength="8"
          placeholder="RQE (opcional)"
          :aria-label="`RQE de ${nomeDe(e.codigo)}`"
          class="input !w-40 !py-2"
          @input="mudarRqe(e.codigo, ($event.target as HTMLInputElement).value)"
        />
        <button
          type="button"
          :aria-pressed="e.principal"
          class="h-10 px-3.5 rounded-xl border text-[13px] font-bold"
          :class="e.principal ? 'bg-marinho-50 border-marinho-900 text-marinho-900' : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'"
          @click="tornarPrincipal(e.codigo)"
        >
          {{ e.principal ? 'Principal' : 'Tornar principal' }}
        </button>
      </div>
      <p class="text-[12.5px] text-slate-600">Sem RQE, a especialidade fica registrada como declarada por você.</p>
    </div>
  </div>
</template>
