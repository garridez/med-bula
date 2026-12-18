<script setup lang="ts">
import {
  clonar,
  soltarBloco,
  podeSoltar,
  removerBloco,
  redimensionar,
  novoIdDeBloco,
  valorDoBlocoEm,
  todosOsBlocos,
  LIMITES,
  type Estrutura,
  type BlocoDef,
  type Destino,
  type ItemBiblioteca,
  type LetraSoap,
  type RegistroLegivel,
  type ValorSistemas,
  BASE_DA_LETRA,
  VITAIS,
} from '~/utils/prontuario'
import type { useProntuarioRegistro } from '~/composables/useProntuarioRegistro'
import type { CampoSoap } from '~/composables/useMedicalRecords'

/**
 * A grade do prontuário: linhas que dividem 12 colunas entre os blocos e
 * repartem a altura da tela pelo peso de cada uma. Sem rolagem de página;
 * texto longo rola dentro do próprio bloco.
 *
 * Em "Personalizar" os blocos mostram só a moldura: arrastar muda de lugar,
 * a alça entre dois blocos muda a largura e a alça entre duas linhas muda a
 * altura. Nenhum dado do paciente é tocado nesse modo.
 */
const props = defineProps<{
  estrutura: Estrutura
  registro: ReturnType<typeof useProntuarioRegistro>
  editando?: boolean
  selecionado?: string | null
  /** Registro da consulta anterior, para "Última consulta" e os vitais de antes. */
  anterior?: { data: string; registro: RegistroLegivel } | null
  alturaDaFicha?: number | null
  adulto?: boolean
  biblioteca?: ItemBiblioteca[]
}>()
const emit = defineEmits<{
  'update:estrutura': [e: Estrutura]
  'update:selecionado': [id: string | null]
  aba: [aba: 'prescription' | 'exam_request' | 'medical_certificate']
  retorno: [dias: number]
  novaFrase: [blocoId: string, frase: string]
  aviso: [texto: string]
}>()

// O objeto do registro é sempre o mesmo durante a vida da tela.
const { campos, vitais, blocos, cids, travado, mudarCampo, mudarVital, mudarBloco, mudarCids } = props.registro

const raiz = ref<HTMLElement | null>(null)
const ampliado = ref<string | null>(null)
const anteriorAberto = ref<string | null>(null)
const arrasto = useProntuarioArrasto()

watch(
  () => props.editando,
  () => {
    ampliado.value = null
    anteriorAberto.value = null
  }
)

// ---- Referências dos blocos (foco por atalho, "Tudo normal") ----
const refs = new Map<string, any>()
function guardar(id: string, el: any) {
  if (el) refs.set(id, el)
  else refs.delete(id)
}
function focarLetra(letra: LetraSoap) {
  const b = todosOsBlocos(props.estrutura).find((x) => x.base === BASE_DA_LETRA[letra])
  if (b) refs.get(b.id)?.focar?.()
}
/** Insere texto no bloco base da letra (sugestão aceita da IA). */
function inserirNaLetra(letra: LetraSoap, texto: string) {
  const base = BASE_DA_LETRA[letra] as CampoSoap
  const atual = campos[base]
  mudarCampo(base, atual.trim() ? `${atual.replace(/\s+$/, '')}\n${texto}` : texto)
}
defineExpose({ focarLetra, inserirNaLetra })

function aoTeclar(e: KeyboardEvent) {
  if (e.key === 'Escape' && ampliado.value) {
    ampliado.value = null
    e.preventDefault()
  }
}

function textoAnterior(b: BlocoDef) {
  if (!props.anterior) return null
  return { texto: valorDoBlocoEm(b, props.anterior.registro), data: props.anterior.data }
}

const TIPO_ROTULO: Record<string, string> = {
  texto: 'Texto',
  vitais: 'Medidas',
  lista: 'Lista de marcação',
  sistemas: 'Normal ou alterado',
}

