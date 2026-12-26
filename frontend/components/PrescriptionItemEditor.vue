<script setup lang="ts">
import {
  useMedications,
  type MedicationSearchResult,
  type MedicationPosology,
} from '~/composables/useMedications'
import {
  classificarSncr,
  ROTULO_SNCR,
  ROTULO_CURTO_SNCR,
  type TipoSncr,
} from '~/utils/sncr'
import { useSncrConfig } from '~/composables/useSncr'
import { useAuthStore } from '~/stores/auth'

export interface PrescriptionItem {
  medicationId?: string | null
  medicationTitle?: string | null
  activeIngredient?: string | null
  laboratoryName?: string | null
  category?: string | null
  unit?: string | null
  freeText?: string | null
  posology?: string | null
  prescriptionType?:
    | 'simples'
    | 'duas_vias'
    | 'controle_especial'
    | 'controle_antimicrobiano'
  usageType?:
    | 'nao_informada'
    | 'uso_continuo'
    | 'comprimidos'
    | 'embalagens'
    | 'unidades'
  usageQuantity?: number | null
  /** CID-10 do item (anabolizante, lista C5). */
  cid?: string | null
  /** Fora do catálogo, preenchido pelo médico (receita controlada). */
  manual?: { nome: string; principio: string; concentracao: string; forma: string } | null
}

const props = defineProps<{
  modelValue: PrescriptionItem
  index: number
}>()

const emit = defineEmits<{
  'update:modelValue': [item: PrescriptionItem]
  remove: []
}>()

const medsApi = useMedications()

// Estado local
const mode = ref<'medication' | 'freetext'>(
  props.modelValue.medicationId
    ? 'medication'
    : props.modelValue.freeText
    ? 'freetext'
    : 'medication'
)
const searchTerm = ref(props.modelValue.medicationTitle ?? '')
const searchResults = ref<MedicationSearchResult[]>([])
const showResults = ref(false)
const searching = ref(false)
const searchError = ref('')

const posologySuggestions = ref<MedicationPosology[]>([])
const posologySource = ref<'direct' | 'fallback' | null>(null)
const posologySourceName = ref<string | null>(null)
const loadingPosologies = ref(false)
const showPosologyDropdown = ref(false)
// As sugestões aparecem sozinhas, logo abaixo do campo, assim que o
// medicamento é escolhido: um clique preenche posologia e quantidade.
const todasSugestoes = ref(false)
const LIMITE_SUGESTOES = 4
const sugestoesVisiveis = computed(() =>
  todasSugestoes.value ? posologySuggestions.value : posologySuggestions.value.slice(0, LIMITE_SUGESTOES)
)
const posologiaEl = ref<HTMLTextAreaElement | null>(null)
const quantidadeEl = ref<HTMLInputElement | null>(null)

const freeTextValue = ref(props.modelValue.freeText ?? '')

// Receituário do SNCR que o medicamento do catálogo exige (só para o aviso;
// o backend é quem recusa a receita eletrônica com item controlado).
const tipoSncr = ref<TipoSncr | null>(null)
// Lista C5 (esteroide ou peptídeo anabolizante): a receita leva o CID.
const anabolizante = ref(false)
const sncrCfg = useAuthStore().isDoctor ? useSncrConfig() : ref(null)

/** Como o item controlado vai sair, conforme a config do SNCR do servidor. */
const textoSncr = computed(() => {
  const t = avisoSncr.value
  if (!t) return ''
  if (t === 'NRR' || t === 'NRT') {
    return 'Ainda não sai pelo med.bula (exige termo de consentimento): use o receituário físico.'
  }
  const exige =
    t === 'RET'
      ? 'Exige quantidade, posologia, idade e sexo do paciente.'
      : 'Exige quantidade, posologia, CPF e endereço completo do paciente.'
  const cfg = sncrCfg.value
  if (!cfg) return `Sai em documento próprio. ${exige}`
  const branca = t === 'RCE' || t === 'RET'
  if (cfg.emissao === 'desligada') {
    if (!branca) return 'A notificação eletrônica ainda não está ligada no med.bula: use o receituário físico.'
    if (!cfg.emTransicao) return 'Desde 04/03/2027 exige número do SNCR, e a emissão numerada não está ligada: use o receituário físico.'
    const ate = cfg.transicaoAte.split('-').reverse().join('/')
    return `Sai em documento próprio, sem número do SNCR (permitido até ${ate}). ${exige}`
  }
  const treino = cfg.emissao === 'treinamento' ? ' Ambiente de treinamento: o PDF sai marcado "sem validade".' : ''
  return `Sai em documento próprio, no modelo da Anvisa, com número do SNCR. ${exige}${treino}`
})

