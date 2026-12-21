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

// ---- averiguação: o paciente não entrou na sala e o honorário está retido ----
const decisao = reactive({ qual: 'remarcar' as 'remarcar' | 'liberar' | 'devolver', motivo: '', quando: '' })
const decidindo = ref(false)
const TEXTO_DECISAO: Record<string, string> = {
  remarcar: 'Nova consulta com o mesmo médico, sem novo pagamento. Avise os dois: o link novo fica na tela do pedido do paciente e a consulta entra na agenda do médico. Não sai aviso automático.',
  liberar: 'O paciente faltou sem justificativa: o honorário vai para o médico.',
  devolver: 'O valor volta para o paciente por Pix e o crédito do médico é cancelado.',
}
async function decidirAusencia() {
  if (!aberto.value) return
  if (decisao.motivo.trim().length < 5) return aviso.erro('Escreva o motivo da decisão.')
  if (decisao.qual === 'remarcar' && !decisao.quando) return aviso.erro('Informe a nova data e hora.')
  decidindo.value = true
  try {
    await api.decidirAusencia(aberto.value.codigo, {
      decisao: decisao.qual,
      motivo: decisao.motivo.trim(),
      quando: decisao.qual === 'remarcar' ? new Date(decisao.quando).toISOString() : undefined,
    })
    aviso.sucesso('Decisão registrada.')
    decisao.motivo = ''
    decisao.quando = ''
    aberto.value = (await api.pedido(aberto.value.codigo)).data
    await carregar()
  } catch (e: any) {
    aviso.erro(mensagemErro(e))
  } finally {
    decidindo.value = false
  }
}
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
        <form v-if="aberto.status === 'paciente_ausente'" class="rounded-xl border border-amber-200 bg-amber-50/60 p-4 space-y-3" data-averiguacao @submit.prevent="decidirAusencia">
          <div>
            <h3 class="text-[14px] font-bold text-slate-900">Averiguação: o paciente não entrou na sala</h3>
            <p class="text-[13px] text-slate-600">O honorário está retido. Fale com o paciente e registre a decisão. Ela fica na trilha com o seu nome.</p>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <label v-for="q in (['remarcar', 'liberar', 'devolver'] as const)" :key="q" class="flex items-center gap-2 rounded-lg border bg-white px-3 min-h-[44px] cursor-pointer text-[13.5px] font-semibold" :class="decisao.qual === q ? 'border-bula-500 text-bula-800' : 'border-slate-200 text-slate-700'">
              <input v-model="decisao.qual" type="radio" :value="q" class="accent-bula-600" />
              {{ q === 'remarcar' ? 'Remarcar' : q === 'liberar' ? 'Liberar honorário' : 'Devolver ao paciente' }}
            </label>
          </div>
          <p class="text-[13px] text-slate-700">{{ TEXTO_DECISAO[decisao.qual] }}</p>
          <div v-if="decisao.qual === 'remarcar'">
            <label class="label" for="av-quando">Nova data e hora</label>
            <input id="av-quando" v-model="decisao.quando" type="datetime-local" class="input max-w-xs" data-averiguacao-quando />
          </div>
          <div>
            <label class="label" for="av-motivo">Motivo</label>
            <input id="av-motivo" v-model="decisao.motivo" type="text" maxlength="300" class="input" placeholder="Ex.: paciente disse que o link não chegou" data-averiguacao-motivo />
          </div>
          <button type="submit" class="btn-primary" :disabled="decidindo" data-averiguacao-decidir>{{ decidindo ? 'Registrando…' : 'Registrar decisão' }}</button>
        </form>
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
