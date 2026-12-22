<script setup lang="ts">
import { useAuthStore } from '~/stores/auth'
import {
  useAjuda,
  usePainelAjuda,
  mailtoSuporte,
  telaAtual,
  EMAIL_SUPORTE,
  type ArtigoAjuda,
  type MensagemChat,
} from '~/composables/useAjuda'
import { sugestoesPara } from '~/utils/ajuda'
import AjudaArtigo from '~/components/AjudaArtigo.vue'

/**
 * Painel de ajuda (um só no app, aberto pelo botão "?" do topo e da consulta).
 * Fica de lado, sem tirar a pessoa da tela: dá para ler o artigo, ver o vídeo
 * e perguntar com a consulta aberta. A conversa segue enquanto ela navega.
 */
const auth = useAuthStore()
const route = useRoute()
const ajuda = useAjuda()
const { aberto, vista, artigoAberto, mensagens, rascunho, fechar } = usePainelAjuda()

const indice = useState<ArtigoAjuda[] | null>('ajuda-indice', () => null)
const enviando = ref(false)
const campo = ref<HTMLTextAreaElement | null>(null)
const lista = ref<HTMLElement | null>(null)
const copiado = ref(false)

// Telas sem login (paciente, sala, landing) e troca de senha: sem painel.
const PUBLICAS = ['/login', '/r/', '/rede/convite', '/rede/sair', '/rede/oferta', '/medico-online', '/sala', '/privacidade', '/termos', '/trocar-senha']
const disponivel = computed(
  () => auth.isAuthenticated && !auth.user?.senhaTemporaria && route.path !== '/' && !PUBLICAS.some((p) => route.path.startsWith(p))
)
watch(disponivel, (d) => {
  if (!d) fechar()
})

const sugestoes = computed(() => {
  const porSlug = new Map((indice.value ?? []).map((a) => [a.slug, a]))
  const daTela = sugestoesPara(route.path).map((s) => porSlug.get(s)).filter(Boolean) as ArtigoAjuda[]
  return daTela.length ? daTela : (indice.value ?? []).slice(0, 4)
})

async function carregarIndice() {
  if (indice.value) return
  try {
    indice.value = (await ajuda.indice()).data.artigos
  } catch {
    indice.value = []
  }
}

watch(aberto, async (a) => {
  if (!a) return
  carregarIndice()
  await nextTick()
  if (vista.value !== 'artigo') campo.value?.focus()
}, { immediate: true })

function abrirArtigo(slug: string) {
  artigoAberto.value = slug
  vista.value = 'artigo'
}
function voltar() {
  vista.value = mensagens.value.length ? 'conversa' : 'inicio'
  nextTick(() => campo.value?.focus())
}
function novaConversa() {
  mensagens.value = []
  vista.value = 'inicio'
  nextTick(() => campo.value?.focus())
}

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
  vista.value = 'conversa'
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
        ? e?.data?.error || 'Você fez muitas perguntas seguidas. Use a central de ajuda ou fale com o suporte.'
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

async function falarComSuporte(m?: MensagemChat) {
  let href = mailtoSuporte()
  if (m?.resposta) {
    try {
      href = mailtoSuporte((await ajuda.suporte(m.resposta.id)).data)
    } catch {
      /* segue com o e-mail em branco */
    }
  }
  window.location.href = href
}

async function copiarEmail() {
  try {
    await navigator.clipboard.writeText(EMAIL_SUPORTE)
    copiado.value = true
    setTimeout(() => (copiado.value = false), 2000)
  } catch {
    /* sem área de transferência */
  }
}

function aoTeclarNoPainel(ev: KeyboardEvent) {
  if (ev.key === 'Escape') fechar()
}
</script>