/** Texto de "use o receituário físico" = este item não sai por aqui. */
const sncrBloqueado = computed(() => textoSncr.value.includes('receituário físico'))

const avisoSncr = computed<TipoSncr | null>(() => {
  if (tipoSncr.value) return tipoSncr.value
  if (local.prescriptionType === 'controle_especial') return 'RCE'
  // "Receita em duas vias" retém receita, como o antimicrobiano (o servidor
  // trata igual: sai em documento próprio do SNCR).
  if (local.prescriptionType === 'controle_antimicrobiano' || local.prescriptionType === 'duas_vias') return 'RET'
  return null
})

// Form local, espelho do modelValue, emite up on every change
const local = reactive<PrescriptionItem>({ ...props.modelValue })
local.prescriptionType ??= 'simples'
local.usageType ??= 'nao_informada'

// ---- Medicamento fora do catálogo (receita controlada) ----
// O modelo da Anvisa pede nome, princípio ativo, concentração e forma
// farmacêutica: em texto livre com tipo controlado, a caixa de texto vira
// esses campos (claude/catalogo-cmed-e-fora-do-catalogo.md).
const manual = reactive({
  nome: props.modelValue.manual?.nome ?? '',
  principio: props.modelValue.manual?.principio ?? '',
  concentracao: props.modelValue.manual?.concentracao ?? '',
  forma: props.modelValue.manual?.forma ?? '',
  posologia: props.modelValue.manual ? (props.modelValue.posology ?? '') : '',
})
const foraDoCatalogo = computed(() => mode.value === 'freetext' && !!avisoSncr.value)
const FORMAS_COMUNS = [
  'Comprimido', 'Comprimido revestido', 'Cápsula', 'Solução injetável', 'Solução oral', 'Suspensão oral',
  'Solução oral em gotas', 'Xarope', 'Creme', 'Pomada', 'Gel', 'Adesivo transdérmico', 'Pó para suspensão oral',
]

/** "Semavy 1mg (semaglutida 1,34 mg/mL)\nAplicar 1 mg por semana" → os campos (o médico confere). */
function preencherDoTexto(texto: string) {
  const [primeira = '', ...resto] = texto.split(/\r?\n/)
  const conc = [...primeira.matchAll(/\d+(?:[.,]\d+)?\s?(?:mg|mcg|g|ml|ui|u|%)(?:\s?\/\s?(?:ml|g|dose))?/gi)].map((m) => m[0])
  const parenteses = /\(([^)]*)\)/.exec(primeira)?.[1] ?? ''
  if (!manual.nome) manual.nome = primeira.split(/[(\d]/)[0].trim()
  if (!manual.principio && parenteses) manual.principio = parenteses.split(/\d/)[0].trim()
  if (!manual.concentracao && conc.length) manual.concentracao = conc[conc.length - 1].trim()
  if (!manual.posologia && resto.join('\n').trim()) manual.posologia = resto.join('\n').trim()
}

function aplicarManual() {
  if (!foraDoCatalogo.value) return
  const m = { nome: manual.nome.trim(), principio: manual.principio.trim(), concentracao: manual.concentracao.trim(), forma: manual.forma.trim() }
  local.manual = m
  local.posology = manual.posologia.trim() || null
  const igual = m.nome.toLowerCase() === m.principio.toLowerCase()
  const nome = m.principio && !igual ? `${m.nome} (${m.principio})` : m.nome
  local.freeText = [nome, m.concentracao, m.forma].filter(Boolean).join(' ').slice(0, 500) || freeTextValue.value
}

