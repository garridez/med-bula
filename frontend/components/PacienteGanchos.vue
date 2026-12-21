<script setup lang="ts">
import { CATEGORIAS_GANCHO, useIa, type CategoriaGancho, type Gancho } from '~/composables/useIa'

/**
 * Assuntos que o paciente contou e servem para retomar a conversa (time,
 * lazer, trabalho, família, bicho, viagem). Não é dado clínico e não entra no
 * prontuário. Só o médico vê, e só os dele. A IA sugere; nada fica guardado
 * sem o médico aceitar. Saúde, religião, política, dinheiro e conflito são
 * barrados no servidor, também para o que o médico escreve.
 */
const props = defineProps<{
  pacienteId: number
  /** Muda quando a escuta acabou de sugerir assuntos: a lista é relida. */
  versao?: number
}>()

const api = useIa().ganchos
const aviso = useAviso()
const confirmar = useConfirmar()

const aceitos = ref<Gancho[]>([])
const sugeridos = ref<Gancho[]>([])
const maximo = ref(12)
const pronto = ref(false)
/** Sem acesso (não é o médico): o cartão não aparece. */
const semAcesso = ref(false)
const ocupado = ref(false)
const erro = ref('')

const escrevendo = ref(false)
const texto = ref('')
const categoria = ref<CategoriaGancho>('interesse')
const campo = ref<HTMLInputElement | null>(null)

const cheio = computed(() => aceitos.value.length >= maximo.value)
const nomeDaCategoria = (c: string) => CATEGORIAS_GANCHO.find((x) => x.valor === c)?.nome ?? ''

async function carregar() {
  if (!props.pacienteId) return
  try {
    const r = (await api.listar(props.pacienteId)).data
    aceitos.value = r.aceitos
    sugeridos.value = r.sugeridos
    maximo.value = r.maximo
    semAcesso.value = false
  } catch {
    semAcesso.value = true
  } finally {
    pronto.value = true
  }
}
onMounted(carregar)
watch(() => [props.pacienteId, props.versao], carregar)

async function fazer(acao: () => Promise<unknown>, falha: string) {
  if (ocupado.value) return false
  ocupado.value = true
  erro.value = ''
  try {
    await acao()
    await carregar()
    return true
  } catch (e: any) {
    erro.value = mensagemErro(e, falha)
    return false
  } finally {
    ocupado.value = false
  }
}

const guardar = (g: Gancho) => fazer(() => api.aceitar(g.id), 'Não foi possível guardar.')
const descartar = (g: Gancho) => fazer(() => api.apagar(g.id), 'Não foi possível descartar.')
const apagar = (g: Gancho) => fazer(() => api.apagar(g.id), 'Não foi possível apagar.')

async function abrirCampo() {
  escrevendo.value = true
  erro.value = ''
  await nextTick()
  campo.value?.focus()
}
function fecharCampo() {
  escrevendo.value = false
  texto.value = ''
  erro.value = ''
}
async function anotar() {
  const t = texto.value.trim()
  if (t.length < 3) {
    erro.value = 'Escreva o assunto em poucas palavras.'
    return
  }
  if (await fazer(() => api.criar(props.pacienteId, t, categoria.value), 'Não foi possível anotar.')) {
    texto.value = ''
    escrevendo.value = false
  }
}

async function apagarTudo() {
  const ok = await confirmar({
    titulo: 'Apagar todos os assuntos anotados?',
    mensagem: 'Somem de vez, sem histórico. O prontuário não muda.',
    confirmar: 'Apagar tudo',
    perigo: true,
  })
  if (!ok) return
  if (await fazer(() => api.apagarTodos(props.pacienteId), 'Não foi possível apagar.')) aviso.sucesso('Assuntos apagados.')
}
</script>

