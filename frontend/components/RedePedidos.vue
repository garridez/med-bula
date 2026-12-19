<script setup lang="ts">
import {
  reais,
  ROTULO_ENVIO_OFERTA,
  ROTULO_RESPOSTA_OFERTA,
  useRedeAdmin,
  type PedidoAdmin,
  type PedidoAdminDetalhe,
} from '~/composables/useRede'

/**
 * Pedidos de consulta avulsa (admin). Estado, valores, horários, para quantos
 * médicos foi e o que aconteceu com cada oferta. A queixa, as fotos e o
 * contato do paciente não chegam aqui.
 */
const api = useRedeAdmin()
const aviso = useAviso()

const FILTROS: Array<{ id: string; rotulo: string }> = [
  { id: '', rotulo: 'Todos' },
  { id: 'vivos', rotulo: 'Em andamento' },
  { id: 'pago', rotulo: 'Pagos' },
  { id: 'sem_medico', rotulo: 'Sem médico' },
  { id: 'sem_pagamento', rotulo: 'Pix não pago' },
  { id: 'cancelado', rotulo: 'Cancelados' },
  { id: 'alarme', rotulo: 'Alarme' },
]
const ROTULO_ALARME: Record<string, string> = {
  peito: 'dor no peito',
  ar: 'falta de ar',
  neuro: 'sinal neurológico',
  sangue: 'sangramento',
  dor_subita: 'dor súbita',
  febre_manchas: 'febre com manchas',
  alergia: 'alergia grave',
  acidente: 'acidente',
  gestante: 'gestante',
  crianca: 'criança grave',
  autolesao: 'risco de se machucar',
}
const COR: Record<string, string> = {
  aberto: 'bg-amber-50 text-amber-800',
  aceito: 'bg-amber-50 text-amber-800',
  pago: 'bg-emerald-50 text-emerald-700',
  em_atendimento: 'bg-emerald-50 text-emerald-700',
  concluido: 'bg-slate-100 text-slate-700',
  alarme: 'bg-red-50 text-red-700',
  paciente_ausente: 'bg-orange-50 text-orange-800',
}
const ROTULO_ATOR: Record<string, string> = { paciente: 'paciente', medico: 'médico', sistema: 'sistema', admin: 'admin', efi: 'Efí' }

const filtro = ref('')
const lista = ref<PedidoAdmin[]>([])
const contagem = ref<Record<string, number>>({})
const carregando = ref(false)

async function carregar() {
  carregando.value = true
  try {
    const r = await api.pedidos(filtro.value)
    lista.value = r.data
    contagem.value = r.ultimos30Dias
  } catch (e: any) {
    aviso.erro(mensagemErro(e, 'Não foi possível carregar os pedidos.'))
  } finally {
    carregando.value = false
  }
}
onMounted(carregar)
watch(filtro, carregar)

const pagos30 = computed(() => (contagem.value.pago ?? 0) + (contagem.value.em_atendimento ?? 0) + (contagem.value.concluido ?? 0) + (contagem.value.nao_atendido ?? 0))
const enviados30 = computed(() => Object.entries(contagem.value).filter(([s]) => s !== 'alarme').reduce((t, [, n]) => t + n, 0))

const aberto = ref<PedidoAdminDetalhe | null>(null)
const abrindo = ref(false)
async function abrir(p: PedidoAdmin) {
  abrindo.value = true
  try {
    aberto.value = (await api.pedido(p.codigo)).data
  } catch (e: any) {
    aviso.erro(mensagemErro(e, 'Não foi possível abrir o pedido.'))
  } finally {
    abrindo.value = false
  }
}
</script>

