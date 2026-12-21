<script setup lang="ts">
import { contagem, reaisPaciente, ROTULO_MODALIDADE, usePaciente, type PedidoPaciente } from '~/composables/usePaciente'

/**
 * Acompanhamento do pedido pelo paciente: procurando médico, Pix, pago.
 * A tela consulta a cada 3 s enquanto algo pode mudar. O atendimento em si
 * (vídeo e escrita) entra nas etapas 5 e 6.
 */
definePageMeta({ layout: 'paciente' })
useHead({ title: 'Seu pedido · Médico online', meta: [{ name: 'robots', content: 'noindex' }] })

const paciente = usePaciente()
const route = useRoute()
const confirmar = useConfirmar()
const codigo = computed(() => String(route.params.codigo ?? '').toUpperCase())

const pedido = ref<PedidoPaciente | null>(null)
const erro = ref('')
const ocupado = ref(false)
const agora = ref(Date.now())
const qr = ref('')
const copiado = ref(false)
let laco: ReturnType<typeof setTimeout> | null = null
let relogio: ReturnType<typeof setInterval> | null = null

const VIVOS = ['aberto', 'aceito', 'pago', 'em_atendimento']

async function carregar() {
  try {
    const r = await paciente.pedido(codigo.value)
    const antes = pedido.value?.status
    pedido.value = r.data
    erro.value = ''
    if (r.data.status === 'aceito' && r.data.pix?.copiaCola && !qr.value) {
      paciente
        .qrcode(codigo.value)
        .then((x) => (qr.value = x.data.imagem))
        .catch(() => {})
    }
    if (antes && antes !== r.data.status && r.data.status === 'pago' && navigator.vibrate) navigator.vibrate(200)
    if (!VIVOS.includes(r.data.status) && laco) {
      clearTimeout(laco)
      laco = null
    }
  } catch (e: any) {
    if (e?.status === 401) return navigateTo('/medico-online')
    erro.value = mensagemErro(e, 'Não foi possível carregar o pedido.')
  }
}

async function copiar() {
  if (!pedido.value?.pix?.copiaCola) return
  try {
    await navigator.clipboard.writeText(pedido.value.pix.copiaCola)
    copiado.value = true
    setTimeout(() => (copiado.value = false), 2500)
  } catch {
    copiado.value = false
  }
}

async function cancelar() {
  if (!pedido.value) return
  const ok = await confirmar({
    titulo: 'Cancelar o pedido?',
    mensagem: pedido.value.status === 'aceito' ? 'O Pix deixa de valer. Se você já pagou, o pagamento vale e a consulta segue.' : 'O pedido sai da fila dos médicos.',
    confirmar: 'Cancelar pedido',
    perigo: true,
  })
  if (!ok) return
  ocupado.value = true
  try {
    pedido.value = (await paciente.cancelar(codigo.value)).data
  } catch (e: any) {
    erro.value = mensagemErro(e, 'Não foi possível cancelar.')
    await carregar()
  } finally {
    ocupado.value = false
  }
}

/**
 * Consulta o pedido enquanto ele está vivo: 3 s esperando médico ou Pix,
 * 10 s depois de pago, 15 s com a aba escondida. Encerrado, para.
 */
let montada = true
function girar() {
  if (laco) clearTimeout(laco)
  laco = null
  if (!montada || !pedido.value || !VIVOS.includes(pedido.value.status)) return
  const espera = document.visibilityState !== 'visible' ? 15_000 : ['pago', 'em_atendimento'].includes(pedido.value.status) ? 10_000 : 3000
  laco = setTimeout(async () => {
    await carregar()
    girar()
  }, espera)
}
function aoVoltar() {
  if (document.visibilityState !== 'visible' || !pedido.value || !VIVOS.includes(pedido.value.status)) return
  if (laco) clearTimeout(laco)
  void carregar().then(girar)
}
onMounted(() => document.addEventListener('visibilitychange', aoVoltar))

onMounted(async () => {
  if (!paciente.logado.value) return navigateTo('/medico-online')
  await carregar()
  girar()
  relogio = setInterval(() => (agora.value = Date.now()), 1000)
})
onBeforeUnmount(() => {
  montada = false
  document.removeEventListener('visibilitychange', aoVoltar)
  if (laco) clearTimeout(laco)
  if (relogio) clearInterval(relogio)
})

const restaOferta = computed(() => contagem(pedido.value?.ofertaExpiraEm, agora.value))
const restaPix = computed(() => contagem(pedido.value?.pix?.expiraEm ?? pedido.value?.pagamentoExpiraEm, agora.value))
const medicoLinha = computed(() => (pedido.value?.medico ? `CRM ${pedido.value.medico.crm}/${pedido.value.medico.crmUf}` : ''))
</script>

