<script setup lang="ts">
/**
 * "Não quero receber": o segundo botão do convite que o médico recebe no
 * WhatsApp. Abrir o link não muda nada (prévia de link não recusa convite):
 * a recusa só acontece quando a pessoa confirma aqui.
 */
definePageMeta({ layout: 'auth' })
useHead({ title: 'Parar de receber convites · med.bula', meta: [{ name: 'robots', content: 'noindex' }] })

const route = useRoute()
const { apiBase } = useRuntimeConfig().public
const token = String(route.params.token || '')

const estado = ref<'pergunta' | 'enviando' | 'feito' | 'erro'>('pergunta')
async function recusar() {
  estado.value = 'enviando'
  try {
    await $fetch(`${apiBase}/api/public/rede/convites/${encodeURIComponent(token)}/recusar`, { method: 'POST', body: {} })
    estado.value = 'feito'
  } catch {
    estado.value = 'erro'
  }
}
</script>

<template>
  <div class="space-y-5" data-convite-sair>
    <template v-if="estado === 'feito'">
      <h1 class="text-[22px] font-extrabold text-marinho-900">Pronto</h1>
      <p class="text-[15px] text-slate-700" data-sair-feito>Você não vai mais receber convites do bula neste número.</p>
      <p class="text-[13.5px] text-slate-500">
        Mudou de ideia? O seu convite continua valendo:
        <NuxtLink :to="`/rede/convite/${token}`" class="font-semibold text-bula-600">ver o convite</NuxtLink>.
      </p>
    </template>
    <template v-else>
      <h1 class="text-[22px] font-extrabold text-marinho-900">Parar de receber convites?</h1>
      <p class="text-[15px] text-slate-700">
        O bula.com.br convidou você para atender pacientes por vídeo pelo med.bula. Se não tiver interesse, confirme abaixo e não enviamos mais mensagens sobre isso.
      </p>
      <p v-if="estado === 'erro'" class="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-800" role="alert">
        Não foi possível registrar agora. O link pode ter vencido. Tente de novo em instantes.
      </p>
      <button type="button" class="btn-primary w-full h-12" :disabled="estado === 'enviando'" data-sair-confirmar @click="recusar">
        {{ estado === 'enviando' ? 'Registrando…' : 'Não quero receber' }}
      </button>
      <NuxtLink :to="`/rede/convite/${token}`" class="btn-secondary w-full h-12 inline-flex items-center justify-center">Ver o convite</NuxtLink>
    </template>
  </div>
</template>
