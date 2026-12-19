<script setup lang="ts">
import { COR_PEDIDO, PARENTESCOS, reaisPaciente, ROTULO_MODALIDADE, usePaciente, type EuPaciente, type PedidoResumo } from '~/composables/usePaciente'

/** Minhas consultas: histórico, pessoas da conta e sair. */
definePageMeta({ layout: 'paciente' })
useHead({ title: 'Minhas consultas · Médico online', meta: [{ name: 'robots', content: 'noindex' }] })

const paciente = usePaciente()
const confirmar = useConfirmar()
const aviso = useAviso()

const eu = ref<EuPaciente | null>(null)
const pedidos = ref<PedidoResumo[]>([])
const carregando = ref(true)
const erro = ref('')

async function carregar() {
  try {
    const [a, b] = await Promise.all([paciente.eu(), paciente.pedidos()])
    eu.value = a.data
    pedidos.value = b.data
  } catch (e: any) {
    if (e?.status === 401) return navigateTo('/medico-online')
    erro.value = mensagemErro(e, 'Não foi possível carregar.')
  } finally {
    carregando.value = false
  }
}
onMounted(() => {
  if (!paciente.logado.value) return navigateTo('/medico-online')
  carregar()
})

async function remover(id: number, nome: string) {
  const ok = await confirmar({ titulo: `Tirar ${nome.split(' ')[0]} da conta?`, mensagem: 'As consultas já feitas continuam no histórico.', confirmar: 'Tirar', perigo: true })
  if (!ok) return
  try {
    await paciente.removerPessoa(id)
    await carregar()
  } catch (e: any) {
    aviso.erro(mensagemErro(e, 'Não foi possível tirar.'))
  }
}

async function sair() {
  await paciente.sair()
  await navigateTo('/medico-online')
}
</script>

<template>
  <div class="space-y-5">
    <div class="flex items-center justify-between gap-3">
      <h1 class="text-[22px] font-extrabold text-marinho-900">Minhas consultas</h1>
      <NuxtLink v-if="eu && !eu.pedidoVivo" to="/medico-online" class="btn-primary h-10 inline-flex items-center">Nova consulta</NuxtLink>
    </div>
    <p v-if="erro" class="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700" role="alert">{{ erro }}</p>
    <div v-if="carregando" class="py-16 text-center text-sm text-slate-500">Carregando…</div>

    <template v-else-if="eu">
      <NuxtLink
        v-if="eu.pedidoVivo"
        :to="`/medico-online/pedido/${eu.pedidoVivo.codigo}`"
        class="card px-4 py-3.5 flex items-center justify-between gap-3 border-bula-200 bg-bula-50"
      >
        <span class="text-[14.5px] font-bold text-bula-700">Você tem um pedido em andamento</span>
        <span class="text-[13px] font-bold text-bula-600 whitespace-nowrap">Abrir</span>
      </NuxtLink>

      <section class="card divide-y divide-slate-100">
        <p v-if="!pedidos.length" class="px-4 py-6 text-center text-[14px] text-slate-500">Nenhuma consulta ainda.</p>
        <NuxtLink v-for="p in pedidos" :key="p.codigo" :to="`/medico-online/pedido/${p.codigo}`" class="flex items-start justify-between gap-3 px-4 py-3.5 hover:bg-slate-50">
          <span class="min-w-0">
            <span class="block text-[14.5px] font-bold text-slate-900 truncate">{{ p.pessoa.split(' ')[0] }} · {{ ROTULO_MODALIDADE[p.modalidade] }}</span>
            <span class="block text-[12.5px] text-slate-500">
              {{ formatDateTimeBR(p.criadoEm) }}<template v-if="p.medico"> · {{ p.medico }}</template><template v-if="p.pagoEm && p.totalCentavos"> · {{ reaisPaciente(p.totalCentavos) }}</template>
            </span>
          </span>
          <span class="badge shrink-0" :class="COR_PEDIDO[p.status] ?? 'bg-slate-100 text-slate-600'">{{ p.rotulo }}</span>
        </NuxtLink>
      </section>

      <section class="space-y-2">
        <h2 class="section-title">Pessoas da conta</h2>
        <div class="card divide-y divide-slate-100">
          <div v-for="p in eu.pessoas" :key="p.id" class="flex items-center justify-between gap-3 px-4 py-3">
            <span class="min-w-0">
              <span class="block text-[14.5px] font-semibold text-slate-900 truncate">{{ p.nome }}</span>
              <span class="block text-[12.5px] text-slate-500">
                {{ p.idade }} anos · {{ p.titular ? 'titular da conta' : PARENTESCOS.find((x) => x.valor === p.parentesco)?.rotulo }}
              </span>
            </span>
            <button v-if="!p.titular" type="button" class="text-[13px] font-semibold text-slate-500 hover:text-red-700 shrink-0" @click="remover(p.id, p.nome)">Tirar</button>
          </div>
        </div>
      </section>

      <div class="flex items-center justify-between gap-3 text-[13px] text-slate-500">
        <span>Conta do celular {{ eu.conta.celular }}</span>
        <button type="button" class="font-semibold text-slate-600 hover:text-slate-900" @click="sair">Sair</button>
      </div>
    </template>
  </div>
</template>