<template>
  <div class="space-y-5">
    <p v-if="erro" class="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700" role="alert">{{ erro }}</p>
    <div v-if="!pedido && !erro" class="py-20 text-center text-sm text-slate-500">Carregando…</div>

    <template v-else-if="pedido">
      <div class="flex items-center justify-between gap-3">
        <div>
          <p class="text-[12.5px] font-semibold text-slate-500">Pedido {{ pedido.codigo }} · {{ ROTULO_MODALIDADE[pedido.modalidade] }}</p>
          <p class="text-[13.5px] text-slate-600">Para {{ pedido.pessoa?.nome }}</p>
        </div>
      </div>

      <!-- Procurando médico -->
      <section v-if="pedido.status === 'aberto'" class="card p-6 space-y-4 text-center">
        <div class="mx-auto w-16 h-16 rounded-full bg-bula-50 flex items-center justify-center">
          <span class="w-4 h-4 rounded-full bg-bula-500 animate-ping" />
        </div>
        <div class="space-y-1">
          <h1 class="text-[22px] font-extrabold text-marinho-900">Procurando médico</h1>
          <p class="text-[14.5px] text-slate-600">
            Avisamos {{ pedido.ofertas }} {{ pedido.ofertas === 1 ? 'médico disponível' : 'médicos disponíveis' }}. O primeiro que aceitar atende você.
          </p>
        </div>
        <p class="text-[28px] font-extrabold tabular-nums text-marinho-900">{{ restaOferta }}</p>
        <p class="text-[13px] text-slate-500">Nada é cobrado até um médico aceitar. Pode deixar esta tela aberta.</p>
        <button type="button" class="text-[13.5px] font-semibold text-slate-500 hover:text-red-700" :disabled="ocupado" @click="cancelar">Cancelar pedido</button>
      </section>

      <!-- Pix -->
      <section v-else-if="pedido.status === 'aceito'" class="space-y-4">
        <div class="card p-5 space-y-1">
          <p class="text-[12.5px] font-bold uppercase tracking-wide text-emerald-700">Médico encontrado</p>
          <h1 class="text-[20px] font-extrabold text-marinho-900">{{ pedido.medico?.nome }}</h1>
          <p class="text-[13.5px] text-slate-600">{{ medicoLinha }}<template v-if="pedido.medico?.especialidade"> · {{ pedido.medico.especialidade }}</template></p>
        </div>
        <div class="card p-5 space-y-4">
          <div class="flex items-center justify-between gap-3">
            <h2 class="text-[17px] font-extrabold text-slate-900">Pague o Pix para confirmar</h2>
            <span class="badge bg-amber-50 text-amber-800 tabular-nums">{{ restaPix }}</span>
          </div>
          <div v-if="pedido.valores" class="space-y-1.5 text-[14px]">
            <div class="flex justify-between gap-3"><span class="text-slate-600">Honorário do médico</span><span>{{ reaisPaciente(pedido.valores.honorarioCentavos) }}</span></div>
            <div class="flex justify-between gap-3"><span class="text-slate-600">Taxa de serviço</span><span>{{ reaisPaciente(pedido.valores.taxaCentavos) }}</span></div>
            <div class="flex justify-between gap-3 text-[16px] font-extrabold text-marinho-900"><span>Total</span><span>{{ reaisPaciente(pedido.valores.totalCentavos) }}</span></div>
          </div>
          <template v-if="pedido.pix?.copiaCola">
            <img v-if="qr" :src="qr" alt="QR Code do Pix" class="mx-auto w-52 h-52 rounded-lg border border-slate-200 bg-white p-2 [image-rendering:pixelated]" />
            <div class="space-y-1.5">
              <p class="label mb-0">Pix copia e cola</p>
              <p class="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-[12px] font-mono text-slate-700 break-all max-h-24 overflow-y-auto">{{ pedido.pix.copiaCola }}</p>
            </div>
            <button type="button" class="btn-primary w-full h-12" @click="copiar">{{ copiado ? 'Copiado' : 'Copiar código Pix' }}</button>
            <p class="text-[12.5px] text-slate-500 text-center">Assim que o Pix cair, esta tela muda sozinha.</p>
          </template>
          <p v-else class="text-[14px] text-slate-600">Gerando o Pix…</p>
        </div>
        <button type="button" class="block mx-auto text-[13.5px] font-semibold text-slate-500 hover:text-red-700" :disabled="ocupado" @click="cancelar">Cancelar pedido</button>
      </section>

      <!-- Pago / em atendimento -->
      <section v-else-if="pedido.status === 'pago' || pedido.status === 'em_atendimento'" class="space-y-4">
        <div class="card p-5 space-y-2">
          <p class="text-[12.5px] font-bold uppercase tracking-wide text-emerald-700">Pagamento confirmado</p>
          <h1 class="text-[20px] font-extrabold text-marinho-900">
            {{ pedido.modalidade === 'video' ? 'O médico vai chamar você por vídeo' : 'O médico vai responder por escrito' }}
          </h1>
          <p class="text-[14px] text-slate-600">
            {{ pedido.medico?.nome }}, {{ medicoLinha }}.
            {{ pedido.modalidade === 'video' ? 'Deixe esta tela aberta: o chamado aparece aqui.' : 'A resposta aparece aqui, em Minhas consultas.' }}
          </p>
          <a v-if="pedido.sala" :href="pedido.sala" class="btn-primary h-12 w-full inline-flex items-center justify-center mt-2">Entrar na sala de vídeo</a>
        </div>
        <div v-if="pedido.recibo && pedido.valores" class="card p-5 space-y-2 text-[14px]">
          <h2 class="text-[15px] font-extrabold text-slate-900">Recibo</h2>
          <div class="flex justify-between gap-3"><span class="text-slate-600">Honorário do médico</span><span>{{ reaisPaciente(pedido.valores.honorarioCentavos) }}</span></div>
          <div class="flex justify-between gap-3"><span class="text-slate-600">Taxa de serviço</span><span>{{ reaisPaciente(pedido.valores.taxaCentavos) }}</span></div>
          <div class="flex justify-between gap-3 font-extrabold text-marinho-900"><span>Pago por Pix</span><span>{{ reaisPaciente(pedido.recibo.valorCentavos) }}</span></div>
          <p class="text-[12.5px] text-slate-500">{{ formatDateTimeBR(pedido.recibo.pagoEm) }}<template v-if="pedido.recibo.pagador"> · {{ pedido.recibo.pagador }}</template></p>
        </div>
      </section>

      <!-- Encerrados -->
      <section v-else-if="pedido.status === 'alarme' && pedido.alarme" class="card p-5 space-y-3" role="alert">
        <h1 class="text-[20px] font-extrabold text-red-800">{{ pedido.alarme.titulo }}</h1>
        <p class="text-[15px] text-slate-800">{{ pedido.alarme.texto }}</p>
        <p v-if="pedido.alarme.autolesao" class="rounded-xl bg-red-50 px-4 py-3 text-[15px] font-semibold text-red-900">{{ pedido.alarme.autolesao }}</p>
        <a href="tel:192" class="btn-danger h-12 w-full inline-flex items-center justify-center">Ligar 192 (SAMU)</a>
      </section>

      <section v-else class="card p-6 space-y-3 text-center">
        <h1 class="text-[20px] font-extrabold text-marinho-900">{{ pedido.rotulo }}</h1>
        <p class="text-[14.5px] text-slate-600">
          <template v-if="pedido.status === 'sem_medico'">Nenhum médico aceitou a tempo. Nada foi cobrado.</template>
          <template v-else-if="pedido.status === 'sem_pagamento'">O Pix venceu sem pagamento. Nada foi cobrado.</template>
          <template v-else-if="pedido.status === 'cancelado'">Pedido cancelado. Nada foi cobrado.</template>
          <template v-else-if="pedido.status === 'nao_atendido'">
            O atendimento não aconteceu e o Pix volta para quem pagou.
            <template v-if="pedido.devolucao?.status === 'devolvido'">Devolvido em {{ formatDateTimeBR(pedido.devolucao.devolvidaEm) }}.</template>
          </template>
          <template v-else-if="pedido.status === 'paciente_ausente'">A equipe está conferindo o que houve e vai falar com você pelo WhatsApp para remarcar.</template>
          <template v-else-if="pedido.status === 'concluido'">
            Consulta concluída com {{ pedido.medico?.nome }}.
            <template v-if="pedido.desfecho === 'presencial'">O médico orientou uma consulta presencial para continuar o cuidado.</template>
          </template>
        </p>
        <NuxtLink v-if="['sem_medico', 'sem_pagamento', 'cancelado'].includes(pedido.status)" to="/medico-online" class="btn-primary h-12 inline-flex items-center justify-center w-full">Fazer novo pedido</NuxtLink>
      </section>
    </template>
  </div>
</template>
