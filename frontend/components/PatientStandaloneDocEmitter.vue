<script setup lang="ts">
import { useDocuments, type PrescriptionItem, type ExamItem } from '~/composables/useDocuments'
import type { Patient } from '~/composables/usePatients'

const props = defineProps<{
  patient: Patient
}>()

const emit = defineEmits<{
  created: [doc: any]
}>()

const docsApi = useDocuments()
const activeTab = ref<'prescription' | 'exam' | 'certificate'>('prescription')

// Prescription
const prescriptionItems = ref<PrescriptionItem[]>([emptyPrescriptionItem()])
// Muda a key dos editores quando a lista é refeita (emissão, remoção). Com a
// key só pelo índice, o editor guardava o item antigo na tela depois de
// emitir, e um segundo clique emitia de novo (com controlado, gastando outro
// número do SNCR).
const versaoItens = ref(0)
function emptyPrescriptionItem(): PrescriptionItem {
  return {
    medicationId: null,
    medicationTitle: null,
    activeIngredient: null,
    laboratoryName: null,
    category: null,
    freeText: null,
    posology: null,
    prescriptionType: 'simples',
    usageType: 'nao_informada',
  }
}
function addPrescriptionItem() {
  prescriptionItems.value.push(emptyPrescriptionItem())
}
function removePrescriptionItem(idx: number) {
  prescriptionItems.value.splice(idx, 1)
  versaoItens.value++
  if (prescriptionItems.value.length === 0)
    prescriptionItems.value.push(emptyPrescriptionItem())
}

// Exam
const examItems = ref<ExamItem[]>([])

// Certificate
const certificate = reactive({
  reason: '',
  daysOff: 1 as number | null,
  cid: '',
  notes: '',
})

const saving = ref(false)
const error = ref('')

async function emitPrescription() {
  const valid = prescriptionItems.value.filter((i: any) => {
    if (i.medicationId && i.medicationTitle) return true
    if (i.freeText && i.freeText.trim()) return true
    return false
  })
  if (valid.length === 0) {
    error.value = 'Adicione pelo menos um item à receita'
    return
  }
  saving.value = true
  error.value = ''
  try {
    const res = await docsApi.create({
      type: 'prescription',
      patientId: props.patient.id,
      appointmentId: null,
      medicalRecordId: null,
      payload: { items: valid },
    })
    // Receita com item controlado volta dividida em vários documentos.
    for (const d of res.documentos?.length ? res.documentos : [res.data]) emit('created', d)
    prescriptionItems.value = [emptyPrescriptionItem()]
    versaoItens.value++
  } catch (e: any) {
    error.value = mensagemErro(e, 'Erro ao emitir receita')
  } finally {
    saving.value = false
  }
}

async function emitExam() {
  const valid = examItems.value.filter((i) => i.name.trim())
  if (valid.length === 0) {
    error.value = 'Adicione pelo menos um exame'
    return
  }
  saving.value = true
  error.value = ''
  try {
    const res = await docsApi.create({
      type: 'exam_request',
      patientId: props.patient.id,
      appointmentId: null,
      medicalRecordId: null,
      payload: { items: valid },
    })
    emit('created', res.data)
    examItems.value = []
  } catch (e: any) {
    error.value = mensagemErro(e, 'Erro ao emitir pedido')
  } finally {
    saving.value = false
  }
}

