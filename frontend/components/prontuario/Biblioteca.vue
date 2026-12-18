<script setup lang="ts">
import {
  clonar,
  todosOsBlocos,
  acrescentarDaBiblioteca,
  redimensionar,
  removerBloco,
  VITAIS,
  ORDEM_VITAIS,
  NOME_SOAP,
  type Estrutura,
  type BlocoDef,
  type ItemBiblioteca,
  type LetraSoap,
} from '~/utils/prontuario'
import type { ModeloProntuario } from '~/composables/useProntuarioModelos'

/**
 * Coluna da direita em "Personalizar": a biblioteca de blocos, os ajustes do
 * bloco selecionado e os modelos prontos (os da especialidade primeiro).
 */
const props = defineProps<{
  estrutura: Estrutura
  biblioteca: ItemBiblioteca[]
  prontos: ModeloProntuario[]
  selecionado: string | null
}>()
const emit = defineEmits<{
  'update:estrutura': [e: Estrutura]
  'update:selecionado': [id: string | null]
  carregarPronto: [m: ModeloProntuario]
  aviso: [texto: string]
}>()

const arrasto = useProntuarioArrasto()
const busca = ref('')
const semAcento = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
const itens = computed(() => {
  const f = semAcento(busca.value.trim())
  return props.biblioteca.filter((i) => !f || semAcento(`${i.titulo} ${i.descricao}`).includes(f))
})

const bloco = computed<BlocoDef | null>(() => todosOsBlocos(props.estrutura).find((b) => b.id === props.selecionado) ?? null)
const ehBase = computed(() => !!bloco.value?.base && bloco.value.base !== 'notes')

function mudar(fn: (b: BlocoDef, e: Estrutura) => void) {
  const e = clonar(props.estrutura)
  const b = todosOsBlocos(e).find((x) => x.id === props.selecionado)
  if (!b) return
  fn(b, e)
  emit('update:estrutura', e)
}

function adicionar(item: ItemBiblioteca) {
  const e = clonar(props.estrutura)
  const r = acrescentarDaBiblioteca(e, item)
  if (!r.bloco) return emit('aviso', r.erro ?? 'Não foi possível acrescentar o bloco.')
  emit('update:estrutura', e)
  emit('update:selecionado', r.bloco.id)
}

function largura(delta: number) {
  mudar((b, e) => {
    redimensionar(e, b.id, delta)
  })
}
function altura(delta: number) {
  mudar((b, e) => {
    const linha = e.linhas.find((l) => l.blocos.some((x) => x.id === b.id))
    if (linha) linha.peso = Math.max(1, Math.min(6, linha.peso + delta))
  })
}
function remover() {
  const e = clonar(props.estrutura)
  if (props.selecionado && removerBloco(e, props.selecionado)) {
    emit('update:estrutura', e)
    emit('update:selecionado', null)
  }
}
const linhas = (texto: string, max: number) =>
  texto
    .split('\n')
    .map((l) => {
      const t = l.trim()
      // "DUM: " é frase que termina em espaço de propósito.
      return /[:=]$/.test(t) && /\s$/.test(l) ? `${t} ` : t
    })
    .filter(Boolean)
    .slice(0, max)

function alternarCampo(chave: string) {
  mudar((b) => {
    const atual = new Set(b.campos ?? [])
    if (atual.has(chave)) {
      if (atual.size === 1) return
      atual.delete(chave)
    } else atual.add(chave)
    b.campos = ORDEM_VITAIS.filter((k) => atual.has(k))
  })
}

const LETRAS: LetraSoap[] = ['S', 'O', 'A', 'P']
</script>

