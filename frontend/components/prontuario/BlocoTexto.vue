<script setup lang="ts">
import type { BlocoDef } from '~/utils/prontuario'
import type { Cid } from '~/composables/useMedicalRecords'

/**
 * Bloco de texto do prontuário: frases prontas (clique ou "/"), "Última
 * consulta", CID-10 na avaliação e atalhos no plano.
 */
const props = defineProps<{
  bloco: BlocoDef
  modelValue: string
  travado?: boolean
  /** Texto do mesmo bloco na consulta anterior. */
  anterior?: { texto: string; data: string } | null
  cids?: Cid[]
  mostrarAnterior?: boolean
}>()
const emit = defineEmits<{
  'update:modelValue': [valor: string]
  'update:cids': [lista: Cid[]]
  'update:mostrarAnterior': [v: boolean]
  aba: [aba: 'prescription' | 'exam_request' | 'medical_certificate']
  retorno: [dias: number]
  novaFrase: [frase: string]
}>()

const area = ref<HTMLTextAreaElement | null>(null)
const frases = computed(() => props.bloco.frases ?? [])

const placeholder = computed(() => {
  if (props.travado) return ''
  const porBase: Record<string, string> = {
    subjective: 'Paciente refere…',
    objective: 'Ao exame: bom estado geral, …',
    assessment: 'Hipótese: …',
    plan: 'Solicitar exames, prescrever…',
    notes: 'Anotações que não entram nos campos acima',
  }
  return (props.bloco.base && porBase[props.bloco.base]) || 'Escreva aqui…'
})

/** Insere no cursor, com espaço ou quebra de linha conforme o que vem antes. */
function inserir(texto: string, substituir?: { de: number; ate: number }) {
  const el = area.value
  const atual = props.modelValue
  const de = substituir?.de ?? el?.selectionStart ?? atual.length
  const ate = substituir?.ate ?? el?.selectionEnd ?? atual.length
  const antes = atual.slice(0, de)
  const depois = atual.slice(ate)
  const cola = antes && !/[\s\n]$/.test(antes) ? ' ' : ''
  const novo = antes + cola + texto + depois
  emit('update:modelValue', novo)
  const cursor = (antes + cola + texto).length
  nextTick(() => {
    el?.focus()
    el?.setSelectionRange(cursor, cursor)
  })
}

// ---- Menu de frases com "/" ----
const menu = reactive({ aberto: false, inicio: 0, filtro: '', indice: 0 })
const semAcento = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
const filtradas = computed(() => {
  const f = semAcento(menu.filtro)
  return frases.value.filter((x) => !f || semAcento(x).includes(f)).slice(0, 8)
})

function aoDigitar(e: Event) {
  const el = e.target as HTMLTextAreaElement
  emit('update:modelValue', el.value)
  if (!menu.aberto) return
  const cursor = el.selectionStart ?? 0
  const trecho = el.value.slice(menu.inicio, cursor)
  if (cursor <= menu.inicio || !trecho.startsWith('/') || /\n/.test(trecho) || trecho.length > 30) {
    menu.aberto = false
    return
  }
  menu.filtro = trecho.slice(1)
  menu.indice = 0
}

function aoTeclar(e: KeyboardEvent) {
  const el = e.target as HTMLTextAreaElement
  if (menu.aberto) {
    if (e.key === 'Escape') {
      menu.aberto = false
      e.preventDefault()
      e.stopPropagation()
      return
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const n = filtradas.value.length
      if (n) menu.indice = (menu.indice + (e.key === 'ArrowDown' ? 1 : n - 1)) % n
      e.preventDefault()
      return
    }
    if ((e.key === 'Enter' || e.key === 'Tab') && filtradas.value[menu.indice]) {
      e.preventDefault()
      escolherDoMenu(filtradas.value[menu.indice])
      return
    }
  }
  if (e.key === '/' && !props.travado && frases.value.length && !e.ctrlKey && !e.metaKey && !e.altKey) {
    const pos = el.selectionStart ?? 0
    const anteriorChar = el.value[pos - 1]
    // Só no começo ou depois de espaço: "120/80" e "s/ febre" continuam sendo texto.
    if (pos === 0 || /\s/.test(anteriorChar)) {
      menu.aberto = true
      menu.inicio = pos
      menu.filtro = ''
      menu.indice = 0
    }
  }
}

function escolherDoMenu(frase: string) {
  const el = area.value
  const ate = el?.selectionStart ?? menu.inicio + 1 + menu.filtro.length
  menu.aberto = false
  inserir(frase, { de: menu.inicio, ate })
}