// ------------------------------------------------------------- edição
function publicar(e: Estrutura) {
  emit('update:estrutura', e)
}

function remover(id: string) {
  const e = clonar(props.estrutura)
  if (!removerBloco(e, id)) return
  if (props.selecionado === id) emit('update:selecionado', null)
  publicar(e)
}

// Arrastar e soltar
const alvo = ref<Destino | null>(null)

function aoIniciarArrasto(ev: DragEvent, id: string) {
  arrasto.value = { tipo: 'bloco', id }
  ev.dataTransfer?.setData('text/plain', id)
  if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'move'
}
function aoTerminarArrasto() {
  arrasto.value = null
  alvo.value = null
}
function movendoId() {
  return arrasto.value?.tipo === 'bloco' ? arrasto.value.id : null
}
function sobreBloco(ev: DragEvent, id: string) {
  if (!arrasto.value) return
  const caixa = (ev.currentTarget as HTMLElement).getBoundingClientRect()
  const destino: Destino = { tipo: 'bloco', id, lado: ev.clientX < caixa.left + caixa.width / 2 ? 'antes' : 'depois' }
  if (podeSoltar(props.estrutura, destino, movendoId())) {
    alvo.value = null
    return
  }
  ev.preventDefault()
  alvo.value = destino
}
function sobreLinha(ev: DragEvent, indice: number) {
  if (!arrasto.value) return
  const destino: Destino = { tipo: 'linha', indice }
  if (podeSoltar(props.estrutura, destino, movendoId())) return
  ev.preventDefault()
  alvo.value = destino
}
function soltar(ev: DragEvent) {
  ev.preventDefault()
  const a = arrasto.value
  const destino = alvo.value
  aoTerminarArrasto()
  if (!a || !destino) return
  const e = clonar(props.estrutura)
  let bloco: BlocoDef | null = null
  if (a.tipo === 'bloco') {
    bloco = todosOsBlocos(e).find((b) => b.id === a.id) ?? null
  } else {
    const item = (props.biblioteca ?? []).find((i) => i.chave === a.chave)
    if (!item) return
    const existentes = todosOsBlocos(e)
    if (existentes.length >= LIMITES.blocos) return emit('aviso', `O modelo aceita até ${LIMITES.blocos} blocos.`)
    if (item.base === 'notes' && existentes.some((b) => b.base === 'notes')) return emit('aviso', 'O modelo já tem um bloco de Observações.')
    if (item.tipo === 'vitais' && existentes.some((b) => b.tipo === 'vitais')) return emit('aviso', 'O modelo já tem um bloco de sinais vitais.')
    const { chave, descricao, escolheLetra, ...def } = item
    void descricao
    void escolheLetra
    bloco = { ...clonar(def), id: novoIdDeBloco(e, item.base === 'notes' ? 'observacoes' : chave), w: 12 }
  }
  if (!bloco) return
  if (soltarBloco(e, bloco, destino, a.tipo === 'bloco')) {
    publicar(e)
    emit('update:selecionado', bloco.id)
  }
}
const alvoBloco = (id: string, lado: 'antes' | 'depois') =>
  alvo.value?.tipo === 'bloco' && alvo.value.id === id && alvo.value.lado === lado
const alvoLinha = (indice: number) => alvo.value?.tipo === 'linha' && alvo.value.indice === indice

// Alças: largura (entre dois blocos) e altura (entre duas linhas)
let puxando: { tipo: 'largura' | 'altura'; base: Estrutura; x: number; y: number; unidade: number; id?: string; li?: number } | null = null