function onManualInput() {
  aplicarManual()
  emitUpdate()
}

watch(foraDoCatalogo, (sim) => {
  if (sim) {
    preencherDoTexto(freeTextValue.value)
    aplicarManual()
  } else if (local.manual) {
    // Voltou para receita simples: o texto livre de antes volta a valer.
    local.manual = null
    local.posology = null
    local.freeText = mode.value === 'freetext' ? freeTextValue.value : null
  }
  emitUpdate()
})

function emitUpdate() {
  emit('update:modelValue', { ...local })
}

// ---- Busca de medicamento (debounced) ----
let searchTimer: any = null
function onSearchInput() {
  clearTimeout(searchTimer)
  searchError.value = ''
  if (searchTerm.value.trim().length < 2) {
    searchResults.value = []
    showResults.value = false
    return
  }
  searchTimer = setTimeout(doSearch, 200)
}

async function doSearch() {
  searching.value = true
  try {
    const res = await medsApi.search(searchTerm.value.trim(), 10)
    searchResults.value = res.data
    showResults.value = true
  } catch (e: any) {
    searchError.value = e?.data?.error || 'Erro na busca'
  } finally {
    searching.value = false
  }
}

async function selectMedication(med: MedicationSearchResult) {
  local.medicationId = med.id
  local.medicationTitle = med.title ?? ''
  local.activeIngredient = med.activeIngredient
  local.laboratoryName = med.laboratoryName
  local.category = med.category
  local.unit = med.unitSingular ?? null
  local.freeText = null
  // Pré-seleciona prescriptionType conforme catálogo. Azul e amarela caíam
  // em 'simples' pelo texto da cor; agora vêm da classificação do SNCR.
  tipoSncr.value = classificarSncr(med.listType, med.prescriptionType, med.activeIngredient)
  anabolizante.value = (med.listType ?? '').trim().toUpperCase() === 'C5'
  if (!anabolizante.value) local.cid = null
  // Receita controlada sempre leva quantidade: a unidade já vem escolhida.
  if (tipoSncr.value) garantirUnidade()
  local.prescriptionType =
    tipoSncr.value === 'RET'
      ? 'controle_antimicrobiano'
      : tipoSncr.value
        ? 'controle_especial'
        : mapCliquerxToType(med.prescriptionType)
  searchTerm.value = med.title ?? ''
  showResults.value = false
  emitUpdate()
  await loadPosologies(med.id)
  // O cursor já fica na posologia: dá para digitar ou clicar numa sugestão.
  await nextTick()
  posologiaEl.value?.focus()
}

function mapCliquerxToType(t: string | null): PrescriptionItem['prescriptionType'] {
  if (!t) return 'simples'
  const lower = t.toLowerCase()
  if (lower.includes('controle')) return 'controle_especial'
  if (lower.includes('antibiótico') || lower.includes('antibiotico'))
    return 'controle_antimicrobiano'
  if (lower.includes('2 vias') || lower.includes('duas vias'))
    return 'duas_vias'
  return 'simples'
}

async function loadPosologies(medId: string) {
  loadingPosologies.value = true
  try {
    const res = await medsApi.posologies(medId)
    posologySuggestions.value = res.data
    posologySource.value = res.source
    posologySourceName.value = res.sourceMedicationTitle ?? null
    todasSugestoes.value = false
    // Mais de uma sugestão e campo vazio: mostra todas para escolher.
    showPosologyDropdown.value = res.data.length > 1 && !local.posology
    // Auto-preenche posologia se houver exatamente 1 sugestão e o campo tá vazio
    if (res.data.length === 1 && !local.posology) {
      local.posology = res.data[0].content
      // O catálogo manda 0 quando não há quantidade: não é quantidade.
      if (Number(res.data[0].usageQuantity) > 0) {
        local.usageQuantity = res.data[0].usageQuantity
        garantirUnidade()
      }
      emitUpdate()
    }
  } catch {
    posologySuggestions.value = []
  } finally {
    loadingPosologies.value = false
  }
}

