<script setup lang="ts">
import { useIa, type PainelIa, type SugestaoIa } from '~/composables/useIa'
import { mensagemErro } from '~/utils/erros'

/**
 * Aba da IA no atendimento.
 *
 * - Alertas (alergia na receita, exame pedido antes) são regra fixa: aparecem
 *   mesmo com a IA desligada.
 * - Resumo, sugestões, texto ditado e perguntas usam o modelo de linguagem.
 *   A IA só propõe: só entra no prontuário o que o médico aceitar.
 */
const props = defineProps<{
  consultaId: number
  /** Itens da receita ainda não emitida (para o alerta de alergia). */
  rascunho: string[]
  /** Muda quando um documento é emitido ou cancelado. */
  versaoDocumentos: number
  encerrada: boolean
  /** A aba está na frente. O resumo só é pedido quando o médico abre a aba. */
  visivel: boolean
  especialidade?: string | null
  /** Salva o que estiver pendente no prontuário antes de a IA ler o registro. */
  antesDePedir: () => Promise<boolean>
  /** Escreve a sugestão no bloco. Devolve false se não deu. */
  aplicar: (s: SugestaoIa) => boolean
}>()
const emit = defineEmits<{
  avisos: [total: number]
  /** Apareceu um alerta de segurança novo: a tela traz a aba para a frente. */
  alerta: []
  abrirReceita: []
}>()

const ia = useIa()
const aviso = useAviso()

const painel = ref<PainelIa | null>(null)
const carregando = ref(true)
const ocupado = ref<'' | 'resumo' | 'sugestoes' | 'texto' | 'pergunta'>('')
const vistos = ref<Set<string>>(new Set())
const fontesAbertas = ref(false)
const textoAberto = ref(false)
const texto = ref('')
const pergunta = ref('')

const ativa = computed(() => painel.value?.ia.ativa ?? false)
const alertas = computed(() => (painel.value?.alertas ?? []).filter((a) => !vistos.value.has(a.chave)))
const sugestoes = computed(() => painel.value?.sugestoes ?? [])

watch(
  [alertas, sugestoes],
  () => emit('avisos', alertas.value.filter((a) => a.gravidade === 'alta').length + (props.encerrada ? 0 : sugestoes.value.length)),
  { immediate: true }
)

const alertasConhecidos = new Set<string>()
watch(
  () => (painel.value?.alertas ?? []).filter((a) => a.gravidade === 'alta').map((a) => a.chave),
  (chaves) => {
    const novo = chaves.some((c) => !alertasConhecidos.has(c))
    chaves.forEach((c) => alertasConhecidos.add(c))
    if (novo) emit('alerta')
  }
)

let ultimaChave = ''
async function carregar(forcar = false) {
  const chave = JSON.stringify([props.consultaId, props.rascunho, props.versaoDocumentos])
  if (!forcar && chave === ultimaChave) return
  ultimaChave = chave
  try {
    const res = await ia.painel(props.consultaId, props.rascunho)
    painel.value = res.data
  } catch {
    // Sem painel a tela segue: a aba mostra que não conseguiu carregar.
    if (!painel.value) painel.value = null
  } finally {
    carregando.value = false
  }
}

let espera: ReturnType<typeof setTimeout> | null = null
watch(
  () => [props.consultaId, props.rascunho.join('|'), props.versaoDocumentos],
  () => {
    if (espera) clearTimeout(espera)
    espera = setTimeout(() => void carregar(), 600)
  }
)
onMounted(() => void carregar(true))
onBeforeUnmount(() => espera && clearTimeout(espera))

// O resumo é pedido uma vez, quando o médico abre a aba pela primeira vez.
let resumoPedido = false
watch(
  () => [props.visivel, ativa.value, carregando.value] as const,
  ([visivel, ligada, carregandoAgora]) => {
    if (!visivel || !ligada || carregandoAgora || resumoPedido || painel.value?.resumo) return
    resumoPedido = true
    void gerarResumo(false)
  },
  { immediate: true }
)

function falhou(e: any, padrao: string) {
  aviso.erro(mensagemErro(e, padrao))
}

