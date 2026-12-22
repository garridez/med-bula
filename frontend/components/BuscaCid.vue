<script setup lang="ts">
import { useCid, type ItemCid } from '~/composables/useCid'

/**
 * Campo de busca na CID-10 oficial: código ("G47", "g470") ou nome, sem
 * precisar de acento ("insonia"). A lista abre por cima da tela (Teleport),
 * para não ser cortada dentro do rodapé do bloco nem de um cartão com rolagem.
 */
const props = withDefaults(
  defineProps<{
    placeholder?: string
    /** Códigos que já estão na lista (aparecem marcados e não entram de novo). */
    jaTem?: string[]
    autofocus?: boolean
    rotulo?: string
    /** `campo`: do tamanho dos campos de formulário (atestado, ficha). */
    tamanho?: 'pequeno' | 'campo'
    id?: string
  }>(),
  { placeholder: 'Buscar CID por nome ou código', jaTem: () => [], autofocus: false, rotulo: 'Buscar CID-10', tamanho: 'pequeno', id: undefined }
)
const emit = defineEmits<{ escolher: [item: ItemCid]; fechar: [] }>()

const cid = useCid()
const campo = ref<HTMLInputElement | null>(null)
const termo = ref('')
const resultados = ref<ItemCid[]>([])
const aberto = ref(false)
const marcado = ref(0)
const buscando = ref(false)
const semResultado = ref(false)
const pos = reactive({ top: 0, left: 0, width: 320, acima: false })
const id = `cid-${Math.random().toString(36).slice(2, 8)}`
const classeCampo = computed(() =>
  props.tamanho === 'campo'
    ? 'input'
    : 'h-8 w-full rounded-lg border border-slate-300 px-2.5 text-[13px] focus:outline-none focus:ring-2 focus:ring-bula-200'
)

let espera: ReturnType<typeof setTimeout> | null = null
let pedido = 0
watch(termo, (t) => {
  if (espera) clearTimeout(espera)
  semResultado.value = false
  if (t.trim().length < 2) {
    resultados.value = []
    aberto.value = false
    return
  }
  espera = setTimeout(async () => {
    const meu = ++pedido
    buscando.value = true
    try {
      const r = await cid.buscar(t.trim(), 10)
      if (meu !== pedido) return
      resultados.value = r.data
      semResultado.value = r.data.length === 0
      marcado.value = 0
      posicionar()
      aberto.value = true
    } catch {
      if (meu === pedido) resultados.value = []
    } finally {
      if (meu === pedido) buscando.value = false
    }
  }, 180)
})

function posicionar() {
  const el = campo.value
  if (!el) return
  const r = el.getBoundingClientRect()
  const largura = Math.max(r.width, Math.min(440, window.innerWidth - 16))
  const left = Math.min(Math.max(8, r.left), window.innerWidth - largura - 8)
  const espacoAbaixo = window.innerHeight - r.bottom
  pos.acima = espacoAbaixo < 260 && r.top > espacoAbaixo
  pos.top = pos.acima ? r.top - 6 : r.bottom + 6
  pos.left = left
  pos.width = largura
}

function escolher(item: ItemCid) {
  if (props.jaTem.includes(item.codigo)) return
  emit('escolher', item)
  termo.value = ''
  resultados.value = []
  aberto.value = false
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
  } else if (e.key === 'Escape') {
    e.stopPropagation()
    if (aberto.value) aberto.value = false
    else emit('fechar')
  }
}

function aoEntrar() {
  if (!resultados.value.length) return
  posicionar()
  aberto.value = true
}
function aoSair() {
  setTimeout(() => (aberto.value = false), 150)
}
function aoRolar() {
  if (aberto.value) posicionar()
}
onMounted(() => {
  window.addEventListener('scroll', aoRolar, true)
  window.addEventListener('resize', aoRolar)
  if (props.autofocus) nextTick(() => campo.value?.focus())
})
onBeforeUnmount(() => {
  window.removeEventListener('scroll', aoRolar, true)
  window.removeEventListener('resize', aoRolar)
  if (espera) clearTimeout(espera)
})
defineExpose({ focar: () => campo.value?.focus() })
</script>

<template>
  <div class="relative min-w-0">
    <input
      ref="campo"
      v-model="termo"
      type="text"
      maxlength="120"
      autocomplete="off"
      spellcheck="false"
      role="combobox"
      :aria-label="rotulo"
      :aria-expanded="aberto"
      :aria-controls="id"
      :aria-activedescendant="aberto && resultados[marcado] ? `${id}-${marcado}` : undefined"
      :id="props.id"
      :placeholder="placeholder"
      :class="classeCampo"
      data-busca-cid
      @keydown="teclar"
      @focus="aoEntrar"
      @blur="aoSair"
    />
    <p v-if="buscando" class="sr-only" role="status">Buscando…</p>
    <Teleport to="body">
      <div
        v-if="aberto && (resultados.length || semResultado)"
        class="fixed z-[80] rounded-xl border border-slate-200 bg-white shadow-xl overflow-hidden"
        :style="{ top: `${pos.top}px`, left: `${pos.left}px`, width: `${pos.width}px`, transform: pos.acima ? 'translateY(-100%)' : undefined }"
        data-cid-lista
      >
        <ul v-if="resultados.length" :id="id" role="listbox" class="max-h-[260px] overflow-y-auto py-1">
          <li
            v-for="(r, i) in resultados"
            :id="`${id}-${i}`"
            :key="r.codigo"
            role="option"
            :aria-selected="i === marcado"
            :aria-disabled="jaTem.includes(r.codigo)"
            class="px-3 py-2 flex items-start gap-2.5 cursor-pointer text-[13px]"
            :class="[i === marcado ? 'bg-bula-50' : 'hover:bg-slate-50', jaTem.includes(r.codigo) ? 'opacity-50 cursor-default' : '']"
            :data-cid-opcao="r.codigo"
            @mousedown.prevent="escolher(r)"
            @mouseenter="marcado = i"
          >
            <span class="shrink-0 w-12 font-extrabold text-marinho-900 tabular-nums">{{ r.codigo }}</span>
            <span class="min-w-0 text-slate-800 leading-snug">
              {{ r.descricao }}
              <span v-if="jaTem.includes(r.codigo)" class="block text-[11.5px] text-slate-500">já está na lista</span>
            </span>
          </li>
        </ul>
        <p v-else class="px-3 py-2.5 text-[13px] text-slate-500">Nada na CID-10 com esse nome ou código.</p>
      </div>
    </Teleport>
  </div>
</template>