function puxarLargura(ev: PointerEvent, id: string) {
  const linha = (ev.currentTarget as HTMLElement).closest('.linha') as HTMLElement | null
  if (!linha) return
  ;(ev.currentTarget as HTMLElement).setPointerCapture(ev.pointerId)
  puxando = { tipo: 'largura', base: clonar(props.estrutura), x: ev.clientX, y: ev.clientY, unidade: linha.clientWidth / 12, id }
}
function puxarAltura(ev: PointerEvent, li: number) {
  if (!raiz.value) return
  ;(ev.currentTarget as HTMLElement).setPointerCapture(ev.pointerId)
  const total = props.estrutura.linhas.reduce((s, l) => s + l.peso, 0)
  puxando = { tipo: 'altura', base: clonar(props.estrutura), x: ev.clientX, y: ev.clientY, unidade: raiz.value.clientHeight / total, li }
}
function aoPuxar(ev: PointerEvent) {
  if (!puxando) return
  const e = clonar(puxando.base)
  if (puxando.tipo === 'largura') {
    const colunas = Math.round((ev.clientX - puxando.x) / puxando.unidade)
    if (colunas) redimensionar(e, puxando.id!, colunas)
  } else {
    const cima = e.linhas[puxando.li!]
    const baixo = e.linhas[puxando.li! + 1]
    let d = Math.round((ev.clientY - puxando.y) / puxando.unidade)
    d = Math.max(1 - cima.peso, Math.min(baixo.peso - 1, d))
    d = Math.min(6 - cima.peso, d)
    cima.peso += d
    baixo.peso -= d
  }
  if (JSON.stringify(e) !== JSON.stringify(props.estrutura)) publicar(e)
}
function soltarAlca() {
  puxando = null
}
</script>

