<script setup lang="ts">
import { usePainelAjuda, type ArtigoCompleto } from '~/composables/useAjuda'
import AjudaArtigo from '~/components/AjudaArtigo.vue'

definePageMeta({ layout: 'default' })

const route = useRoute()
const router = useRouter()
const painel = usePainelAjuda()
const slug = computed(() => String(route.params.slug))
const artigo = ref<ArtigoCompleto | null>(null)

useHead({ title: computed(() => (artigo.value ? `${artigo.value.titulo} · Ajuda do med.bula` : 'Central de ajuda · med.bula')) })

function carregou(a: ArtigoCompleto) {
  artigo.value = a
}
</script>

<template>
  <div class="px-4 py-5 sm:p-6 max-w-3xl mx-auto animate-fade-in">
    <NuxtLink to="/ajuda" class="inline-flex items-center gap-1.5 text-[13.5px] font-bold text-slate-600 hover:text-slate-900 mb-4">
      <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>
      Central de ajuda
    </NuxtLink>

    <AjudaArtigo :slug="slug" @abrir="(s) => router.push(`/ajuda/${s}`)" @carregou="carregou" />

    <section v-if="artigo?.relacionados.length" class="mt-8">
      <h2 class="text-[13px] font-bold uppercase tracking-[0.08em] text-slate-500 mb-2.5">Na mesma seção</h2>
      <div class="grid gap-2.5 sm:grid-cols-2">
        <NuxtLink v-for="a in artigo.relacionados" :key="a.slug" :to="`/ajuda/${a.slug}`" class="card p-4 hover:border-slate-300 transition-colors">
          <span class="block text-[14.5px] font-bold text-slate-900">{{ a.titulo }}</span>
          <span class="block text-[13px] text-slate-600 mt-1 line-clamp-2">{{ a.resumo }}</span>
        </NuxtLink>
      </div>
    </section>

    <div class="mt-8 card p-5 flex flex-wrap items-center gap-3 justify-between">
      <p class="text-[14.5px] font-bold text-slate-900">Ficou alguma dúvida?</p>
      <button type="button" class="btn-primary" @click="painel.abrir({ pergunta: '' })">Perguntar à ajuda</button>
    </div>
  </div>
</template>
