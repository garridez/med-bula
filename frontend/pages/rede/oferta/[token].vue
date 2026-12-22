<script setup lang="ts">
import { useAuthStore } from '~/stores/auth'
import { quemDaOferta, reais, ROTULO_MODALIDADE_REDE, useOfertaLink, type OfertaMedico, type PedidoAceito } from '~/composables/useRede'

/**
 * Link da oferta no WhatsApp do médico: mostra o pedido (sem a queixa) e
 * deixa aceitar ou recusar sem login. Depois do aceite, o atendimento é no
 * painel (/rede), com login.
 */
definePageMeta({ layout: false })
useHead({ title: 'Pedido de consulta do bula · med.bula', meta: [{ name: 'robots', content: 'noindex, nofollow' }] })

const route = useRoute()
const auth = useAuthStore()
const link = useOfertaLink()
const token = computed(() => String(route.params.token ?? ''))

const carregando = ref(true)
const erroCarga = ref('')
const erro = ref('')
const medicoNome = ref('')
const oferta = ref<OfertaMedico | null>(null)
const aceito = ref<PedidoAceito | null>(null)
const recusado = ref(false)
const ocupado = ref(false)
const agora = ref(Date.now())
let relogio: ReturnType<typeof setInterval> | null = null

async function carregar() {
  try {
    const r = await link.mostrar(token.value)
    medicoNome.value = r.data.medicoNome
    oferta.value = r.data.oferta
  } catch (e: any) {
    erroCarga.value = e?.status === 404 ? 'Este link de oferta não existe ou foi trocado.' : mensagemErro(e, 'Não foi possível abrir a oferta.')
  } finally {
    carregando.value = false
  }
}
onMounted(() => {
  if (import.meta.client && !auth.token) auth.hydrateFromStorage()
  carregar()
  relogio = setInterval(() => (agora.value = Date.now()), 1000)
})
onBeforeUnmount(() => relogio && clearInterval(relogio))

const segundos = computed(() => Math.max(0, Math.floor((new Date(oferta.value?.expiraEm ?? 0).getTime() - agora.value) / 1000)))
const resta = computed(() => `${Math.floor(segundos.value / 60)}:${String(segundos.value % 60).padStart(2, '0')}`)
const situacao = computed(() => {
  const o = oferta.value
  if (!o) return 'erro'
  if (aceito.value || o.resposta === 'aceitou') return 'aceitou'
  if (recusado.value || o.resposta === 'recusou') return 'recusou'
  if (o.resposta === 'perdeu') return 'perdeu'
  if (o.resposta === 'expirou' || o.pedidoStatus !== 'aberto' || segundos.value <= 0) return 'fechou'
  return 'aberta'
})

async function aceitar() {
  if (ocupado.value) return
  ocupado.value = true
  erro.value = ''
  try {
    aceito.value = (await link.aceitar(token.value)).data
  } catch (e: any) {
    erro.value = mensagemErro(e, 'Não foi possível aceitar.')
    await carregar()
  } finally {
    ocupado.value = false
  }
}
async function recusar() {
  if (ocupado.value) return
  ocupado.value = true
  erro.value = ''
  try {
    await link.recusar(token.value)
    recusado.value = true
  } catch (e: any) {
    erro.value = mensagemErro(e, 'Não foi possível recusar.')
    await carregar()
  } finally {
    ocupado.value = false
  }
}
const destinoPainel = computed(() => (auth.token ? '/rede' : '/login'))
</script>

<template>
  <div class="min-h-screen bg-slate-50 flex flex-col">
    <header class="bg-white border-b border-slate-200 px-5 py-4">
      <div class="max-w-md mx-auto flex items-center gap-3">
        <BulaLogo :height="28" />
        <span class="text-xs text-slate-500 border-l border-slate-200 pl-3">Pacientes do bula</span>
      </div>
    </header>

    <main class="flex-1 px-4 py-6 sm:py-12">
      <div class="max-w-md mx-auto space-y-4">
        <div v-if="carregando" class="card p-12 text-center text-slate-500">Carregando…</div>
        <div v-else-if="erroCarga" class="card p-8 text-center space-y-1">
          <h1 class="text-base font-semibold text-slate-900">Oferta indisponível</h1>
          <p class="text-sm text-slate-600">{{ erroCarga }}</p>
        </div>

        <template v-else-if="oferta">
          <p class="text-[14px] text-slate-600">Olá, {{ medicoNome.split(' ')[0] }}. Um paciente do bula pediu consulta agora.</p>

          <section class="card p-5 space-y-4">
            <div class="flex items-start justify-between gap-3">
              <div>
                <p class="text-[12.5px] font-bold uppercase tracking-wide text-bula-600">{{ ROTULO_MODALIDADE_REDE[oferta.modalidade] }}</p>
                <p class="text-[22px] font-extrabold text-marinho-900">{{ reais(oferta.honorarioCentavos) }}</p>
                <p class="text-[13.5px] text-slate-600">{{ quemDaOferta(oferta) }}{{ oferta.dependente ? ', atendido pelo responsável' : '' }}</p>
              </div>
              <span v-if="situacao === 'aberta'" class="badge bg-amber-50 text-amber-800 tabular-nums">{{ resta }}</span>
            </div>
            <p class="text-[13px] leading-relaxed text-slate-500">
              O que o paciente escreveu e as fotos abrem para você no atendimento, depois do Pix.
              O honorário é seu, inteiro, enviado por Pix depois da consulta.
            </p>

            <p v-if="erro" class="text-sm text-red-700" role="alert">{{ erro }}</p>

            <div v-if="situacao === 'aberta'" class="flex gap-2">
              <button type="button" class="btn-primary flex-1 h-12" :disabled="ocupado" @click="aceitar">Aceitar</button>
              <button type="button" class="btn-secondary h-12" :disabled="ocupado" @click="recusar">Recusar</button>
            </div>

            <div v-else-if="situacao === 'aceitou'" class="rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-3 space-y-2">
              <p class="text-[15px] font-bold text-emerald-800">O pedido é seu.</p>
              <p class="text-[13.5px] text-emerald-900">
                O paciente tem alguns minutos para pagar o Pix. Assim que cair, o atendimento abre no painel.
              </p>
              <NuxtLink :to="destinoPainel" class="btn-primary h-11 w-full inline-flex items-center justify-center">
                {{ auth.token ? 'Abrir o painel' : 'Entrar no med.bula' }}
              </NuxtLink>
            </div>

            <p v-else-if="situacao === 'recusou'" class="rounded-xl bg-slate-100 px-4 py-3 text-[14px] text-slate-700">Pedido recusado. Obrigado por responder.</p>
            <p v-else-if="situacao === 'perdeu'" class="rounded-xl bg-slate-100 px-4 py-3 text-[14px] text-slate-700">Outro médico aceitou antes. Os próximos pedidos chegam do mesmo jeito.</p>
            <p v-else class="rounded-xl bg-slate-100 px-4 py-3 text-[14px] text-slate-700">Esta oferta não está mais aberta.</p>
          </section>

          <div class="flex flex-wrap items-center justify-between gap-3 px-1" data-oferta-horarios>
            <p class="text-[13px] text-slate-500">Prefere receber pedidos só em alguns horários?</p>
            <NuxtLink to="/rede/horarios" class="btn-secondary h-10 inline-flex items-center">Definir meus horários</NuxtLink>
          </div>
        </template>
      </div>
    </main>
  </div>
</template>
