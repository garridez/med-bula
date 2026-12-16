<script setup lang="ts">
/**
 * Campo numérico no formato brasileiro (vírgula decimal), com limite de
 * dígitos: o que passa do limite não entra.
 *
 *   <CampoNumero v-model="form.price" :casas="2" :inteiros="5" moeda />   R$
 *   <CampoNumero v-model="peso" :casas="2" :inteiros="3" />               kg
 *   <CampoNumero v-model="spo2" :inteiros="3" :max="100" />                %
 *
 * Emite `number | null` (vazio = null, nunca 0). Aceita no v-model número ou
 * texto vindo da API ("150.00"). Com `moeda`, fora do foco mostra
 * "1.500,00"; no foco, "1500,00" para editar sem brigar com o separador.
 */
const props = withDefaults(
  defineProps<{
    modelValue: number | string | null | undefined
    /** casas decimais aceitas (0 = só inteiro) */
    casas?: number
    /** dígitos antes da vírgula */
    inteiros?: number
    /** maior valor aceito; a tecla que passaria disso é recusada */
    max?: number
    /** separador de milhar e casas fixas fora do foco */
    moeda?: boolean
  }>(),
  { casas: 0, inteiros: 6, max: undefined, moeda: false }
)
const emit = defineEmits<{ 'update:modelValue': [valor: number | null] }>()

const texto = ref('')
const focado = ref(false)

function paraNumero(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = typeof v === 'number' ? v : Number(String(v).replace(',', '.'))
  return Number.isFinite(n) ? n : null
}

function textoParaNumero(t: string): number | null {
  if (t === '' || t === ',') return null
  return paraNumero(t.replace(',', '.'))
}

function formatar(n: number | null, fora: boolean): string {
  if (n === null) return ''
  return new Intl.NumberFormat('pt-BR', {
    minimumFractionDigits: fora && props.moeda ? props.casas : 0,
    maximumFractionDigits: props.casas,
    useGrouping: fora && props.moeda,
  }).format(n)
}

/** Ponto também vale como vírgula (no foco não há separador de milhar). */
function partes(entrada: string) {
  const s = entrada.replace(/\./g, ',').replace(/[^\d,]/g, '')
  const v = s.indexOf(',')
  return {
    inteiro: (v >= 0 ? s.slice(0, v) : s).replace(/^0+(?=\d)/, ''),
    decimal: v >= 0 ? s.slice(v + 1).replace(/,/g, '') : '',
    temVirgula: v >= 0,
  }
}

/** Só dígitos e uma vírgula; corta inteiros e casas no limite. */
function limpar(entrada: string): string {
  const p = partes(entrada)
  const inteiro = p.inteiro.slice(0, props.inteiros)
  if (props.casas === 0) return inteiro
  const decimal = p.decimal.slice(0, props.casas)
  return p.temVirgula ? `${inteiro === '' ? '0' : inteiro},${decimal}` : inteiro
}

function excede(entrada: string): boolean {
  const p = partes(entrada)
  return (
    p.inteiro.length > props.inteiros ||
    p.decimal.length > props.casas ||
    (props.casas === 0 && p.temVirgula)
  )
}

watch(
  () => props.modelValue,
  (v) => {
    const n = paraNumero(v)
    if (n !== textoParaNumero(texto.value)) texto.value = formatar(n, !focado.value)
  },
  { immediate: true }
)

function aoDigitar(e: Event) {
  const el = e.target as HTMLInputElement
  const bruto = el.value
  const anterior = texto.value
  const cursor = el.selectionStart ?? bruto.length
  const colou = (e as InputEvent).inputType === 'insertFromPaste'
  let novo = limpar(bruto)
  let pos: number
  const n = textoParaNumero(novo)
  const passouDoMax = props.max !== undefined && n !== null && n > props.max
  if (bruto.length > anterior.length && ((excede(bruto) && !colou) || passouDoMax)) {
    // Tecla que passaria do limite: não entra.
    novo = anterior
    pos = Math.max(0, cursor - 1)
  } else if (cursor >= bruto.length) {
    pos = novo.length
  } else {
    pos = Math.min(bruto.slice(0, cursor).replace(/[^\d,.]/g, '').length, novo.length)
  }
  el.value = novo
  texto.value = novo
  if (document.activeElement === el) el.setSelectionRange(pos, pos)
  emit('update:modelValue', textoParaNumero(novo))
}

function aoFocar() {
  focado.value = true
  texto.value = formatar(paraNumero(props.modelValue), false)
}

function aoSair() {
  focado.value = false
  texto.value = formatar(paraNumero(props.modelValue), true)
}
</script>

<template>
  <input
    type="text"
    :inputmode="casas > 0 ? 'decimal' : 'numeric'"
    autocomplete="off"
    :value="texto"
    @input="aoDigitar"
    @focus="aoFocar"
    @blur="aoSair"
  />
</template>
