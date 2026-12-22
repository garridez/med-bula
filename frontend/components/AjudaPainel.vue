<script setup lang="ts">
import { useAuthStore } from '~/stores/auth'
import {
  useAjuda,
  usePainelAjuda,
  mailtoSuporte,
  telaAtual,
  tempoCurto,
  capaDoVideo,
  EMAIL_SUPORTE,
  type ArtigoAjuda,
  type CategoriaAjuda,
  type ItemContaAjuda,
  type MensagemChat,
} from '~/composables/useAjuda'
import { useCantoDireito } from '~/composables/useCantoDireito'
import { sugestoesPara, nomeDaTela } from '~/utils/ajuda'
import AjudaArtigo from '~/components/AjudaArtigo.vue'
import AjudaVideo from '~/components/AjudaVideo.vue'
import AjudaCartaoVideo from '~/components/AjudaCartaoVideo.vue'
import AjudaBotao from '~/components/AjudaBotao.vue'

/**
 * Suporte do med.bula: o botão "Suporte" no canto e a janela que ele abre,
 * uma só no app. Abas Início (situação da conta e o que ajuda nesta tela),
 * Conversa (a IA responde com os artigos, a conta e o vídeo já no passo) e
 * Vídeos. Por cima delas abrem o artigo, o vídeo com os trechos e o "Falar
 * com a equipe". A janela não tira a pessoa da tela: dá para seguir o passo
 * com a consulta aberta. A conversa segue enquanto ela navega.
 */
const auth = useAuthStore()
const route = useRoute()
const ajuda = useAjuda()
const { aberto, vista, aba, artigoAberto, videoAberto, equipeDe, mensagens, rascunho, fechar, irPara } = usePainelAjuda()
const { ocupado } = useCantoDireito()

const indice = useState<ArtigoAjuda[] | null>('ajuda-indice', () => null)
const categorias = useState<CategoriaAjuda[]>('ajuda-categorias', () => [])
const contaItens = useState<ItemContaAjuda[] | null>('ajuda-conta', () => null)
let contaLidaEm = 0
const enviando = ref(false)
const campo = ref<HTMLTextAreaElement | null>(null)
const lista = ref<HTMLElement | null>(null)
const relato = ref('')
const equipeEnviada = ref(false)
const copiado = ref(false)
const videoUtil = ref<Record<string, boolean>>({})

// Telas sem login (paciente, sala, landing) e troca de senha: sem suporte.
const PUBLICAS = ['/login', '/r/', '/rede/convite', '/rede/sair', '/rede/oferta', '/medico-online', '/sala', '/privacidade', '/termos', '/trocar-senha']
const disponivel = computed(
  () =>
    auth.isAuthenticated &&
    !auth.isSuperAdmin &&
    !auth.user?.senhaTemporaria &&
    route.path !== '/' &&
    !PUBLICAS.some((p) => route.path.startsWith(p))
)
watch(disponivel, (d) => {
  if (!d) fechar()
})

// ---------------------------------------------------------------- posição

const largura = ref(1440)
const altura = ref(900)
function medirJanela() {
  largura.value = window.innerWidth
  altura.value = window.innerHeight
}
onMounted(() => {
  medirJanela()
  window.addEventListener('resize', medirJanela)
})
onBeforeUnmount(() => window.removeEventListener('resize', medirJanela))
const desktop = computed(() => largura.value >= 640)
/** Na consulta o botão fica no cabeçalho (o canto é do prontuário e da IA): a janela desce até o pé. */
const noTopo = computed(() => route.path.startsWith('/consulta/'))
const baseBotao = computed(() => (desktop.value ? 24 : 16))
const bottomBotao = computed(() => Math.max(baseBotao.value, ocupado.value ? ocupado.value + 12 : 0))
/** Pouca altura acima do que ocupa o canto: a janela desce até o pé e cobre o canto. */
const janelaNoPe = computed(() => noTopo.value || altura.value - 16 - (bottomBotao.value + 72) < 420)
const estiloJanela = computed(() => (desktop.value ? { bottom: `${janelaNoPe.value ? 24 : bottomBotao.value + 72}px` } : undefined))

// ---------------------------------------------------------------- dados

