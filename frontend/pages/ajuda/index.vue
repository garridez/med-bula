<script setup lang="ts">
import { useAjuda, usePainelAjuda, duracaoCurta, telaAtual, mailtoSuporte, EMAIL_SUPORTE, type ArtigoAjuda, type CategoriaAjuda } from '~/composables/useAjuda'

definePageMeta({ layout: 'default' })
useHead({ title: 'Central de ajuda · med.bula' })

const ajuda = useAjuda()
const painel = usePainelAjuda()
const route = useRoute()
const router = useRouter()

const categorias = ref<CategoriaAjuda[]>([])
const todos = ref<ArtigoAjuda[]>([])
const achados = ref<ArtigoAjuda[] | null>(null)
const busca = ref(typeof route.query.q === 'string' ? route.query.q : '')
const carregando = ref(true)
const buscando = ref(false)
const erro = ref('')
let espera: ReturnType<typeof setTimeout> | null = null
let esperaRegistro: ReturnType<typeof setTimeout> | null = null

const grupos = computed(() =>
  categorias.value
    .map((c) => ({ ...c, artigos: todos.value.filter((a) => a.categoria === c.id) }))
    .filter((g) => g.artigos.length)
)

async function carregar() {
  try {
    const r = await ajuda.indice()
    categorias.value = r.data.categorias
    todos.value = r.data.artigos
  } catch {
    erro.value = 'Não foi possível abrir a central de ajuda.'
  } finally {
    carregando.value = false
  }
}

async function buscar(registrar = false) {
  const q = busca.value.trim()
  if (q.length < 2) {
    achados.value = null
    return
  }
  buscando.value = true
  try {
    achados.value = (await ajuda.buscar(q, registrar, telaAtual(route.path))).data.artigos
  } catch {
    achados.value = []
  } finally {
    buscando.value = false
  }
}

watch(busca, (q) => {
  if (espera) clearTimeout(espera)
  if (esperaRegistro) clearTimeout(esperaRegistro)
  router.replace({ query: q.trim() ? { q: q.trim() } : {} })
  espera = setTimeout(() => buscar(false), 250)
  // Parou de digitar e não achou nada: a busca vira pedido de artigo novo.
  esperaRegistro = setTimeout(() => {
    if (achados.value && !achados.value.length && busca.value.trim().length >= 4) buscar(true)
  }, 2500)
})

function perguntarAoChat() {
  painel.abrir({ pergunta: busca.value.trim() })
}

onMounted(async () => {
  await carregar()
  if (busca.value.trim()) buscar(false)
})
onBeforeUnmount(() => {
  if (espera) clearTimeout(espera)
  if (esperaRegistro) clearTimeout(esperaRegistro)
})
</script>

