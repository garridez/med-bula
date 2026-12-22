<script setup lang="ts">
/**
 * Moldura das páginas legais (/privacidade e /termos): leitura confortável,
 * sem login, com a versão em vigor no topo e o atalho entre as duas.
 */
defineProps<{ titulo: string; versao: string }>()
const route = useRoute()
const ano = new Date().getFullYear()
</script>

<template>
  <div class="min-h-screen bg-white text-slate-800">
    <header class="border-b border-slate-200">
      <div class="max-w-3xl mx-auto px-5 h-16 flex items-center justify-between gap-4">
        <NuxtLink to="/" aria-label="Página inicial do med.bula"><BulaLogo :height="30" /></NuxtLink>
        <nav class="flex gap-4 text-[13.5px] font-semibold" aria-label="Textos legais">
          <NuxtLink to="/privacidade" :class="route.path === '/privacidade' ? 'text-slate-900' : 'text-bula-700 hover:text-bula-800'">Privacidade</NuxtLink>
          <NuxtLink to="/termos" :class="route.path === '/termos' ? 'text-slate-900' : 'text-bula-700 hover:text-bula-800'">Termos de uso</NuxtLink>
        </nav>
      </div>
    </header>

    <main class="max-w-3xl mx-auto px-5 py-10">
      <h1 class="text-[30px] leading-tight font-extrabold tracking-tight text-slate-900">{{ titulo }}</h1>
      <p class="mt-2 text-[13.5px] text-slate-500">{{ versao }}</p>
      <article class="legal mt-8">
        <slot />
      </article>
    </main>

    <footer class="border-t border-slate-200">
      <div class="max-w-3xl mx-auto px-5 py-6 flex flex-wrap gap-x-5 gap-y-2 text-[12.5px] text-slate-500">
        <span>© {{ ano }} med.bula</span>
        <span>Responsável técnico: Dr. Gustavo Felipe de Matos Neto · CRM/MG 49967</span>
      </div>
    </footer>
  </div>
</template>

<style scoped>
.legal :deep(h2) {
  margin-top: 2.25rem;
  margin-bottom: 0.75rem;
  font-size: 1.25rem;
  line-height: 1.35;
  font-weight: 800;
  color: rgb(15 23 42);
}
.legal :deep(h3) {
  margin-top: 1.5rem;
  margin-bottom: 0.5rem;
  font-size: 1.05rem;
  font-weight: 700;
  color: rgb(15 23 42);
}
.legal :deep(p),
.legal :deep(li) {
  font-size: 15.5px;
  line-height: 1.7;
}
.legal :deep(p) {
  margin-bottom: 0.9rem;
}
.legal :deep(ul) {
  margin: 0 0 1rem 1.25rem;
  list-style: disc;
}
.legal :deep(li) {
  margin-bottom: 0.35rem;
}
.legal :deep(a) {
  color: #a11f1f;
  font-weight: 600;
  text-decoration: underline;
  text-underline-offset: 2px;
}
.legal :deep(table) {
  width: 100%;
  margin: 0.5rem 0 1.25rem;
  border-collapse: collapse;
  font-size: 14px;
}
.legal :deep(th),
.legal :deep(td) {
  text-align: left;
  vertical-align: top;
  padding: 0.55rem 0.6rem;
  border-bottom: 1px solid rgb(226 232 240);
}
.legal :deep(th) {
  font-weight: 700;
  color: rgb(15 23 42);
}
</style>