<template>
  <Transition
    enter-active-class="transition duration-200 ease-out"
    enter-from-class="translate-x-full opacity-0"
    leave-active-class="transition duration-150 ease-in"
    leave-to-class="translate-x-full opacity-0"
  >
    <section
      v-if="aberto && disponivel"
      class="fixed z-[65] inset-0 sm:inset-auto sm:top-0 sm:right-0 sm:bottom-0 sm:w-[420px] bg-white sm:border-l border-slate-200 shadow-soft-lg flex flex-col print:hidden"
      role="dialog"
      aria-modal="false"
      aria-labelledby="ajuda-titulo"
      data-ajuda-painel
      @keydown="aoTeclarNoPainel"
    >
      <header class="shrink-0 flex items-center gap-2 px-3 py-2.5 border-b border-slate-200">
        <button
          v-if="vista === 'artigo'"
          type="button"
          class="w-10 h-10 rounded-xl text-slate-700 hover:bg-slate-100 flex items-center justify-center"
          aria-label="Voltar"
          data-ajuda-voltar
          @click="voltar"
        >
          <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>
        </button>
        <span v-else class="w-10 h-10 rounded-xl bg-marinho-900 text-white flex items-center justify-center" aria-hidden="true">
          <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9" /><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6M12 17h.01" /></svg>
        </span>
        <h2 id="ajuda-titulo" class="flex-1 min-w-0 text-[16px] font-extrabold text-slate-900 truncate">Ajuda do med.bula</h2>
        <button
          v-if="vista === 'conversa'"
          type="button"
          class="h-9 px-2.5 rounded-lg text-[12.5px] font-bold text-slate-700 hover:bg-slate-100"
          data-ajuda-nova
          @click="novaConversa"
        >
          Nova conversa
        </button>
        <NuxtLink to="/ajuda" target="_blank" class="h-9 px-2.5 rounded-lg text-[12.5px] font-bold text-slate-700 hover:bg-slate-100 flex items-center" title="Abre a central de ajuda em outra aba">
          Central
        </NuxtLink>
        <button
          type="button"
          class="w-10 h-10 rounded-xl text-slate-600 hover:text-slate-900 hover:bg-slate-100 flex items-center justify-center"
          aria-label="Fechar a ajuda"
          data-ajuda-fechar
          @click="fechar"
        >
          <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
      </header>

      <!-- Artigo dentro do painel -->
      <div v-if="vista === 'artigo' && artigoAberto" class="flex-1 min-h-0 overflow-y-auto px-4 py-4">
        <AjudaArtigo :slug="artigoAberto" compacto @abrir="abrirArtigo" />
      </div>

      <template v-else>
        <div ref="lista" class="flex-1 min-h-0 overflow-y-auto px-4 py-4 space-y-3" aria-live="polite">
          <!-- Começo: sugestões da tela -->
          <template v-if="vista === 'inicio' || !mensagens.length">
            <p class="text-[14.5px] text-slate-700 leading-relaxed">
              Pergunte como fazer algo no med.bula. A resposta vem dos artigos da central de ajuda e da situação da sua conta.
            </p>
            <div v-if="sugestoes.length" class="space-y-2" data-ajuda-sugestoes>
              <h3 class="text-[12px] font-bold uppercase tracking-[0.08em] text-slate-500">{{ sugestoesPara(route.path).length ? 'Para esta tela' : 'Artigos' }}</h3>
              <button
                v-for="a in sugestoes"
                :key="a.slug"
                type="button"
                class="w-full text-left rounded-xl border border-slate-200 px-3.5 py-2.5 hover:border-slate-300 hover:bg-slate-50"
                :data-ajuda-sugestao="a.slug"
                @click="abrirArtigo(a.slug)"
              >
                <span class="block text-[14px] font-bold text-slate-900">{{ a.titulo }}</span>
                <span class="block text-[12.5px] text-slate-600 mt-0.5 line-clamp-2">{{ a.resumo }}</span>
                <span v-if="a.temVideo" class="inline-flex items-center gap-1 mt-1.5 text-[11.5px] font-bold text-marinho-900">
                  <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z" /></svg>
                  Tem vídeo
                </span>
              </button>
            </div>
          </template>

          <!-- Conversa -->
          <template v-else>
            <div v-for="(m, i) in mensagens" :key="i" :class="m.de === 'pessoa' ? 'flex justify-end' : ''">
              <p
                v-if="m.de === 'pessoa'"
                class="max-w-[85%] rounded-2xl rounded-br-md bg-marinho-900 text-white px-3.5 py-2 text-[14px] leading-relaxed whitespace-pre-line"
              >{{ m.texto }}</p>
              <div v-else class="max-w-[92%] space-y-2" :data-ajuda-resposta="m.resposta?.situacao ?? 'erro'">
                <p class="rounded-2xl rounded-bl-md px-3.5 py-2.5 text-[14px] leading-relaxed whitespace-pre-line" :class="m.erro ? 'bg-amber-50 text-amber-900' : 'bg-slate-100 text-slate-800'">{{ m.texto }}</p>
                <div v-if="m.resposta?.artigos.length" class="flex flex-wrap gap-1.5">
                  <button
                    v-for="a in m.resposta.artigos"
                    :key="a.slug"
                    type="button"
                    class="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-slate-300 bg-white text-[12.5px] font-bold text-slate-800 hover:bg-slate-50 max-w-full"
                    :data-ajuda-citado="a.slug"
                    @click="abrirArtigo(a.slug)"
                  >
                    <svg v-if="a.temVideo" class="w-3.5 h-3.5 shrink-0 text-marinho-900" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z" /></svg>
                    <span class="truncate">{{ a.titulo }}</span>
                  </button>
                </div>
                <div v-if="m.resposta?.podeAvaliar && m.util === undefined" class="flex items-center gap-1.5" data-ajuda-avaliar>
                  <span class="text-[12.5px] text-slate-600 mr-1">Resolveu?</span>
                  <button type="button" class="h-8 px-2.5 rounded-lg border border-slate-300 bg-white text-[12.5px] font-bold text-slate-800 hover:bg-slate-50" @click="avaliar(m, true)">Sim</button>
                  <button type="button" class="h-8 px-2.5 rounded-lg border border-slate-300 bg-white text-[12.5px] font-bold text-slate-800 hover:bg-slate-50" @click="avaliar(m, false)">Não</button>
                </div>
                <p v-else-if="m.util === true" class="text-[12.5px] font-semibold text-emerald-800">Que bom.</p>
                <div v-if="m.util === false || m.resposta?.sugerirSuporte || m.erro" class="rounded-xl border border-slate-200 px-3 py-2.5 space-y-1.5" data-ajuda-suporte>
                  <p class="text-[13px] text-slate-700">
                    {{ m.util === false ? 'Registrei que não resolveu. A equipe do med.bula vai usar isso para melhorar a ajuda.' : 'Se precisar, a equipe do med.bula responde por e-mail.' }}
                  </p>
                  <div class="flex flex-wrap items-center gap-1.5">
                    <button type="button" class="h-8 px-2.5 rounded-lg bg-marinho-900 text-white text-[12.5px] font-bold" data-ajuda-falar-suporte @click="falarComSuporte(m)">Escrever ao suporte</button>
                    <button type="button" class="h-8 px-2.5 rounded-lg text-[12.5px] font-bold text-slate-700 hover:bg-slate-100" @click="copiarEmail">{{ copiado ? 'Copiado' : EMAIL_SUPORTE }}</button>
                  </div>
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
              placeholder="Escreva sua dúvida. Ex.: como troco o CID?"
              class="flex-1 min-w-0 resize-none rounded-xl border border-slate-300 px-3 py-2 text-base sm:text-[14px] focus:border-bula-500 focus:ring-2 focus:ring-bula-500/15 outline-none"
              data-ajuda-campo
              @keydown="teclado"
            />
            <button
              type="submit"
              class="w-11 h-11 rounded-xl bg-bula-600 text-white flex items-center justify-center disabled:opacity-40 shrink-0"
              :disabled="enviando || rascunho.trim().length < 2"
              aria-label="Enviar pergunta"
              data-ajuda-enviar
            >
              <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
            </button>
          </div>
          <p class="text-[11.5px] text-slate-500">Não escreva dados de pacientes aqui. Esta ajuda é sobre o uso do sistema.</p>
        </form>
      </template>
    </section>
  </Transition>
</template>
