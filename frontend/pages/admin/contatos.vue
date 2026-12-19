<script setup lang="ts">
/**
 * Contatos recebidos pelo formulário da landing (super_admin).
 * Dado pessoal: apague quem não vai virar cliente.
 */
import { useLeadsAdmin, LEAD_STATUS, type Lead, type LeadStatus } from '~/composables/useLanding'

definePageMeta({ layout: 'default' })

const api = useLeadsAdmin()
const leads = ref<Lead[]>([])
const filtro = ref<LeadStatus | ''>('')
const carregando = ref(true)
const erro = ref('')

async function carregar() {
  carregando.value = true
  erro.value = ''
  try {
    leads.value = (await api.list(filtro.value)).data
  } catch (e) {
    erro.value = mensagemErro(e, 'Não foi possível carregar os contatos.')
  } finally {
    carregando.value = false
  }
}
onMounted(carregar)
watch(filtro, carregar)

async function mudarStatus(l: Lead, status: LeadStatus) {
  const anterior = l.status
  l.status = status
  try {
    await api.setStatus(l.id, status)
  } catch (e) {
    l.status = anterior
    erro.value = mensagemErro(e)
  }
}

async function excluir(l: Lead) {
  if (!confirm(`Apagar o contato de ${l.name}? Não dá para desfazer.`)) return
  try {
    await api.remove(l.id)
    leads.value = leads.value.filter((x) => x.id !== l.id)
  } catch (e) {
    erro.value = mensagemErro(e, 'Não foi possível apagar.')
  }
}

const linkZap = (phone: string) => `https://wa.me/55${phone.replace(/\D/g, '')}`

const corStatus: Record<LeadStatus, string> = {
  novo: 'bg-bula-50 text-bula-700 border-bula-200',
  em_contato: 'bg-amber-50 text-amber-800 border-amber-200',
  cliente: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  descartado: 'bg-slate-100 text-slate-600 border-slate-200',
}
</script>

<template>
  <div class="px-4 py-5 sm:p-6 lg:p-8">
    <div class="max-w-7xl mx-auto">
      <div class="flex flex-wrap items-start justify-between gap-4 mb-6">
        <div>
          <h1 class="page-title">Contatos</h1>
          <p class="text-sm text-slate-500 mt-0.5">Quem pediu contato pela landing. Apague quem não for virar cliente (LGPD).</p>
        </div>
        <select v-model="filtro" class="input !w-auto" aria-label="Filtrar por situação">
          <option value="">Todas as situações</option>
          <option v-for="(rotulo, chave) in LEAD_STATUS" :key="chave" :value="chave">{{ rotulo }}</option>
        </select>
      </div>

      <p v-if="erro" class="mb-4 rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700" role="alert">{{ erro }}</p>

      <div v-if="carregando" class="py-20 text-center text-sm text-slate-500">Carregando…</div>

      <div v-else-if="leads.length === 0" class="card p-10 text-center">
        <h2 class="section-title">Nenhum contato {{ filtro ? 'nessa situação' : 'ainda' }}</h2>
        <p class="mt-2 text-sm text-slate-500">Os pedidos do formulário "Quero conhecer" aparecem aqui.</p>
      </div>

      <div v-else class="card overflow-x-auto">
        <table class="w-full min-w-[640px] text-sm">
          <thead>
            <tr class="text-left text-xs font-bold uppercase tracking-wide text-slate-500 border-b border-slate-200">
              <th class="px-5 py-3">Recebido</th>
              <th class="px-5 py-3">Nome</th>
              <th class="px-5 py-3">WhatsApp</th>
              <th class="px-5 py-3">E-mail</th>
              <th class="px-5 py-3">Especialidade · cidade</th>
              <th class="px-5 py-3">Situação</th>
              <th class="px-5 py-3"><span class="sr-only">Ações</span></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="l in leads" :key="l.id" class="border-b border-slate-100 last:border-0 align-top">
              <td class="px-5 py-3.5 whitespace-nowrap text-slate-500">{{ formatDateTimeBR(l.createdAt) }}</td>
              <td class="px-5 py-3.5">
                <div class="font-semibold text-slate-900">{{ l.name }}</div>
                <div v-if="l.message" class="text-xs text-slate-500">{{ l.message }}</div>
                <div v-if="l.source" class="text-xs text-slate-400">origem: {{ l.source }}</div>
              </td>
              <td class="px-5 py-3.5 whitespace-nowrap">
                <a :href="linkZap(l.phone)" target="_blank" rel="noopener" class="font-semibold text-bula-600 hover:underline">{{ maskPhone(l.phone) }}</a>
              </td>
              <td class="px-5 py-3.5">
                <a v-if="l.email" :href="`mailto:${l.email}`" class="text-slate-700 hover:underline">{{ l.email }}</a>
                <span v-else class="text-slate-400">-</span>
              </td>
              <td class="px-5 py-3.5 text-slate-700">
                {{ [l.specialty, l.city].filter(Boolean).join(' · ') || '-' }}
              </td>
              <td class="px-5 py-3.5">
                <select
                  :value="l.status"
                  class="rounded-lg border px-2.5 py-1.5 text-xs font-bold"
                  :class="corStatus[l.status]"
                  :aria-label="`Situação de ${l.name}`"
                  @change="mudarStatus(l, ($event.target as HTMLSelectElement).value as LeadStatus)"
                >
                  <option v-for="(rotulo, chave) in LEAD_STATUS" :key="chave" :value="chave">{{ rotulo }}</option>
                </select>
              </td>
              <td class="px-5 py-3.5 text-right">
                <button type="button" class="text-xs font-semibold text-red-600 hover:underline" @click="excluir(l)">Apagar</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
</template>