<template>
  <div class="px-4 py-5 sm:p-6 max-w-5xl mx-auto animate-fade-in">
    <div class="mb-5 sm:mb-6">
      <h1 class="page-title">Central de ajuda</h1>
      <p class="text-sm text-slate-500 mt-0.5">Tutoriais curtos em vídeo e passo a passo de cada parte do med.bula</p>
    </div>

    <div class="flex flex-col sm:flex-row gap-2 mb-6">
      <form role="search" class="flex-1 flex items-center gap-2.5 h-12 px-3.5 rounded-xl border border-slate-300 bg-white focus-within:border-bula-500 focus-within:ring-2 focus-within:ring-bula-500/15" @submit.prevent="buscar(true)">
        <svg class="w-5 h-5 shrink-0 text-slate-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
        <label for="busca-ajuda" class="sr-only">Buscar na ajuda</label>
        <input id="busca-ajuda" v-model="busca" type="search" enterkeyhint="search" placeholder="O que você quer fazer? Ex.: trocar o CID, emitir atestado" class="flex-1 min-w-0 bg-transparent text-base sm:text-[15px] text-slate-900 placeholder:text-slate-500 outline-none" data-ajuda-busca />
      </form>
      <button type="button" class="btn-secondary h-12" data-ajuda-perguntar @click="perguntarAoChat">Perguntar à ajuda</button>
    </div>

    <p v-if="erro" class="text-sm text-red-700">{{ erro }}</p>

    <!-- Resultado da busca -->
    <section v-if="achados !== null" class="mb-8" aria-live="polite" data-ajuda-resultado>
      <h2 class="text-[13px] font-bold uppercase tracking-[0.08em] text-slate-500 mb-2.5">
        {{ buscando ? 'Procurando…' : achados.length ? `${achados.length} resultado${achados.length > 1 ? 's' : ''}` : 'Nenhum artigo encontrado' }}
      </h2>
      <div v-if="achados.length" class="grid gap-2.5 sm:grid-cols-2">
        <NuxtLink v-for="a in achados" :key="a.slug" :to="`/ajuda/${a.slug}`" class="card p-4 hover:border-slate-300 transition-colors" :data-ajuda-item="a.slug">
          <span class="block text-[15px] font-bold text-slate-900">{{ a.titulo }}</span>
          <span class="block text-[13.5px] text-slate-600 mt-1">{{ a.resumo }}</span>
          <span v-if="a.temVideo" class="inline-flex items-center gap-1 mt-2 text-[12px] font-bold text-marinho-900">
            <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z" /></svg>Vídeo
          </span>
        </NuxtLink>
      </div>
      <div v-else-if="!buscando" class="card p-5 space-y-2.5">
        <p class="text-[14.5px] text-slate-700">Ainda não temos um artigo sobre isso. A sua busca foi registrada para a equipe do med.bula.</p>
        <div class="flex flex-wrap gap-2">
          <button type="button" class="btn-primary" @click="perguntarAoChat">Perguntar à ajuda</button>
          <a :href="mailtoSuporte({ assunto: `Ajuda do med.bula: ${busca.trim()}` })" class="btn-secondary">Escrever ao suporte</a>
        </div>
      </div>
    </section>

    <!-- Índice por categoria -->
    <div v-if="carregando" class="space-y-3" aria-busy="true">
      <div v-for="i in 3" :key="i" class="h-20 rounded-xl bg-slate-100 animate-pulse" />
    </div>
    <div v-else-if="achados === null" class="space-y-7">
      <section v-for="g in grupos" :key="g.id" :data-ajuda-categoria="g.id">
        <h2 class="text-[17px] font-extrabold text-slate-900 mb-2.5">{{ g.nome }}</h2>
        <div class="grid gap-2.5 sm:grid-cols-2">
          <NuxtLink v-for="a in g.artigos" :key="a.slug" :to="`/ajuda/${a.slug}`" class="card p-4 hover:border-slate-300 transition-colors" :data-ajuda-item="a.slug">
            <span class="block text-[15px] font-bold text-slate-900">{{ a.titulo }}</span>
            <span class="block text-[13.5px] text-slate-600 mt-1">{{ a.resumo }}</span>
            <span v-if="a.temVideo" class="inline-flex items-center gap-1 mt-2 text-[12px] font-bold text-marinho-900">
              <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z" /></svg>Vídeo
            </span>
          </NuxtLink>
        </div>
      </section>
      <p v-if="!grupos.length && !erro" class="text-sm text-slate-600">Ainda não há artigos para o seu perfil.</p>
    </div>

    <div class="mt-10 card p-5 flex flex-wrap items-center gap-3 justify-between">
      <div>
        <p class="text-[15px] font-bold text-slate-900">Não achou o que precisava?</p>
        <p class="text-[13.5px] text-slate-600 mt-0.5">A equipe do med.bula responde por e-mail em {{ EMAIL_SUPORTE }}.</p>
      </div>
      <a :href="mailtoSuporte()" class="btn-secondary">Escrever ao suporte</a>
    </div>
  </div>
</template>
