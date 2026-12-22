<script setup lang="ts">
// Layout do paciente da consulta avulsa (vem do bula.com.br). Celular
// primeiro, uma coluna, o aviso de emergência sempre visível no rodapé.
const paciente = usePaciente()
const route = useRoute()
const ano = new Date().getFullYear()
</script>

<template>
  <div class="min-h-screen flex flex-col bg-slate-50">
    <header class="bg-white border-b border-slate-200">
      <div class="max-w-xl mx-auto px-4 h-14 flex items-center justify-between gap-3">
        <NuxtLink to="/medico-online" class="flex items-center gap-2.5 min-w-0" aria-label="Médico online do bula">
          <BulaLogo :height="26" />
          <span class="text-[12.5px] font-semibold text-slate-500 border-l border-slate-200 pl-2.5 whitespace-nowrap">Médico online</span>
        </NuxtLink>
        <NuxtLink
          v-if="paciente.logado.value && route.path !== '/medico-online/conta'"
          to="/medico-online/conta"
          class="text-[13px] font-bold text-bula-600 hover:text-bula-700 whitespace-nowrap"
        >
          Minhas consultas
        </NuxtLink>
      </div>
    </header>

    <main class="flex-1 w-full max-w-xl mx-auto px-4 py-5 sm:py-8">
      <slot />
    </main>

    <footer class="border-t border-slate-200 bg-white">
      <div class="max-w-xl mx-auto px-4 py-4 space-y-1.5 text-[12.5px] text-slate-500">
        <p class="font-semibold text-slate-700">
          Emergência? Ligue 192 (SAMU) ou vá ao pronto-socorro mais próximo.
        </p>
        <p>Atendimento por médicos com CRM ativo, pela Resolução CFM 2.314/2022. © {{ ano }} bula</p>
        <p class="flex flex-wrap gap-x-4">
          <a href="/privacidade" target="_blank" rel="noopener" class="font-semibold text-slate-600 hover:text-slate-800 underline underline-offset-2">Política de privacidade</a>
          <a href="/termos" target="_blank" rel="noopener" class="font-semibold text-slate-600 hover:text-slate-800 underline underline-offset-2">Termos de uso</a>
        </p>
      </div>
    </footer>
  </div>
</template>
