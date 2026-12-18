<script setup lang="ts">
import { maskPhone } from '~/utils/format'

/**
 * Envio do documento assinado ao paciente. Sem integração de envio no
 * servidor, quem manda é o próprio médico: o botão abre a conversa no
 * WhatsApp dele, já com a mensagem e o link.
 */
export interface DadosEnvio {
  enviado: boolean
  url: string
  telefone: string
  mensagem: string
  pacienteNome?: string | null
}

const props = defineProps<{ open: boolean; dados: DadosEnvio | null }>()
const emit = defineEmits<{ close: [] }>()
const aviso = useAviso()

const linkWhatsApp = computed(() => {
  if (!props.dados) return '#'
  const d = props.dados.telefone.replace(/\D+/g, '')
  const numero = d.startsWith('55') && d.length > 11 ? d : `55${d}`
  return `https://wa.me/${numero}?text=${encodeURIComponent(props.dados.mensagem)}`
})

async function copiar(texto: string, oQue: string) {
  try {
    await navigator.clipboard.writeText(texto)
    aviso.sucesso(`${oQue} na área de transferência.`)
  } catch {
    aviso.erro('Não foi possível copiar. Selecione o texto e copie manualmente.')
  }
}
</script>

<template>
  <Modal
    :open="open && !!dados"
    title="Enviar ao paciente"
    :subtitle="dados?.pacienteNome ? `${dados.pacienteNome} · ${maskPhone(dados.telefone)}` : undefined"
    size="md"
    @close="emit('close')"
  >
    <div v-if="dados" class="p-6 space-y-4">
      <p v-if="dados.enviado" class="text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl px-3.5 py-2.5">
        Mensagem enviada para {{ maskPhone(dados.telefone) }}.
      </p>
      <p v-else class="text-sm text-slate-600">
        A mensagem abaixo abre no seu WhatsApp, pronta para enviar. O paciente abre o documento com os
        4 últimos dígitos do telefone dele.
      </p>

      <div class="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-800 whitespace-pre-line leading-relaxed">
        {{ dados.mensagem }}
      </div>

      <div>
        <label class="label">Link do documento</label>
        <div class="flex gap-2">
          <input :value="dados.url" readonly class="input font-mono !text-[13px]" @focus="($event.target as HTMLInputElement).select()" />
          <button type="button" class="btn-secondary shrink-0" @click="copiar(dados.url, 'Link copiado')">Copiar</button>
        </div>
      </div>
    </div>

    <template #footer>
      <button type="button" class="btn-secondary" @click="emit('close')">Fechar</button>
      <button v-if="dados" type="button" class="btn-secondary" @click="copiar(dados.mensagem, 'Mensagem copiada')">
        Copiar mensagem
      </button>
      <a v-if="dados" :href="linkWhatsApp" target="_blank" rel="noopener" class="btn-primary">
        Abrir no WhatsApp
      </a>
    </template>
  </Modal>
</template>
