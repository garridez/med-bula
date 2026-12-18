<script setup lang="ts">
import type { Adendo } from '~/composables/useMedicalRecords'

/**
 * Prontuário finalizado: o registro não muda mais. Correção ou complemento
 * entra aqui, como adendo, com data, hora e autor. Adendo não se edita nem
 * se apaga.
 */
const props = defineProps<{
  adendos: Adendo[]
  finalizadoEm: string | null
  /** Só o médico registra adendo. */
  podeEscrever: boolean
  enviar: (texto: string) => Promise<boolean>
}>()

const texto = ref('')
const enviando = ref(false)
const confirmar = useConfirmar()
const aviso = useAviso()

const quando = (iso: string) =>
  new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })

async function registrar() {
  const t = texto.value.trim()
  if (t.length < 3 || enviando.value) return
  const ok = await confirmar({
    titulo: 'Registrar o adendo?',
    mensagem: 'O adendo entra no prontuário com a data, a hora e o seu nome. Depois de registrado, não pode ser editado nem apagado.',
    confirmar: 'Registrar adendo',
  })
  if (!ok) return
  enviando.value = true
  try {
    if (await props.enviar(t)) {
      texto.value = ''
      aviso.sucesso('Adendo registrado.')
    }
  } finally {
    enviando.value = false
  }
}
</script>

<template>
  <section class="card p-[18px] space-y-3">
    <div>
      <h2 class="section-title">Prontuário finalizado</h2>
      <p class="text-[12.5px] leading-snug text-slate-600 mt-1">
        <template v-if="finalizadoEm">Fechado em {{ quando(finalizadoEm) }}. </template>O registro não aceita mais alteração. Para corrigir ou completar, registre um adendo.
      </p>
    </div>
    <ul v-if="adendos.length" class="space-y-2.5">
      <li v-for="a in adendos" :key="a.id" class="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5">
        <p class="text-[12px] font-bold text-slate-600">{{ quando(a.createdAt) }}<template v-if="a.doctor?.fullName"> · {{ a.doctor.fullName }}</template></p>
        <p class="text-[13.5px] leading-relaxed text-slate-900 whitespace-pre-wrap mt-0.5">{{ a.texto }}</p>
      </li>
    </ul>
    <form v-if="podeEscrever" class="space-y-2" @submit.prevent="registrar">
      <label class="label !mb-0" for="novo-adendo">Novo adendo</label>
      <textarea id="novo-adendo" v-model="texto" rows="3" maxlength="10000" class="input resize-none text-[14px] leading-relaxed" placeholder="O que precisa ser corrigido ou acrescentado" />
      <button type="submit" class="btn-dark w-full" :disabled="enviando || texto.trim().length < 3">{{ enviando ? 'Registrando…' : 'Registrar adendo' }}</button>
    </form>
  </section>
</template>
