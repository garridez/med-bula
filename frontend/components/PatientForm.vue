<script setup lang="ts">
import type { Patient, PatientInput } from '~/composables/usePatients'
import { maskCPF, maskPhone } from '~/utils/format'
import { cpfValido, telefoneValido, dataLocalISO, nascimentoValido } from '~/utils/mascaras'

const props = defineProps<{
  modelValue: PatientInput
  loading?: boolean
}>()
const emit = defineEmits<{
  'update:modelValue': [v: PatientInput]
  submit: []
}>()

function set<K extends keyof PatientInput>(key: K, value: PatientInput[K]) {
  emit('update:modelValue', { ...props.modelValue, [key]: value })
}

const cpfInput = computed({
  get: () => maskCPF((props.modelValue.cpf ?? '') as string),
  set: (v) => set('cpf', v.replace(/\D/g, '') || null),
})
const ufInput = computed({
  get: () => (props.modelValue.state ?? '') as string,
  set: (v) => set('state', v.toUpperCase() || null),
})
const phoneInput = computed({
  get: () => maskPhone((props.modelValue.phone ?? '') as string),
  set: (v) => set('phone', v.replace(/\D/g, '') || null),
})

const otpHint = computed(() => {
  const d = (props.modelValue.phone ?? '').replace(/\D/g, '')
  return d.length >= 4 ? d.slice(-4) : null
})

// Avisos na hora, com as mesmas regras do backend.
const cpfDigitos = computed(() => (props.modelValue.cpf ?? '').replace(/\D/g, ''))
const avisoCpf = computed(() => {
  if (!cpfDigitos.value) return null
  if (cpfDigitos.value.length < 11) return 'CPF incompleto'
  return cpfValido(cpfDigitos.value) ? null : 'CPF inválido: confira os números'
})
const telDigitos = computed(() => (props.modelValue.phone ?? '').replace(/\D/g, ''))
const avisoTelefone = computed(() => {
  if (!telDigitos.value) return null
  if (telDigitos.value.length < 10) return 'Telefone incompleto: DDD + número'
  return telefoneValido(telDigitos.value) ? null : 'Telefone inválido'
})
const hoje = dataLocalISO()
const avisoNascimento = computed(() =>
  nascimentoValido(props.modelValue.birthDate) ? null : 'Data de nascimento inválida'
)
</script>