<template>
  <div ref="raiz" class="grade" :class="{ editando }" @keydown="aoTeclar">
    <template v-for="(linha, li) in estrutura.linhas" :key="li">
      <div
        v-if="editando && arrasto && li === 0"
        class="zona"
        :class="{ ativa: alvoLinha(0) }"
        @dragover="sobreLinha($event, 0)"
        @dragleave="alvo = null"
        @drop="soltar"
      >
        Nova linha aqui
      </div>

      <div class="linha" :style="{ flex: `${linha.peso} 1 0%` }">
        <section
          v-for="(b, bi) in linha.blocos"
          :key="b.id"
          class="bloco"
          :class="{
            ampliado: ampliado === b.id,
            selecionado: editando && selecionado === b.id,
            arrastando: editando && arrasto?.tipo === 'bloco' && arrasto.id === b.id,
            solto: !editando && b.tipo === 'vitais',
          }"
          :style="{ flex: `${b.w} 1 0%` }"
          :data-bloco="b.id"
          :data-tipo="b.tipo"
          :aria-label="b.titulo"
          @click="editando && emit('update:selecionado', b.id)"
          @dragover="editando && sobreBloco($event, b.id)"
          @dragleave="alvo = null"
          @drop="editando && soltar($event)"
        >
          <span v-if="editando && alvoBloco(b.id, 'antes')" class="marca esquerda" aria-hidden="true" />
          <span v-if="editando && alvoBloco(b.id, 'depois')" class="marca direita" aria-hidden="true" />

          <header
            v-if="editando || b.tipo !== 'vitais'"
            class="flex items-center gap-2 pl-3.5 pr-2.5 pt-2.5 pb-1.5 shrink-0"
            :class="{ 'cursor-grab': editando }"
            :draggable="editando ? 'true' : undefined"
            @dragstart="editando && aoIniciarArrasto($event, b.id)"
            @dragend="aoTerminarArrasto"
          >
            <svg v-if="editando" class="w-4 h-4 shrink-0 text-slate-500" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <circle cx="8" cy="6" r="2" /><circle cx="16" cy="6" r="2" /><circle cx="8" cy="12" r="2" /><circle cx="16" cy="12" r="2" /><circle cx="8" cy="18" r="2" /><circle cx="16" cy="18" r="2" />
            </svg>
            <span
              v-if="b.soap"
              class="w-[26px] h-[26px] rounded-lg bg-marinho-900 text-white text-[13px] font-extrabold flex items-center justify-center shrink-0"
              :title="`Parte do ${b.soap} do SOAP`"
              aria-hidden="true"
            >{{ b.soap }}</span>
            <h3 class="text-[14.5px] font-extrabold text-slate-900 truncate min-w-0">{{ b.titulo }}</h3>
            <span v-if="b.dica && !editando" class="dica text-[12.5px] text-slate-600 truncate min-w-0 hidden xl:inline">{{ b.dica }}</span>

            <div class="ml-auto shrink-0 flex items-center gap-1.5">
            <template v-if="editando">
              <span class="pill pill-tipo">{{ TIPO_ROTULO[b.tipo] }}</span>
              <span class="pill">{{ b.w }} de 12</span>
              <button
                v-if="!b.base || b.base === 'notes'"
                type="button"
                class="w-7 h-7 rounded-lg text-slate-500 hover:text-red-700 hover:bg-red-50 flex items-center justify-center"
                :aria-label="`Remover o bloco ${b.titulo}`"
                title="Remover do modelo"
                @click.stop="remover(b.id)"
              >
                <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path stroke-linecap="round" d="M6 6l12 12M18 6L6 18" /></svg>
              </button>
            </template>
            <template v-else>
              <button v-if="b.tipo === 'sistemas' && !travado" type="button" class="ferramenta" @click="refs.get(b.id)?.tudoNormal?.()">Tudo normal</button>
              <button
                v-if="b.tipo === 'texto' && anterior"
                type="button"
                class="ferramenta"
                :aria-pressed="anteriorAberto === b.id"
                title="O que foi escrito neste bloco na consulta anterior"
                aria-label="Última consulta"
                @click="anteriorAberto = anteriorAberto === b.id ? null : b.id"
              >
                <svg class="w-3.5 h-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
                <span class="rotulo">Última consulta</span>
              </button>
              <button
                v-if="b.tipo !== 'vitais'"
                type="button"
                class="ferramenta"
                :aria-pressed="ampliado === b.id"
                :aria-label="ampliado === b.id ? `Reduzir o bloco ${b.titulo}` : `Ampliar o bloco ${b.titulo}`"
                :title="ampliado === b.id ? 'Reduzir (Esc)' : 'Ampliar'"
                @click="ampliado = ampliado === b.id ? null : b.id"
              >
                <svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path v-if="ampliado === b.id" d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />
                  <path v-else d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
                </svg>
              </button>
            </template>
            </div>
          </header>

          <!-- Moldura (Personalizar) -->
          <div v-if="editando" class="flex-1 min-h-0 flex flex-col px-3.5 pb-3 overflow-hidden">
            <template v-if="b.tipo === 'vitais'">
              <div class="flex flex-wrap gap-1.5">
                <span v-for="c in b.campos" :key="c" class="h-8 px-3 rounded-lg bg-slate-100 text-[12.5px] font-bold text-slate-700 flex items-center">{{ VITAIS[c]?.rotulo ?? c }}</span>
              </div>
            </template>
            <template v-else-if="b.tipo === 'texto'">
              <div class="fio w-4/5" /><div class="fio w-3/5" /><div class="fio w-2/3" />
              <p class="mt-auto text-[12px] text-slate-600 leading-snug">
                <template v-if="b.base && b.base !== 'notes'">Bloco base do SOAP: muda de lugar, de tamanho e de nome, mas não sai do modelo.</template>
                <template v-else>{{ (b.frases ?? []).length ? `${(b.frases ?? []).length} frases prontas` : 'Sem frases prontas' }}</template>
              </p>
            </template>
            <template v-else>
              <ul class="text-[12.5px] text-slate-700 space-y-1 overflow-hidden">
                <li v-for="o in (b.opcoes ?? []).slice(0, 6)" :key="o" class="flex items-center gap-2"><span class="w-3.5 h-3.5 rounded border border-slate-400 shrink-0" />{{ o }}</li>
                <li v-if="(b.opcoes ?? []).length > 6" class="text-slate-600">e mais {{ (b.opcoes ?? []).length - 6 }}</li>
              </ul>
            </template>
          </div>

          <!-- Conteúdo -->
          <template v-else>
            <ProntuarioBlocoTexto
              v-if="b.tipo === 'texto'"
              :ref="(el) => guardar(b.id, el)"
              :bloco="b"
              :model-value="b.base ? campos[b.base] : String(blocos[b.id] ?? '')"
              :travado="travado"
              :anterior="textoAnterior(b)"
              :mostrar-anterior="anteriorAberto === b.id"
              :cids="b.cid ? cids : undefined"
              @update:model-value="b.base ? mudarCampo(b.base, $event) : mudarBloco(b.id, $event.trim() ? $event : null)"
              @update:mostrar-anterior="anteriorAberto = $event ? b.id : null"
              @update:cids="mudarCids"
              @aba="emit('aba', $event)"
              @retorno="emit('retorno', $event)"
              @nova-frase="emit('novaFrase', b.id, $event)"
            />
            <ProntuarioBlocoVitais
              v-else-if="b.tipo === 'vitais'"
              :campos="b.campos ?? []"
              :valores="vitais"
              :travado="travado"
              :anterior="anterior ? { vitais: anterior.registro.vitals ?? null, data: anterior.data } : null"
              :altura-da-ficha="alturaDaFicha"
              :adulto="adulto"
              @mudar="mudarVital"
            />
            <ProntuarioBlocoLista
              v-else-if="b.tipo === 'lista'"
              :opcoes="b.opcoes ?? []"
              :model-value="(blocos[b.id] as string[] | undefined) ?? null"
              :travado="travado"
              @update:model-value="mudarBloco(b.id, $event)"
            />
            <ProntuarioBlocoSistemas
              v-else
              :ref="(el) => guardar(b.id, el)"
              :opcoes="b.opcoes ?? []"
              :model-value="(blocos[b.id] as ValorSistemas | undefined) ?? null"
              :travado="travado"
              @update:model-value="mudarBloco(b.id, $event)"
            />
          </template>

          <!-- Alça de largura -->
          <span
            v-if="editando && bi < linha.blocos.length - 1"
            class="alca-largura"
            role="separator"
            aria-orientation="vertical"
            title="Arraste para mudar a largura"
            @pointerdown.stop.prevent="puxarLargura($event, b.id)"
            @pointermove="aoPuxar"
            @pointerup="soltarAlca"
            @pointercancel="soltarAlca"
            @click.stop
          />
        </section>
      </div>

      <!-- Alça de altura entre duas linhas -->
      <div
        v-if="editando && !arrasto && li < estrutura.linhas.length - 1"
        class="alca-altura"
        role="separator"
        aria-orientation="horizontal"
        title="Arraste para mudar a altura das linhas"
        @pointerdown.prevent="puxarAltura($event, li)"
        @pointermove="aoPuxar"
        @pointerup="soltarAlca"
        @pointercancel="soltarAlca"
      />
      <div
        v-if="editando && arrasto"
        class="zona"
        :class="{ ativa: alvoLinha(li + 1) }"
        @dragover="sobreLinha($event, li + 1)"
        @dragleave="alvo = null"
        @drop="soltar"
      >
        Nova linha aqui
      </div>
    </template>
  </div>