<template>
  <section class="space-y-4">
    <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
      <div class="card px-4 py-3">
        <p class="text-[12px] font-semibold text-slate-500">Enviados (30 dias)</p>
        <p class="text-[20px] font-extrabold text-slate-900">{{ enviados30 }}</p>
      </div>
      <div class="card px-4 py-3">
        <p class="text-[12px] font-semibold text-slate-500">Pagos</p>
        <p class="text-[20px] font-extrabold text-emerald-700">{{ pagos30 }}</p>
      </div>
      <div class="card px-4 py-3">
        <p class="text-[12px] font-semibold text-slate-500">Sem médico</p>
        <p class="text-[20px] font-extrabold text-slate-900">{{ contagem.sem_medico ?? 0 }}</p>
      </div>
      <div class="card px-4 py-3">
        <p class="text-[12px] font-semibold text-slate-500">Alarme</p>
        <p class="text-[20px] font-extrabold text-red-700">{{ contagem.alarme ?? 0 }}</p>
      </div>
    </div>

    <div class="flex flex-wrap items-center gap-2">
      <button
        v-for="f in FILTROS"
        :key="f.id"
        type="button"
        class="h-9 px-3.5 rounded-full text-[13px] font-bold border"
        :class="filtro === f.id ? 'bg-marinho-900 text-white border-marinho-900' : 'bg-white text-slate-600 border-slate-200 hover:border-slate-300'"
        @click="filtro = f.id"
      >
        {{ f.rotulo }}
      </button>
      <button type="button" class="ml-auto btn-ghost h-9" :disabled="carregando" @click="carregar">Atualizar</button>
    </div>

    <div class="card overflow-x-auto">
      <table class="w-full text-sm">
        <thead class="text-left text-[12.5px] text-slate-500 border-b border-slate-200">
          <tr>
            <th class="px-4 py-2.5 font-semibold">Pedido</th>
            <th class="px-4 py-2.5 font-semibold">Situação</th>
            <th class="px-4 py-2.5 font-semibold hidden md:table-cell">Médico</th>
            <th class="px-4 py-2.5 font-semibold hidden md:table-cell text-right">Ofertas</th>
            <th class="px-4 py-2.5 font-semibold text-right">Total</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-slate-100">
          <tr v-if="!lista.length">
            <td colspan="5" class="px-4 py-8 text-center text-slate-500">{{ carregando ? 'Carregando…' : 'Nenhum pedido.' }}</td>
          </tr>
          <tr v-for="p in lista" :key="p.id" class="hover:bg-slate-50 cursor-pointer" @click="abrir(p)">
            <td class="px-4 py-3">
              <p class="font-semibold text-slate-900">{{ p.codigo }} · {{ p.modalidade === 'video' ? 'vídeo' : 'escrita' }}</p>
              <p class="text-[12.5px] text-slate-500">
                {{ formatDateTimeBR(p.criadoEm) }} · {{ p.idade ?? '?' }} anos{{ p.dependente ? ', dependente' : '' }}<template v-if="p.origem"> · {{ p.origem }}</template>
              </p>
            </td>
            <td class="px-4 py-3">
              <span class="badge" :class="COR[p.status] ?? 'bg-slate-100 text-slate-600'">{{ p.rotulo }}</span>
              <p v-if="p.alarme" class="text-[12px] text-red-700 mt-1">{{ p.alarme.map((a) => ROTULO_ALARME[a] ?? a).join(', ') }}</p>
            </td>
            <td class="px-4 py-3 text-slate-700 hidden md:table-cell">{{ p.medico || '-' }}</td>
            <td class="px-4 py-3 text-slate-700 hidden md:table-cell text-right">{{ p.ofertas }}</td>
            <td class="px-4 py-3 text-right whitespace-nowrap">{{ p.totalCentavos ? reais(p.totalCentavos) : '-' }}</td>
          </tr>
        </tbody>
      </table>
    </div>

    <Modal :open="!!aberto" :title="aberto ? `Pedido ${aberto.codigo}` : ''" subtitle="Sem queixa, fotos ou contato do paciente." size="lg" @close="aberto = null">
      <div v-if="aberto" class="px-4 sm:px-6 py-5 space-y-5">
        <div class="space-y-2">
          <h3 class="text-[14px] font-bold text-slate-800">Trilha</h3>
          <ol class="space-y-1.5 text-[13.5px]">
            <li v-for="(e, i) in aberto.eventos" :key="i" class="flex items-start justify-between gap-3">
              <span class="text-slate-800">{{ e.de ? `${e.de} → ` : '' }}{{ e.para }}<span class="text-slate-500"> · {{ ROTULO_ATOR[e.ator] ?? e.ator }}{{ e.motivo ? `: ${e.motivo}` : '' }}</span></span>
              <span class="text-slate-500 whitespace-nowrap">{{ formatDateTimeBR(e.em) }}</span>
            </li>
          </ol>
        </div>
        <div class="space-y-2">
          <h3 class="text-[14px] font-bold text-slate-800">Ofertas</h3>
          <p v-if="!aberto.ofertas.length" class="text-[13.5px] text-slate-500">Nenhuma.</p>
          <div v-for="o in aberto.ofertas" :key="o.id" class="flex items-start justify-between gap-3 text-[13.5px]">
            <div class="min-w-0">
              <p class="font-semibold text-slate-900 truncate">{{ o.medico }}</p>
              <p class="text-[12.5px] text-slate-500">
                WhatsApp: {{ o.envio ? ROTULO_ENVIO_OFERTA[o.envio] ?? o.envio : 'não enviado (só painel)' }}
                · painel {{ o.painelEm ? formatTimeBR(o.painelEm) : 'não abriu' }}
                · viu {{ o.vistaEm ? formatTimeBR(o.vistaEm) : 'não' }}
              </p>
            </div>
            <span class="badge shrink-0" :class="o.resposta === 'aceitou' ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'">
              {{ o.resposta ? ROTULO_RESPOSTA_OFERTA[o.resposta] ?? o.resposta : 'sem resposta' }}
            </span>
          </div>
        </div>
        <div v-if="aberto.cobrancas.length" class="space-y-2">
          <h3 class="text-[14px] font-bold text-slate-800">Cobranças</h3>
          <div v-for="c in aberto.cobrancas" :key="c.id" class="flex justify-between gap-3 text-[13.5px]">
            <span>{{ reais(c.valorCentavos) }} · {{ c.status }}</span>
            <span class="text-slate-500">{{ formatDateTimeBR(c.pagaEm ?? c.criadaEm) }}</span>
          </div>
        </div>
      </div>
    </Modal>
  </section>
</template>