// ---- Frase nova ----
const novaFrase = ref<string | null>(null)
function salvarFrase() {
  const f = (novaFrase.value ?? '').trim()
  if (f) emit('novaFrase', f)
  novaFrase.value = null
}

// ---- CID-10 ----
const cidAberto = ref(false)
const cidForm = reactive({ code: '', description: '' })
function adicionarCid() {
  const code = cidForm.code.trim().toUpperCase()
  if (!/^[A-Z][0-9]{2}(\.?[0-9A-Z]{1,2})?$/.test(code)) return
  const lista = [...(props.cids ?? [])]
  if (!lista.some((c) => c.code === code)) lista.push({ code, description: cidForm.description.trim() })
  emit('update:cids', lista)
  cidForm.code = ''
  cidForm.description = ''
  cidAberto.value = false
}
function removerCid(code: string) {
  emit('update:cids', (props.cids ?? []).filter((c) => c.code !== code))
}

// ---- Retorno ----
const retornoAberto = ref(false)
const PRAZOS = [7, 15, 30, 60, 90, 180]
function marcarRetorno(dias: number) {
  retornoAberto.value = false
  inserir(`Retorno em ${dias} dias.`)
  emit('retorno', dias)
}

const vFocus = { mounted: (el: HTMLElement) => el.focus() }

defineExpose({ focar: () => area.value?.focus(), inserir })
</script>

