<script setup lang="ts">
import type { DadosEnvio } from '~/components/EnviarDocumentoModal.vue'
import type { EnvioWhatsApp } from '~/composables/useDocuments'
import { useDocuments, type Document } from '~/composables/useDocuments'
import { useSignature } from '~/composables/useSignature'
import { formatDateTimeBR } from '~/utils/format'

const aviso = useAviso()
const envio = ref<DadosEnvio | null>(null)

const docsApi = useDocuments()
const sig = useSignature()
const documents = ref<Document[]>([])
const loading = ref(true)
const filterType = ref<string>('all')
const sendingWa = ref<string | null>(null)
const sigModalOpen = ref(false)
const sigDocIds = ref<string[]>([])
const sigMotivo = ref<'exige_aprovacao' | 'sessao_encerrada' | null>(null)
const assinatura = useAssinaturaAtiva()

// Com a assinatura do dia ativa, sai direto; o que sobrar vai para o QR code.
async function assinar(ids: string[]) {
  if (!ids.length || assinatura.assinando.value) return
  const r = await assinatura.assinar(ids)
  if (r.assinados.length) {
    aviso.sucesso(textoAssinados(r.assinados.length))
    await load()
  }
  for (const f of r.falhas) aviso.erro(f.error)
  if (!r.pendentes.length) return
  sigDocIds.value = r.pendentes
  sigMotivo.value = r.motivoPendente
  sigModalOpen.value = true
}

async function load() {
  loading.value = true
  try {
    const res = await docsApi.listAll()
    documents.value = res.data
  } catch (e) {
    console.error(e)
  } finally {
    loading.value = false
  }
}

onMounted(load)

const filtered = computed(() => {
  if (filterType.value === 'all') return documents.value
  return documents.value.filter((d) => d.type === filterType.value)
})

const typeLabel = (t: string) =>
  ({
    prescription: 'Receita',
    exam_request: 'Pedido de exame',
    medical_certificate: 'Atestado',
  } as any)[t] || t

const typeBadge = (t: string) =>
  ({
    prescription: 'bg-bula-50 text-bula-700 ring-1 ring-bula-200',
    exam_request: 'bg-blue-50 text-blue-700 ring-1 ring-blue-200',
    medical_certificate: 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200',
  } as any)[t] || 'bg-slate-100'

const statusLabel = (s: string) =>
  ({
    draft: 'Rascunho',
    awaiting_signature: 'Aguardando assinatura',
    signed: 'Assinado',
    delivered: 'Entregue',
    cancelled: 'Cancelado',
  } as any)[s] || s

const statusBadge = (s: string) =>
  ({
    draft: 'bg-slate-100 text-slate-700',
    awaiting_signature: 'bg-amber-50 text-amber-700 ring-1 ring-amber-200',
    signed: 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200',
    delivered: 'bg-blue-50 text-blue-700 ring-1 ring-blue-200',
    cancelled: 'bg-slate-50 text-slate-400 line-through',
  } as any)[s] || 'bg-slate-100'

function openSignFor(doc: Document) {
  assinar([doc.id])
}

function signAllPending() {
  assinar(filtered.value.filter((d) => d.status === 'awaiting_signature').map((d) => d.id))
}

async function openPdf(doc: Document) {
  try {
    await docsApi.openPdf(doc.id)
  } catch (e: any) {
    aviso.erro(mensagemErro(e, 'Não foi possível abrir o PDF.'))
  }
}

async function sendWA(doc: Document) {
  sendingWa.value = doc.id
  try {
    const res = await sig.sendToWhatsApp(doc.id)
    if (res.data.envio) doc.whatsapp = res.data.envio
    envio.value = { ...res.data, pacienteNome: doc.patient?.fullName, documentId: doc.id }
  } catch (e: any) {
    aviso.erro(mensagemErro(e, 'Não foi possível enviar.'))
  } finally {
    sendingWa.value = null
  }
}

/** O modal acompanhou o envio: a linha da tabela mostra o mesmo status. */
function envioAtualizado(e: EnvioWhatsApp) {
  const doc = documents.value.find((d) => d.id === envio.value?.documentId)
  if (doc) doc.whatsapp = e
}

const pendingCount = computed(
  () => documents.value.filter((d) => d.status === 'awaiting_signature').length
)
</script>