const porSlug = computed(() => new Map((indice.value ?? []).map((a) => [a.slug, a])))
const sugestoes = computed(() => {
  const daTela = sugestoesPara(route.path).map((s) => porSlug.value.get(s)).filter(Boolean) as ArtigoAjuda[]
  return (daTela.length ? daTela : (indice.value ?? []).slice(0, 4)).slice(0, 3)
})
const tituloSugestoes = computed(() => {
  const n = nomeDaTela(route.path)
  return sugestoesPara(route.path).length && n ? `Para esta tela: ${n}` : 'Para começar'
})
const videosPorCategoria = computed(() => {
  const comVideo = (indice.value ?? []).filter((a) => a.temVideo)
  return categorias.value
    .map((c) => ({ ...c, artigos: comVideo.filter((a) => a.categoria === c.id) }))
    .filter((c) => c.artigos.length)
})
const nome = computed(() => {
  const p = String(auth.user?.fullName ?? '').trim().split(/\s+/)
  if (!p[0]) return ''
  return /^dra?\.?$/i.test(p[0]) && p[1] ? `${p[0]} ${p[1]}` : p[0]
})

async function carregarIndice() {
  if (indice.value) return
  try {
    const r = (await ajuda.indice()).data
    indice.value = r.artigos
    categorias.value = r.categorias
  } catch {
    indice.value = []
  }
}
async function carregarConta() {
  if (contaItens.value && Date.now() - contaLidaEm < 60_000) return
  try {
    contaItens.value = (await ajuda.conta()).data.itens
    contaLidaEm = Date.now()
  } catch {
    contaItens.value = contaItens.value ?? []
  }
}

watch(
  aberto,
  async (a) => {
    if (!a) return
    carregarIndice()
    carregarConta()
    await nextTick()
    if (vista.value === 'inicio' || vista.value === 'conversa') campo.value?.focus()
  },
  { immediate: true }
)

// ---------------------------------------------------------------- navegação

const vistaPorCima = computed(() => vista.value === 'artigo' || vista.value === 'video' || vista.value === 'equipe')
const tituloPorCima = computed(() => {
  if (vista.value === 'equipe') return 'Falar com a equipe'
  if (vista.value === 'video') return porSlug.value.get(videoAberto.value?.slug ?? '')?.titulo ?? 'Vídeo'
  return 'Artigo'
})
const videoArtigo = computed(() => porSlug.value.get(videoAberto.value?.slug ?? '') ?? null)

function abrirArtigo(slug: string) {
  artigoAberto.value = slug
  vista.value = 'artigo'
}
function abrirVideo(slug: string, inicio = 0) {
  videoAberto.value = { slug, inicio }
  vista.value = 'video'
}
/** Sugestão: com vídeo, abre o vídeo; sem, o artigo. */
function abrirSugestao(a: ArtigoAjuda) {
  if (a.temVideo) abrirVideo(a.slug)
  else abrirArtigo(a.slug)
}
function abrirEquipe(perguntaId: number | null) {
  equipeDe.value = perguntaId
  relato.value = ''
  equipeEnviada.value = false
  vista.value = 'equipe'
}
function voltar() {
  irPara(aba.value === 'conversa' && !mensagens.value.length ? 'inicio' : aba.value)
  nextTick(() => campo.value?.focus())
}
function trocarAba(a: 'inicio' | 'conversa' | 'videos') {
  irPara(a)
  if (a !== 'videos') nextTick(() => campo.value?.focus())
}
function novaConversa() {
  mensagens.value = []
  irPara('inicio')
  nextTick(() => campo.value?.focus())
}

// ---------------------------------------------------------------- conversa

async function rolarParaOFim() {
  await nextTick()
  lista.value?.scrollTo({ top: lista.value.scrollHeight, behavior: 'smooth' })
}