async function gerarResumo(refazer: boolean) {
  if (ocupado.value) return
  ocupado.value = 'resumo'
  try {
    if (refazer) await props.antesDePedir()
    const res = await ia.resumo(props.consultaId, refazer)
    if (painel.value) painel.value.resumo = res.data
  } catch (e: any) {
    if (refazer) falhou(e, 'A IA não conseguiu fazer o resumo agora.')
  } finally {
    ocupado.value = ''
  }
}

async function sugerir() {
  if (ocupado.value) return
  ocupado.value = 'sugestoes'
  try {
    if (!(await props.antesDePedir())) return
    const res = await ia.sugestoes(props.consultaId)
    if (painel.value) painel.value.sugestoes = res.data.sugestoes
    if (!res.data.novas) aviso.info('A IA não encontrou nada a acrescentar a este registro.')
  } catch (e: any) {
    falhou(e, 'A IA não conseguiu sugerir agora.')
  } finally {
    ocupado.value = ''
  }
}

async function organizarTexto() {
  const t = texto.value.trim()
  if (t.length < 20 || ocupado.value) return
  ocupado.value = 'texto'
  try {
    if (!(await props.antesDePedir())) return
    const res = await ia.transcricao(props.consultaId, t, 'colado')
    if (painel.value) painel.value.sugestoes = res.data.sugestoes
    if (res.data.novas) {
      texto.value = ''
      textoAberto.value = false
    } else aviso.info('A IA não encontrou conteúdo clínico nesse texto.')
  } catch (e: any) {
    falhou(e, 'A IA não conseguiu organizar o texto agora.')
  } finally {
    ocupado.value = ''
  }
}

async function perguntar() {
  const p = pergunta.value.trim()
  if (p.length < 3 || ocupado.value) return
  ocupado.value = 'pergunta'
  try {
    await props.antesDePedir()
    const res = await ia.perguntar(props.consultaId, p)
    painel.value?.perguntas.push(res.data)
    pergunta.value = ''
  } catch (e: any) {
    falhou(e, 'A IA não conseguiu responder agora.')
  } finally {
    ocupado.value = ''
  }
}

const decidindo = ref<number | null>(null)
async function decidir(s: SugestaoIa, decisao: 'aceita' | 'ignorada') {
  if (decidindo.value) return
  decidindo.value = s.id
  try {
    // Primeiro escreve no bloco; só depois marca como aceita.
    if (decisao === 'aceita' && !props.aplicar(s)) return
    await ia.decidir(s.id, decisao)
    if (painel.value) painel.value.sugestoes = painel.value.sugestoes.filter((x) => x.id !== s.id)
    if (decisao === 'aceita') void props.antesDePedir()
  } catch (e: any) {
    falhou(e, 'Não foi possível registrar a decisão.')
    void carregar(true)
  } finally {
    decidindo.value = null
  }
}

function rotuloAceitar(s: SugestaoIa): string {
  if (s.tipo === 'cid') return 'Adicionar ao A'
  if (s.tipo === 'vitais') return 'Preencher os sinais vitais'
  if (s.tipo === 'orientacao') return 'Levar para o P'
  return `Inserir no ${s.bloco ?? 'P'}`
}
const quando = (iso: string) => new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
</script>