<template>
  <form
    class="p-6 space-y-5"
    @submit.prevent="emit('submit')"
  >
    <!-- Nome -->
    <div>
      <label class="label">Nome completo *</label>
      <input
        :value="modelValue.fullName"
        @input="set('fullName', ($event.target as HTMLInputElement).value)"
        type="text"
        required
        maxlength="200"
        autocomplete="off"
        placeholder="Ex: João da Silva"
        class="input"
        :disabled="loading"
      />
    </div>

    <!-- CPF + Nascimento + Sexo -->
    <div class="grid grid-cols-1 sm:grid-cols-3 gap-4">
      <div>
        <label class="label">CPF</label>
        <input
          v-model="cpfInput"
          v-mask="'cpf'"
          type="text"
          placeholder="000.000.000-00"
          class="input"
          :class="{ '!border-red-400': avisoCpf && cpfDigitos.length === 11 }"
          :disabled="loading"
        />
        <p v-if="avisoCpf" class="mt-1 text-[11px] text-red-600">{{ avisoCpf }}</p>
      </div>
      <div>
        <label class="label">Data de nascimento</label>
        <input
          :value="modelValue.birthDate ?? ''"
          @input="set('birthDate', ($event.target as HTMLInputElement).value || null)"
          type="date"
          min="1900-01-01"
          :max="hoje"
          class="input"
          :disabled="loading"
        />
        <p v-if="avisoNascimento" class="mt-1 text-[11px] text-red-600">{{ avisoNascimento }}</p>
      </div>
      <div>
        <label class="label">Sexo</label>
        <select
          :value="modelValue.gender ?? ''"
          @change="set('gender', (($event.target as HTMLSelectElement).value || null) as any)"
          class="input"
          :disabled="loading"
        >
          <option value="">Não informado</option>
          <option value="M">Masculino</option>
          <option value="F">Feminino</option>
          <option value="O">Outro</option>
        </select>
      </div>
    </div>

    <!-- Telefone + Email -->
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
      <div>
        <label class="label">
          Telefone (WhatsApp)
          <span
            v-if="otpHint"
            class="ml-1 text-[10px] font-normal text-slate-500"
            >OTP: ••••{{ otpHint }}</span
          >
        </label>
        <input
          v-model="phoneInput"
          v-mask="'telefone'"
          type="tel"
          placeholder="(00) 00000-0000"
          class="input"
          :disabled="loading"
        />
        <p v-if="avisoTelefone" class="mt-1 text-[11px] text-red-600">{{ avisoTelefone }}</p>
      </div>
      <div>
        <label class="label">E-mail</label>
        <input
          :value="modelValue.email ?? ''"
          @input="set('email', ($event.target as HTMLInputElement).value || null)"
          type="email"
          maxlength="254"
          placeholder="paciente@email.com"
          class="input"
          :disabled="loading"
        />
      </div>
    </div>

    <!-- Peso / Altura -->
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
      <div>
        <label class="label">Peso (kg)</label>
        <CampoNumero
          :model-value="modelValue.weightKg"
          @update:model-value="set('weightKg', $event)"
          :casas="2"
          :inteiros="3"
          :max="500"
          placeholder="70,5"
          class="input"
          :disabled="loading"
        />
      </div>
      <div>
        <label class="label">Altura (cm)</label>
        <CampoNumero
          :model-value="modelValue.heightCm"
          @update:model-value="set('heightCm', $event)"
          :casas="1"
          :inteiros="3"
          :max="300"
          placeholder="175"
          class="input"
          :disabled="loading"
        />
      </div>
    </div>

    <!-- Endereço: vai impresso na receita controlada (Notificação de Receita e Controle Especial) -->
    <div class="grid grid-cols-1 sm:grid-cols-3 gap-4">
      <div class="sm:col-span-2">
        <label class="label">Endereço (rua, número e bairro)</label>
        <input
          :value="modelValue.address ?? ''"
          @input="set('address', ($event.target as HTMLInputElement).value || null)"
          type="text"
          maxlength="300"
          autocomplete="off"
          placeholder="Rua das Flores, 120, Centro"
          class="input"
          :disabled="loading"
        />
      </div>
      <div>
        <label class="label">CEP</label>
        <input
          :value="modelValue.zipcode ?? ''"
          @input="set('zipcode', ($event.target as HTMLInputElement).value || null)"
          v-mask="'cep'"
          type="text"
          inputmode="numeric"
          placeholder="00000-000"
          class="input"
          :disabled="loading"
        />
      </div>
    </div>

    <!-- Cidade + UF -->
    <div class="grid grid-cols-1 sm:grid-cols-3 gap-4">
      <div class="sm:col-span-2">
        <label class="label">Cidade</label>
        <input
          :value="modelValue.city ?? ''"
          @input="set('city', ($event.target as HTMLInputElement).value || null)"
          type="text"
          maxlength="120"
          placeholder="Belo Horizonte"
          class="input"
          :disabled="loading"
        />
      </div>
      <div>
        <label class="label">UF</label>
        <input
          v-model="ufInput"
          v-mask="'uf'"
          type="text"
          placeholder="MG"
          class="input uppercase"
          :disabled="loading"
        />
      </div>
    </div>

    <!-- Observações -->
    <div>
      <label class="label">Observações (alergias, comorbidades…)</label>
      <textarea
        :value="modelValue.notes ?? ''"
        @input="set('notes', ($event.target as HTMLTextAreaElement).value || null)"
        rows="3"
        placeholder="Notas relevantes sobre o paciente"
        class="input resize-none"
        :disabled="loading"
      />
    </div>
  </form>
</template>