</template>

<style scoped>
.grade {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 12px;
  height: 100%;
  min-height: 0;
}
.grade.editando {
  gap: 0;
}
.linha {
  display: flex;
  gap: 12px;
  min-height: 0;
}
.grade.editando .linha {
  margin-bottom: 0;
}
.bloco {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: #fff;
  border: 1px solid #e2e8f0;
  border-radius: 16px;
}
/* Bloco estreito: some o que é acessório, fica o nome. */
.bloco {
  container-type: inline-size;
  container-name: bloco;
}
@container bloco (max-width: 380px) {
  .dica {
    display: none !important;
  }
}
@container bloco (max-width: 330px) {
  .rotulo,
  .pill-tipo {
    display: none;
  }
}
.bloco.solto {
  background: transparent;
  border-color: transparent;
  border-radius: 0;
  overflow: visible;
}
.bloco.solto:focus-within {
  border-color: transparent;
  box-shadow: none;
}
/* Linha só de sinais vitais: tem a altura dos quadradinhos (uma ou duas
   fileiras), e o resto da tela fica para os blocos de texto. */
.grade:not(.editando) .linha:has(> .bloco[data-tipo='vitais']:only-child) {
  flex: none !important;
}
.linha:has(> .bloco[data-tipo='vitais']) {
  min-height: 84px;
}
.bloco:focus-within {
  border-color: #0b1f4b;
  box-shadow: 0 0 0 3px rgba(11, 31, 75, 0.1);
}
.bloco.ampliado {
  position: absolute;
  inset: 0;
  z-index: 20;
  box-shadow: 0 12px 40px -8px rgba(15, 23, 42, 0.35);
}
.grade.editando .bloco {
  border: 1.5px dashed #94a3b8;
  overflow: visible;
  cursor: pointer;
}
.grade.editando .bloco.selecionado {
  border: 2px solid #0b1f4b;
  box-shadow: 0 0 0 4px rgba(11, 31, 75, 0.1);
}
.grade.editando .bloco.arrastando {
  opacity: 0.45;
}
.ferramenta {
  @apply shrink-0 inline-flex items-center gap-1.5 h-7 px-2 rounded-lg border border-slate-200 bg-white text-[12px] font-semibold text-slate-600 hover:bg-slate-50 hover:text-slate-900 transition-colors;
}
.ferramenta[aria-pressed='true'] {
  @apply bg-marinho-900 border-marinho-900 text-white;
}
.pill {
  @apply shrink-0 rounded-full bg-slate-100 px-2.5 py-1 text-[11.5px] font-bold text-slate-700;
}
.fio {
  height: 9px;
  border-radius: 5px;
  background: #eef2f7;
  margin-bottom: 9px;
}
.marca {
  position: absolute;
  top: 6px;
  bottom: 6px;
  width: 5px;
  border-radius: 3px;
  background: #c62828;
  z-index: 5;
}
.marca.esquerda {
  left: -9px;
}
.marca.direita {
  right: -9px;
}
.alca-largura {
  position: absolute;
  top: 12px;
  bottom: 12px;
  right: -12px;
  width: 12px;
  cursor: col-resize;
  z-index: 6;
  touch-action: none;
}
.alca-largura::after {
  content: '';
  position: absolute;
  top: 30%;
  bottom: 30%;
  left: 4px;
  width: 4px;
  border-radius: 2px;
  background: #94a3b8;
}
.alca-largura:hover::after {
  background: #0b1f4b;
}
.alca-altura {
  flex: none;
  height: 12px;
  cursor: row-resize;
  position: relative;
  touch-action: none;
}
.alca-altura::after {
  content: '';
  position: absolute;
  left: 42%;
  right: 42%;
  top: 4px;
  height: 4px;
  border-radius: 2px;
  background: #94a3b8;
}
.alca-altura:hover::after {
  background: #0b1f4b;
}
.zona {
  flex: none;
  height: 12px;
  margin: 0;
  border-radius: 8px;
  font-size: 0;
  color: transparent;
  transition: height 120ms ease;
}
.zona.ativa {
  height: 34px;
  font-size: 12.5px;
  font-weight: 800;
  color: #a11f1f;
  background: #fff1f0;
  border: 2px dashed #c62828;
  display: flex;
  align-items: center;
  justify-content: center;
}
@media (max-width: 1023px) {
  .grade {
    height: auto;
  }
  .linha {
    flex-direction: column;
    flex: none !important;
  }
  .bloco {
    flex: none !important;
    min-height: 200px;
  }
  .bloco[data-tipo='vitais'] {
    min-height: 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .zona {
    transition: none;
  }
}
</style>