<template>
  <div class="h-full min-h-0 flex flex-col gap-3">
    <!-- Bloco selecionado: os ajustes ocupam a coluna; "Fechar" volta à biblioteca -->
    <section v-if="bloco" class="card p-4 space-y-3 flex-1 min-h-0 overflow-y-auto">
      <div class="flex items-center gap-2">
        <h2 class="section-title flex-1">Ajustes do bloco</h2>
        <button type="button" class="text-[13px] font-bold text-bula-700 hover:text-bula-800" @click="emit('update:selecionado', null)">Voltar à biblioteca</button>
      </div>
      <div>
        <label class="label" for="bloco-nome">Nome</label>
        <input id="bloco-nome" :value="bloco.titulo" type="text" maxlength="40" class="input !py-2" @input="mudar((b) => (b.titulo = ($event.target as HTMLInputElement).value))" />
      </div>
      <div v-if="bloco.tipo === 'texto'">
        <label class="label" for="bloco-dica">Dica ao lado do nome</label>
        <input id="bloco-dica" :value="bloco.dica ?? ''" type="text" maxlength="60" class="input !py-2" @input="mudar((b) => (b.dica = ($event.target as HTMLInputElement).value))" />
      </div>

      <div v-if="!bloco.base">
        <span class="label">Letra do SOAP</span>
        <div class="grid grid-cols-4 gap-1.5" role="radiogroup" aria-label="Letra do SOAP">
          <button
            v-for="l in LETRAS"
            :key="l"
            type="button"
            role="radio"
            :aria-checked="bloco.soap === l"
            :title="NOME_SOAP[l]"
            class="h-10 rounded-xl border text-sm font-extrabold"
            :class="bloco.soap === l ? 'bg-marinho-900 border-marinho-900 text-white' : 'bg-white border-slate-300 text-slate-800 hover:bg-slate-50'"
            @click="mudar((b) => (b.soap = l))"
          >
            {{ l }}
          </button>
        </div>
        <p class="text-[12px] text-slate-600 mt-1.5">É onde este bloco entra quando o prontuário é lido como SOAP corrido.</p>
      </div>
      <p v-else-if="ehBase" class="text-[12.5px] text-slate-600">Bloco base do {{ bloco.soap }}: muda de lugar, de tamanho e de nome, mas não sai do modelo.</p>

      <div class="grid grid-cols-2 gap-3">
        <div>
          <span class="label">Largura</span>
          <div class="flex items-center gap-1.5">
            <button type="button" class="passo" aria-label="Diminuir a largura" @click="largura(-1)">−</button>
            <span class="flex-1 text-center text-sm font-bold tabular-nums">{{ bloco.w }} de 12</span>
            <button type="button" class="passo" aria-label="Aumentar a largura" @click="largura(1)">+</button>
          </div>
        </div>
        <div>
          <span class="label">Altura da linha</span>
          <div class="flex items-center gap-1.5">
            <button type="button" class="passo" aria-label="Diminuir a altura da linha" @click="altura(-1)">−</button>
            <span class="flex-1 text-center text-sm font-bold tabular-nums">{{ estrutura.linhas.find((l) => l.blocos.some((x) => x.id === bloco!.id))?.peso }}</span>
            <button type="button" class="passo" aria-label="Aumentar a altura da linha" @click="altura(1)">+</button>
          </div>
        </div>
      </div>

      <div v-if="bloco.tipo === 'texto'">
        <label class="label" for="bloco-frases">Frases prontas, uma por linha</label>
        <textarea
          id="bloco-frases"
          :value="(bloco.frases ?? []).join('\n')"
          rows="5"
          class="input !py-2 resize-none text-[13.5px] leading-snug"
          placeholder="Nega febre."
          @change="mudar((b) => (b.frases = linhas(($event.target as HTMLTextAreaElement).value, 24)))"
        />
        <p class="text-[12px] text-slate-600 mt-1">No atendimento, clique na frase ou digite / para escolher.</p>
      </div>
      <div v-else-if="bloco.tipo === 'lista' || bloco.tipo === 'sistemas'">
        <label class="label" for="bloco-itens">{{ bloco.tipo === 'lista' ? 'Itens da lista' : 'Sistemas' }}, um por linha</label>
        <textarea
          id="bloco-itens"
          :value="(bloco.opcoes ?? []).join('\n')"
          rows="6"
          class="input !py-2 resize-none text-[13.5px] leading-snug"
          @change="mudar((b) => (b.opcoes = linhas(($event.target as HTMLTextAreaElement).value, 20)))"
        />
      </div>
      <div v-else>
        <span class="label">Campos</span>
        <div class="flex flex-wrap gap-1.5">
          <button
            v-for="k in ORDEM_VITAIS"
            :key="k"
            type="button"
            :aria-pressed="(bloco.campos ?? []).includes(k)"
            class="h-9 px-3 rounded-full border text-[12.5px] font-bold"
            :class="(bloco.campos ?? []).includes(k) ? 'bg-marinho-900 border-marinho-900 text-white' : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'"
            @click="alternarCampo(k)"
          >
            {{ VITAIS[k].rotulo }}
          </button>
        </div>
      </div>

      <button v-if="!ehBase" type="button" class="btn-secondary w-full !text-red-700" @click="remover">Remover do modelo</button>
    </section>

    <!-- Biblioteca -->
    <section v-else class="card p-4 flex-1 min-h-0 flex flex-col gap-3">
      <div>
        <h2 class="section-title">Biblioteca de blocos</h2>
        <p class="text-[12.5px] leading-snug text-slate-600 mt-1">
          Arraste para a grade ou toque no +. Todo bloco pertence a uma letra do SOAP: é isso que mantém o prontuário no padrão, seja qual for o desenho da tela.
        </p>
      </div>
      <input v-model="busca" type="search" placeholder="Buscar bloco" aria-label="Buscar bloco" class="input !py-2" />
      <ul class="flex-1 min-h-0 overflow-y-auto space-y-1.5 -mr-1 pr-1">
        <li
          v-for="item in itens"
          :key="item.chave"
          class="flex items-center gap-2.5 rounded-xl border border-slate-200 bg-white pl-2.5 pr-2 py-1.5 cursor-grab"
          draggable="true"
          @dragstart="arrasto = { tipo: 'novo', chave: item.chave }; $event.dataTransfer?.setData('text/plain', item.chave)"
          @dragend="arrasto = null"
        >
          <span class="w-[26px] h-[26px] rounded-lg text-white text-[13px] font-extrabold flex items-center justify-center shrink-0" :class="item.escolheLetra || !item.soap ? 'bg-slate-500' : 'bg-marinho-900'" aria-hidden="true">{{ item.escolheLetra ? '+' : item.soap ?? '·' }}</span>
          <div class="flex-1 min-w-0">
            <div class="text-[13.5px] font-bold text-slate-900 truncate">{{ item.titulo }}</div>
            <div class="text-[11.5px] text-slate-600 truncate">{{ item.descricao }}</div>
          </div>
          <button type="button" class="w-8 h-8 rounded-lg border border-slate-300 bg-white text-marinho-900 font-extrabold hover:bg-slate-50" :aria-label="`Acrescentar ${item.titulo}`" @click="adicionar(item)">+</button>
        </li>
        <li v-if="!itens.length" class="text-[13px] text-slate-600 py-2">Nenhum bloco com esse nome.</li>
      </ul>
      <div class="border-t border-slate-200 pt-3 shrink-0">
        <h3 class="text-[13px] font-extrabold text-slate-900 mb-2">Começar de um modelo pronto</h3>
        <div class="flex flex-wrap gap-1.5">
          <button
            v-for="m in prontos"
            :key="m.ref"
            type="button"
            class="h-8 px-3 rounded-full text-[12.5px] font-bold"
            :class="m.daEspecialidade ? 'bg-marinho-900 text-white hover:bg-marinho-800' : 'bg-marinho-50 text-marinho-900 hover:bg-marinho-100'"
            :title="m.descricao"
            @click="emit('carregarPronto', m)"
          >
            {{ m.nome }}{{ m.daEspecialidade ? ' · sua área' : '' }}
          </button>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.passo {
  @apply w-10 h-10 rounded-xl border border-slate-300 bg-white text-lg font-bold text-slate-800 hover:bg-slate-50;
}
</style>
