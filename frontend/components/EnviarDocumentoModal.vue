<script setup lang="ts">
import { maskPhone, formatTimeBR } from '~/utils/format'
import { envioEmAndamento, envioFalhou } from '~/utils/envioWhatsapp'
import type { EnvioWhatsApp } from '~/composables/useDocuments'

/**
 * Envio do documento assinado ao paciente.
 *
 * Automático (Cloud API no servidor): a mensagem sai pelo número do bula e a
 * tela acompanha o status de verdade. "Aceito" pela Meta não é entrega: só
 * 'entregue' e 'lido' dizem que chegou.
 *
 * Manual (sem integração, ou quando a Meta recusa): o botão abre a conversa
 * no WhatsApp do próprio médico, já com a mensagem e o link.
 */
export interface DadosEnvio {
  enviado: boolean
  automatico?: boolean
  envio?: EnvioWhatsApp
  url: string
  telefone: string
  mensagem: string
  pacienteNome?: string | null
  documentId?: string
}

const props = defineProps<{ open: boolean; dados: DadosEnvio | null }>()
const emit = defineEmits<{ close: []; atualizado: [envio: EnvioWhatsApp] }>()
const aviso = useAviso()
const sig = useSignature()

const envio = ref<EnvioWhatsApp | null>(null)
let relogio: ReturnType<typeof setTimeout> | null = null
let inicio = 0
const CONSULTA_MS = 3000
const CONSULTA_ATE_MS = 120_000

function pararConsulta() {
  if (relogio) clearTimeout(relogio)
  relogio = null
}

async function consultar() {
  const id = props.dados?.documentId
  const atual = envio.value
  if (!props.open || !id || !atual) return
  try {
    const r = await sig.envios(id)
    const mesmo = r.data.find((e) => e.id === atual.id)
    if (mesmo) {
      const mudou = mesmo.status !== envio.value?.status
      envio.value = mesmo
      if (mudou) emit('atualizado', mesmo)
    }
  } catch {
    // Falha ao consultar não muda o que já está na tela; tenta de novo.
  }
  if (envio.value?.status !== 'lido' && envioEmAndamento(envio.value) && Date.now() - inicio < CONSULTA_ATE_MS) {
    relogio = setTimeout(consultar, CONSULTA_MS)
  }
}

watch(
  () => [props.open, props.dados] as const,
  ([aberto, dados]) => {
    pararConsulta()
    envio.value = dados?.envio ?? null
    if (aberto && dados?.automatico && envioEmAndamento(envio.value)) {
      inicio = Date.now()
      relogio = setTimeout(consultar, CONSULTA_MS)
    }
  },
  { immediate: true }
)
onBeforeUnmount(pararConsulta)

/** Precisa do caminho manual: sem integração, recusado, não entregue ou sem confirmação. */
const precisaManual = computed(
  () => !props.dados?.automatico || envioFalhou(envio.value) || envio.value?.status === 'incerto'
)

const situacao = computed(() => {
  const e = envio.value
  if (!e) return null
  const hora = (iso: string | null) => (iso ? ` às ${formatTimeBR(iso)}` : '')
  switch (e.status) {
    case 'criado':
    case 'aceito':
      return { tom: 'espera', texto: `Mensagem enviada para ${e.telefone}. Aguardando a confirmação de entrega do WhatsApp.` }
    case 'enviado':
      return { tom: 'espera', texto: `A mensagem saiu do WhatsApp para ${e.telefone}. Aguardando chegar no celular do paciente.` }
    case 'entregue':
      return { tom: 'ok', texto: `Entregue no WhatsApp do paciente${hora(e.entregueEm)}.` }
    case 'lido':
      return { tom: 'ok', texto: `O paciente abriu a mensagem${hora(e.lidoEm)}.` }
    case 'incerto':
      return { tom: 'alerta', texto: e.motivo || 'Sem confirmação do WhatsApp.' }
    default:
      return { tom: 'erro', texto: `Não chegou ao paciente. ${e.motivo ?? ''}`.trim() }
  }
})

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
      <!-- Automático: status de verdade -->
      <div
        v-if="dados.automatico && situacao"
        role="status"
        aria-live="polite"
        class="flex items-start gap-2.5 text-sm rounded-xl px-3.5 py-2.5 border"
        :class="{
          'text-amber-900 bg-amber-50 border-amber-200': situacao.tom === 'espera' || situacao.tom === 'alerta',
          'text-emerald-800 bg-emerald-50 border-emerald-200': situacao.tom === 'ok',
          'text-red-800 bg-red-50 border-red-200': situacao.tom === 'erro',
        }"
      >
        <svg
          v-if="situacao.tom === 'espera'"
          class="w-4 h-4 mt-0.5 shrink-0 animate-spin"
          fill="none"
          viewBox="0 0 24 24"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="3" opacity=".25" />
          <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" stroke-width="3" stroke-linecap="round" />
        </svg>
        <svg v-else-if="situacao.tom === 'ok'" class="w-4 h-4 mt-0.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M5 13l4 4L19 7" />
        </svg>
        <svg v-else class="w-4 h-4 mt-0.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
        </svg>
        <span>{{ situacao.texto }}</span>
      </div>

      <p v-if="dados.automatico && !precisaManual" class="text-sm text-slate-600">
        O paciente toca em <strong>Abrir documento</strong> e informa os 4 últimos dígitos do telefone dele.
      </p>

      <!-- Manual: pelo WhatsApp do próprio médico -->
      <template v-if="precisaManual">
        <p v-if="!dados.automatico" class="text-sm text-slate-600">
          A mensagem abaixo abre no seu WhatsApp, pronta para enviar. O paciente abre o documento com os
          4 últimos dígitos do telefone dele.
        </p>
        <p v-else class="text-sm text-slate-600">Você pode mandar pelo seu WhatsApp:</p>

        <div class="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-800 whitespace-pre-line leading-relaxed">
          {{ dados.mensagem }}
        </div>
      </template>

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
      <template v-if="dados && precisaManual">
        <button type="button" class="btn-secondary" @click="copiar(dados.mensagem, 'Mensagem copiada')">
          Copiar mensagem
        </button>
        <a :href="linkWhatsApp" target="_blank" rel="noopener" class="btn-primary">
          Abrir no meu WhatsApp
        </a>
      </template>
    </template>
  </Modal>
</template>