function pickPosology(p: MedicationPosology) {
  local.posology = p.content
  if (Number(p.usageQuantity) > 0) {
    local.usageQuantity = p.usageQuantity
    garantirUnidade()
  }
  showPosologyDropdown.value = false
  emitUpdate()
  // Falta só a quantidade: o cursor vai para ela.
  if (usoComQuantidade.value && !local.usageQuantity) {
    nextTick(() => quantidadeEl.value?.focus())
  }
}

function clearMedication() {
  tipoSncr.value = null
  anabolizante.value = false
  local.cid = null
  local.medicationId = null
  local.medicationTitle = null
  local.activeIngredient = null
  local.laboratoryName = null
  local.category = null
  local.unit = null
  local.posology = null
  local.usageQuantity = null
  searchTerm.value = ''
  posologySuggestions.value = []
  posologySource.value = null
  emitUpdate()
}

function switchToFreeText() {
  mode.value = 'freetext'
  clearMedication()
  local.freeText = freeTextValue.value
  emitUpdate()
}

function switchToMedication() {
  mode.value = 'medication'
  local.freeText = null
  local.manual = null
  emitUpdate()
}

function onFreeTextInput() {
  local.freeText = freeTextValue.value
  emitUpdate()
}

function onPosologyInput(e: Event) {
  local.posology = (e.target as HTMLTextAreaElement).value
  // Começou a escrever: as sugestões saem da frente. Apagou tudo: voltam.
  showPosologyDropdown.value = !local.posology && posologySuggestions.value.length > 1
  emitUpdate()
}

function onTypeChange() {
  emitUpdate()
}

// Quantidade (obrigatória em receita controlada; vai por extenso no PDF).
const usoComQuantidade = computed(() =>
  ['comprimidos', 'embalagens', 'unidades'].includes(local.usageType ?? '')
)

/**
 * Unidade que faz sentido para o medicamento escolhido: "Comprimidos" quando o
 * catálogo diz comprimido; senão "Unidades", que imprime a unidade do catálogo
 * (cápsula, frasco, caneta).
 */
function unidadePadrao(): 'comprimidos' | 'unidades' {
  return /comprimid/i.test(local.unit ?? '') ? 'comprimidos' : 'unidades'
}

/** Há quantidade para informar: liga a unidade sozinho, em vez de travar o campo. */
function garantirUnidade() {
  if (!usoComQuantidade.value) local.usageType = unidadePadrao()
}

// Virou receita controlada (pelo medicamento ou pelo tipo escolhido à mão):
// a unidade passa a ser uma das que levam quantidade.
watch(avisoSncr, (t) => {
  if (t && !usoComQuantidade.value) {
    garantirUnidade()
    emitUpdate()
  }
})

function onUsageChange() {
  // "Sem quantidade" e "Uso contínuo" não levam número.
  if (!usoComQuantidade.value) local.usageQuantity = null
  emitUpdate()
}
function onCidInput(e: Event) {
  const v = (e.target as HTMLInputElement).value.toUpperCase().replace(/\s+/g, '')
  local.cid = v || null
  emitUpdate()
}

function onQuantityInput(e: Event) {
  const v = (e.target as HTMLInputElement).value
  const n = Number(v)
  local.usageQuantity = v === '' || !Number.isFinite(n) || n <= 0 ? null : Math.trunc(n)
  if (local.usageQuantity !== null) garantirUnidade()
  emitUpdate()
}

const prescriptionTypeLabels = {
  simples: 'Receituário simples',
  duas_vias: 'Receita em duas vias',
  controle_especial: 'Controle especial',
  controle_antimicrobiano: 'Controle antimicrobiano',
} as const