<template>
  <div class="relative flex-1 min-h-0 flex flex-col">
    <textarea
      ref="area"
      :value="modelValue"
      :readonly="travado"
      :placeholder="placeholder"
      :aria-label="bloco.titulo"
      class="flex-1 min-h-0 w-full resize-none bg-transparent px-3.5 pt-1 pb-2 text-[14.5px] leading-relaxed text-slate-900 placeholder:text-slate-400"
      :class="{ 'cursor-default': travado }"
      @input="aoDigitar"
      @keydown="aoTeclar"
      @blur="menu.aberto = false"
    />

    <!-- Frases com "/" -->
    <ul
      v-if="menu.aberto && filtradas.length"
      class="absolute left-3 right-3 bottom-12 z-30 max-h-56 overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-soft-lg py-1"
      role="listbox"
      aria-label="Suas frases"
    >
      <li v-for="(f, i) in filtradas" :key="f" role="option" :aria-selected="i === menu.indice">
        <button
          type="button"
          class="w-full text-left px-3 py-2 text-[13.5px] leading-snug"
          :class="i === menu.indice ? 'bg-marinho-50 text-marinho-900 font-semibold' : 'text-slate-800 hover:bg-slate-50'"
          @mousedown.prevent="escolherDoMenu(f)"
        >
          {{ f }}
        </button>
      </li>
    </ul>

    <!-- Última consulta -->
    <div
      v-if="mostrarAnterior"
      class="absolute inset-x-2 bottom-2 top-1 z-20 flex flex-col rounded-xl border border-marinho-100 bg-[#f4f6fb] shadow-soft"
    >
      <div class="flex items-center gap-2 px-3 pt-2.5">
        <span class="text-[12.5px] font-extrabold text-marinho-900 flex-1">
          {{ anterior?.texto ? `Consulta de ${anterior.data}` : 'Última consulta' }}
        </span>
        <button
          v-if="anterior?.texto && !travado"
          type="button"
          class="h-8 px-3 rounded-lg bg-marinho-900 text-white text-[12.5px] font-bold hover:bg-marinho-800"
          @click="inserir(anterior.texto); emit('update:mostrarAnterior', false)"
        >
          Copiar para cá
        </button>
        <button
          type="button"
          class="h-8 px-3 rounded-lg border border-slate-300 bg-white text-[12.5px] font-bold text-slate-700 hover:bg-slate-50"
          @click="emit('update:mostrarAnterior', false)"
        >
          Fechar
        </button>
      </div>
      <p v-if="anterior?.texto" class="flex-1 min-h-0 overflow-y-auto px-3 py-2 text-[13.5px] leading-relaxed text-slate-800 whitespace-pre-wrap">{{ anterior.texto }}</p>
      <p v-else class="px-3 py-2 text-[13px] text-slate-600">Este bloco não foi preenchido na consulta anterior.</p>
    </div>

    <div v-if="travado && bloco.cid && cids?.length" class="shrink-0 border-t border-slate-100 px-2.5 py-2 flex flex-wrap gap-1.5">
      <span v-for="c in cids" :key="c.code" class="inline-flex items-center gap-1 rounded-full bg-marinho-50 text-marinho-900 text-[12.5px] font-bold px-2.5 h-8">
        {{ c.code }}<span v-if="c.description" class="font-semibold">{{ c.description }}</span>
      </span>
    </div>

    <!-- Rodapé: CID-10, atalhos e frases (rolam de lado); "+ frase" fica sempre à vista -->
    <div v-if="!travado" class="shrink-0 border-t border-slate-100 pl-2.5 pr-2 py-2 flex items-center gap-1.5">
      <form v-if="novaFrase !== null" class="flex-1 min-w-0 flex items-center gap-1.5" @submit.prevent="salvarFrase">
        <input v-model="novaFrase" v-focus type="text" maxlength="240" placeholder="Frase que você repete neste bloco" aria-label="Nova frase" class="flex-1 min-w-0 h-8 rounded-lg border border-slate-300 px-2 text-[13px]" @keydown.esc.stop="novaFrase = null" />
        <button type="submit" class="shrink-0 h-8 px-2.5 rounded-lg bg-marinho-900 text-white text-[12.5px] font-bold">Guardar</button>
        <button type="button" class="shrink-0 h-8 px-2 rounded-lg text-[12.5px] font-bold text-slate-600 hover:bg-slate-100" @click="novaFrase = null">Fechar</button>
      </form>
      <template v-else>
        <div class="flex-1 min-w-0 flex items-center gap-1.5 overflow-x-auto rodape">
          <template v-if="bloco.cid">
            <span
              v-for="c in cids ?? []"
              :key="c.code"
              class="shrink-0 inline-flex items-center gap-1 rounded-full bg-marinho-50 text-marinho-900 text-[12.5px] font-bold pl-2.5 pr-1 h-8"
              :title="c.description"
            >
              {{ c.code }}<span v-if="c.description" class="font-semibold max-w-[160px] truncate">{{ c.description }}</span>
              <button type="button" class="w-6 h-6 rounded-full hover:bg-marinho-100 flex items-center justify-center" :aria-label="`Remover o CID ${c.code}`" @click="removerCid(c.code)">
                <svg class="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="3" aria-hidden="true"><path stroke-linecap="round" d="M6 6l12 12M18 6L6 18" /></svg>
              </button>
            </span>
            <form v-if="cidAberto" class="shrink-0 flex items-center gap-1.5" @submit.prevent="adicionarCid">
              <input v-model="cidForm.code" v-focus v-mask="'cid'" type="text" placeholder="J11" aria-label="Código do CID-10" class="h-8 w-[72px] rounded-lg border border-slate-300 px-2 text-[13px] font-bold uppercase" />
              <input v-model="cidForm.description" type="text" maxlength="160" placeholder="Descrição (opcional)" aria-label="Descrição do CID-10" class="h-8 w-44 rounded-lg border border-slate-300 px-2 text-[13px]" />
              <button type="submit" class="h-8 px-2.5 rounded-lg bg-marinho-900 text-white text-[12.5px] font-bold">Adicionar</button>
              <button type="button" class="h-8 px-2 rounded-lg text-[12.5px] font-bold text-slate-600 hover:bg-slate-100" @click="cidAberto = false">Fechar</button>
            </form>
            <button v-else type="button" class="chip chip-tracejado" @click="cidAberto = true">+ CID-10</button>
          </template>

          <template v-if="bloco.atalhos">
            <button type="button" class="chip bg-bula-500 text-white hover:bg-bula-600" @click="emit('aba', 'prescription')">Receita</button>
            <button type="button" class="chip" @click="emit('aba', 'exam_request')">Pedir exames</button>
            <button type="button" class="chip" @click="emit('aba', 'medical_certificate')">Atestado</button>
            <button type="button" class="chip" :aria-expanded="retornoAberto" @click="retornoAberto = !retornoAberto">Retorno em…</button>
            <template v-if="retornoAberto">
              <button v-for="d in PRAZOS" :key="d" type="button" class="chip bg-marinho-50 text-marinho-900" @click="marcarRetorno(d)">{{ d }} dias</button>
            </template>
          </template>

          <button v-for="f in frases" :key="f" type="button" class="chip max-w-[220px] truncate" :title="f" @click="inserir(f)">{{ f }}</button>
        </div>
        <button v-if="!cidAberto" type="button" class="chip chip-tracejado" title="Guardar uma frase que você repete neste bloco" @click="novaFrase = ''">+ frase</button>
      </template>
    </div>
  </div>
</template>

<style scoped>
.chip {
  @apply shrink-0 h-8 px-3 rounded-full bg-slate-100 text-slate-700 text-[12.5px] font-semibold hover:bg-slate-200 transition-colors;
}
.chip-tracejado {
  @apply bg-white border border-dashed border-slate-400 text-slate-700 hover:bg-slate-50;
}
.rodape {
  scrollbar-width: none;
}
.rodape::-webkit-scrollbar {
  display: none;
}
</style>
