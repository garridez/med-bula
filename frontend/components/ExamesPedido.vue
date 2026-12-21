<script setup lang="ts">
import type { ExamItem } from '~/composables/useDocuments'
import { useExames, formatarTuss, type ItemTuss, type ModeloExames } from '~/composables/useExames'
import { mensagemErro } from '~/utils/erros'

/**
 * Lista do pedido de exames: busca na TUSS 22 (nome, apelido ou código) e as
 * baterias salvas pelo médico. Exame sem código também entra (pelo nome).
 */
const props = defineProps<{ modelValue: ExamItem[] }>()
const emit = defineEmits<{ 'update:modelValue': [itens: ExamItem[]] }>()

const exames = useExames()
const aviso = useAviso()
const confirmar = useConfirmar()

// A lista é a do pai, inteira: um exame sem nome não some enquanto o médico
// reescreve; quem emite descarta os sem nome.
const itens = computed(() => props.modelValue)
function trocar(novos: ExamItem[]) {
  emit('update:modelValue', novos)
}
const mesmo = (a: ExamItem, b: ExamItem) =>
  a.tuss && b.tuss ? a.tuss === b.tuss : a.name.trim().toLowerCase() === b.name.trim().toLowerCase()

/** Acrescenta no fim; o que já está na lista não se repete. Devolve quantos entraram. */
function acrescentar(novos: ExamItem[]): number {
  const lista = [...itens.value]
  let n = 0
  for (const x of novos) {
    if (!x.name.trim() && !x.tuss) continue
    if (lista.some((i) => mesmo(i, x))) continue
    lista.push({ name: x.name.trim(), tuss: x.tuss || null, notes: x.notes || null })
    n++
  }
  trocar(lista)
  return n
}
function remover(idx: number) {
  const lista = [...itens.value]
  lista.splice(idx, 1)
  trocar(lista)
}
function mudar(idx: number, campo: 'name' | 'notes', valor: string) {
  const lista = itens.value.map((i) => ({ ...i }))
  lista[idx][campo] = valor
  trocar(lista)
}

// ---- Busca ----
const termo = ref('')
const resultados = ref<ItemTuss[]>([])
const aberto = ref(false)
const marcado = ref(-1)
const buscando = ref(false)
let espera: ReturnType<typeof setTimeout> | null = null
let pedido = 0
watch(termo, (t) => {
  if (espera) clearTimeout(espera)
  marcado.value = -1
  if (t.trim().length < 2) {
    resultados.value = []
    aberto.value = false
    return
  }
  espera = setTimeout(async () => {
    const meu = ++pedido
    buscando.value = true
    try {
      const r = await exames.buscar(t.trim())
      if (meu !== pedido) return
      resultados.value = r.data
      aberto.value = true
      marcado.value = r.data.length ? 0 : -1
    } catch {
      if (meu === pedido) resultados.value = []
    } finally {
      if (meu === pedido) buscando.value = false
    }
  }, 220)
})
onBeforeUnmount(() => espera && clearTimeout(espera))

function escolher(r: ItemTuss) {
  if (!acrescentar([{ name: r.termo, tuss: r.codigo }])) aviso.info('Esse exame já está na lista.')
  termo.value = ''
  aberto.value = false
}
function semCodigo() {
  const t = termo.value.trim()
  if (t.length < 2) return
  if (!acrescentar([{ name: t, tuss: null }])) aviso.info('Esse exame já está na lista.')
  termo.value = ''
  aberto.value = false
}
function fecharDepois() {
  setTimeout(() => (aberto.value = false), 150)
}
function teclar(e: KeyboardEvent) {
  if (e.key === 'ArrowDown' && resultados.value.length) {
    e.preventDefault()
    aberto.value = true
    marcado.value = (marcado.value + 1) % resultados.value.length
  } else if (e.key === 'ArrowUp' && resultados.value.length) {
    e.preventDefault()
    marcado.value = (marcado.value - 1 + resultados.value.length) % resultados.value.length
  } else if (e.key === 'Enter') {
    e.preventDefault()
    const r = resultados.value[marcado.value]
    if (aberto.value && r) escolher(r)
    else semCodigo()
  } else if (e.key === 'Escape') {
    aberto.value = false
  }
}

