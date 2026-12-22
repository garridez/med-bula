<script setup lang="ts">
import { useAjuda, duracaoCurta, telaAtual, type ArtigoCompleto } from '~/composables/useAjuda'
import AjudaVideo from '~/components/AjudaVideo.vue'

/**
 * Um artigo da central: vídeo (quando tem), texto e "Isso ajudou?". Serve a
 * página /ajuda/:slug e o painel de ajuda (compacto, sem sair da tela).
 */
const props = defineProps<{ slug: string; compacto?: boolean }>()
const emit = defineEmits<{ (e: 'abrir', slug: string): void; (e: 'carregou', artigo: ArtigoCompleto): void }>()

const ajuda = useAjuda()
const route = useRoute()
const router = useRouter()
const artigo = ref<ArtigoCompleto | null>(null)
const carregando = ref(true)
const erro = ref('')
const voto = ref<boolean | null>(null)
const comentario = ref('')
const comentarioEnviado = ref(false)

async function carregar() {
  carregando.value = true
  erro.value = ''
  voto.value = null
  comentario.value = ''
  comentarioEnviado.value = false
  try {
    const r = await ajuda.artigo(props.slug)
    artigo.value = r.data
    emit('carregou', r.data)
  } catch (e: any) {
    artigo.value = null
    erro.value = e?.response?.status === 404 ? 'Este artigo não existe ou não é para o seu perfil.' : 'Não foi possível abrir o artigo.'
  } finally {
    carregando.value = false
  }
}
watch(() => props.slug, carregar, { immediate: true })

/** Links do texto: artigo abre aqui mesmo; outra tela do med.bula, pelo roteador. */
function clicarNoTexto(ev: MouseEvent) {
  const a = (ev.target as HTMLElement | null)?.closest('a')
  if (!a) return
  const href = a.getAttribute('href') ?? ''
  if (!a.hasAttribute('data-interno')) return
  ev.preventDefault()
  const m = /^\/ajuda\/([a-z0-9-]+)$/.exec(href)
  if (m) emit('abrir', m[1])
  else router.push(href)
}

async function votar(util: boolean) {
  voto.value = util
  try {
    await ajuda.avaliarArtigo(props.slug, util, undefined, telaAtual(route.path))
  } catch {
    /* voto é só sinal; não atrapalha a leitura */
  }
}
async function enviarComentario() {
  if (!comentario.value.trim()) return
  try {
    await ajuda.avaliarArtigo(props.slug, false, comentario.value.trim(), telaAtual(route.path))
  } catch {
    /* idem */
  }
  comentarioEnviado.value = true
}
</script>

