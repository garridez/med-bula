<script setup lang="ts">
import type { UnwrapNestedRefs } from 'vue'
import { useIa, type PainelIa, type PreferenciasIa, type SugestaoIa } from '~/composables/useIa'
import { escutaDisponivel, type useEscuta } from '~/composables/useEscuta'
import { mensagemErro } from '~/utils/erros'

/**
 * Aba da IA no atendimento.
 *
 * - Alertas (alergia na receita, exame pedido antes) são regra fixa: aparecem
 *   mesmo com a IA desligada.
 * - Resumo, sugestões, escuta pelo microfone, texto ditado e perguntas usam o
 *   modelo de linguagem.
 *   Com o SOAP automático ligado, o que a escuta entende vai direto para os
 *   blocos (a tela da consulta escreve); desligado, o médico aceita bloco a
 *   bloco. Nada é finalizado sem o médico.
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
  /** Escuta pelo microfone. Mora na tela da consulta, para não cair quando esta aba some. */
  escuta: UnwrapNestedRefs<ReturnType<typeof useEscuta>>
  /** Encerra a escuta e manda o que foi ouvido virar sugestão por bloco. */
  organizarEscuta: () => Promise<number>
  organizandoEscuta: boolean
  /** Hora da última organização feita durante a escuta (SOAP se formando). */
  soapAtualizadoEm?: string | null
  /** Muda quando a tela gravou sugestões novas por fora deste painel. */
  versaoIa: number
  /** A escuta escreve direto nos blocos (escolha do médico, guardada no navegador). */
  soapAutomatico: boolean
  /** Escolhas do médico guardadas na conta (valem em qualquer computador). */
  preferencias?: PreferenciasIa
  /** O dono da plataforma mantém ligada a anotação de assuntos. */
  ganchosDisponiveis?: boolean
}>()
const emit = defineEmits<{
  avisos: [total: number]
  /** Apareceu um alerta de segurança novo: a tela traz a aba para a frente. */
  alerta: []
  abrirReceita: []
  soapAutomatico: [ligar: boolean]
  escutaAutomatica: [ligar: boolean]
  ganchos: [ligar: boolean]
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
watch(
  () => props.versaoIa,
  () => void carregar(true)
)

// ---- Escuta pelo microfone ----
const podeOuvir = ref(true)
onMounted(() => (podeOuvir.value = escutaDisponivel()))

// Modo contingência: escuta gravada sem conexão, que vira texto quando a conexão volta.
const contingencia = useContingencia()
const semConexao = computed(() => contingencia.estado.value === 'contingencia')
// IA deste computador (med.bula Local): sem conexão, transcreve e organiza aqui.
const iaLocal = useIaLocal()
const escutaAqui = computed(() => semConexao.value && iaLocal.prontaTranscricao.value)
const textoAqui = computed(() => semConexao.value && iaLocal.prontaTexto.value)
const escutaGuardada = ref<{ textos: string[]; perdidos: number; aguardando: number; aguardandoAqui?: number }>({ textos: [], perdidos: 0, aguardando: 0 })
async function lerEscutaGuardada() {
  if (!props.consultaId) return
  escutaGuardada.value = await contingencia.textosDaEscuta(props.consultaId)
  props.escuta.restaurar(escutaGuardada.value.textos)
}
onMounted(() => void lerEscutaGuardada())
function descartarSobra() {
  props.escuta.limpar()
  void contingencia.esquecerTextosDaEscuta(props.consultaId)
  escutaGuardada.value = { textos: [], perdidos: 0, aguardando: 0 }
}
watch([() => contingencia.estado.value, () => contingencia.versaoEscuta.value], () => void lerEscutaGuardada())
watch(() => props.escuta.estado, (e) => e === 'parada' && void lerEscutaGuardada())
const escutaRestante = computed(() => painel.value?.ia.escutaRestanteMin ?? null)
const relogioEscuta = computed(() => {
  const s = Math.floor(props.escuta.segundos)
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
})
// O cartão mostra o fim da conversa: o texto firme e, mais claro, a fala que ainda está sendo entendida.
const trechoFirme = computed(() => {
  const t = props.escuta.linhas.join(' ')
  const cabe = Math.max(60, 260 - props.escuta.provisorio.length)
  return t.length > cabe ? `…${t.slice(-cabe)}` : t
})
const trechoOuvido = computed(() => `${trechoFirme.value} ${props.escuta.provisorio}`.trim())
const duvidas = computed(() => sugestoes.value.filter((s) => s.tipo === 'duvida'))
const propostas = computed(() => sugestoes.value.filter((s) => s.tipo !== 'duvida'))
const sobrouTexto = computed(() => props.escuta.estado === 'parada' && props.escuta.texto.trim().length >= 20)

async function ouvir() {
  await props.escuta.iniciar(true)
}
async function descartarEscuta() {
  await props.escuta.descartar()
}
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

        <!-- Ouvir a consulta -->
        <section v-if="!encerrada" class="card p-4 space-y-2.5" aria-label="Ouvir a consulta" data-escuta>
          <div class="flex items-center gap-2">
            <span class="selo">IA</span>
            <h2 class="text-[14px] font-extrabold text-slate-900 flex-1">Ouvir a consulta</h2>
            <span v-if="escuta.ativa" class="flex items-center gap-1.5 text-[12.5px] font-bold tabular-nums" :class="escuta.estado === 'ouvindo' ? 'text-red-700' : 'text-slate-600'" data-escuta-estado :data-estado="escuta.estado" :data-modo="escuta.modo">
              <span class="w-2 h-2 rounded-full" :class="escuta.estado === 'ouvindo' ? 'bg-red-600 animate-pulse' : 'bg-slate-400'" aria-hidden="true" />
              {{ escuta.estado === 'ouvindo' ? (escuta.modo === 'vivo' ? 'Ao vivo' : 'Ouvindo') : 'Em pausa' }} · {{ relogioEscuta }}
            </span>
          </div>

          <p v-if="!podeOuvir" class="text-[13px] leading-snug text-slate-700">Este navegador não grava áudio. Use o Chrome ou o Edge atualizado.</p>

          <!-- Organizando o que foi ouvido -->
          <p v-else-if="organizandoEscuta || escuta.estado === 'encerrando'" class="text-[13px] text-slate-700" role="status">Organizando no SOAP o que foi ouvido…</p>

          <!-- Ligada -->
          <template v-else-if="escuta.ativa">
            <div class="h-1.5 rounded-full bg-slate-200 overflow-hidden" aria-hidden="true">
              <div class="h-full rounded-full bg-red-600 transition-[width] duration-100" :style="{ width: `${Math.round(escuta.nivel * 100)}%` }" />
            </div>
            <p v-if="trechoOuvido" class="text-[12.5px] leading-snug text-slate-800 max-h-[4.6rem] overflow-hidden" data-escuta-texto>
              {{ trechoFirme }} <span v-if="escuta.provisorio" class="text-slate-500" data-escuta-provisorio>{{ escuta.provisorio }}</span>
            </p>
            <p v-else class="text-[12.5px] leading-snug text-slate-600">
              {{ escuta.modo === 'vivo' ? 'O texto aparece aqui enquanto vocês conversam.' : 'O texto aparece aqui a cada pausa da conversa.' }}
            </p>
            <p v-if="escuta.soapAoVivo" class="text-[12px] leading-snug text-slate-600" data-soap-ao-vivo>
              <template v-if="soapAutomatico">{{ soapAtualizadoEm ? `SOAP preenchido às ${soapAtualizadoEm}. Continua se completando enquanto vocês conversam.` : 'O SOAP vai sendo preenchido nos blocos enquanto vocês conversam, a cada frase nova.' }}</template>
              <template v-else>{{ soapAtualizadoEm ? `SOAP atualizado às ${soapAtualizadoEm}. As sugestões abaixo vão se completando.` : 'O SOAP vai se formando nas sugestões abaixo durante a consulta.' }}</template>
            </p>
            <p v-if="escuta.aviso" class="text-[12px] leading-snug text-amber-800" data-escuta-aviso>{{ escuta.aviso }}</p>
            <label class="flex items-center gap-2.5 cursor-pointer select-none" data-soap-automatico>
              <button
                type="button"
                role="switch"
                :aria-checked="soapAutomatico"
                class="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors"
                :class="soapAutomatico ? 'bg-marinho-900' : 'bg-slate-300'"
                @click="emit('soapAutomatico', !soapAutomatico)"
              >
                <span class="inline-block h-4 w-4 rounded-full bg-white shadow transition-transform" :class="soapAutomatico ? 'translate-x-[18px]' : 'translate-x-0.5'" />
              </button>
              <span class="text-[12.5px] leading-snug text-slate-800">Preencher o SOAP sozinho</span>
            </label>
            <p v-if="escuta.ouvindoChamada" class="text-[12px] leading-snug text-slate-600" data-escuta-chamada>Ouvindo a chamada de vídeo: a sua voz e a do paciente.</p>
            <label v-if="escuta.microfones.length > 1 && !escuta.ouvindoChamada" class="block">
              <span class="sr-only">Microfone</span>
              <select class="input !py-1.5 text-[13px]" :value="escuta.microfoneId" @change="escuta.trocarMicrofone(($event.target as HTMLSelectElement).value)">
                <option v-for="m in escuta.microfones" :key="m.id" :value="m.id">{{ m.nome }}</option>
              </select>
            </label>
            <div class="flex gap-2">
              <button v-if="escuta.estado === 'ouvindo'" type="button" class="botao border border-slate-300 bg-white text-slate-700 hover:bg-slate-50" @click="escuta.pausar()">Pausar</button>
              <button v-else type="button" class="botao border border-slate-300 bg-white text-slate-700 hover:bg-slate-50" @click="escuta.retomar()">Retomar</button>
              <button type="button" class="botao flex-1 bg-marinho-900 text-white hover:bg-marinho-800" @click="organizarEscuta()">Encerrar e organizar no SOAP</button>
            </div>
            <button type="button" class="text-[12.5px] font-bold text-slate-600 hover:text-slate-900" @click="descartarEscuta">Parar e descartar o que foi ouvido</button>
            <p v-if="escuta.trechosPerdidos" class="text-[12px] leading-snug text-amber-800" data-escuta-perdidos>
              {{ escuta.trechosPerdidos === 1 ? '1 trecho não foi entendido' : `${escuta.trechosPerdidos} trechos não foram entendidos` }} por falha de conexão ou da IA. Confira o registro.
            </p>
          </template>

          <!-- Parou, mas o texto ainda não virou sugestão -->
          <template v-else-if="sobrouTexto">
            <p class="text-[13px] leading-snug text-slate-800">
              {{ escutaGuardada.textos.length ? 'A escuta gravada sem conexão virou texto e ainda não virou sugestão.' : 'O que foi ouvido ainda não virou sugestão.' }}
            </p>
            <p class="text-[12.5px] leading-snug text-slate-700 max-h-[4.6rem] overflow-hidden" data-escuta-sobra>{{ trechoOuvido }}</p>
            <div class="flex gap-2">
              <button type="button" class="botao flex-1 bg-marinho-900 text-white hover:bg-marinho-800" @click="organizarEscuta()">Organizar no SOAP</button>
              <button type="button" class="botao border border-slate-300 bg-white text-slate-700 hover:bg-slate-50" @click="descartarSobra">Descartar</button>
            </div>
          </template>

          <!-- Desligada -->
          <template v-else>
            <p class="text-[13px] leading-snug text-slate-700">
              {{ escuta.ouvindoChamada ? 'A IA ouve a chamada de vídeo (você e o paciente)' : 'O microfone da sala ouve a conversa' }}
              {{ soapAutomatico ? 'e preenche S, O, A e P enquanto vocês conversam. Você revisa antes de finalizar.' : 'e separa em S, O, A e P. Você aceita bloco a bloco.' }}
            </p>
            <label class="flex items-center gap-2.5 cursor-pointer select-none" data-soap-automatico>
              <button
                type="button"
                role="switch"
                :aria-checked="soapAutomatico"
                class="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors"
                :class="soapAutomatico ? 'bg-marinho-900' : 'bg-slate-300'"
                @click="emit('soapAutomatico', !soapAutomatico)"
              >
                <span class="inline-block h-4 w-4 rounded-full bg-white shadow transition-transform" :class="soapAutomatico ? 'translate-x-[18px]' : 'translate-x-0.5'" />
              </button>
              <span class="text-[12.5px] leading-snug text-slate-800">Preencher o SOAP sozinho</span>
            </label>
            <button
              type="button"
              class="botao w-full bg-marinho-900 text-white hover:bg-marinho-800"
              :disabled="escuta.estado === 'pedindo' || escutaRestante === 0"
              data-ouvir-painel
              @click="ouvir"
            >
              <svg class="w-4 h-4 mr-1.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></svg>
              {{ escuta.estado === 'pedindo' ? 'Abrindo o microfone…' : 'Ouvir com IA' }}
            </button>
            <p v-if="escutaRestante === 0" class="text-[12px] leading-snug text-amber-800">O limite de escuta de hoje foi atingido.</p>
            <p v-else-if="escutaRestante !== null && escutaRestante < 30" class="text-[12px] leading-snug text-slate-600">Restam {{ escutaRestante }} min de escuta hoje.</p>
            <p class="text-[11.5px] leading-snug text-slate-600">
              <template v-if="escutaAqui">
                <span data-termo-local>Avise o paciente de que a consulta é transcrita por IA. Sem conexão, a IA instalada neste computador transforma a fala em texto aqui mesmo: o áudio não sai do computador e é apagado assim que vira texto.</span>
              </template>
              <template v-else-if="semConexao">
                Avise o paciente de que a consulta é transcrita por IA. Sem conexão, o áudio fica guardado neste computador, cifrado, só até virar texto, e é apagado em seguida.
              </template>
              <template v-else>
                {{ escuta.ouvindoChamada ? 'Na teleconsulta, o paciente aceita a transcrição no termo da sala.' : 'Avise o paciente de que a consulta é transcrita por IA.' }} O áudio vai para a OpenAI só para virar texto. O med.bula não guarda o áudio nem a conversa: fica o que entra no registro.
              </template>
            </p>
            <p v-if="escutaGuardada.aguardando" class="text-[12px] leading-snug text-amber-800" data-escuta-guardada>
              {{ escutaGuardada.aguardando }} {{ escutaGuardada.aguardando === 1 ? 'trecho gravado' : 'trechos gravados' }} sem conexão {{ escutaGuardada.aguardando === 1 ? 'vira' : 'viram' }} texto {{ escutaGuardada.aguardandoAqui ? 'quando a IA deste computador voltar' : 'quando a conexão voltar' }}.
            </p>
            <p v-if="escutaGuardada.perdidos" class="text-[12px] leading-snug text-slate-600">
              {{ escutaGuardada.perdidos }} {{ escutaGuardada.perdidos === 1 ? 'trecho gravado sem conexão não pôde' : 'trechos gravados sem conexão não puderam' }} virar texto.
            </p>
          </template>
          <p v-if="escuta.erro" class="text-[12.5px] leading-snug font-semibold text-red-700" role="alert">{{ escuta.erro }}</p>

          <!-- Escolhas do médico: valem para as próximas consultas -->
          <div v-if="podeOuvir && preferencias" class="pt-2.5 border-t border-slate-200 space-y-2" data-preferencias-ia>
            <label class="flex items-start gap-2.5 cursor-pointer select-none">
              <button
                type="button"
                role="switch"
                :aria-checked="preferencias.escutaAutomatica === true"
                class="relative mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors"
                :class="preferencias.escutaAutomatica === true ? 'bg-marinho-900' : 'bg-slate-300'"
                data-escuta-automatica
                @click="emit('escutaAutomatica', preferencias.escutaAutomatica !== true)"
              >
                <span class="inline-block h-4 w-4 rounded-full bg-white shadow transition-transform" :class="preferencias.escutaAutomatica === true ? 'translate-x-[18px]' : 'translate-x-0.5'" />
              </button>
              <span class="text-[12.5px] leading-snug text-slate-800">
                Ouvir toda consulta presencial ao iniciar
                <span class="block text-[11.5px] text-slate-600">Liga sozinha quando o atendimento começa. Avisar o paciente continua com você.</span>
              </span>
            </label>
            <label v-if="ganchosDisponiveis" class="flex items-start gap-2.5 cursor-pointer select-none">
              <button
                type="button"
                role="switch"
                :aria-checked="preferencias.ganchos"
                class="relative mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors"
                :class="preferencias.ganchos ? 'bg-marinho-900' : 'bg-slate-300'"
                data-pref-ganchos
                @click="emit('ganchos', !preferencias.ganchos)"
              >
                <span class="inline-block h-4 w-4 rounded-full bg-white shadow transition-transform" :class="preferencias.ganchos ? 'translate-x-[18px]' : 'translate-x-0.5'" />
              </button>
              <span class="text-[12.5px] leading-snug text-slate-800">
                Anotar assuntos para retomar a conversa
                <span class="block text-[11.5px] text-slate-600">Time, lazer, família, trabalho. Nunca saúde, religião, política ou dinheiro. Você aprova cada um.</span>
              </span>
            </label>
          </div>
        </section>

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
          <p v-if="textoAqui" class="text-[12.5px] leading-snug text-slate-600" data-ia-local-aviso>
            Sem conexão: quem sugere é a IA deste computador, que erra mais. Confira cada sugestão; nenhuma entra sozinha no registro.
          </p>
          <!-- Pontos que a IA não conseguiu atribuir com segurança -->
          <div v-for="d in duvidas" :key="d.id" class="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2.5" data-duvida>
            <p class="text-[13px] font-bold text-amber-900">Conferir com o paciente<span v-if="d.onde === 'computador'" class="ml-1.5 align-middle selo-local">IA deste computador</span></p>
            <p class="text-[13px] leading-snug text-amber-950 mt-0.5">{{ d.texto }}</p>
            <button type="button" class="botao mt-2 border border-amber-400 bg-white text-amber-900 hover:bg-amber-100" :disabled="decidindo === d.id" @click="decidir(d, 'ignorada')">Já conferi</button>
          </div>
          <div v-for="s in propostas" :key="s.id" class="rounded-xl border border-marinho-100 bg-[#eef2fb] px-3 py-2.5" :data-sugestao-local="s.onde === 'computador' ? '' : undefined">
            <p v-if="s.onde === 'computador'" class="mb-1"><span class="selo-local">IA deste computador</span></p>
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
.selo-local {
  @apply inline-block rounded-md bg-amber-100 px-1.5 py-px text-[11px] font-bold text-amber-900;
}
</style>