async function perguntar() {
  const texto = rascunho.value.trim()
  if (texto.length < 2 || enviando.value) return
  // As três últimas trocas vão junto, para a ajuda entender "e no atestado?".
  const historico = mensagens.value
    .filter((m) => m.de === 'ajuda' && m.resposta)
    .slice(-3)
    .map((m) => {
      const i = mensagens.value.indexOf(m)
      return { pergunta: mensagens.value[i - 1]?.texto ?? '', resposta: m.texto }
    })
    .filter((h) => h.pergunta)
  mensagens.value.push({ de: 'pessoa', texto })
  rascunho.value = ''
  irPara('conversa')
  enviando.value = true
  rolarParaOFim()
  try {
    const r = await ajuda.perguntar(texto, telaAtual(route.path), historico)
    mensagens.value.push({ de: 'ajuda', texto: r.data.resposta, resposta: r.data })
  } catch (e: any) {
    const limite = e?.response?.status === 429
    mensagens.value.push({
      de: 'ajuda',
      erro: true,
      texto: limite
        ? e?.data?.error || 'Você fez muitas perguntas seguidas. Use a central de ajuda ou fale com a equipe.'
        : 'Não consegui responder agora. Tente de novo em instantes ou procure na central de ajuda.',
    })
  } finally {
    enviando.value = false
    rolarParaOFim()
    nextTick(() => campo.value?.focus())
  }
}

function teclado(ev: KeyboardEvent) {
  if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
    ev.preventDefault()
    perguntar()
  }
}

async function avaliar(m: MensagemChat, util: boolean) {
  m.util = util
  if (!m.resposta) return
  try {
    await ajuda.avaliarPergunta(m.resposta.id, util)
  } catch {
    /* só sinal */
  }
}

async function avaliarVideo(slug: string, util: boolean) {
  videoUtil.value = { ...videoUtil.value, [slug]: util }
  try {
    await ajuda.avaliarArtigo(slug, util, undefined, telaAtual(route.path))
  } catch {
    /* só sinal */
  }
}

/** Artigos citados (o do vídeo também: o cartão leva ao vídeo, o botão ao texto). */
function citados(m: MensagemChat): ArtigoAjuda[] {
  return m.resposta?.artigos ?? []
}

const ABAS = [
  ['inicio', 'Início'],
  ['conversa', 'Conversa'],
  ['videos', 'Vídeos'],
] as const

// ---------------------------------------------------------------- equipe

const perguntaDaEquipe = computed(() => {
  if (equipeDe.value == null) return null
  const i = mensagens.value.findIndex((m) => m.resposta?.id === equipeDe.value)
  return i > 0 ? mensagens.value[i - 1].texto : null
})
const assuntoEquipe = computed(() => (equipeDe.value != null ? `Ajuda do med.bula: pergunta nº ${equipeDe.value}` : 'Ajuda do med.bula'))

/** Sem pergunta (veio do Início): o e-mail é montado aqui, com o relato, a tela e a conta. */
function corpoSemPergunta(): string {
  const conta = contaItens.value ?? []
  return [
    'Olá, equipe do med.bula.',
    '',
    relato.value.trim() ? `O que aconteceu: ${relato.value.trim()}` : null,
    relato.value.trim() ? '' : null,
    conta.length ? 'Situação da conta:' : null,
    ...conta.map((i) => `- ${i.rotulo}: ${i.valor}`),
    conta.length ? '' : null,
    '---',
    `Nome: ${auth.user?.fullName ?? ''}`,
    `E-mail da conta: ${auth.user?.email ?? ''}`,
    `Tela: ${telaAtual(route.path)}`,
  ]
    .filter((l) => l !== null)
    .join('\n')
}

async function emailDaEquipe() {
  if (equipeDe.value == null) return { email: EMAIL_SUPORTE, assunto: assuntoEquipe.value, corpo: corpoSemPergunta() }
  try {
    return (await ajuda.suporte(equipeDe.value, relato.value.trim() || undefined)).data
  } catch {
    return { email: EMAIL_SUPORTE, assunto: assuntoEquipe.value, corpo: corpoSemPergunta() }
  }
}

async function enviarEquipe() {
  const e = await emailDaEquipe()
  equipeEnviada.value = true
  window.location.href = mailtoSuporte(e)
}

async function copiarEquipe() {
  const e = await emailDaEquipe()
  equipeEnviada.value = true
  try {
    await navigator.clipboard.writeText(`Para: ${e.email}\nAssunto: ${e.assunto}\n\n${e.corpo}`)
    copiado.value = true
    setTimeout(() => (copiado.value = false), 2000)
  } catch {
    /* sem área de transferência */
  }
}

function aoTeclarNoPainel(ev: KeyboardEvent) {
  if (ev.key === 'Escape') fechar()
}

const TOM: Record<string, string> = { ok: 'bg-emerald-500', atencao: 'bg-amber-500', neutro: 'bg-slate-400' }
const TOM_TEXTO: Record<string, string> = { ok: 'text-emerald-800', atencao: 'text-amber-800', neutro: 'text-slate-700' }
</script>

