<script setup lang="ts">
import { useCep, enderecoDoCep, limparEndereco, faltaNumero, cepNoTexto, cepFormatado, type EnderecoCep } from '~/composables/useCep'

/**
 * CEP + endereço. O CEP fica na primeira coluna da grade do formulário e o
 * endereço na largura toda. Ao completar os 8 números do CEP, busca rua, bairro,
 * cidade e UF e preenche; o cursor para no lugar do número.
 *
 * Dois jeitos de guardar:
 *  - paciente: o CEP, a cidade e a UF têm campo próprio (v-model:cep,
 *    v-model:cidade, v-model:uf) e o endereço é "rua, número e bairro";
 *  - consultório e clínica (`com-cidade`): um texto só, então cidade/UF e o
 *    CEP vão no fim do endereço, como a receita lê. O CEP não é guardado à
 *    parte: na edição ele vem do próprio texto.
 *
 * O endereço que a pessoa já escreveu nunca é trocado sem ela pedir: se ele
 * existe e é outro, aparece "Usar este endereço". Busca fora do ar não trava
 * nada: o endereço continua sendo digitado à mão.
 */
const props = withDefaults(
  defineProps<{
    modelValue: string | null | undefined
    cep?: string | null
    cidade?: string | null
    uf?: string | null
    comCidade?: boolean
    rotulo?: string
    placeholder?: string
    maxlength?: number
    disabled?: boolean
    /** Igual à grade em volta, para o CEP ficar alinhado à primeira coluna. */
    quebra?: 'sm' | 'md'
    espaco?: 3 | 4
  }>(),
  { rotulo: 'Endereço', maxlength: 300, quebra: 'sm', espaco: 4 }
)
const emit = defineEmits<{
  'update:modelValue': [v: string | null]
  'update:cep': [v: string | null]
  'update:cidade': [v: string | null]
  'update:uf': [v: string | null]
}>()

const { buscar } = useCep()
const uid = useId()
const endEl = ref<HTMLInputElement | null>(null)

// Com CEP à parte, o campo mostra o v-model:cep; sem, um valor local tirado do texto.
const cepLocal = ref(props.cep !== undefined ? cepFormatado(props.cep ?? '') : cepNoTexto(props.modelValue))
watch(
  () => props.cep,
  (v) => {
    if (v !== undefined && (v ?? '').replace(/\D/g, '') !== cepLocal.value.replace(/\D/g, '')) cepLocal.value = cepFormatado(v ?? '')
  }
)

// Na edição o endereço chega depois (busca na API): o CEP do texto aparece no campo
// enquanto a pessoa não tiver mexido nele.
let cepTocado = false
watch(
  () => props.modelValue,
  (v) => {
    if (props.cep !== undefined || cepTocado) return
    const doTexto = cepNoTexto(v)
    if (doTexto && doTexto !== cepLocal.value) cepLocal.value = doTexto
  }
)

type Estado = 'parado' | 'buscando' | 'preenchido' | 'sugestao' | 'erro'
const estado = ref<Estado>('parado')
const erro = ref('')
const achado = ref<EnderecoCep | null>(null)
let ultimoBuscado = ''
let ultimoAutomatico = ''
let pedido = 0

const sugestao = computed(() => (achado.value ? limparEndereco(enderecoDoCep(achado.value, !!props.comCidade).texto) : ''))
const cepGeral = computed(() => !!achado.value && !achado.value.logradouro)

function aoDigitarCep(ev: Event) {
  const v = (ev.target as HTMLInputElement).value
  cepTocado = true
  cepLocal.value = v
  const d = v.replace(/\D/g, '')
  if (props.cep !== undefined) emit('update:cep', d || null)
  if (d.length < 8) {
    if (estado.value === 'erro' || estado.value === 'sugestao') estado.value = 'parado'
    ultimoBuscado = ''
    return
  }
  if (d !== ultimoBuscado) procurar(d)
}

async function procurar(d: string) {
  ultimoBuscado = d
  const meu = ++pedido
  estado.value = 'buscando'
  erro.value = ''
  try {
    const r = (await buscar(d)).data
    if (meu !== pedido) return
    achado.value = r
    aplicarCidade(r)
    const atual = (props.modelValue ?? '').trim()
    if (!atual || atual === ultimoAutomatico || limparEndereco(atual) === limparEndereco(ultimoAutomatico)) preencher(r)
    else if (limparEndereco(atual) === sugestao.value) estado.value = 'preenchido'
    else estado.value = 'sugestao'
  } catch (e: any) {
    if (meu !== pedido) return
    achado.value = null
    estado.value = 'erro'
    erro.value = e?.data?.error || 'Não deu para buscar o CEP agora. Preencha o endereço à mão.'
  }
}