// ---- Baterias ----
const modelos = ref<ModeloExames[]>([])
const limiteModelos = ref(50)
const menuAberto = ref(false)
const salvando = ref(false)
const nomeNovo = ref('')
const salvarAberto = ref(false)
async function carregarModelos() {
  try {
    const r = await exames.modelos()
    modelos.value = r.data
    limiteModelos.value = r.limite
  } catch {
    modelos.value = []
  }
}
onMounted(carregarModelos)

function usar(m: ModeloExames) {
  const n = acrescentar(m.itens)
  menuAberto.value = false
  aviso.sucesso(n ? `${n === 1 ? '1 exame' : `${n} exames`} de "${m.nome}".` : `Os exames de "${m.nome}" já estão na lista.`)
}
async function salvarModelo() {
  const nome = nomeNovo.value.trim()
  if (!nome || !itens.value.length || salvando.value) return
  salvando.value = true
  try {
    const existente = modelos.value.find((m) => m.nome.trim().toLowerCase() === nome.toLowerCase())
    if (existente) {
      const ok = await confirmar({
        titulo: `Substituir "${existente.nome}"?`,
        mensagem: `O modelo passa a ter os ${itens.value.length} exames desta lista.`,
        confirmar: 'Substituir',
      })
      if (!ok) return
      await exames.atualizarModelo(existente.id, existente.nome, itens.value)
    } else {
      await exames.criarModelo(nome, itens.value)
    }
    aviso.sucesso(`Modelo "${nome}" salvo.`)
    nomeNovo.value = ''
    salvarAberto.value = false
    await carregarModelos()
  } catch (e: any) {
    aviso.erro(mensagemErro(e, 'Não foi possível salvar o modelo.'))
  } finally {
    salvando.value = false
  }
}
async function apagar(m: ModeloExames) {
  const ok = await confirmar({ titulo: `Apagar o modelo "${m.nome}"?`, mensagem: 'Os pedidos já emitidos não mudam.', confirmar: 'Apagar', perigo: true })
  if (!ok) return
  try {
    await exames.apagarModelo(m.id)
    modelos.value = modelos.value.filter((x) => x.id !== m.id)
  } catch (e: any) {
    aviso.erro(mensagemErro(e, 'Não foi possível apagar o modelo.'))
  }
}
</script>