<template>
  <div class="p-6 max-w-7xl mx-auto animate-fade-in">
    <div class="flex items-center justify-between mb-6">
      <div>
        <h1 class="page-title">Documentos</h1>
        <p class="text-sm text-slate-500 mt-0.5">
          Receitas, pedidos de exame e atestados emitidos
        </p>
      </div>
      <button
        v-if="pendingCount > 0"
        @click="signAllPending"
        class="btn-primary"
        :disabled="assinatura.assinando.value"
      >
        {{ assinatura.assinando.value ? 'Assinando…' : `Assinar ${pendingCount} pendente${pendingCount === 1 ? '' : 's'}` }}
      </button>
    </div>

    <!-- Filtros -->
    <div class="flex gap-2 mb-4">
      <button
        v-for="f in [
          { id: 'all', label: 'Todos' },
          { id: 'prescription', label: 'Receitas' },
          { id: 'exam_request', label: 'Exames' },
          { id: 'medical_certificate', label: 'Atestados' },
        ]"
        :key="f.id"
        @click="filterType = f.id"
        class="px-3 py-1.5 text-sm font-medium rounded-full transition"
        :class="
          filterType === f.id
            ? 'bg-bula-500 text-white'
            : 'bg-white text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50'
        "
      >
        {{ f.label }}
      </button>
    </div>

    <div v-if="loading" class="card p-12 text-center text-slate-500">Carregando…</div>
    <div v-else-if="filtered.length === 0" class="card p-12 text-center text-slate-500">
      <p class="font-medium mb-1">Nenhum documento ainda</p>
      <p class="text-sm">Receitas, pedidos de exame e atestados emitidos nas consultas aparecem aqui.</p>
    </div>
    <div v-else class="card overflow-hidden">
      <table class="w-full">
        <thead class="bg-slate-50 text-xs font-medium text-slate-500 uppercase tracking-wider">
          <tr>
            <th class="text-left px-6 py-3">Tipo</th>
            <th class="text-left px-6 py-3">Paciente</th>
            <th class="text-left px-6 py-3">Médico</th>
            <th class="text-left px-6 py-3">Emitido em</th>
            <th class="text-left px-6 py-3">Status</th>
            <th class="text-right px-6 py-3"></th>
          </tr>
        </thead>
        <tbody class="divide-y divide-slate-100">
          <tr v-for="doc in filtered" :key="doc.id" class="hover:bg-slate-50/70">
            <td class="px-6 py-3">
              <span class="badge" :class="typeBadge(doc.type)">{{ typeLabel(doc.type) }}</span>
              <span v-if="doc.sncrTipo" class="block text-[11px] text-slate-500 mt-1">
                {{ doc.sncrNumero ? `N.º ${doc.sncrNumero}` : 'Controlada sem número (transição)' }}
              </span>
            </td>
            <td class="px-6 py-3 text-sm font-medium text-slate-900">
              {{ doc.patient?.fullName || '-' }}
            </td>
            <td class="px-6 py-3 text-sm text-slate-600">
              {{ doc.doctor?.fullName || '-' }}
            </td>
            <td class="px-6 py-3 text-sm text-slate-600">{{ formatDateTimeBR(doc.createdAt) }}</td>
            <td class="px-6 py-3">
              <span class="badge" :class="statusBadge(doc.status)">{{ statusLabel(doc.status) }}</span>
              <EnvioWhatsappSelo v-if="doc.whatsapp" :envio="doc.whatsapp" class="!flex w-fit mt-1" />
            </td>
            <td class="px-6 py-3 text-right whitespace-nowrap">
              <div class="inline-flex items-center gap-1">
                <button
                  @click="openPdf(doc)"
                  type="button"
                  class="text-[13px] font-bold text-slate-700 hover:text-slate-900 px-2"
                >
                  Ver PDF
                </button>
                <button
                  v-if="doc.status === 'awaiting_signature'"
                  @click="openSignFor(doc)"
                  type="button"
                  class="text-[13px] font-bold text-bula-700 hover:text-bula-800 px-2"
                >
                  Assinar
                </button>
                <button
                  v-if="doc.status === 'signed' || doc.status === 'delivered'"
                  @click="sendWA(doc)"
                  :disabled="sendingWa === doc.id"
                  type="button"
                  class="text-[13px] font-bold text-emerald-700 hover:text-emerald-800 px-2 disabled:opacity-50"
                  title="Enviar ao paciente pelo WhatsApp"
                >
                  {{ sendingWa === doc.id ? 'Enviando…' : doc.whatsapp ? 'Reenviar' : 'Enviar' }}
                </button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <EnviarDocumentoModal :open="!!envio" :dados="envio" @close="envio = null" @atualizado="envioAtualizado" />
    <SignatureModal
      :open="sigModalOpen"
      :document-ids="sigDocIds"
      default-provider="vidaas"
      :motivo="sigMotivo"
      @close="sigModalOpen = false"
      @signed="
        (ids: string[]) => {
          sigModalOpen = false
          aviso.sucesso(textoAposQr(ids.length, assinatura.ativa.value ? assinatura.ate.value : ''))
          load()
        }
      "
    />
  </div>
</template>