<template>
  <div class="lg:h-full lg:min-h-0 lg:overflow-y-auto space-y-3 pr-0.5">
    <p v-if="carregando" class="text-[13px] text-slate-600 px-1">Carregando…</p>
    <p v-else-if="!painel" class="card p-4 text-[13px] text-slate-700">
      Não foi possível carregar os alertas desta consulta.
      <button type="button" class="font-bold text-bula-700 hover:text-bula-800" @click="carregar(true)">Tentar de novo</button>
    </p>

    <template v-else>
      <!-- Alertas por regra fixa -->
      <section
        v-for="a in alertas"
        :key="a.chave"
        class="rounded-2xl border p-4 space-y-2"
        :class="a.gravidade === 'alta' ? 'border-amber-600 bg-amber-50' : 'border-slate-200 bg-white'"
        :role="a.gravidade === 'alta' ? 'alert' : undefined"
      >
        <h2 class="text-[14px] font-extrabold" :class="a.gravidade === 'alta' ? 'text-amber-900' : 'text-slate-900'">{{ a.titulo }}</h2>
        <p class="text-[13px] leading-snug" :class="a.gravidade === 'alta' ? 'text-amber-950' : 'text-slate-700'">{{ a.texto }}</p>
        <div class="flex gap-2">
          <button v-if="a.acao === 'receita'" type="button" class="botao bg-amber-800 text-white hover:bg-amber-900" @click="emit('abrirReceita')">Abrir a receita</button>
          <button type="button" class="botao border border-slate-300 bg-white text-slate-700 hover:bg-slate-50" @click="vistos = new Set([...vistos, a.chave])">Já vi</button>
        </div>
      </section>

      <!-- IA desligada -->
      <section v-if="!ativa" class="card p-4 space-y-1.5">
        <h2 class="section-title">IA ainda não ligada</h2>
        <p class="text-[13px] leading-snug text-slate-600">
          Os alertas de alergia na receita já funcionam, porque são regra fixa. O resumo do paciente, as sugestões para o registro e as perguntas entram quando a IA for ligada neste servidor.
        </p>
      </section>

      <template v-else>
        <p class="flex items-center gap-2 text-[12.5px] text-slate-700 px-1">
          <span class="selo">IA</span>
          <span class="flex-1">Insights para <strong>{{ especialidade || 'especialidade não informada' }}</strong></span>
          <NuxtLink to="/configuracoes#especialidade" class="font-bold text-bula-700 hover:text-bula-800">Trocar</NuxtLink>
        </p>

        <!-- Antes de começar -->
        <section class="card p-4 space-y-2">
          <div class="flex items-center gap-2">
            <span class="selo">IA</span>
            <h2 class="text-[14px] font-extrabold text-slate-900 flex-1">Antes de começar</h2>
            <button v-if="painel.resumo" type="button" class="text-[12.5px] font-bold text-slate-600 hover:text-slate-900" :disabled="!!ocupado" @click="gerarResumo(true)">Refazer</button>
          </div>
          <p v-if="ocupado === 'resumo'" class="text-[13px] text-slate-600">Lendo o histórico…</p>
          <template v-else-if="painel.resumo">
            <p class="text-[13px] leading-relaxed text-slate-800">{{ painel.resumo.resumo }}</p>
            <template v-if="painel.resumo.pontos.length">
              <button type="button" class="text-[12.5px] font-bold text-bula-700 hover:text-bula-800" :aria-expanded="fontesAbertas" @click="fontesAbertas = !fontesAbertas">
                {{ fontesAbertas ? 'Esconder as fontes' : 'Ver de onde veio cada dado' }}
              </button>
              <ul v-if="fontesAbertas" class="space-y-1.5">
                <li v-for="(p, i) in painel.resumo.pontos" :key="i" class="text-[12.5px] leading-snug text-slate-800">
                  {{ p.texto }} <span class="text-slate-600 font-semibold">({{ p.fonte }})</span>
                </li>
              </ul>
            </template>
          </template>
          <button v-else type="button" class="botao bg-marinho-900 text-white hover:bg-marinho-800" :disabled="!!ocupado" @click="gerarResumo(true)">Resumir o histórico</button>
        </section>

        <!-- Sugestões -->
        <section class="card p-4 space-y-2.5">
          <div class="flex items-center gap-2">
            <span class="selo">IA</span>
            <h2 class="text-[14px] font-extrabold text-slate-900 flex-1">Sugestões para este registro</h2>
          </div>
          <div v-for="s in sugestoes" :key="s.id" class="rounded-xl border border-marinho-100 bg-[#eef2fb] px-3 py-2.5">
            <p class="text-[13px] font-bold text-slate-900">{{ s.titulo }}<span v-if="s.tipo === 'cid' && s.dados?.code" class="font-extrabold"> · {{ s.dados.code }} {{ s.dados.description }}</span></p>
            <p class="text-[13px] leading-snug text-slate-800 whitespace-pre-wrap mt-0.5">{{ s.texto }}</p>
            <div class="flex gap-2 mt-2">
              <button type="button" class="botao bg-marinho-900 text-white hover:bg-marinho-800" :disabled="decidindo === s.id || encerrada" @click="decidir(s, 'aceita')">{{ rotuloAceitar(s) }}</button>
              <button type="button" class="botao border border-slate-300 bg-white text-slate-700 hover:bg-slate-50" :disabled="decidindo === s.id" @click="decidir(s, 'ignorada')">Ignorar</button>
            </div>
          </div>
          <p v-if="encerrada" class="text-[12.5px] text-slate-600">Consulta encerrada: o prontuário não recebe mais sugestões.</p>
          <template v-else>
            <button type="button" class="botao w-full bg-marinho-900 text-white hover:bg-marinho-800" :disabled="!!ocupado" @click="sugerir">
              {{ ocupado === 'sugestoes' ? 'Lendo o registro…' : sugestoes.length ? 'Sugerir de novo' : 'Sugerir para este registro' }}
            </button>
            <button type="button" class="text-[12.5px] font-bold text-bula-700 hover:text-bula-800" :aria-expanded="textoAberto" @click="textoAberto = !textoAberto">
              {{ textoAberto ? 'Fechar o texto da consulta' : 'Preencher a partir de um texto ditado ou colado' }}
            </button>
            <form v-if="textoAberto" class="space-y-2" @submit.prevent="organizarTexto">
              <textarea v-model="texto" rows="5" maxlength="30000" class="input resize-none text-[13.5px] leading-snug" placeholder="Dite ou cole o que foi dito na consulta. A IA separa em S, O, A e P, e você aceita bloco a bloco." aria-label="Texto da consulta" />
              <button type="submit" class="botao w-full bg-marinho-900 text-white hover:bg-marinho-800" :disabled="!!ocupado || texto.trim().length < 20">
                {{ ocupado === 'texto' ? 'Organizando…' : 'Organizar no SOAP' }}
              </button>
              <p class="text-[11.5px] leading-snug text-slate-600">O texto não fica guardado: fica só o que você aceitar.</p>
            </form>
          </template>
        </section>

        <!-- Perguntas -->
        <section class="card p-4 space-y-2.5">
          <div v-for="(p, i) in painel.perguntas" :key="p.id ?? `n${i}`" class="space-y-1">
            <p class="text-[12.5px] font-bold text-slate-900">{{ p.pergunta }} <span class="font-medium text-slate-600">{{ quando(p.em) }}</span></p>
            <p class="text-[13px] leading-relaxed text-slate-800 whitespace-pre-wrap">{{ p.resposta }}</p>
            <p v-if="p.fontes?.length" class="text-[12px] text-slate-600">Fontes: {{ p.fontes.join(', ') }}</p>
          </div>
          <form class="flex gap-2" @submit.prevent="perguntar">
            <input v-model="pergunta" type="text" maxlength="600" placeholder="Pergunte sobre este paciente" aria-label="Perguntar à IA sobre este paciente" class="input !py-2 text-[14px]" />
            <button type="submit" class="botao bg-marinho-900 text-white hover:bg-marinho-800 shrink-0" :disabled="!!ocupado || pergunta.trim().length < 3">{{ ocupado === 'pergunta' ? '…' : 'Enviar' }}</button>
          </form>
          <p class="text-[11.5px] leading-snug text-slate-600">
            A IA sugere e você decide. Ela recebe idade, sexo e o conteúdo clínico desta ficha, sem nome, CPF nem contato. Só entra no prontuário o que você aceitar.
          </p>
        </section>
      </template>
    </template>
  </div>
</template>

<style scoped>
.botao {
  @apply inline-flex items-center justify-center h-9 px-3 rounded-lg text-[12.5px] font-bold transition-colors disabled:opacity-50 disabled:cursor-not-allowed;
}
.selo {
  @apply shrink-0 rounded-md border-[1.5px] border-marinho-900 px-1.5 py-px text-[10.5px] font-extrabold tracking-wide text-marinho-900;
}
</style>
