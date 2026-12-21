<script setup lang="ts">
import { reais, usePedidoNaConsulta, type PedidoNaConsulta } from '~/composables/useRede'

/**
 * A consulta veio de um pedido do bula: o relato e as fotos do paciente (só
 * para o médico que aceitou), a espera pelo paciente na sala e o desfecho na
 * hora de finalizar. Consulta comum: o componente não desenha nada.
 */
const props = defineProps<{ consultaId: number }>()
const emit = defineEmits<{ ausente: [] }>()

const api = usePedidoNaConsulta()
const confirmar = useConfirmar()
const aviso = useAviso()

const pedido = ref<PedidoNaConsulta | null>(null)
const aberto = ref(true)
const agora = ref(Date.now())
const ocupado = ref(false)
const fotos = ref<Record<number, string>>({})
const fotoGrande = ref<string | null>(null)

const vivo = computed(() => !!pedido.value && ['pago', 'em_atendimento'].includes(pedido.value.status))
const podeMarcarFalta = computed(() => {
  const p = pedido.value
  return !!p && p.status === 'em_atendimento' && !p.pacienteEntrouEm && !!p.ausenciaAPartirDe && new Date(p.ausenciaAPartirDe).getTime() <= agora.value
})
const hora = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '')
const situacao = computed(() => {
  const p = pedido.value
  if (!p) return ''
  if (p.status === 'concluido') return 'Pedido concluído. O honorário foi liberado.'
  if (p.status === 'paciente_ausente') return 'O paciente não entrou na sala. O bula vai falar com ele e decidir entre remarcar, liberar o honorário ou devolver o valor.'
  if (p.status === 'nao_atendido') return 'Pedido não atendido. O valor volta para o paciente.'
  if (p.pacienteEntrouEm) return `Paciente na sala desde ${hora(p.pacienteEntrouEm)}.`
  if (!p.medicoEntrouEm) return 'O paciente já pagou e recebeu o link. Entre na chamada de vídeo para começar.'
  if (podeMarcarFalta.value) return 'O paciente ainda não entrou na sala.'
  return `Aguardando o paciente entrar. Se ele não aparecer até ${hora(p.ausenciaAPartirDe)}, você pode marcar a falta.`
})

async function carregar() {
  try {
    pedido.value = (await api.ver(props.consultaId)).data
  } catch {
    /* consulta comum ou sem acesso: nada a mostrar */
  }
  const p = pedido.value
  if (!p || p.status === 'nao_atendido') return
  for (const f of p.fotos) {
    if (fotos.value[f.id]) continue
    try {
      fotos.value = { ...fotos.value, [f.id]: URL.createObjectURL(await api.foto(props.consultaId, f.id)) }
    } catch {
      /* a foto fica sem miniatura */
    }
  }
}

let relogio: ReturnType<typeof setInterval> | null = null
let voltas = 0
onMounted(async () => {
  await carregar()
  if (!vivo.value) return
  relogio = setInterval(() => {
    agora.value = Date.now()
    // A cada 5 s enquanto espera o paciente; com ele na sala não há o que acompanhar.
    if (++voltas % 5 === 0 && vivo.value && !pedido.value?.pacienteEntrouEm && document.visibilityState === 'visible') void carregar()
  }, 1000)
})
onBeforeUnmount(() => {
  if (relogio) clearInterval(relogio)
  for (const u of Object.values(fotos.value)) URL.revokeObjectURL(u)
})

async function marcarFalta() {
  const ok = await confirmar({
    titulo: 'Marcar que o paciente não apareceu?',
    mensagem: 'A consulta é encerrada como falta e o honorário fica retido até o bula falar com o paciente. Se a consulta for remarcada, ela entra na sua agenda.',
    confirmar: 'Paciente não apareceu',
    perigo: true,
  })
  if (!ok) return
  ocupado.value = true
  try {
    await api.ausente(props.consultaId)
    await carregar()
    emit('ausente')
  } catch (e: any) {
    aviso.erro(mensagemErro(e, 'Não foi possível marcar a falta.'))
    await carregar()
  } finally {
    ocupado.value = false
  }
}

// ---- desfecho, pedido pela tela da consulta na hora de finalizar ----
const desfechoAberto = ref(false)
const desfecho = ref<'resolvido' | 'presencial'>('resolvido')
const semAssinatura = ref(0)
let resolver: ((v: 'resolvido' | 'presencial' | null) => void) | null = null
function pedirDesfecho(documentosSemAssinatura = 0): Promise<'resolvido' | 'presencial' | null> {
  resolver?.(null)
  semAssinatura.value = documentosSemAssinatura
  desfecho.value = 'resolvido'
  desfechoAberto.value = true
  return new Promise((r) => (resolver = r))
}
function responder(v: 'resolvido' | 'presencial' | null) {
  desfechoAberto.value = false
  resolver?.(v)
  resolver = null
}
async function concluir(d: 'resolvido' | 'presencial') {
  await api.concluir(props.consultaId, d)
  await carregar()
}

defineExpose({ pedido, vivo, pedirDesfecho, concluir, recarregar: carregar })
</script>