<template>
  <div class="space-y-3" data-exames>
    <!-- Busca e modelos -->
    <div class="flex flex-col sm:flex-row gap-2">
      <div class="relative flex-1">
        <input
          v-model="termo"
          type="text"
          maxlength="120"
          class="input"
          placeholder="Buscar exame pelo nome, sigla ou código TUSS (hemograma, TSH, EAS, 40304361)"
          aria-label="Buscar exame"
          role="combobox"
          :aria-expanded="aberto"
          aria-controls="exames-resultados"
          autocomplete="off"
          data-exames-busca
          @keydown="teclar"
          @focus="aberto = resultados.length > 0"
          @blur="fecharDepois"
        />
        <ul
          v-if="aberto && termo.trim().length >= 2"
          id="exames-resultados"
          role="listbox"
          class="absolute z-30 mt-1 w-full max-h-80 overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-lg py-1"
        >
          <li
            v-for="(r, i) in resultados"
            :key="r.codigo"
            role="option"
            :aria-selected="i === marcado"
            class="flex items-start gap-2 px-3 py-2 cursor-pointer"
            :class="i === marcado ? 'bg-slate-100' : 'hover:bg-slate-50'"
            data-exames-resultado
            @mousedown.prevent="escolher(r)"
            @mouseenter="marcado = i"
          >
            <span class="shrink-0 mt-0.5 font-mono text-[11.5px] font-bold text-slate-500 tabular-nums">{{ formatarTuss(r.codigo) }}</span>
            <span class="text-[13.5px] leading-snug text-slate-900">{{ r.termo }}</span>
          </li>
          <li
            class="px-3 py-2 text-[13px] cursor-pointer border-t border-slate-100"
            :class="marcado === -1 ? 'bg-slate-100' : 'hover:bg-slate-50'"
            data-exames-sem-codigo
            @mousedown.prevent="semCodigo"
          >
            <span class="font-bold text-slate-800">Adicionar "{{ termo.trim() }}"</span>
            <span class="text-slate-600"> sem código TUSS</span>
          </li>
        </ul>
        <p v-if="buscando" class="sr-only" role="status">Buscando…</p>
      </div>

      <div class="relative">
        <button type="button" class="btn-secondary w-full sm:w-auto" :aria-expanded="menuAberto" data-exames-modelos @click="menuAberto = !menuAberto">
          Modelos de exames<span v-if="modelos.length" class="ml-1 text-slate-500">({{ modelos.length }})</span>
        </button>
        <div v-if="menuAberto" class="absolute right-0 z-30 mt-1 w-[min(22rem,90vw)] rounded-xl border border-slate-200 bg-white shadow-lg p-2 space-y-1">
          <p v-if="!modelos.length" class="px-2 py-2 text-[13px] leading-snug text-slate-600">
            Nenhum modelo ainda. Monte a lista e toque em "Salvar como modelo" para usar de novo com um clique.
          </p>
          <div v-for="m in modelos" :key="m.id" class="flex items-center gap-1 rounded-lg hover:bg-slate-50">
            <button type="button" class="flex-1 text-left px-2 py-2" data-exames-usar-modelo @click="usar(m)">
              <span class="block text-[13.5px] font-bold text-slate-900">{{ m.nome }}</span>
              <span class="block text-[12px] text-slate-600 truncate">{{ m.itens.map((i) => i.name).join(', ') }}</span>
            </button>
            <button type="button" class="shrink-0 w-8 h-8 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50" :aria-label="`Apagar o modelo ${m.nome}`" @click="apagar(m)">
              <svg class="w-4 h-4 mx-auto" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M4 7h16M10 11v6M14 11v6M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2l1-12M9 7V4h6v3" /></svg>
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- Lista -->
    <p v-if="!itens.length" class="text-[13px] text-slate-600 px-1">Busque um exame acima ou use um modelo.</p>
    <ol v-else class="card divide-y divide-slate-100" data-exames-lista>
      <li v-for="(item, idx) in itens" :key="`${item.tuss ?? 'x'}-${idx}`" class="px-4 py-3 space-y-2">
        <div class="flex items-start gap-2">
          <span class="shrink-0 mt-2 text-[12px] font-bold text-slate-500 tabular-nums w-5">{{ idx + 1 }}.</span>
          <div class="flex-1 min-w-0 space-y-1.5">
            <input :value="item.name" type="text" maxlength="200" class="input !py-1.5 text-[14px]" :aria-label="`Exame ${idx + 1}`" @input="mudar(idx, 'name', ($event.target as HTMLInputElement).value)" />
            <div class="flex flex-wrap items-center gap-2">
              <span v-if="item.tuss" class="badge bg-slate-100 text-slate-700 font-mono tabular-nums" data-exame-tuss>TUSS {{ formatarTuss(item.tuss) }}</span>
              <span v-else class="badge bg-amber-50 text-amber-800">Sem código TUSS</span>
              <input
                :value="item.notes ?? ''"
                type="text"
                maxlength="500"
                class="input !py-1 text-[12.5px] flex-1 min-w-[12rem]"
                placeholder="Indicação ou orientação (opcional)"
                :aria-label="`Orientação do exame ${idx + 1}`"
                @input="mudar(idx, 'notes', ($event.target as HTMLInputElement).value)"
              />
            </div>
          </div>
          <button type="button" class="shrink-0 mt-1.5 w-8 h-8 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50" :aria-label="`Remover ${item.name}`" @click="remover(idx)">
            <svg class="w-4 h-4 mx-auto" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" /></svg>
          </button>
        </div>
      </li>
    </ol>

    <!-- Salvar como modelo -->
    <div v-if="itens.length" class="flex flex-wrap items-center gap-2">
      <button v-if="!salvarAberto" type="button" class="text-[13px] font-bold text-bula-700 hover:text-bula-800" data-exames-salvar-abrir @click="salvarAberto = true">
        Salvar esta lista como modelo
      </button>
      <form v-else class="flex flex-1 flex-wrap gap-2" @submit.prevent="salvarModelo">
        <input v-model="nomeNovo" type="text" maxlength="80" class="input !py-1.5 flex-1 min-w-[12rem]" placeholder="Nome do modelo (ex.: Rotina do diabético)" aria-label="Nome do modelo" data-exames-nome-modelo />
        <button type="submit" class="btn-primary !h-9" :disabled="!nomeNovo.trim() || salvando" data-exames-salvar>{{ salvando ? 'Salvando…' : 'Salvar modelo' }}</button>
        <button type="button" class="btn-secondary !h-9" @click="salvarAberto = false">Cancelar</button>
      </form>
    </div>
  </div>
</template>
