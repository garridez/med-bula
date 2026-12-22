<script setup lang="ts">
// Layout das telas sem login (dez/2026): formulário à esquerda, vitrine do
// produto em azul-marinho à direita (some abaixo de lg).
const ano = new Date().getFullYear()

const agendaExemplo = [
  { hora: '08:30', nome: 'Mariana Costa', tipo: 'Retorno · Unimed', status: 'Confirmado', cls: 'bg-emerald-50 text-emerald-700', destaque: false },
  { hora: '09:00', nome: 'Paulo Henrique Souza', tipo: 'Primeira consulta · Particular', status: 'Em atendimento', cls: 'bg-bula-100 text-bula-700', destaque: true },
  { hora: '09:30', nome: 'Helena Martins', tipo: 'Retorno · Bradesco Saúde', status: 'A confirmar', cls: 'bg-amber-50 text-amber-800', destaque: false },
]
</script>

<template>
  <div class="min-h-screen flex bg-white">
    <!-- Formulário -->
    <div class="flex-1 min-w-0 flex flex-col justify-between gap-12 px-6 py-8 sm:px-12 lg:px-14 lg:py-10">
      <!-- vt-marca: a marca "voa" da landing para cá (View Transitions) -->
      <BulaLogo :height="40" class="self-start vt-marca" />

      <div class="w-full max-w-[400px] mx-auto">
        <slot />
      </div>

      <div class="flex flex-wrap items-center gap-x-5 gap-y-2 text-[12.5px] text-slate-600">
        <span class="flex items-center gap-1.5">
          <svg class="w-4 h-4 text-emerald-700" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z" /><path d="M9 12l2 2 4-4" /></svg>
          Assinatura ICP-Brasil
        </span>
        <span class="flex items-center gap-1.5">
          <svg class="w-4 h-4 text-emerald-700" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>
          Dados de saúde protegidos (LGPD)
        </span>
        <NuxtLink to="/privacidade" class="hover:text-slate-800 underline underline-offset-2">Privacidade</NuxtLink>
        <NuxtLink to="/termos" class="hover:text-slate-800 underline underline-offset-2">Termos</NuxtLink>
        <span class="ml-auto">© {{ ano }} bula</span>
      </div>
    </div>

    <!-- Vitrine -->
    <div class="hidden lg:flex lg:w-1/2 bg-marinho-900 text-white p-14 flex-col justify-center gap-10">
      <div class="max-w-[520px] space-y-3.5">
        <p class="flex items-center gap-2.5 text-[13px] font-bold uppercase tracking-[0.08em] text-[#ff8a80]">
          <IconeEcg class="w-[22px] h-[22px] shrink-0" />
          Para consultórios
        </p>
        <h2 class="text-[40px] leading-[1.1] font-extrabold tracking-tight">
          O consultório inteiro numa tela só.
        </h2>
        <p class="text-base leading-relaxed text-marinho-100">
          Agenda, prontuário e receitas assinadas digitalmente, do jeito que o médico atende.
        </p>
      </div>

      <div class="max-w-[520px] rounded-[18px] bg-white text-slate-900 p-5 space-y-3 shadow-[0_24px_60px_rgba(0,0,0,0.35)]" aria-hidden="true">
        <div class="flex items-center justify-between">
          <span class="text-[15px] font-bold">Agenda de hoje</span>
          <span class="text-[13px] text-slate-500">exemplo</span>
        </div>
        <div
          v-for="a in agendaExemplo"
          :key="a.hora"
          class="flex items-center gap-3.5 rounded-xl p-3"
          :class="a.destaque ? 'border-[1.5px] border-bula-500 bg-bula-50' : 'bg-[#f6f7f9]'"
        >
          <span class="w-12 text-sm font-bold">{{ a.hora }}</span>
          <div class="flex-1 min-w-0">
            <div class="text-sm font-semibold truncate">{{ a.nome }}</div>
            <div class="text-[12.5px] text-slate-500 truncate">{{ a.tipo }}</div>
          </div>
          <span class="badge" :class="a.cls">{{ a.status }}</span>
        </div>
      </div>

      <div class="max-w-[520px] flex items-center gap-3.5 rounded-2xl bg-marinho-700 border border-marinho-600 px-[18px] py-4">
        <span class="w-10 h-10 rounded-[10px] bg-emerald-700 flex items-center justify-center shrink-0">
          <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5" /><path d="M9 14l2 2 4-4" /></svg>
        </span>
        <div>
          <div class="text-sm font-bold">Receita assinada com certificado digital</div>
          <div class="text-[13px] text-marinho-100">ICP-Brasil, pronta para o paciente</div>
        </div>
      </div>
    </div>
  </div>
</template>