const usageTypeLabels = {
  nao_informada: 'Sem quantidade',
  uso_continuo: 'Uso contínuo',
  comprimidos: 'Comprimidos',
  embalagens: 'Embalagens',
  unidades: 'Unidades',
} as const

/** Em receita controlada a quantidade é obrigatória: só as unidades que levam número. */
const opcoesUnidade = computed(() => {
  const todas = Object.entries(usageTypeLabels) as [keyof typeof usageTypeLabels, string][]
  return avisoSncr.value ? todas.filter(([k]) => k !== 'nao_informada' && k !== 'uso_continuo') : todas
})

const categoryColors: Record<string, string> = {
  Genérico: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  Similar: 'bg-amber-50 text-amber-700 border-amber-200',
  Referência: 'bg-blue-50 text-blue-700 border-blue-200',
}
</script>

<template>
  <div class="bg-white border border-slate-200 rounded-lg">
    <div class="p-3">
      <div class="flex items-start gap-3">
        <!-- Numbering -->
        <div
          class="flex-shrink-0 w-6 h-6 rounded-full bg-bula-50 text-bula-700 text-xs font-bold flex items-center justify-center mt-1"
        >
          {{ index + 1 }}
        </div>

        <!-- Main content -->
        <div class="flex-1 min-w-0">
          <!-- Mode tabs -->
          <div class="flex items-center gap-1 mb-2 text-xs">
            <button
              type="button"
              @click="switchToMedication"
              class="px-2 py-1 rounded-md transition"
              :class="
                mode === 'medication'
                  ? 'bg-bula-50 text-bula-700 font-bold'
                  : 'text-slate-500 hover:text-slate-700'
              "
            >
              Catálogo
            </button>
            <span class="text-slate-300">·</span>
            <button
              type="button"
              @click="switchToFreeText"
              class="px-2 py-1 rounded-md transition"
              :class="
                mode === 'freetext'
                  ? 'bg-bula-50 text-bula-700 font-bold'
                  : 'text-slate-500 hover:text-slate-700'
              "
            >
              Texto livre
            </button>
          </div>

          <!-- Mode: medicação do catálogo -->
          <template v-if="mode === 'medication'">
            <!-- Med picker / display -->
            <div v-if="!local.medicationId" class="relative">
              <div class="relative">
                <svg
                  class="absolute left-2.5 top-2.5 w-4 h-4 text-slate-400"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                >
                  <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    stroke-width="2"
                    d="M21 21l-4.35-4.35M11 19a8 8 0 100-16 8 8 0 000 16z"
                  />
                </svg>
                <input
                  v-model="searchTerm"
                  @input="onSearchInput"
                  @focus="searchResults.length > 0 && (showResults = true)"
                  type="text"
                  placeholder="Buscar medicamento ou substância…"
                  class="w-full pl-9 pr-3 py-2 border border-slate-200 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-bula-200 focus:border-bula-300"
                />
              </div>

              <!-- Search results dropdown -->
              <div
                v-if="showResults && searchResults.length > 0"
                class="absolute z-30 mt-1 w-full max-h-72 overflow-y-auto bg-white border border-slate-200 rounded-md shadow-xl"
              >
                <button
                  v-for="med in searchResults"
                  :key="med.id"
                  type="button"
                  @click="selectMedication(med)"
                  class="w-full px-3 py-2 text-left hover:bg-slate-50 border-b border-slate-100 last:border-0"
                >
                  <div class="flex items-start justify-between gap-2">
                    <div class="flex-1 min-w-0">
                      <div class="font-medium text-slate-900 text-sm truncate">
                        {{ med.title }}
                      </div>
                      <div class="text-[11px] text-slate-500 truncate">
                        <template v-if="med.activeIngredient">
                          {{ med.activeIngredient }}
                        </template>
                        <template v-if="med.laboratoryName">
                          · {{ med.laboratoryName }}
                        </template>
                      </div>
                    </div>
                    <div class="flex flex-col items-end gap-1 flex-shrink-0">
                      <span
                        v-if="med.category"
                        class="text-[10px] px-1.5 py-0.5 rounded-full border"
                        :class="
                          categoryColors[med.category] ||
                          'bg-slate-100 text-slate-600 border-slate-200'
                        "
                      >
                        {{ med.category }}
                      </span>
                      <span
                        v-if="classificarSncr(med.listType, med.prescriptionType, med.activeIngredient)"
                        class="text-[10px] font-medium text-red-700"
                      >
                        {{ ROTULO_CURTO_SNCR[classificarSncr(med.listType, med.prescriptionType, med.activeIngredient)!] }}
                      </span>
                      <span
                        v-else-if="med.prescriptionType"
                        class="text-[10px] text-slate-500"
                      >
                        {{ med.prescriptionType }}
                      </span>
                    </div>
                  </div>
                </button>
              </div>
              <p
                v-if="searchTerm.length >= 2 && !searching && searchResults.length === 0 && showResults"
                class="mt-1 text-xs text-slate-400 italic"
              >
                Nenhum resultado.
              </p>
              <p v-if="searchError" class="mt-1 text-xs text-red-600">
                {{ searchError }}
              </p>
            </div>

            <!-- Selected medication -->
            <div v-else>
              <div class="flex items-start gap-2">
                <div class="flex-1 min-w-0">
                  <div class="font-medium text-slate-900 text-sm">
                    {{ local.medicationTitle }}
                  </div>
                  <div class="text-[11px] text-slate-500 mt-0.5">
                    <span v-if="local.activeIngredient">
                      {{ local.activeIngredient }}
                    </span>
                    <span v-if="local.laboratoryName">
                      · {{ local.laboratoryName }}
                    </span>
                    <span v-if="local.category">· {{ local.category }}</span>
                  </div>
                </div>
                <button
                  @click="clearMedication"
                  class="text-xs text-slate-400 hover:text-red-600"
                  type="button"
                  title="Trocar medicamento"
                  aria-label="Trocar medicamento"
                >
                  ✕
                </button>
              </div>

              <!-- Posology -->
              <div class="mt-3 relative">
                <div class="flex items-center justify-between mb-1">
                  <label class="text-[11px] font-medium text-slate-500 uppercase tracking-wide" :for="`posologia-${index}`">
                    Posologia
                  </label>
                  <button
                    v-if="posologySuggestions.length > 0 && !showPosologyDropdown"
                    type="button"
                    @click="showPosologyDropdown = true"
                    class="text-xs text-bula-700 hover:text-bula-800 font-bold"
                  >
                    {{ posologySuggestions.length === 1 ? 'Ver a sugestão' : `Ver as ${posologySuggestions.length} sugestões` }}
                  </button>
                </div>
                <!-- A altura não depende do foco: quando encolhia ao perder o foco, o
                     botão "Emitir receita" subia debaixo do cursor e o primeiro clique
                     se perdia. -->
                <textarea
                  :id="`posologia-${index}`"
                  ref="posologiaEl"
                  :value="local.posology ?? ''"
                  maxlength="1000"
                  @input="onPosologyInput"
                  :placeholder="posologySuggestions.length > 1 ? 'Escolha uma sugestão abaixo ou digite a posologia…' : 'Digite a posologia…'"
                  :rows="local.posology && local.posology.length > 50 ? 3 : 2"
                  class="w-full px-3 py-2 border border-slate-200 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-bula-200 focus:border-bula-300 resize-y transition-all"
                />

                <!-- Sugestões de posologia: à vista, um clique preenche -->
                <div
                  v-if="showPosologyDropdown && posologySuggestions.length > 0"
                  class="mt-2"
                >
                  <div class="flex items-center justify-between gap-2 mb-1.5">
                    <p class="text-[11px] font-semibold text-slate-600 uppercase tracking-wide">
                      Sugestões: clique para preencher
                    </p>
                    <button
                      type="button"
                      class="text-xs font-semibold text-slate-500 hover:text-slate-800"
                      @click="showPosologyDropdown = false"
                    >
                      Esconder
                    </button>
                  </div>
                  <p
                    v-if="posologySource === 'fallback' && posologySourceName"
                    class="mb-1.5 px-2.5 py-1.5 rounded-md text-[11px] bg-amber-50 text-amber-900 border border-amber-200"
                  >
                    Posologia da apresentação de referência ({{ posologySourceName }}).
                  </p>
                  <div class="grid gap-1.5 sm:grid-cols-2">
                    <button
                      v-for="p in sugestoesVisiveis"
                      :key="p.id"
                      type="button"
                      @click="pickPosology(p)"
                      class="px-3 py-2 text-left rounded-lg border transition-colors"
                      :class="
                        local.posology === p.content
                          ? 'border-bula-400 bg-bula-50'
                          : 'border-slate-200 bg-white hover:border-bula-300 hover:bg-bula-50/50'
                      "
                    >
                      <span
                        v-if="p.population || p.ageRange || p.indication"
                        class="block text-[10.5px] font-bold text-slate-600 uppercase tracking-wide mb-0.5"
                      >
                        {{ [p.indication, p.population, p.ageRange].filter(Boolean).join(' · ') }}
                      </span>
                      <span class="block text-[13px] text-slate-800 whitespace-pre-wrap leading-snug">{{ p.content }}</span>
                    </button>
                  </div>
                  <button
                    v-if="!todasSugestoes && posologySuggestions.length > LIMITE_SUGESTOES"
                    type="button"
                    class="mt-1.5 text-xs font-bold text-bula-700 hover:text-bula-800"
                    @click="todasSugestoes = true"
                  >
                    Ver todas as {{ posologySuggestions.length }}
                  </button>
                </div>

                <p
                  v-if="loadingPosologies"
                  class="mt-1 text-[11px] text-slate-400 italic"
                >
                  Carregando posologias…
                </p>
                <p
                  v-else-if="
                    posologySuggestions.length === 0 && local.medicationId
                  "
                  class="mt-1 text-[11px] text-slate-400 italic"
                >
                  Sem sugestões de posologia para este medicamento. Escreva a posologia.
                </p>
              </div>
            </div>
          </template>

          <!-- Texto livre com tipo controlado: medicamento fora do catálogo -->
          <template v-else-if="foraDoCatalogo">
            <div class="rounded-lg border border-slate-200 bg-slate-50/60 p-3" data-fora-catalogo>
              <p class="text-[12px] text-slate-600 mb-2">
                Medicamento fora do catálogo. A receita controlada sai com o que você preencher aqui.
              </p>
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <label class="block">
                  <span class="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">Medicamento</span>
                  <input v-model="manual.nome" data-manual="nome" maxlength="120" placeholder="Ex.: Semavy"
                    class="mt-0.5 w-full px-2.5 py-2 border border-slate-300 rounded-lg text-sm bg-white" @input="onManualInput" />
                </label>
                <label class="block">
                  <span class="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">Princípio ativo</span>
                  <input v-model="manual.principio" data-manual="principio" maxlength="200" placeholder="Ex.: semaglutida"
                    class="mt-0.5 w-full px-2.5 py-2 border border-slate-300 rounded-lg text-sm bg-white" @input="onManualInput" />
                </label>
                <label class="block">
                  <span class="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">Concentração</span>
                  <input v-model="manual.concentracao" data-manual="concentracao" maxlength="60" placeholder="Ex.: 1,34 mg/mL"
                    class="mt-0.5 w-full px-2.5 py-2 border border-slate-300 rounded-lg text-sm bg-white" @input="onManualInput" />
                </label>
                <label class="block">
                  <span class="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">Forma farmacêutica</span>
                  <input v-model="manual.forma" data-manual="forma" maxlength="80" placeholder="Ex.: solução injetável" :list="`formas-${index}`"
                    class="mt-0.5 w-full px-2.5 py-2 border border-slate-300 rounded-lg text-sm bg-white" @input="onManualInput" />
                  <datalist :id="`formas-${index}`">
                    <option v-for="f in FORMAS_COMUNS" :key="f" :value="f" />
                  </datalist>
                </label>
              </div>
              <label class="block mt-2">
                <span class="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">Posologia</span>
                <textarea v-model="manual.posologia" data-manual="posologia" maxlength="1000" rows="2" placeholder="Ex.: Aplicar 1 mg por semana"
                  class="mt-0.5 w-full px-2.5 py-2 border border-slate-300 rounded-lg text-sm bg-white resize-y" @input="onManualInput" />
              </label>
            </div>
          </template>

          <!-- Mode: texto livre -->
          <template v-else>
            <textarea
              v-model="freeTextValue"
              maxlength="500"
              @input="onFreeTextInput"
              placeholder="Medicamento, concentração e forma na primeira linha. Posologia nas linhas de baixo."
              rows="3"
              class="w-full px-3 py-2 border border-slate-200 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-bula-200 focus:border-bula-300 resize-y"
            />
          </template>

          <!-- Type + usage row -->
          <div class="mt-3 grid grid-cols-1 sm:grid-cols-3 gap-2">
            <div>
              <label class="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">
                Tipo de receita
              </label>
              <select
                v-model="local.prescriptionType"
                @change="onTypeChange"
                class="mt-0.5 w-full px-2.5 py-2 border border-slate-300 rounded-lg text-sm bg-white"
              >
                <option v-for="(label, key) in prescriptionTypeLabels" :key="key" :value="key">
                  {{ label }}
                </option>
              </select>
            </div>
            <div>
              <label class="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">
                Unidade
              </label>
              <select
                v-model="local.usageType"
                @change="onUsageChange"
                class="mt-0.5 w-full px-2.5 py-2 border border-slate-300 rounded-lg text-sm bg-white"
              >
                <option v-for="[key, label] in opcoesUnidade" :key="key" :value="key">
                  {{ label }}
                </option>
              </select>
            </div>
            <div>
              <label class="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">
                Quantidade
              </label>
              <input
                type="number"
                min="1"
                step="1"
                inputmode="numeric"
                ref="quantidadeEl"
                :value="local.usageQuantity ?? ''"
                placeholder="Ex.: 30"
                class="mt-0.5 w-full px-2.5 py-2 border border-slate-300 rounded-lg text-sm"
                @input="onQuantityInput"
              />
            </div>
          </div>

          <div v-if="anabolizante" class="mt-2 grid grid-cols-[140px_1fr] gap-2 items-start">
            <div>
              <label class="text-[11px] font-semibold text-slate-600" :for="`cid-${index}`">CID-10</label>
              <input
                :id="`cid-${index}`"
                type="text"
                maxlength="6"
                :value="local.cid ?? ''"
                placeholder="E23.0"
                class="mt-0.5 w-full px-2.5 py-2 border border-slate-300 rounded-lg text-sm uppercase placeholder:normal-case"
                @input="onCidInput"
              />
            </div>
            <p class="text-[11px] leading-snug text-slate-600 mt-5">
              Anabolizante: a receita sai com o CID e o seu CPF (Lei 9.965/2000).
            </p>
          </div>

          <p
            v-if="avisoSncr"
            class="mt-2 text-[11px] leading-snug px-2.5 py-1.5 rounded-md border"
            :class="
              sncrBloqueado
                ? 'bg-red-50 text-red-800 border-red-200'
                : 'bg-amber-50 text-amber-900 border-amber-200'
            "
          >
            <strong>{{ ROTULO_SNCR[avisoSncr] }}.</strong>
            {{ textoSncr }}
          </p>
        </div>

        <!-- Remove button -->
        <button
          @click="emit('remove')"
          class="flex-shrink-0 text-slate-400 hover:text-red-600 transition mt-1"
          type="button"
          title="Remover medicamento"
          aria-label="Remover medicamento"
        >
          <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path
              stroke-linecap="round"
              stroke-linejoin="round"
              stroke-width="2"
              d="M6 18L18 6M6 6l12 12"
            />
          </svg>
        </button>
      </div>
    </div>
  </div>
</template>