async function emitCertificate() {
  if (certificate.daysOff === null || certificate.daysOff < 0) {
    error.value = 'Informe os dias de afastamento (0 para atestar só o comparecimento).'
    return
  }
  saving.value = true
  error.value = ''
  try {
    const res = await docsApi.create({
      type: 'medical_certificate',
      patientId: props.patient.id,
      appointmentId: null,
      medicalRecordId: null,
      payload: {
        reason: certificate.reason.trim() || null,
        daysOff: certificate.daysOff,
        cid: certificate.cid.trim() || null,
        notes: certificate.notes.trim() || null,
      },
    })
    emit('created', res.data)
    certificate.reason = ''
    certificate.daysOff = 1
    certificate.cid = ''
    certificate.notes = ''
  } catch (e: any) {
    error.value = mensagemErro(e, 'Erro ao emitir atestado')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div class="space-y-4">
    <!-- Tabs -->
    <div class="flex gap-1 border-b border-slate-200">
      <button
        v-for="t in [
          { key: 'prescription', label: 'Receita' },
          { key: 'exam', label: 'Pedido de exame' },
          { key: 'certificate', label: 'Atestado' },
        ]"
        :key="t.key"
        type="button"
        @click="activeTab = t.key as any"
        class="px-3 py-1.5 text-sm transition border-b-2 -mb-px"
        :class="
          activeTab === t.key
            ? 'border-bula-500 text-bula-700 font-medium'
            : 'border-transparent text-slate-500 hover:text-slate-700'
        "
      >
        {{ t.label }}
      </button>
    </div>

    <p class="text-xs text-slate-500">
      Documento avulso, não vinculado a uma consulta específica. O paciente
      poderá baixar via WhatsApp/QR como qualquer outro.
    </p>

    <!-- Receita -->
    <div v-if="activeTab === 'prescription'" class="space-y-3">
      <PrescriptionItemEditor
        v-for="(item, idx) in prescriptionItems"
        :key="`${versaoItens}-${idx}`"
        v-model="prescriptionItems[idx]"
        :index="idx"
        @remove="removePrescriptionItem(idx)"
      />
      <div class="flex gap-2">
        <button @click="addPrescriptionItem" type="button" class="btn-secondary">
          + Adicionar item
        </button>
        <button
          @click="emitPrescription"
          type="button"
          class="btn-primary"
          :disabled="saving"
        >
          {{ saving ? 'Emitindo…' : 'Emitir receita' }}
        </button>
      </div>
    </div>

    <!-- Exames -->
    <div v-else-if="activeTab === 'exam'" class="space-y-3">
      <ExamesPedido v-model="examItems" />
      <div class="flex gap-2">
        <button
          @click="emitExam"
          type="button"
          class="btn-primary"
          :disabled="saving"
        >
          {{ saving ? 'Emitindo…' : 'Emitir pedido' }}
        </button>
      </div>
    </div>

    <!-- Atestado -->
    <div v-else-if="activeTab === 'certificate'" class="space-y-3 max-w-2xl">
      <div>
        <label class="label">Motivo (opcional)</label>
        <textarea
          v-model="certificate.reason"
          rows="2"
          maxlength="300"
          placeholder="Ex.: tratamento de saúde"
          class="input resize-none"
        />
        <p class="text-xs text-slate-500 mt-1.5">
          Diagnóstico e CID só entram no atestado com autorização do paciente (Resolução CFM 1.658/2002).
        </p>
      </div>
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="label">Dias de afastamento *</label>
          <CampoNumero
            v-model="certificate.daysOff"
            :inteiros="3"
            :max="365"
            placeholder="1"
            class="input"
          />
        </div>
        <div>
          <label class="label">CID-10 (opcional)</label>
          <input
            v-model="certificate.cid"
            v-mask="'cid'"
            type="text"
            placeholder="CID-10"
            class="input uppercase"
          />
        </div>
      </div>
      <div>
        <label class="label">Observações (opcional)</label>
        <textarea
          v-model="certificate.notes"
          rows="2"
          maxlength="500"
          class="input resize-none"
        />
      </div>
      <button
        @click="emitCertificate"
        type="button"
        class="btn-primary"
        :disabled="saving"
      >
        {{ saving ? 'Emitindo…' : 'Emitir atestado' }}
      </button>
    </div>

    <p v-if="error" class="text-sm text-red-600">{{ error }}</p>
  </div>
</template>