<template>
  <section v-if="pronto && !semAcesso" class="card p-[18px]" data-ganchos>
    <div class="flex items-start justify-between gap-3 mb-1">
      <h2 class="section-title">Para retomar a conversa</h2>
      <button
        v-if="!escrevendo && !cheio"
        type="button"
        class="text-[13px] font-bold text-bula-700 hover:text-bula-800 whitespace-nowrap"
        data-gancho-anotar
        @click="abrirCampo"
      >
        Anotar
      </button>
    </div>
    <p class="text-[12px] leading-snug text-slate-600 mb-2.5">Assuntos que o paciente contou. Só você vê e não entram no prontuário.</p>

    <ul v-if="aceitos.length" class="flex flex-wrap gap-1.5" data-ganchos-aceitos>
      <li
        v-for="g in aceitos"
        :key="g.id"
        class="inline-flex items-center gap-1 max-w-full rounded-full border border-slate-200 bg-slate-50 pl-2.5 pr-1 py-1 text-[13px] leading-tight text-slate-900"
        :title="nomeDaCategoria(g.categoria)"
      >
        <span class="break-words min-w-0">{{ g.texto }}</span>
        <button
          type="button"
          class="shrink-0 w-6 h-6 inline-flex items-center justify-center rounded-full text-slate-500 hover:text-red-700 hover:bg-white"
          :disabled="ocupado"
          :aria-label="`Apagar: ${g.texto}`"
          @click="apagar(g)"
        >
          <svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 18 18 6M6 6l12 12" /></svg>
        </button>
      </li>
    </ul>
    <p v-else-if="!sugeridos.length && !escrevendo" class="text-[13px] leading-snug text-slate-500">
      Nada anotado ainda. Com a escuta ligada, a IA sugere assuntos no fim da consulta.
    </p>

    <div v-if="sugeridos.length" class="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-2.5" data-ganchos-sugeridos>
      <p class="text-[12px] font-bold text-amber-900 mb-1.5">A IA ouviu na consulta. Guardar?</p>
      <ul class="space-y-1.5">
        <li v-for="g in sugeridos" :key="g.id" class="flex items-center gap-2">
          <span class="flex-1 min-w-0 break-words text-[13px] leading-tight text-slate-900">{{ g.texto }}</span>
          <button
            type="button"
            class="shrink-0 h-8 px-2.5 rounded-lg bg-marinho-900 text-white text-[12.5px] font-bold hover:bg-marinho-800 disabled:opacity-50"
            :disabled="ocupado || cheio"
            data-gancho-guardar
            @click="guardar(g)"
          >
            Guardar
          </button>
          <button
            type="button"
            class="shrink-0 h-8 px-2.5 rounded-lg border border-slate-300 bg-white text-slate-700 text-[12.5px] font-bold hover:bg-slate-50 disabled:opacity-50"
            :disabled="ocupado"
            data-gancho-descartar
            @click="descartar(g)"
          >
            Descartar
          </button>
        </li>
      </ul>
      <p v-if="cheio" class="mt-1.5 text-[12px] leading-snug text-amber-900">Limite de {{ maximo }} assuntos por paciente. Apague um para guardar outro.</p>
    </div>

    <form v-if="escrevendo" class="mt-3 space-y-2" data-gancho-form @submit.prevent="anotar">
      <label class="block">
        <span class="sr-only">Assunto</span>
        <input ref="campo" v-model="texto" type="text" maxlength="140" class="input text-[13.5px]" placeholder="Ex.: Torce para o Cruzeiro" @keydown.esc="fecharCampo" />
      </label>
      <div class="flex gap-2">
        <label class="flex-1 min-w-0">
          <span class="sr-only">Tipo de assunto</span>
          <select v-model="categoria" class="input text-[13.5px]">
            <option v-for="c in CATEGORIAS_GANCHO" :key="c.valor" :value="c.valor">{{ c.nome }}</option>
          </select>
        </label>
        <button type="submit" class="shrink-0 h-10 px-3.5 rounded-lg bg-marinho-900 text-white text-[13px] font-bold hover:bg-marinho-800 disabled:opacity-50" :disabled="ocupado">Salvar</button>
        <button type="button" class="shrink-0 h-10 px-3 rounded-lg border border-slate-300 bg-white text-slate-700 text-[13px] font-bold hover:bg-slate-50" @click="fecharCampo">Voltar</button>
      </div>
      <p class="text-[11.5px] leading-snug text-slate-600">Só o que o paciente contou. Saúde, religião, política, dinheiro e conflitos não são aceitos aqui.</p>
    </form>

    <p v-if="erro" class="mt-2 text-[12.5px] leading-snug text-red-700" role="alert" data-gancho-erro>{{ erro }}</p>

    <button
      v-if="aceitos.length + sugeridos.length > 1 && !escrevendo"
      type="button"
      class="mt-3 text-[12px] font-bold text-slate-600 hover:text-red-700"
      :disabled="ocupado"
      data-ganchos-apagar-tudo
      @click="apagarTudo"
    >
      Apagar tudo (pedido do paciente)
    </button>
  </section>
</template>