<template>
  <section v-if="pedido" class="shrink-0 bg-bula-50/60 border-b border-bula-200 px-4 lg:px-5 py-3" data-pedido-bula>
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <h2 class="text-[14.5px] font-extrabold text-marinho-900">Pedido do bula</h2>
      <span class="text-[12.5px] font-semibold text-slate-600 tabular-nums">{{ pedido.codigo }}</span>
      <span class="text-[12.5px] text-slate-600">Honorário {{ reais(pedido.honorarioCentavos) }}</span>
      <span class="flex-1" />
      <button
        v-if="vivo && pedido.status === 'em_atendimento' && !pedido.pacienteEntrouEm"
        type="button"
        class="h-9 px-3 rounded-lg border border-red-300 bg-white text-[13px] font-bold text-red-700 hover:bg-red-50 disabled:opacity-50"
        :disabled="!podeMarcarFalta || ocupado"
        :title="podeMarcarFalta ? '' : `Disponível a partir de ${hora(pedido.ausenciaAPartirDe)}`"
        data-paciente-ausente
        @click="marcarFalta"
      >
        Paciente não apareceu
      </button>
      <button type="button" class="h-9 px-3 rounded-lg text-[13px] font-semibold text-bula-700 hover:bg-bula-100" :aria-expanded="aberto" @click="aberto = !aberto">
        {{ aberto ? 'Recolher' : 'Ver relato' }}
      </button>
    </div>
    <p class="text-[13px] text-slate-700 mt-1" data-pedido-situacao>{{ situacao }}</p>
    <div v-if="aberto" class="mt-2 flex flex-wrap items-start gap-2.5">
      <div v-if="pedido.queixa" class="flex-1 min-w-[260px] rounded-xl bg-white border border-slate-200 px-3.5 py-2.5">
        <p class="text-[12px] font-bold uppercase tracking-wide text-slate-500" title="O relato e as fotos são do paciente e não entram sozinhos no prontuário.">Relato do paciente</p>
        <p class="text-[14.5px] text-slate-900 whitespace-pre-line mt-0.5 max-h-28 overflow-y-auto" data-pedido-queixa>{{ pedido.queixa }}</p>
        <p class="text-[12px] text-slate-500 mt-1">Não entra sozinho no prontuário. Registre o que for relevante.</p>
      </div>
      <div v-if="pedido.fotos.length" class="flex flex-wrap gap-2">
        <button
          v-for="f in pedido.fotos"
          :key="f.id"
          type="button"
          class="w-[72px] h-[72px] rounded-xl overflow-hidden border border-slate-200 bg-slate-100"
          :disabled="!fotos[f.id]"
          aria-label="Ampliar a foto enviada pelo paciente"
          data-pedido-foto
          @click="fotoGrande = fotos[f.id] ?? null"
        >
          <img v-if="fotos[f.id]" :src="fotos[f.id]" alt="" class="w-full h-full object-cover" />
        </button>
      </div>
    </div>

    <Modal :open="!!fotoGrande" title="Foto enviada pelo paciente" size="lg" @close="fotoGrande = null">
      <div class="px-4 sm:px-6 py-5">
        <img v-if="fotoGrande" :src="fotoGrande" alt="Foto enviada pelo paciente" class="max-h-[70vh] mx-auto rounded-xl" />
      </div>
    </Modal>

    <Modal :open="desfechoAberto" title="Finalizar a consulta do bula" size="md" @close="responder(null)">
      <div class="px-4 sm:px-6 py-5 space-y-3" data-desfecho>
        <p class="text-[14px] text-slate-700">Como terminou o atendimento? O paciente vê esta orientação e o honorário é liberado ao finalizar.</p>
        <label class="flex items-start gap-3 rounded-xl border p-3.5 cursor-pointer" :class="desfecho === 'resolvido' ? 'border-bula-500 bg-bula-50/40' : 'border-slate-200'">
          <input v-model="desfecho" type="radio" value="resolvido" class="w-5 h-5 mt-0.5 shrink-0 accent-bula-600" />
          <span>
            <span class="block text-[14.5px] font-bold text-slate-900">Resolvido por vídeo</span>
            <span class="block text-[13px] text-slate-600">A orientação foi dada e não é preciso consulta presencial agora.</span>
          </span>
        </label>
        <label class="flex items-start gap-3 rounded-xl border p-3.5 cursor-pointer" :class="desfecho === 'presencial' ? 'border-bula-500 bg-bula-50/40' : 'border-slate-200'">
          <input v-model="desfecho" type="radio" value="presencial" class="w-5 h-5 mt-0.5 shrink-0 accent-bula-600" data-desfecho-presencial />
          <span>
            <span class="block text-[14.5px] font-bold text-slate-900">Precisa de consulta presencial</span>
            <span class="block text-[13px] text-slate-600">O caso pede exame físico ou acompanhamento no consultório.</span>
          </span>
        </label>
        <p v-if="semAssinatura" class="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-[13px] text-amber-900">
          {{ semAssinatura === 1 ? 'Há 1 documento' : `Há ${semAssinatura} documentos` }} sem assinatura. Sem a assinatura digital, o paciente não consegue abrir o documento.
        </p>
      </div>
      <template #footer>
        <button type="button" class="btn-secondary" @click="responder(null)">Voltar</button>
        <button type="button" class="btn-primary" data-desfecho-confirmar @click="responder(desfecho)">Finalizar atendimento</button>
      </template>
    </Modal>
  </section>
</template>