<template>
  <div v-if="disponivel">
    <AjudaBotao v-if="!noTopo" :bottom="bottomBotao" :escondido="aberto && desktop && janelaNoPe" />

    <Transition
      enter-active-class="transition duration-200 ease-out"
      enter-from-class="opacity-0 translate-y-3 sm:scale-[0.98]"
      leave-active-class="transition duration-150 ease-in"
      leave-to-class="opacity-0 translate-y-3 sm:scale-[0.98]"
    >
      <section
        v-if="aberto"
        class="fixed z-[65] inset-0 sm:inset-auto sm:top-4 sm:right-6 sm:w-[400px] bg-white sm:rounded-[20px] overflow-hidden flex flex-col shadow-[0_24px_60px_-12px_rgba(11,31,75,0.35),0_0_0_1px_rgba(15,23,42,0.06)] origin-bottom-right print:hidden"
        :style="estiloJanela"
        role="dialog"
        aria-modal="false"
        aria-labelledby="ajuda-titulo"
        data-ajuda-painel
        @keydown="aoTeclarNoPainel"
      >
        <!-- Topo -->
        <header class="shrink-0 bg-marinho-900 text-white pt-[max(0.75rem,env(safe-area-inset-top))]">
          <div class="flex items-center gap-2.5 px-3 pb-2.5 pt-1">
            <button
              v-if="vistaPorCima"
              type="button"
              class="w-10 h-10 rounded-xl hover:bg-white/10 flex items-center justify-center shrink-0"
              aria-label="Voltar"
              data-ajuda-voltar
              @click="voltar"
            >
              <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>
            </button>
            <span v-else class="w-10 h-10 rounded-xl bg-white flex items-center justify-center shrink-0" aria-hidden="true">
              <img src="/medbula-simbolo.svg" alt="" class="w-6 h-6">
            </span>
            <div class="flex-1 min-w-0">
              <h2 id="ajuda-titulo" class="text-[15.5px] font-extrabold leading-tight truncate">{{ vistaPorCima ? tituloPorCima : 'Suporte med.bula' }}</h2>
              <p class="text-[12px] text-white/70 leading-tight mt-0.5 flex items-center gap-1.5">
                <template v-if="vista === 'equipe'">A equipe responde por e-mail</template>
                <template v-else-if="vistaPorCima">Suporte med.bula</template>
                <template v-else><span class="w-1.5 h-1.5 rounded-full bg-emerald-400" aria-hidden="true" />Assistente responde na hora</template>
              </p>
            </div>
            <NuxtLink
              to="/ajuda"
              target="_blank"
              class="w-10 h-10 rounded-xl hover:bg-white/10 flex items-center justify-center shrink-0"
              title="Abre a central de ajuda em outra aba"
              aria-label="Central de ajuda em outra aba"
            >
              <svg class="w-[18px] h-[18px]" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" /></svg>
            </NuxtLink>
            <button
              type="button"
              class="w-10 h-10 rounded-xl hover:bg-white/10 flex items-center justify-center shrink-0"
              aria-label="Fechar o suporte"
              data-ajuda-fechar
              @click="fechar"
            >
              <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
            </button>
          </div>
          <nav v-if="!vistaPorCima" class="flex gap-1 px-3" aria-label="Seções do suporte" role="tablist">
            <button
              v-for="t in ABAS"
              :key="t[0]"
              type="button"
              role="tab"
              class="relative h-10 px-3 text-[13.5px] font-bold"
              :class="vista === t[0] ? 'text-white' : 'text-white/65 hover:text-white'"
              :aria-selected="vista === t[0]"
              :data-ajuda-aba="t[0]"
              @click="trocarAba(t[0])"
            >
              {{ t[1] }}
              <span v-if="t[0] === 'conversa' && mensagens.length && vista !== 'conversa'" class="ml-1 inline-block w-1.5 h-1.5 rounded-full bg-bula-400 align-middle" aria-hidden="true" />
              <span v-if="vista === t[0]" class="absolute left-2 right-2 bottom-0 h-[3px] rounded-t bg-bula-500" aria-hidden="true" />
            </button>
          </nav>
        </header>

        <!-- Artigo -->
        <div v-if="vista === 'artigo' && artigoAberto" class="flex-1 min-h-0 overflow-y-auto px-4 py-4">
          <AjudaArtigo :slug="artigoAberto" compacto @abrir="abrirArtigo" />
        </div>

        <!-- Vídeo com os trechos -->
        <div v-else-if="vista === 'video' && videoAberto" class="flex-1 min-h-0 overflow-y-auto px-4 py-4 space-y-3" data-ajuda-vista-video>
          <div>
            <p class="text-[16px] font-extrabold text-slate-900 leading-snug">{{ videoArtigo?.titulo ?? '' }}</p>
            <p v-if="videoArtigo?.resumo" class="text-[13px] text-slate-600 mt-0.5">{{ videoArtigo.resumo }}</p>
          </div>
          <AjudaVideo :key="`${videoAberto.slug}-${videoAberto.inicio}`" :slug="videoAberto.slug" :titulo="videoArtigo?.titulo ?? ''" :inicio="videoAberto.inicio" tocar trechos />
          <button type="button" class="text-[13px] font-bold text-marinho-900 hover:underline underline-offset-2" @click="abrirArtigo(videoAberto.slug)">Ler o artigo completo</button>
          <div class="rounded-xl border border-slate-200 px-3 py-2.5" data-ajuda-video-avaliar>
            <div v-if="videoUtil[videoAberto.slug] === undefined" class="flex items-center gap-1.5">
              <span class="text-[13px] text-slate-700 mr-1">O vídeo resolveu?</span>
              <button type="button" class="h-8 px-3 rounded-lg border border-slate-300 bg-white text-[12.5px] font-bold text-slate-800 hover:bg-slate-50" @click="avaliarVideo(videoAberto.slug, true)">Sim</button>
              <button type="button" class="h-8 px-3 rounded-lg border border-slate-300 bg-white text-[12.5px] font-bold text-slate-800 hover:bg-slate-50" @click="avaliarVideo(videoAberto.slug, false)">Não</button>
            </div>
            <p v-else-if="videoUtil[videoAberto.slug]" class="text-[13px] font-semibold text-emerald-800">Que bom.</p>
            <div v-else class="space-y-2">
              <p class="text-[13px] text-slate-700">Registrei que não resolveu. Pergunte na conversa ou fale com a equipe.</p>
              <button type="button" class="h-9 px-3 rounded-lg bg-marinho-900 text-white text-[13px] font-bold" @click="abrirEquipe(null)">Falar com a equipe</button>
            </div>
          </div>
        </div>

        <!-- Falar com a equipe -->
        <form v-else-if="vista === 'equipe'" class="flex-1 min-h-0 overflow-y-auto px-4 py-4 space-y-3" data-ajuda-equipe @submit.prevent="enviarEquipe">
          <p class="text-[14px] text-slate-700 leading-relaxed">
            {{ equipeDe != null ? 'Preparei a mensagem com a sua pergunta e a resposta. Conte o que aconteceu, confira e envie.' : 'Conte o que aconteceu. A mensagem sai do seu e-mail para a equipe do med.bula.' }}
          </p>
          <dl class="rounded-xl border border-slate-200 divide-y divide-slate-100 text-[13.5px]">
            <div class="flex gap-3 px-3 py-2"><dt class="w-16 shrink-0 text-slate-500">Para</dt><dd class="font-semibold text-slate-900 break-all">{{ EMAIL_SUPORTE }}</dd></div>
            <div class="flex gap-3 px-3 py-2"><dt class="w-16 shrink-0 text-slate-500">Assunto</dt><dd class="font-semibold text-slate-900">{{ assuntoEquipe }}</dd></div>
            <div v-if="perguntaDaEquipe" class="flex gap-3 px-3 py-2"><dt class="w-16 shrink-0 text-slate-500">Pergunta</dt><dd class="text-slate-800">{{ perguntaDaEquipe }}</dd></div>
          </dl>
          <div>
            <label for="ajuda-relato" class="block text-[13px] font-bold text-slate-800 mb-1">O que aconteceu</label>
            <textarea
              id="ajuda-relato"
              v-model="relato"
              rows="4"
              maxlength="1200"
              placeholder="Ex.: marquei a opção e o segundo documento pediu o QR code de novo."
              class="w-full resize-none rounded-xl border border-slate-300 px-3 py-2 text-base sm:text-[14px] focus:border-bula-500 focus:ring-2 focus:ring-bula-500/15 outline-none"
              data-ajuda-relato
            />
          </div>
          <p class="text-[12.5px] text-slate-600 leading-relaxed">
            Vai junto: {{ equipeDe != null ? 'a pergunta e a resposta, ' : '' }}a tela em que você estava e a situação da conta. Nenhum dado de paciente; não escreva dados de pacientes aqui.
          </p>
          <div class="flex flex-wrap items-center gap-2">
            <button type="submit" class="h-11 px-4 rounded-xl bg-bula-500 hover:bg-bula-600 text-white text-[14px] font-bold" data-ajuda-equipe-enviar>Abrir no meu e-mail</button>
            <button type="button" class="h-11 px-4 rounded-xl border border-slate-300 bg-white text-[14px] font-bold text-slate-800 hover:bg-slate-50" data-ajuda-equipe-copiar @click="copiarEquipe">{{ copiado ? 'Copiado' : 'Copiar' }}</button>
          </div>
          <p v-if="equipeEnviada && equipeDe != null" class="flex items-center gap-1.5 text-[12.5px] font-semibold text-emerald-800" data-ajuda-equipe-registrada>
            <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5 9-10" /></svg>
            Pergunta registrada para virar artigo ou vídeo novo.
          </p>
        </form>

        <!-- Vídeos -->
        <div v-else-if="vista === 'videos'" class="flex-1 min-h-0 overflow-y-auto px-4 py-4 space-y-4" data-ajuda-videos>
          <p v-if="indice && !videosPorCategoria.length" class="text-[14px] text-slate-600">Ainda não há vídeos.</p>
          <section v-for="c in videosPorCategoria" :key="c.id">
            <h3 class="text-[12px] font-bold uppercase tracking-[0.08em] text-slate-500 mb-1.5">{{ c.nome }}</h3>
            <ul class="space-y-1">
              <li v-for="a in c.artigos" :key="a.slug">
                <button type="button" class="w-full flex items-center gap-3 rounded-xl p-1.5 text-left hover:bg-slate-50" :data-ajuda-video-item="a.slug" @click="abrirVideo(a.slug)">
                  <span class="relative shrink-0 w-[92px] aspect-video rounded-lg overflow-hidden bg-slate-200">
                    <img :src="capaDoVideo(a.slug)" alt="" class="w-full h-full object-cover" loading="lazy">
                    <span v-if="a.videoDuracao" class="absolute right-1 bottom-1 rounded bg-slate-900/80 text-white text-[10.5px] font-bold px-1 tabular-nums">{{ tempoCurto(a.videoDuracao) }}</span>
                  </span>
                  <span class="min-w-0">
                    <span class="block text-[13.5px] font-bold text-slate-900 leading-snug">{{ a.titulo }}</span>
                    <span class="block text-[12px] text-slate-600 line-clamp-1">{{ a.resumo }}</span>
                  </span>
                </button>
              </li>
            </ul>
          </section>
        </div>

        <!-- Início e Conversa (com o campo da pergunta) -->
        <template v-else>
          <div ref="lista" class="flex-1 min-h-0 overflow-y-auto px-4 py-4 space-y-3" aria-live="polite">
            <!-- Início -->
            <template v-if="vista === 'inicio' || !mensagens.length">
              <div>
                <p class="text-[18px] font-extrabold text-slate-900">{{ nome ? `Olá, ${nome}` : 'Olá' }}</p>
                <p class="text-[13.5px] text-slate-600 mt-0.5">Pergunte como fazer qualquer coisa no med.bula. O assistente responde com os tutoriais e a situação da sua conta, e mostra o vídeo do passo.</p>
              </div>

              <div v-if="sugestoes.length" class="space-y-1.5" data-ajuda-sugestoes>
                <h3 class="text-[12px] font-bold uppercase tracking-[0.08em] text-slate-500">{{ tituloSugestoes }}</h3>
                <button
                  v-for="a in sugestoes"
                  :key="a.slug"
                  type="button"
                  class="w-full flex items-center gap-3 rounded-xl border border-slate-200 p-2 text-left hover:border-slate-300 hover:bg-slate-50"
                  :data-ajuda-sugestao="a.slug"
                  @click="abrirSugestao(a)"
                >
                  <span v-if="a.temVideo" class="relative shrink-0 w-[84px] aspect-video rounded-lg overflow-hidden bg-slate-200">
                    <img :src="capaDoVideo(a.slug)" alt="" class="w-full h-full object-cover" loading="lazy">
                    <span v-if="a.videoDuracao" class="absolute right-1 bottom-1 rounded bg-slate-900/80 text-white text-[10.5px] font-bold px-1 tabular-nums">{{ tempoCurto(a.videoDuracao) }}</span>
                  </span>
                  <span v-else class="shrink-0 w-[84px] aspect-video rounded-lg bg-slate-100 flex items-center justify-center text-slate-500" aria-hidden="true">
                    <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 3h7l5 5v13H7zM14 3v5h5M10 13h6M10 17h6" /></svg>
                  </span>
                  <span class="min-w-0">
                    <span class="block text-[13.5px] font-bold text-slate-900 leading-snug">{{ a.titulo }}</span>
                    <span class="block text-[12px] text-slate-600 line-clamp-2">{{ a.resumo }}</span>
                  </span>
                </button>
              </div>

              <div v-if="contaItens?.length" class="rounded-xl border border-slate-200" data-ajuda-conta>
                <h3 class="px-3 pt-2.5 pb-1 text-[12px] font-bold uppercase tracking-[0.08em] text-slate-500">Sua conta agora</h3>
                <ul class="divide-y divide-slate-100">
                  <li v-for="i in contaItens" :key="i.chave" class="flex items-center gap-2.5 px-3 py-2" :data-ajuda-conta-item="i.chave">
                    <span class="w-2 h-2 rounded-full shrink-0" :class="TOM[i.tom]" aria-hidden="true" />
                    <span class="flex-1 min-w-0 text-[13.5px] text-slate-800 truncate">{{ i.rotulo }}</span>
                    <span class="text-[13px] font-semibold text-right" :class="TOM_TEXTO[i.tom]">{{ i.valor }}</span>
                  </li>
                </ul>
              </div>

              <div class="flex flex-wrap gap-2 pt-1">
                <NuxtLink to="/ajuda" target="_blank" class="h-9 px-3 rounded-lg border border-slate-300 text-[13px] font-bold text-slate-800 hover:bg-slate-50 inline-flex items-center">Central de ajuda completa</NuxtLink>
                <button type="button" class="h-9 px-3 rounded-lg border border-slate-300 text-[13px] font-bold text-slate-800 hover:bg-slate-50" data-ajuda-equipe-inicio @click="abrirEquipe(null)">Falar com a equipe</button>
              </div>
            </template>

            <!-- Conversa -->
            <template v-else>
              <div class="flex justify-end -mt-1">
                <button type="button" class="h-8 px-2.5 rounded-lg text-[12.5px] font-bold text-slate-600 hover:bg-slate-100" data-ajuda-nova @click="novaConversa">Nova conversa</button>
              </div>
              <div v-for="(m, i) in mensagens" :key="i" :class="m.de === 'pessoa' ? 'flex justify-end' : ''">
                <p
                  v-if="m.de === 'pessoa'"
                  class="max-w-[85%] rounded-2xl rounded-br-md bg-marinho-900 text-white px-3.5 py-2 text-[14px] leading-relaxed whitespace-pre-line"
                >{{ m.texto }}</p>
                <div v-else class="space-y-2" :data-ajuda-resposta="m.resposta?.situacao ?? 'erro'">
                  <p class="text-[11.5px] font-bold text-slate-500 flex items-center gap-1.5">
                    <img src="/medbula-simbolo.svg" alt="" class="w-3.5 h-3.5" aria-hidden="true">Assistente do med.bula
                  </p>
                  <p class="max-w-[95%] rounded-2xl rounded-tl-md px-3.5 py-2.5 text-[14px] leading-relaxed whitespace-pre-line" :class="m.erro ? 'bg-amber-50 text-amber-900' : 'bg-slate-100 text-slate-800'">{{ m.texto }}</p>
                  <p v-if="m.resposta?.conta" class="inline-flex items-start gap-2 rounded-lg bg-slate-50 border border-slate-200 px-2.5 py-1.5 text-[12.5px] leading-snug text-slate-700" :data-ajuda-conta-linha="m.resposta.conta.chave">
                    <span class="w-2 h-2 mt-[5px] rounded-full shrink-0" :class="TOM[m.resposta.conta.tom]" aria-hidden="true" />
                    <span><span class="text-slate-500">Na sua conta:</span> {{ m.resposta.conta.rotulo }} <b class="font-bold" :class="TOM_TEXTO[m.resposta.conta.tom]">{{ m.resposta.conta.valor }}</b></span>
                  </p>
                  <AjudaCartaoVideo v-if="m.resposta?.video" :video="m.resposta.video" @trechos="abrirVideo(m.resposta.video.slug, $event)" @artigo="abrirArtigo" />
                  <div v-if="citados(m).length" class="flex flex-wrap gap-1.5">
                    <button
                      v-for="a in citados(m)"
                      :key="a.slug"
                      type="button"
                      class="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-slate-300 bg-white text-[12.5px] font-bold text-slate-800 hover:bg-slate-50 max-w-full"
                      :data-ajuda-citado="a.slug"
                      @click="abrirArtigo(a.slug)"
                    >
                      <svg class="w-3.5 h-3.5 shrink-0 text-slate-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 3h7l5 5v13H7zM14 3v5h5" /></svg>
                      <span class="truncate">{{ a.titulo }}</span>
                    </button>
                  </div>
                  <div v-if="m.resposta?.podeAvaliar && m.util === undefined" class="flex items-center gap-1.5" data-ajuda-avaliar>
                    <span class="text-[12.5px] text-slate-600 mr-1">Resolveu?</span>
                    <button type="button" class="h-8 px-3 rounded-lg border border-slate-300 bg-white text-[12.5px] font-bold text-slate-800 hover:bg-slate-50" @click="avaliar(m, true)">Sim</button>
                    <button type="button" class="h-8 px-3 rounded-lg border border-slate-300 bg-white text-[12.5px] font-bold text-slate-800 hover:bg-slate-50" @click="avaliar(m, false)">Não</button>
                  </div>
                  <p v-else-if="m.util === true" class="text-[12.5px] font-semibold text-emerald-800">Que bom. A conversa fica salva aqui.</p>
                  <div v-if="m.util === false || m.resposta?.sugerirSuporte || m.erro" class="rounded-xl border border-slate-200 px-3 py-2.5 space-y-2" data-ajuda-suporte>
                    <p class="text-[13px] text-slate-700">
                      {{ m.util === false ? 'Registrei que não resolveu. A equipe do med.bula usa isso para melhorar a ajuda.' : 'Se precisar, a equipe do med.bula responde por e-mail.' }}
                    </p>
                    <button type="button" class="h-9 px-3 rounded-lg bg-marinho-900 text-white text-[13px] font-bold" data-ajuda-falar-suporte @click="abrirEquipe(m.resposta?.id ?? null)">Falar com a equipe</button>
                  </div>
                </div>
              </div>
              <p v-if="enviando" class="flex items-center gap-2 text-[13px] text-slate-600" data-ajuda-pensando>
                <span class="w-1.5 h-1.5 rounded-full bg-slate-400 animate-pulse" />Procurando a resposta…
              </p>
            </template>
          </div>

          <form class="shrink-0 border-t border-slate-200 px-3 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] space-y-1.5" @submit.prevent="perguntar">
            <div class="flex items-end gap-2">
              <label for="ajuda-pergunta" class="sr-only">Sua dúvida</label>
              <textarea
                id="ajuda-pergunta"
                ref="campo"
                v-model="rascunho"
                rows="2"
                maxlength="600"
                placeholder="Sua dúvida. Ex.: como troco o CID?"
                class="flex-1 min-w-0 resize-none rounded-xl border border-slate-300 px-3 py-2 text-base sm:text-[14px] focus:border-bula-500 focus:ring-2 focus:ring-bula-500/15 outline-none"
                data-ajuda-campo
                @keydown="teclado"
              />
              <button
                type="submit"
                class="w-11 h-11 rounded-xl bg-bula-500 hover:bg-bula-600 text-white flex items-center justify-center disabled:opacity-40 shrink-0"
                :disabled="enviando || rascunho.trim().length < 2"
                aria-label="Enviar pergunta"
                data-ajuda-enviar
              >
                <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
              </button>
            </div>
            <p class="text-[11.5px] text-slate-500">Não escreva dados de pacientes aqui. Este suporte é sobre o uso do sistema.</p>
          </form>
        </template>
      </section>
    </Transition>
  </div>
</template>