<template>
  <div>
    <div v-if="carregando" class="space-y-3" aria-busy="true">
      <div class="h-6 w-2/3 rounded bg-slate-100 animate-pulse" />
      <div class="h-4 w-full rounded bg-slate-100 animate-pulse" />
      <div class="h-4 w-5/6 rounded bg-slate-100 animate-pulse" />
    </div>
    <p v-else-if="erro" class="text-sm text-slate-700">{{ erro }}</p>
    <article v-else-if="artigo" :data-ajuda-artigo="artigo.slug">
      <h1 :class="compacto ? 'text-[17px]' : 'text-2xl sm:text-[28px]'" class="font-extrabold tracking-tight text-slate-900 leading-tight">{{ artigo.titulo }}</h1>
      <p :class="compacto ? 'text-[13.5px]' : 'text-[15px]'" class="mt-1.5 text-slate-600">{{ artigo.resumo }}</p>

      <div v-if="artigo.video" class="mt-4">
        <AjudaVideo :slug="artigo.slug" :titulo="artigo.titulo" />
        <p class="mt-1.5 text-xs text-slate-500">Tutorial em vídeo · {{ duracaoCurta(artigo.video.duracao) }}<template v-if="artigo.video.legenda"> · com legenda</template></p>
      </div>

      <!-- eslint-disable-next-line vue/no-v-html -- HTML gerado no importador, a partir de markdown do repositório, com tudo escapado -->
      <div class="ajuda-texto mt-4" :class="compacto ? 'ajuda-compacto' : ''" @click="clicarNoTexto" v-html="artigo.html" />

      <div class="mt-6 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3" data-ajuda-voto>
        <template v-if="voto === null">
          <div class="flex flex-wrap items-center gap-2">
            <span class="text-[13.5px] font-bold text-slate-800 mr-1">Isso ajudou?</span>
            <button type="button" class="h-9 px-3.5 rounded-lg border border-slate-300 bg-white text-[13px] font-bold text-slate-800 hover:bg-slate-100" @click="votar(true)">Sim</button>
            <button type="button" class="h-9 px-3.5 rounded-lg border border-slate-300 bg-white text-[13px] font-bold text-slate-800 hover:bg-slate-100" @click="votar(false)">Não</button>
          </div>
        </template>
        <p v-else-if="voto" class="text-[13.5px] font-semibold text-emerald-800">Obrigado pelo retorno.</p>
        <template v-else>
          <form v-if="!comentarioEnviado" class="space-y-2" @submit.prevent="enviarComentario">
            <label :for="`falta-${artigo.slug}`" class="block text-[13.5px] font-bold text-slate-800">O que faltou? (opcional)</label>
            <textarea :id="`falta-${artigo.slug}`" v-model="comentario" rows="2" maxlength="600" class="input resize-none" placeholder="Conte o que você procurava. Não escreva dados de pacientes." />
            <button type="submit" class="h-9 px-3.5 rounded-lg bg-marinho-900 text-white text-[13px] font-bold disabled:opacity-50" :disabled="!comentario.trim()">Enviar</button>
          </form>
          <p v-else class="text-[13.5px] font-semibold text-slate-700">Recebido. A equipe do med.bula usa isso para melhorar este artigo.</p>
        </template>
      </div>
    </article>
  </div>
</template>

<style scoped>
.ajuda-texto :deep(h2) {
  font-size: 1.1rem;
  font-weight: 800;
  color: rgb(15 23 42);
  margin: 1.4rem 0 0.5rem;
}
.ajuda-texto :deep(h3) {
  font-size: 1rem;
  font-weight: 800;
  color: rgb(15 23 42);
  margin: 1.1rem 0 0.4rem;
}
.ajuda-texto :deep(p),
.ajuda-texto :deep(li) {
  font-size: 15px;
  line-height: 1.6;
  color: rgb(51 65 85);
}
.ajuda-texto :deep(p) {
  margin: 0.55rem 0;
}
.ajuda-texto :deep(ul),
.ajuda-texto :deep(ol) {
  margin: 0.5rem 0 0.75rem;
  padding-left: 1.35rem;
}
.ajuda-texto :deep(ul) {
  list-style: disc;
}
.ajuda-texto :deep(ol) {
  list-style: decimal;
}
.ajuda-texto :deep(li) {
  margin: 0.25rem 0;
}
.ajuda-texto :deep(strong) {
  color: rgb(15 23 42);
  font-weight: 700;
}
.ajuda-texto :deep(kbd) {
  font-family: inherit;
  font-size: 0.9em;
  font-weight: 600;
  background: rgb(241 245 249);
  border: 1px solid rgb(203 213 225);
  border-radius: 6px;
  padding: 0 0.35em;
}
.ajuda-texto :deep(a) {
  color: #a11f1f;
  font-weight: 700;
  text-decoration: underline;
  text-underline-offset: 2px;
}
.ajuda-texto :deep(p.dica) {
  background: #e8edf8;
  border-left: 3px solid #0b1f4b;
  border-radius: 8px;
  padding: 0.6rem 0.8rem;
  color: rgb(30 41 59);
}
.ajuda-compacto :deep(p),
.ajuda-compacto :deep(li) {
  font-size: 14px;
}
.ajuda-compacto :deep(h2) {
  font-size: 1rem;
}
</style>