function aplicarCidade(r: EnderecoCep) {
  // O CEP diz a cidade e a UF: valem mais que o que estava escrito.
  if (props.cidade !== undefined) emit('update:cidade', r.cidade)
  if (props.uf !== undefined) emit('update:uf', r.uf)
}

function preencher(r: EnderecoCep) {
  const { texto, cursor } = enderecoDoCep(r, !!props.comCidade)
  ultimoAutomatico = texto
  emit('update:modelValue', texto || null)
  estado.value = 'preenchido'
  nextTick(() => {
    const el = endEl.value
    if (!el) return
    el.focus()
    try {
      el.setSelectionRange(cursor, cursor)
    } catch {
      /* campo sem seleção */
    }
  })
}

function usarSugestao() {
  if (achado.value) preencher(achado.value)
}

function aoDigitarEndereco(ev: Event) {
  emit('update:modelValue', (ev.target as HTMLInputElement).value || null)
}

function aoSairDoEndereco() {
  const v = props.modelValue ?? ''
  const limpo = limparEndereco(v)
  if (limpo !== v) emit('update:modelValue', limpo || null)
}

// Classes inteiras (o Tailwind só gera o que aparece escrito).
const GRADE = { sm: 'sm:grid-cols-2', md: 'md:grid-cols-2' } as const
const ESPACO = { 3: 'gap-3', 4: 'gap-4' } as const
const ESPACO_Y = { 3: 'space-y-3', 4: 'space-y-4' } as const
const classeGrade = computed(() => `grid grid-cols-1 ${GRADE[props.quebra]} ${ESPACO[props.espaco]}`)

const mensagem = computed(() => {
  if (estado.value === 'buscando') return 'Buscando o endereço do CEP…'
  if (estado.value === 'erro') return erro.value
  if (!achado.value) return ''
  if (estado.value === 'sugestao') return `Pelo CEP: ${sugestao.value}.`
  if (estado.value === 'preenchido') {
    if (cepGeral.value) return `Este CEP é de ${achado.value.cidade}/${achado.value.uf} inteira: escreva a rua e o número.`
    if (faltaNumero(props.modelValue ?? '')) return 'Endereço preenchido pelo CEP. Falta o número.'
    return ''
  }
  return ''
})
</script>

<template>
  <!-- CEP na primeira coluna da grade (alinhado aos campos de cima), o aviso ao
       lado, e o endereço na largura toda, como antes. -->
  <div :class="ESPACO_Y[espaco]" data-campo-endereco>
    <div :class="classeGrade">
      <div>
        <label class="label" :for="`${uid}-cep`">CEP</label>
        <div class="relative">
          <input
            :id="`${uid}-cep`"
            :value="cepLocal"
            v-mask="'cep'"
            type="text"
            inputmode="numeric"
            autocomplete="postal-code"
            placeholder="00000-000"
            class="input pr-9"
            :disabled="disabled"
            :aria-describedby="mensagem ? `${uid}-msg` : undefined"
            data-cep-campo
            @input="aoDigitarCep"
          />
          <span class="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" aria-hidden="true">
            <svg v-if="estado === 'buscando'" class="w-4 h-4 text-slate-400 animate-spin" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="3" opacity=".25" /><path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" stroke-width="3" stroke-linecap="round" /></svg>
            <svg v-else-if="estado === 'preenchido'" class="w-4 h-4 text-emerald-600" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5 9-10" /></svg>
          </span>
        </div>
      </div>
      <div class="flex items-end min-h-0" aria-live="polite">
        <p
          v-if="mensagem"
          :id="`${uid}-msg`"
          class="text-[12.5px] leading-snug flex flex-wrap items-center gap-x-2 sm:min-h-[44px] sm:items-center"
          :class="estado === 'erro' ? 'text-amber-700' : 'text-slate-600'"
          :data-cep-estado="estado"
        >
          <span>{{ mensagem }}</span>
          <button
            v-if="estado === 'sugestao'"
            type="button"
            class="font-bold text-marinho-900 underline underline-offset-2 hover:text-marinho-700"
            data-cep-usar
            @click="usarSugestao"
          >
            Usar este endereço
          </button>
        </p>
      </div>
    </div>
    <div>
      <label class="label" :for="`${uid}-end`">{{ rotulo }}</label>
      <input
        :id="`${uid}-end`"
        ref="endEl"
        :value="modelValue ?? ''"
        type="text"
        :maxlength="maxlength"
        autocomplete="off"
        :placeholder="placeholder"
        class="input"
        :disabled="disabled"
        data-endereco-campo
        @input="aoDigitarEndereco"
        @blur="aoSairDoEndereco"
      />
    </div>
  </div>
</template>
