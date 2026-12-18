<script setup lang="ts">
import { usePatients, type Patient, type PatientInput } from '~/composables/usePatients'
import { cpfValido, telefoneValido, nascimentoValido } from '~/utils/mascaras'
import { mensagemErro } from '~/utils/erros'

/**
 * Editar o cadastro de um paciente de onde o médico estiver: na ficha do
 * paciente ou no meio da consulta, quando a receita controlada pede um dado
 * que falta (CPF, endereço, nascimento, sexo).
 */
const props = defineProps<{
  open: boolean
  patientId: number | null
  /** O que a receita pediu e ainda falta: 'cpf' | 'endereco' | 'nascimento' | 'sexo'. */
  faltas?: string[]
  /** Texto do botão de salvar. Padrão: "Salvar". */
  textoSalvar?: string
}>()
const emit = defineEmits<{
  close: []
  saved: [paciente: Patient]
}>()

const patientsApi = usePatients()
const form = ref<PatientInput>({})
const nome = ref('')
const carregando = ref(false)
const salvando = ref(false)
const erro = ref('')

const ROTULO_FALTA: Record<string, string> = {
  cpf: 'CPF',
  endereco: 'endereço (rua e número), cidade e UF',
  nascimento: 'data de nascimento',
  sexo: 'sexo',
}
const textoFaltas = computed(() => {
  const partes = (props.faltas ?? []).map((f) => ROTULO_FALTA[f] ?? f)
  return partes.length > 1 ? `${partes.slice(0, -1).join(', ')} e ${partes[partes.length - 1]}` : partes[0] ?? ''
})

watch(
  () => [props.open, props.patientId] as const,
  async ([aberto, id]) => {
    if (!aberto || !id) return
    erro.value = ''
    carregando.value = true
    try {
      const { data: p } = await patientsApi.get(id)
      nome.value = p.fullName
      form.value = {
        fullName: p.fullName,
        cpf: p.cpf,
        rg: p.rg,
        birthDate: p.birthDate ? p.birthDate.slice(0, 10) : null,
        gender: p.gender,
        weightKg: p.weightKg,
        heightCm: p.heightCm,
        phone: p.phone,
        email: p.email,
        address: p.address,
        city: p.city,
        state: p.state,
        zipcode: p.zipcode,
        notes: p.notes,
      }
    } catch (e: any) {
      erro.value = mensagemErro(e, 'Não foi possível abrir o cadastro do paciente.')
    } finally {
      carregando.value = false
    }
  },
  { immediate: true }
)

async function salvar() {
  if (!props.patientId) return
  const f = form.value
  if (!f.fullName || f.fullName.trim().length < 2) {
    erro.value = 'Informe o nome do paciente'
    return
  }
  const cpf = (f.cpf ?? '').replace(/\D/g, '')
  if (cpf && !cpfValido(cpf)) {
    erro.value = cpf.length < 11 ? 'CPF incompleto' : 'CPF inválido: confira os números'
    return
  }
  const tel = (f.phone ?? '').replace(/\D/g, '')
  if (tel && !telefoneValido(tel)) {
    erro.value = 'Telefone inválido: use DDD + número'
    return
  }
  if (!nascimentoValido(f.birthDate)) {
    erro.value = 'Data de nascimento inválida'
    return
  }
  // Confere o que a receita pediu, para não voltar com o mesmo aviso.
  const faltas = props.faltas ?? []
  const ainda: string[] = []
  if (faltas.includes('cpf') && cpf.length !== 11) ainda.push('CPF')
  if (faltas.includes('endereco') && !(f.address?.trim() && (f.city?.trim() || f.state?.trim()))) {
    ainda.push('endereço (rua e número), cidade e UF')
  }
  if (faltas.includes('nascimento') && !f.birthDate) ainda.push('data de nascimento')
  if (faltas.includes('sexo') && !f.gender) ainda.push('sexo')
  if (ainda.length) {
    erro.value = `Ainda falta: ${ainda.join(', ')}.`
    return
  }
  salvando.value = true
  erro.value = ''
  try {
    const { data } = await patientsApi.update(props.patientId, f)
    emit('saved', data)
  } catch (e: any) {
    erro.value = mensagemErro(e, 'Não foi possível salvar o paciente.')
  } finally {
    salvando.value = false
  }
}
</script>

<template>
  <Modal
    :open="open"
    :title="faltas?.length ? 'Complete o cadastro do paciente' : 'Editar paciente'"
    :subtitle="nome"
    size="lg"
    @close="emit('close')"
  >
    <p
      v-if="faltas?.length"
      class="mx-6 mt-5 p-3 rounded-xl bg-amber-50 border border-amber-200 text-sm text-amber-900"
    >
      A receita controlada leva estes dados do paciente. Falta: <strong>{{ textoFaltas }}</strong>.
    </p>
    <p v-if="carregando" class="p-6 text-sm text-slate-500">Carregando…</p>
    <PatientForm v-else v-model="form" :loading="salvando" @submit="salvar" />
    <div v-if="erro" class="mx-6 mb-2 p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">
      {{ erro }}
    </div>
    <template #footer>
      <button type="button" class="btn-secondary" :disabled="salvando" @click="emit('close')">
        Cancelar
      </button>
      <button type="button" class="btn-primary" :disabled="salvando || carregando" @click="salvar">
        {{ salvando ? 'Salvando…' : textoSalvar || 'Salvar' }}
      </button>
    </template>
  </Modal>
</template>
