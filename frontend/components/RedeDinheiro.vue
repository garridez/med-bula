<script setup lang="ts">
import {
  COR_DINHEIRO,
  ROTULO_COBRANCA,
  ROTULO_ENVIO,
  ROTULO_STATUS,
  reais,
  useDinheiroAdmin,
  useRedeAdmin,
  type AjusteAdmin,
  type CobrancaAdmin,
  type ConciliacaoAdmin,
  type ConfigDinheiro,
  type CreditoMedico,
  type DevolucaoAdmin,
  type EnvioAdmin,
  type MedicoRedeLinha,
  type ResumoDinheiro,
  type WebhookChave,
} from '~/composables/useRede'

/**
 * Dinheiro da rede (admin): o que entrou, o que é de terceiros, o que foi ao
 * médico e o que voltou ao paciente. Nada aqui marca pago: pago é o que a
 * Efí confirma na consulta.
 */
const api = useDinheiroAdmin()
const rede = useRedeAdmin()
const aviso = useAviso()
const confirmar = useConfirmar()

type Sub = 'resumo' | 'creditos' | 'cobrancas' | 'devolucoes' | 'ajustes' | 'regras' | 'teste'
const sub = ref<Sub>('resumo')
const SUBS: Array<{ id: Sub; rotulo: string }> = [
  { id: 'resumo', rotulo: 'Resumo' },
  { id: 'creditos', rotulo: 'Médicos e envios' },
  { id: 'cobrancas', rotulo: 'Cobranças' },
  { id: 'devolucoes', rotulo: 'Devoluções' },
  { id: 'ajustes', rotulo: 'Ajustes' },
  { id: 'regras', rotulo: 'Regras' },
  { id: 'teste', rotulo: 'Efí e teste' },
]

const resumo = ref<ResumoDinheiro | null>(null)
const conciliacoes = ref<ConciliacaoAdmin[]>([])
const creditos = ref<CreditoMedico[]>([])
const envios = ref<EnvioAdmin[]>([])
const cobrancas = ref<CobrancaAdmin[]>([])
const devolucoes = ref<DevolucaoAdmin[]>([])
const ajustes = ref<AjusteAdmin[]>([])
const medicosAtivos = ref<MedicoRedeLinha[]>([])
const webhook = ref<{ urlConfigurada: boolean; chaves: WebhookChave[] } | null>(null)
const ocupado = ref('')

async function rodar<T>(nome: string, fn: () => Promise<T>, ok?: string): Promise<T | null> {
  if (ocupado.value) return null
  ocupado.value = nome
  try {
    const r = await fn()
    if (ok) aviso.sucesso(ok)
    return r
  } catch (e: any) {
    aviso.erro(mensagemErro(e))
    return null
  } finally {
    ocupado.value = ''
  }
}

const carregadas = new Set<Sub>()
async function carregar(s: Sub, forcar = false) {
  if (carregadas.has(s) && !forcar) return
  carregadas.add(s)
  try {
    if (s === 'resumo') {
      const [r, c] = await Promise.all([api.resumo(), api.conciliacoes()])
      resumo.value = r.data
      conciliacoes.value = c.data
    }
    if (s === 'creditos') {
      const [c, e] = await Promise.all([api.creditos(), api.envios()])
      creditos.value = c.data
      envios.value = e.data
    }
    if (s === 'cobrancas') cobrancas.value = (await api.cobrancas()).data
    if (s === 'devolucoes') devolucoes.value = (await api.devolucoes()).data
    if (s === 'ajustes') {
      const [a, m] = await Promise.all([api.ajustes(), rede.medicos()])
      ajustes.value = a.data
      medicosAtivos.value = m.data.filter((x) => x.status !== 'convidado' && x.status !== 'cadastro')
    }
    if (s === 'regras') {
      resumo.value = (await api.resumo()).data
      formRegras.value = paraForm(resumo.value.config)
    }
    if (s === 'teste') {
      const [w, m] = await Promise.all([api.webhook(), rede.medicos('ativo')])
      webhook.value = w.data
      medicosAtivos.value = m.data
      if (!resumo.value) resumo.value = (await api.resumo()).data
    }
  } catch (e: any) {
    carregadas.delete(s)
    aviso.erro(mensagemErro(e))
  }
}
watch(sub, (s) => carregar(s))
onMounted(() => carregar('resumo'))

// ------------------------------------------------------------ resumo
const cards = computed(() => {
  const r = resumo.value
  if (!r) return []
  return [
    { rotulo: 'Recebido hoje', valor: reais(r.hoje.recebidoCentavos), dica: `taxa: ${reais(r.hoje.taxaCentavos)}` },
    { rotulo: 'Enviado aos médicos hoje', valor: reais(r.hoje.enviadoCentavos), dica: '' },
    { rotulo: 'A repassar', valor: reais(r.obrigacoes.aRepassar), dica: 'liberado e em envio' },
    { rotulo: 'Retido', valor: reais(r.obrigacoes.retido), dica: `${r.obrigacoes.nRetidos} pedido(s) pago(s) em andamento` },
    { rotulo: 'Devoluções pendentes', valor: reais(r.obrigacoes.devolucoes), dica: `devolvido hoje: ${reais(r.hoje.devolvidoCentavos)}` },
  ]
})
async function conferirAgora() {
  const c = await rodar('conciliar', () => api.conciliar())
  if (!c) return
  aviso[c.data.ok ? 'sucesso' : 'erro'](c.data.ok ? 'Conferência fechou.' : 'Conferência NÃO fechou: o envio automático fica suspenso.')
  await carregar('resumo', true)
}

// ------------------------------------------------------------ créditos e envios
const ROTULO_MODO: Record<string, string> = { imediato: 'Imediato', semanal: 'Semanal', mensal: 'Mensal' }
async function mudarModo(c: CreditoMedico, valor: string) {
  const r = await rodar('modo', () => api.modo(c.medicoId, valor || null), 'Modo de repasse salvo.')
  if (r) creditos.value = r.data
}
const envioModal = ref<CreditoMedico | null>(null)
const envioMotivo = ref('')
async function enviarAgora() {
  const c = envioModal.value
  if (!c) return
  if (envioMotivo.value.trim().length < 5) return aviso.erro('Escreva o motivo do envio manual.')
  const r = await rodar('enviar', () => api.enviar(c.medicoId, envioMotivo.value.trim()), 'Envio montado. A Efí confirma em instantes.')
  if (!r) return
  envioModal.value = null
  envioMotivo.value = ''
  await carregar('creditos', true)
}
async function conferirEnvio(e: EnvioAdmin) {
  const r = await rodar('conferir', () => api.conferirEnvio(e.id))
  if (r) await carregar('creditos', true)
}

// ------------------------------------------------------------ cobranças
const cobAberta = ref<CobrancaAdmin | null>(null)
const devolverDetalhe = ref('')
async function abrirCob(c: CobrancaAdmin) {
  const r = await rodar('cob', () => api.cobranca(c.id))
  if (r) cobAberta.value = r.data
  devolverDetalhe.value = ''
}
async function conferirCob() {
  if (!cobAberta.value) return
  const r = await rodar('cob', () => api.conferirCobranca(cobAberta.value!.id))
  if (r) cobAberta.value = r.data
}
const podeDevolver = computed(() => {
  const c = cobAberta.value
  if (!c || c.status !== 'paga') return false
  const viva = (c.devolucoes ?? []).some((d) => !['recusado', 'nao_realizado'].includes(d.status))
  if (viva) return false
  return c.teste || ['sem_pagamento', 'cancelado', 'nao_atendido'].includes(c.pedidoStatus ?? '')
})
async function devolverCob() {
  const c = cobAberta.value
  if (!c) return
  if (devolverDetalhe.value.trim().length < 5) return aviso.erro('Escreva o motivo da devolução.')
  const ok = await confirmar({
    titulo: `Devolver ${reais(c.pagoValorCentavos ?? c.valorCentavos)} ao pagador?`,
    mensagem: 'O Pix volta para a conta de quem pagou. Não se desfaz.',
    confirmar: 'Devolver',
    perigo: true,
  })
  if (!ok) return
  const r = await rodar('devolver', () => api.devolver(c.id, devolverDetalhe.value.trim()), 'Devolução enviada.')
  if (r) await abrirCob(c)
}

// ------------------------------------------------------------ devoluções
async function conferirDev(d: DevolucaoAdmin) {
  const r = await rodar('dev', () => api.conferirDevolucao(d.id))
  if (r) await carregar('devolucoes', true)
}

// ------------------------------------------------------------ ajustes
const formAjuste = reactive({ medicoId: 0, valor: null as number | null, tipo: 'credito' as 'credito' | 'debito', motivo: '' })
async function salvarAjuste() {
  if (!formAjuste.medicoId) return aviso.erro('Escolha o médico.')
  if (!formAjuste.valor || formAjuste.valor <= 0) return aviso.erro('Informe o valor.')
  if (formAjuste.motivo.trim().length < 5) return aviso.erro('Escreva o motivo (fica no extrato).')
  const centavos = Math.round(formAjuste.valor * 100) * (formAjuste.tipo === 'debito' ? -1 : 1)
  const ok = await confirmar({
    titulo: `${formAjuste.tipo === 'debito' ? 'Débito' : 'Crédito'} de ${reais(Math.abs(centavos))}?`,
    mensagem: 'Entra no próximo envio do médico. Pendente, ainda pode ser cancelado.',
    confirmar: 'Lançar ajuste',
  })
  if (!ok) return
  const r = await rodar('ajuste', () => api.novoAjuste(formAjuste.medicoId, centavos, formAjuste.motivo.trim()), 'Ajuste lançado.')
  if (!r) return
  ajustes.value = r.data
  formAjuste.valor = null
  formAjuste.motivo = ''
}
async function cancelarAjuste(a: AjusteAdmin) {
  if (!(await confirmar({ titulo: 'Cancelar este ajuste?', confirmar: 'Cancelar ajuste', perigo: true }))) return
  const r = await rodar('ajuste', () => api.cancelarAjuste(a.id), 'Ajuste cancelado.')
  if (r) ajustes.value = r.data
}

// ------------------------------------------------------------ regras
const DIAS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado']
type FormRegras = Omit<ConfigDinheiro, 'tetoEnvioCentavos' | 'tetoMedicoDiaCentavos' | 'tetoDiaCentavos'> & {
  tetoEnvio: number | null
  tetoMedicoDia: number | null
  tetoDia: number | null
}
const formRegras = ref<FormRegras | null>(null)
function paraForm(c: ConfigDinheiro): FormRegras {
  const { tetoEnvioCentavos, tetoMedicoDiaCentavos, tetoDiaCentavos, ...resto } = c
  return { ...resto, tetoEnvio: tetoEnvioCentavos / 100, tetoMedicoDia: tetoMedicoDiaCentavos / 100, tetoDia: tetoDiaCentavos / 100 }
}
async function salvarRegras() {
  const f = formRegras.value
  if (!f) return
  if (f.envioAutomatico && !resumo.value?.config.envioAutomatico) {
    const ok = await confirmar({
      titulo: 'Ligar o envio automático?',
      mensagem: 'O honorário passa a sair sozinho, dentro dos tetos, enquanto a conferência do dia fechar. Sem saldo na Efí, ele não tenta e espera 10 min. Envio recusado tira o médico do automático até você enviar à mão.',
      confirmar: 'Ligar',
    })
    if (!ok) return
  }
  const { tetoEnvio, tetoMedicoDia, tetoDia, ...resto } = f
  const r = await rodar(
    'regras',
    () =>
      api.salvarConfig({
        ...resto,
        tetoEnvioCentavos: Math.round(Number(tetoEnvio) * 100),
        tetoMedicoDiaCentavos: Math.round(Number(tetoMedicoDia) * 100),
        tetoDiaCentavos: Math.round(Number(tetoDia) * 100),
      }),
    'Regras salvas.'
  )
  if (r && resumo.value) {
    resumo.value.config = r.data.config
    formRegras.value = paraForm(r.data.config)
  }
}

// ------------------------------------------------------------ Efí e teste
async function cadastrarWebhook() {
  const ok = await confirmar({
    titulo: 'Cadastrar o webhook nas chaves do med.bula?',
    mensagem: 'Cada chave aceita um webhook só; cadastrar substitui o anterior dela. Use chaves exclusivas do med.bula.',
    confirmar: 'Cadastrar',
  })
  if (!ok) return
  const r = await rodar('webhook', () => api.cadastrarWebhook())
  if (!r) return
  webhook.value = { urlConfigurada: true, chaves: r.data.chaves }
  const falhou = r.data.resultado.filter((x) => !x.ok)
  if (falhou.length) aviso.erro(falhou.map((x) => `${x.chave}: ${x.mensagem}`).join(' · '))
  else aviso.sucesso('Webhook cadastrado.')
}
const cobTeste = ref<CobrancaAdmin | null>(null)
let relogioTeste: ReturnType<typeof setInterval> | null = null
async function criarCobTeste() {
  const r = await rodar('teste', () => api.testeCobranca())
  if (!r) return
  cobTeste.value = r.data
  if (relogioTeste) clearInterval(relogioTeste)
  relogioTeste = setInterval(async () => {
    if (!cobTeste.value) return
    try {
      const c = (await api.cobranca(cobTeste.value.id)).data
      cobTeste.value = { ...c, qr: c.qr ?? cobTeste.value.qr }
      const d = c.devolucoes?.[0]
      if (c.status !== 'ativa' && (!d || ['devolvido', 'recusado', 'nao_realizado'].includes(d.status))) {
        if (c.status !== 'paga' || d) {
          clearInterval(relogioTeste!)
          relogioTeste = null
        }
      }
    } catch {}
  }, 3000)
}
async function devolverTeste() {
  if (!cobTeste.value) return
  const r = await rodar('teste', () => api.devolver(cobTeste.value!.id, 'Teste do portão da etapa 3'), 'Devolução enviada.')
  if (r) cobTeste.value = (await api.cobranca(cobTeste.value.id)).data
  if (!relogioTeste) {
    relogioTeste = setInterval(async () => {
      if (!cobTeste.value) return
      const c = (await api.cobranca(cobTeste.value.id)).data
      cobTeste.value = c
      if (c.devolucoes?.[0] && ['devolvido', 'recusado', 'nao_realizado'].includes(c.devolucoes[0].status)) {
        clearInterval(relogioTeste!)
        relogioTeste = null
      }
    }, 3000)
  }
}
onBeforeUnmount(() => {
  if (relogioTeste) clearInterval(relogioTeste)
})
async function copiar(texto: string) {
  try {
    await navigator.clipboard.writeText(texto)
    aviso.sucesso('Copiado.')
  } catch {
    aviso.erro('Não foi possível copiar.')
  }
}
const medicoTeste = ref(0)
const envioTeste = ref<EnvioAdmin | null>(null)
async function creditoTeste() {
  if (!medicoTeste.value) return aviso.erro('Escolha o médico.')
  const m = medicosAtivos.value.find((x) => x.id === medicoTeste.value)
  const ok = await confirmar({
    titulo: `Enviar R$ 0,01 para ${m?.nome ?? 'o médico'}?`,
    mensagem: 'Um Pix de verdade sai da conta Efí para a chave conferida dele.',
    confirmar: 'Enviar R$ 0,01',
  })
  if (!ok) return
  const r = await rodar('credito', () => api.testeCredito(medicoTeste.value))
  if (!r) return
  envioTeste.value = r.data
  for (let i = 0; i < 10 && envioTeste.value && !['realizado', 'recusado', 'nao_realizado'].includes(envioTeste.value.status); i++) {
    await new Promise((ok2) => setTimeout(ok2, 2500))
    try {
      envioTeste.value = (await api.conferirEnvio(envioTeste.value.id)).data
    } catch {}
  }
}
</script>

<template>
  <section class="space-y-4">
    <div class="flex flex-wrap gap-2">
      <button
        v-for="s in SUBS"
        :key="s.id"
        type="button"
        class="min-h-[36px] px-3.5 rounded-full border text-[13px] font-bold"
        :class="sub === s.id ? 'bg-marinho-900 border-marinho-900 text-white' : 'bg-white border-slate-300 text-slate-800 hover:bg-slate-50'"
        @click="sub = s.id"
      >
        {{ s.rotulo }}
      </button>
    </div>

    <!-- Resumo -->
    <template v-if="sub === 'resumo' && resumo">
      <div v-if="resumo.alertas.length" class="space-y-2">
        <p v-for="(a, i) in resumo.alertas" :key="i" class="rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-900">{{ a.texto }}</p>
      </div>
      <div class="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div v-for="c in cards" :key="c.rotulo" class="card p-4">
          <p class="text-[12.5px] font-semibold text-slate-500">{{ c.rotulo }}</p>
          <p class="mt-1 text-xl font-extrabold text-marinho-900">{{ c.valor }}</p>
          <p v-if="c.dica" class="text-[12px] text-slate-500">{{ c.dica }}</p>
        </div>
      </div>
      <div class="card p-5 space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 class="section-title">Conferência</h2>
            <p class="text-[13px] text-slate-500">Saldo da Efí contra o que é dos médicos e dos pacientes. Roda todo dia às {{ resumo.config.horaConferencia }}h.</p>
          </div>
          <button type="button" class="btn-secondary" :disabled="!!ocupado" @click="conferirAgora">{{ ocupado === 'conciliar' ? 'Conferindo…' : 'Conferir agora' }}</button>
        </div>
        <div v-if="conciliacoes.length" class="overflow-x-auto">
          <table class="w-full text-sm">
            <thead class="text-left text-[12.5px] text-slate-500">
              <tr>
                <th class="py-2 pr-3 font-semibold">Quando</th>
                <th class="py-2 pr-3 font-semibold">Saldo Efí</th>
                <th class="py-2 pr-3 font-semibold">A repassar</th>
                <th class="py-2 pr-3 font-semibold">Retido</th>
                <th class="py-2 pr-3 font-semibold">Devoluções</th>
                <th class="py-2 font-semibold">Resultado</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              <tr v-for="c in conciliacoes.slice(0, 10)" :key="c.id">
                <td class="py-2 pr-3 text-slate-700 whitespace-nowrap">{{ formatDateTimeBR(c.rodadaEm) }}<span class="text-slate-400">{{ c.automatica ? ' · auto' : '' }}</span></td>
                <td class="py-2 pr-3 text-slate-700">{{ c.saldoCentavos == null ? 'sem leitura' : reais(c.saldoCentavos) }}</td>
                <td class="py-2 pr-3 text-slate-700">{{ reais(c.aRepassarCentavos) }}</td>
                <td class="py-2 pr-3 text-slate-700">{{ reais(c.retidoCentavos) }}</td>
                <td class="py-2 pr-3 text-slate-700">{{ reais(c.devolucoesCentavos) }}</td>
                <td class="py-2">
                  <span class="badge" :class="c.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'">{{ c.ok ? 'Fecha' : 'Não fecha' }}</span>
                  <span v-if="c.detalhe?.erroSaldo" class="block text-[12px] text-red-700">{{ c.detalhe.erroSaldo }}</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-else class="text-[13.5px] text-slate-500">Nenhuma conferência ainda.</p>
      </div>
    </template>

    <!-- Médicos e envios -->
    <template v-if="sub === 'creditos'">
      <div v-if="!creditos.length" class="card p-8 text-center text-sm text-slate-500">Nenhum médico com crédito ainda.</div>
      <div v-else class="card overflow-x-auto">
        <table class="w-full text-sm">
          <thead class="bg-slate-50 text-left text-[12.5px] text-slate-500">
            <tr>
              <th class="px-4 py-2.5 font-semibold">Médico</th>
              <th class="px-4 py-2.5 font-semibold">Retido</th>
              <th class="px-4 py-2.5 font-semibold">A receber</th>
              <th class="px-4 py-2.5 font-semibold hidden md:table-cell">Pago</th>
              <th class="px-4 py-2.5 font-semibold">Repasse</th>
              <th class="px-4 py-2.5" />
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100">
            <tr v-for="c in creditos" :key="c.medicoId">
              <td class="px-4 py-3">
                <p class="font-bold text-slate-900">{{ c.nome }}</p>
                <p class="text-[12.5px] text-slate-500">{{ c.chave || 'sem chave conferida' }} · {{ ROTULO_STATUS[c.status] }}</p>
              </td>
              <td class="px-4 py-3 text-slate-700">{{ reais(c.retidoCentavos) }}</td>
              <td class="px-4 py-3 font-bold text-slate-900">
                {{ reais(c.liberadoCentavos + c.ajustesCentavos) }}
                <span v-if="c.emEnvioCentavos" class="block text-[12px] font-normal text-bula-700">{{ reais(c.emEnvioCentavos) }} enviando</span>
              </td>
              <td class="px-4 py-3 text-slate-700 hidden md:table-cell">{{ reais(c.pagoCentavos) }}</td>
              <td class="px-4 py-3">
                <select class="input !h-9 !py-0 text-[13px] w-48" :value="c.modo ?? ''" :aria-label="`Repasse de ${c.nome}`" @change="mudarModo(c, ($event.target as HTMLSelectElement).value)">
                  <option value="">Padrão ({{ ROTULO_MODO[c.modoEfetivo] }})</option>
                  <option value="imediato">Imediato</option>
                  <option value="semanal">Semanal</option>
                  <option value="mensal">Mensal</option>
                </select>
              </td>
              <td class="px-4 py-3 text-right">
                <button
                  v-if="c.liberadoCentavos + c.ajustesCentavos > 0 && !c.emEnvioCentavos"
                  type="button"
                  class="text-[13px] font-semibold text-bula-600"
                  @click="envioModal = c"
                >
                  Enviar agora
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <h3 class="section-title pt-2">Envios</h3>
      <div v-if="!envios.length" class="card p-6 text-center text-sm text-slate-500">Nenhum envio ainda.</div>
      <div v-else class="card overflow-x-auto">
        <table class="w-full text-sm">
          <thead class="bg-slate-50 text-left text-[12.5px] text-slate-500">
            <tr>
              <th class="px-4 py-2.5 font-semibold">Quando</th>
              <th class="px-4 py-2.5 font-semibold">Médico</th>
              <th class="px-4 py-2.5 font-semibold">Valor</th>
              <th class="px-4 py-2.5 font-semibold">Situação</th>
              <th class="px-4 py-2.5 font-semibold hidden lg:table-cell">Recebedor no banco</th>
              <th class="px-4 py-2.5" />
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100">
            <tr v-for="e in envios" :key="e.id">
              <td class="px-4 py-2.5 text-slate-700 whitespace-nowrap">{{ formatDateTimeBR(e.criadoEm) }}<span class="block text-[12px] text-slate-400">{{ e.origem === 'admin' ? `admin: ${e.motivo}` : 'automático' }}</span></td>
              <td class="px-4 py-2.5 text-slate-700">{{ e.medicoNome }}</td>
              <td class="px-4 py-2.5 font-bold text-slate-900">{{ reais(e.valorCentavos) }}</td>
              <td class="px-4 py-2.5">
                <span class="badge" :class="COR_DINHEIRO[e.status]">{{ ROTULO_ENVIO[e.status] || e.status }}</span>
                <span v-if="e.erro" class="block text-[12px] text-slate-500 max-w-[260px]">{{ e.erro }}</span>
              </td>
              <td class="px-4 py-2.5 text-slate-700 hidden lg:table-cell">
                {{ e.recebedorNome || '-' }} {{ e.recebedorDoc || '' }}
                <span v-if="e.nomeConfere === false" class="block text-[12px] font-semibold text-amber-700">nome diferente do cadastro</span>
              </td>
              <td class="px-4 py-2.5 text-right">
                <button v-if="['incerto', 'em_processamento', 'nao_encontrado', 'enviando'].includes(e.status)" type="button" class="text-[13px] font-semibold text-bula-600" :disabled="!!ocupado" @click="conferirEnvio(e)">
                  {{ e.status === 'nao_encontrado' ? 'Reenviar' : 'Conferir' }}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <!-- Cobranças -->
    <template v-if="sub === 'cobrancas'">
      <div v-if="!cobrancas.length" class="card p-8 text-center text-sm text-slate-500">Nenhuma cobrança ainda.</div>
      <div v-else class="card overflow-x-auto">
        <table class="w-full text-sm">
          <thead class="bg-slate-50 text-left text-[12.5px] text-slate-500">
            <tr>
              <th class="px-4 py-2.5 font-semibold">Criada</th>
              <th class="px-4 py-2.5 font-semibold">Pedido</th>
              <th class="px-4 py-2.5 font-semibold">Valor</th>
              <th class="px-4 py-2.5 font-semibold">Situação</th>
              <th class="px-4 py-2.5 font-semibold hidden lg:table-cell">Pagador</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100">
            <tr v-for="c in cobrancas" :key="c.id" class="hover:bg-slate-50 cursor-pointer" @click="abrirCob(c)">
              <td class="px-4 py-2.5 text-slate-700 whitespace-nowrap">{{ formatDateTimeBR(c.criadaEm) }}</td>
              <td class="px-4 py-2.5 text-slate-700">{{ c.teste ? 'Teste' : c.pedidoCodigo }}</td>
              <td class="px-4 py-2.5 text-slate-900">
                <span class="font-bold">{{ reais(c.valorCentavos) }}</span>
                <span v-if="!c.teste" class="block text-[12px] text-slate-500">{{ reais(c.honorarioCentavos) }} + {{ reais(c.taxaCentavos) }}</span>
              </td>
              <td class="px-4 py-2.5">
                <span class="badge" :class="COR_DINHEIRO[c.status]">{{ ROTULO_COBRANCA[c.status] }}</span>
                <span v-if="c.pagoValorCentavos != null && c.pagoValorCentavos !== c.valorCentavos" class="block text-[12px] font-semibold text-red-700">pago {{ reais(c.pagoValorCentavos) }}</span>
              </td>
              <td class="px-4 py-2.5 text-slate-700 hidden lg:table-cell">{{ c.pagadorNome || '-' }} {{ c.pagadorDoc || '' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <!-- Devoluções -->
    <template v-if="sub === 'devolucoes'">
      <div v-if="!devolucoes.length" class="card p-8 text-center text-sm text-slate-500">Nenhuma devolução ainda.</div>
      <div v-else class="card overflow-x-auto">
        <table class="w-full text-sm">
          <thead class="bg-slate-50 text-left text-[12.5px] text-slate-500">
            <tr>
              <th class="px-4 py-2.5 font-semibold">Criada</th>
              <th class="px-4 py-2.5 font-semibold">Pedido</th>
              <th class="px-4 py-2.5 font-semibold">Valor</th>
              <th class="px-4 py-2.5 font-semibold">Motivo</th>
              <th class="px-4 py-2.5 font-semibold">Situação</th>
              <th class="px-4 py-2.5" />
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100">
            <tr v-for="d in devolucoes" :key="d.id">
              <td class="px-4 py-2.5 text-slate-700 whitespace-nowrap">{{ formatDateTimeBR(d.criadaEm) }}</td>
              <td class="px-4 py-2.5 text-slate-700">{{ d.pedidoCodigo || 'Teste' }}</td>
              <td class="px-4 py-2.5 font-bold text-slate-900">{{ reais(d.valorCentavos) }}</td>
              <td class="px-4 py-2.5 text-slate-700">
                {{ { nao_atendido: 'Não atendido', fora_do_prazo: 'Pagou fora do prazo', admin: 'Admin', teste: 'Teste' }[d.motivo] || d.motivo }}
                <span v-if="d.detalhe" class="block text-[12px] text-slate-500">{{ d.detalhe }}</span>
              </td>
              <td class="px-4 py-2.5">
                <span class="badge" :class="COR_DINHEIRO[d.status]">{{ ROTULO_ENVIO[d.status] || d.status }}</span>
                <span v-if="d.erro" class="block text-[12px] text-slate-500 max-w-[260px]">{{ d.erro }}</span>
              </td>
              <td class="px-4 py-2.5 text-right">
                <button v-if="['pendente', 'incerto', 'em_processamento', 'enviando'].includes(d.status)" type="button" class="text-[13px] font-semibold text-bula-600" :disabled="!!ocupado" @click="conferirDev(d)">Conferir</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <!-- Ajustes -->
    <template v-if="sub === 'ajustes'">
      <form class="card p-5 space-y-4" @submit.prevent="salvarAjuste">
        <div>
          <h2 class="section-title">Novo ajuste</h2>
          <p class="mt-1 text-[13px] text-slate-500">Crédito ou débito manual. Entra no próximo envio do médico e fica no extrato dele com o motivo.</p>
        </div>
        <div class="grid grid-cols-1 md:grid-cols-6 gap-3">
          <div class="md:col-span-2">
            <label class="label" for="aj-med">Médico</label>
            <select id="aj-med" v-model.number="formAjuste.medicoId" class="input">
              <option :value="0" disabled>Escolha</option>
              <option v-for="m in medicosAtivos" :key="m.id" :value="m.id">{{ m.nome }}</option>
            </select>
          </div>
          <div>
            <label class="label" for="aj-tipo">Tipo</label>
            <select id="aj-tipo" v-model="formAjuste.tipo" class="input">
              <option value="credito">Crédito</option>
              <option value="debito">Débito</option>
            </select>
          </div>
          <div>
            <label class="label" for="aj-valor">Valor (R$)</label>
            <CampoNumero id="aj-valor" v-model="formAjuste.valor" :casas="2" :inteiros="5" moeda class="input" />
          </div>
          <div class="md:col-span-2">
            <label class="label" for="aj-motivo">Motivo</label>
            <input id="aj-motivo" v-model="formAjuste.motivo" class="input" maxlength="300" />
          </div>
        </div>
        <button type="submit" class="btn-primary" :disabled="!!ocupado">{{ ocupado === 'ajuste' ? 'Salvando…' : 'Lançar ajuste' }}</button>
      </form>
      <div v-if="ajustes.length" class="card overflow-x-auto">
        <table class="w-full text-sm">
          <thead class="bg-slate-50 text-left text-[12.5px] text-slate-500">
            <tr>
              <th class="px-4 py-2.5 font-semibold">Quando</th>
              <th class="px-4 py-2.5 font-semibold">Médico</th>
              <th class="px-4 py-2.5 font-semibold">Valor</th>
              <th class="px-4 py-2.5 font-semibold">Motivo</th>
              <th class="px-4 py-2.5 font-semibold">Situação</th>
              <th class="px-4 py-2.5" />
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100">
            <tr v-for="a in ajustes" :key="a.id">
              <td class="px-4 py-2.5 text-slate-700 whitespace-nowrap">{{ formatDateTimeBR(a.criadoEm) }}<span class="block text-[12px] text-slate-400">{{ a.criadoPor }}</span></td>
              <td class="px-4 py-2.5 text-slate-700">{{ a.medicoNome }}</td>
              <td class="px-4 py-2.5 font-bold" :class="a.valorCentavos < 0 ? 'text-red-700' : 'text-slate-900'">{{ a.valorCentavos < 0 ? '-' : '' }}{{ reais(Math.abs(a.valorCentavos)) }}</td>
              <td class="px-4 py-2.5 text-slate-700">{{ a.motivo }}<span v-if="a.teste" class="badge bg-slate-100 text-slate-600 ml-1">teste</span></td>
              <td class="px-4 py-2.5"><span class="badge" :class="COR_DINHEIRO[a.status]">{{ { pendente: 'Pendente', em_pagamento: 'Enviando', pago: 'Pago', cancelado: 'Cancelado' }[a.status] }}</span></td>
              <td class="px-4 py-2.5 text-right">
                <button v-if="a.status === 'pendente'" type="button" class="text-[13px] font-semibold text-red-700" :disabled="!!ocupado" @click="cancelarAjuste(a)">Cancelar</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <!-- Regras -->
    <form v-if="sub === 'regras' && formRegras" class="card p-5 space-y-5" @submit.prevent="salvarRegras">
      <h2 class="section-title">Regras do dinheiro</h2>
      <label class="flex items-start gap-3 rounded-xl border border-slate-200 p-4 cursor-pointer">
        <input v-model="formRegras.envioAutomatico" type="checkbox" class="w-5 h-5 mt-0.5 shrink-0 accent-bula-600" />
        <span>
          <span class="block text-[14.5px] font-bold text-slate-900">Envio automático do honorário</span>
          <span class="block text-[13px] text-slate-600 mt-0.5">
            Sai sozinho conforme o repasse de cada médico, dentro dos tetos, só enquanto a conferência do dia fechar. Antes de cada envio lê o saldo da Efí: sem saldo, não tenta e espera 10 min. Envio recusado tira o médico do automático até um envio à mão dar certo. Desligado, o admin envia à mão.
          </span>
        </span>
      </label>
      <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div>
          <label class="label" for="rg-teto">Teto por envio (R$)</label>
          <CampoNumero id="rg-teto" v-model="formRegras.tetoEnvio" :casas="2" :inteiros="5" moeda class="input" />
        </div>
        <div>
          <label class="label" for="rg-teto-med">Teto por médico por dia (R$)</label>
          <CampoNumero id="rg-teto-med" v-model="formRegras.tetoMedicoDia" :casas="2" :inteiros="5" moeda class="input" />
        </div>
        <div>
          <label class="label" for="rg-teto-dia">Teto total por dia (R$)</label>
          <CampoNumero id="rg-teto-dia" v-model="formRegras.tetoDia" :casas="2" :inteiros="6" moeda class="input" />
        </div>
        <div>
          <label class="label" for="rg-sem">Repasse semanal: dia</label>
          <select id="rg-sem" v-model.number="formRegras.diaSemana" class="input">
            <option v-for="(d, i) in DIAS" :key="i" :value="i">{{ d }}</option>
          </select>
        </div>
        <div>
          <label class="label" for="rg-mes">Repasse mensal: dia do mês</label>
          <input id="rg-mes" v-model.number="formRegras.diaMes" type="number" min="1" max="28" class="input" />
        </div>
        <div>
          <label class="label" for="rg-hora">Hora do repasse semanal e mensal</label>
          <input id="rg-hora" v-model.number="formRegras.horaEnvio" type="number" min="0" max="23" class="input" />
        </div>
        <div>
          <label class="label" for="rg-conf">Hora da conferência do dia</label>
          <input id="rg-conf" v-model.number="formRegras.horaConferencia" type="number" min="0" max="23" class="input" />
        </div>
      </div>
      <p class="text-[12.5px] text-slate-500">O modo de cada médico (imediato, semanal ou mensal) fica em "Médicos e envios"; o padrão, em Regras e Efí da rede.</p>
      <button type="submit" class="btn-primary" :disabled="!!ocupado">{{ ocupado === 'regras' ? 'Salvando…' : 'Salvar regras' }}</button>
    </form>

    <!-- Efí e teste -->
    <template v-if="sub === 'teste'">
      <div class="card p-5 space-y-3">
        <h2 class="section-title">Webhook da Efí</h2>
        <p class="text-[13px] text-slate-500">
          O aviso de Pix só dispara a consulta; sem ele o varredor acha o pagamento em até 15 s. Chave que recebe: {{ resumo?.efi.chaveRecebedora || 'não definida' }}{{ resumo?.efi.chavePagadoraIgual ? ' (a mesma que paga)' : '' }}.
        </p>
        <p v-if="webhook && !webhook.urlConfigurada" class="rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-900">
          Falta EFI_WEBHOOK_URL_BASE e EFI_WEBHOOK_SEGREDO no servidor.
        </p>
        <ul v-if="webhook?.chaves.length" class="text-[13.5px] text-slate-700 space-y-1">
          <li v-for="c in webhook.chaves" :key="c.chave">
            <span class="font-semibold">{{ c.chave }}</span>:
            <span :class="c.nossa ? 'text-emerald-700' : 'text-amber-800'">{{ c.nossa ? 'webhook do med.bula' : c.erro || `outro webhook (${c.url})` }}</span>
          </li>
        </ul>
        <button type="button" class="btn-secondary" :disabled="!!ocupado || !resumo?.efi.configurada || !webhook?.urlConfigurada" @click="cadastrarWebhook">
          {{ ocupado === 'webhook' ? 'Cadastrando…' : 'Cadastrar webhook' }}
        </button>
      </div>

      <div class="card p-5 space-y-3">
        <h2 class="section-title">1. Cobrança de teste (R$ 0,01)</h2>
        <p class="text-[13px] text-slate-500">Gera um Pix de R$ 0,01 sem pedido. Pague pelo celular e depois devolva: exercita cobrança, aviso, consulta e devolução.</p>
        <button v-if="!cobTeste" type="button" class="btn-primary" :disabled="!!ocupado || !resumo?.efi.configurada" @click="criarCobTeste">Gerar Pix de R$ 0,01</button>
        <div v-else class="flex flex-wrap gap-5 items-start">
          <img v-if="cobTeste.qr && cobTeste.status === 'ativa'" :src="cobTeste.qr" alt="QR do Pix de teste" class="w-44 h-44 rounded-lg border border-slate-200" />
          <div class="space-y-2 min-w-0 flex-1">
            <p><span class="badge" :class="COR_DINHEIRO[cobTeste.status]">{{ ROTULO_COBRANCA[cobTeste.status] }}</span></p>
            <p v-if="cobTeste.copiaCola && cobTeste.status === 'ativa'" class="text-[12px] font-mono break-all rounded-lg bg-slate-50 border border-slate-200 px-3 py-2">{{ cobTeste.copiaCola }}</p>
            <button v-if="cobTeste.copiaCola && cobTeste.status === 'ativa'" type="button" class="btn-secondary" @click="copiar(cobTeste.copiaCola!)">Copiar o código</button>
            <p v-if="cobTeste.status === 'paga'" class="text-[13.5px] text-slate-700">Pago por {{ cobTeste.pagadorNome || 'quem pagou' }} {{ cobTeste.pagadorDoc || '' }}, e2e {{ cobTeste.e2e }}.</p>
            <button v-if="cobTeste.status === 'paga' && !cobTeste.devolucoes?.length" type="button" class="btn-primary" :disabled="!!ocupado" @click="devolverTeste">2. Devolver R$ 0,01</button>
            <p v-if="cobTeste.devolucoes?.[0]" class="text-[13.5px] text-slate-700">
              Devolução: <span class="badge" :class="COR_DINHEIRO[cobTeste.devolucoes[0].status]">{{ ROTULO_ENVIO[cobTeste.devolucoes[0].status] || cobTeste.devolucoes[0].status }}</span>
              <span v-if="cobTeste.devolucoes[0].erro" class="block text-[12px] text-red-700">{{ cobTeste.devolucoes[0].erro }}</span>
            </p>
          </div>
        </div>
      </div>

      <div class="card p-5 space-y-3">
        <h2 class="section-title">3. Envio de teste ao médico (R$ 0,01)</h2>
        <p class="text-[13px] text-slate-500">Lança um crédito de teste e manda na hora para a chave conferida do médico.</p>
        <div class="flex flex-wrap items-end gap-2">
          <div class="min-w-[240px]">
            <label class="label" for="tst-med">Médico ativo</label>
            <select id="tst-med" v-model.number="medicoTeste" class="input">
              <option :value="0" disabled>Escolha</option>
              <option v-for="m in medicosAtivos" :key="m.id" :value="m.id">{{ m.nome }}</option>
            </select>
          </div>
          <button type="button" class="btn-primary" :disabled="!!ocupado || !resumo?.efi.configurada" @click="creditoTeste">{{ ocupado === 'credito' ? 'Enviando…' : 'Enviar R$ 0,01' }}</button>
        </div>
        <p v-if="envioTeste" class="text-[13.5px] text-slate-700">
          <span class="badge" :class="COR_DINHEIRO[envioTeste.status]">{{ ROTULO_ENVIO[envioTeste.status] || envioTeste.status }}</span>
          <span v-if="envioTeste.recebedorNome"> recebido por {{ envioTeste.recebedorNome }} {{ envioTeste.recebedorDoc }}</span>
          <span v-if="envioTeste.erro" class="block text-[12px] text-red-700">{{ envioTeste.erro }}</span>
        </p>
      </div>
      <p class="text-[12.5px] text-slate-500">4. Por fim, "Conferir agora" no Resumo: o saldo da Efí tem de cobrir o que é de terceiros.</p>
    </template>

    <!-- Envio manual -->
    <Modal :open="!!envioModal" :title="envioModal ? `Enviar a ${envioModal.nome}` : ''" size="sm" @close="envioModal = null">
      <div v-if="envioModal" class="px-4 sm:px-6 py-5 space-y-3">
        <p class="text-[14px] text-slate-700">
          {{ reais(envioModal.liberadoCentavos + envioModal.ajustesCentavos) }} para {{ envioModal.chave }}, dentro dos tetos. Fica registrado como envio do admin.
        </p>
        <div>
          <label class="label" for="env-motivo">Motivo</label>
          <input id="env-motivo" v-model="envioMotivo" class="input" maxlength="300" placeholder="Ex.: repasse do piloto" />
        </div>
        <div class="flex gap-2">
          <button type="button" class="btn-primary" :disabled="!!ocupado" @click="enviarAgora">{{ ocupado === 'enviar' ? 'Enviando…' : 'Enviar' }}</button>
          <button type="button" class="btn-secondary" @click="envioModal = null">Voltar</button>
        </div>
      </div>
    </Modal>

    <!-- Cobrança -->
    <Modal :open="!!cobAberta" :title="cobAberta ? (cobAberta.teste ? 'Cobrança de teste' : `Pedido ${cobAberta.pedidoCodigo}`) : ''" size="md" @close="cobAberta = null">
      <div v-if="cobAberta" class="px-4 sm:px-6 py-5 space-y-4">
        <div class="flex flex-wrap items-center gap-2">
          <span class="badge" :class="COR_DINHEIRO[cobAberta.status]">{{ ROTULO_COBRANCA[cobAberta.status] }}</span>
          <span class="text-[13px] text-slate-500">txid {{ cobAberta.txid }}</span>
        </div>
        <dl class="grid grid-cols-2 gap-3 text-[13.5px]">
          <div><dt class="text-slate-500">Valor</dt><dd class="font-semibold text-slate-900">{{ reais(cobAberta.valorCentavos) }}</dd></div>
          <div v-if="!cobAberta.teste"><dt class="text-slate-500">Honorário + taxa</dt><dd class="font-semibold text-slate-900">{{ reais(cobAberta.honorarioCentavos) }} + {{ reais(cobAberta.taxaCentavos) }}</dd></div>
          <div><dt class="text-slate-500">Vence</dt><dd class="font-semibold text-slate-900">{{ formatDateTimeBR(cobAberta.expiraEm) }}</dd></div>
          <div v-if="cobAberta.pagaEm"><dt class="text-slate-500">Pago</dt><dd class="font-semibold text-slate-900">{{ formatDateTimeBR(cobAberta.pagaEm) }}</dd></div>
          <div v-if="cobAberta.pagadorNome" class="col-span-2"><dt class="text-slate-500">Pagador</dt><dd class="font-semibold text-slate-900">{{ cobAberta.pagadorNome }} {{ cobAberta.pagadorDoc }}</dd></div>
          <div v-if="cobAberta.e2e" class="col-span-2"><dt class="text-slate-500">e2e</dt><dd class="font-mono text-[12.5px] text-slate-900 break-all">{{ cobAberta.e2e }}</dd></div>
        </dl>
        <img v-if="cobAberta.qr" :src="cobAberta.qr" alt="QR do Pix" class="w-40 h-40 rounded-lg border border-slate-200" />
        <div v-if="cobAberta.devolucoes?.length" class="space-y-1">
          <h3 class="text-[14px] font-bold text-slate-900">Devoluções</h3>
          <p v-for="d in cobAberta.devolucoes" :key="d.id" class="text-[13px] text-slate-700">
            {{ formatDateTimeBR(d.criadaEm) }} · {{ reais(d.valorCentavos) }} ·
            <span class="badge" :class="COR_DINHEIRO[d.status]">{{ ROTULO_ENVIO[d.status] || d.status }}</span>
            <span v-if="d.erro" class="block text-[12px] text-slate-500">{{ d.erro }}</span>
          </p>
        </div>
        <div v-if="podeDevolver" class="space-y-2 rounded-xl border border-slate-200 p-4">
          <label class="label" for="dev-motivo">Motivo da devolução</label>
          <input id="dev-motivo" v-model="devolverDetalhe" class="input" maxlength="300" />
          <button type="button" class="btn-danger" :disabled="!!ocupado" @click="devolverCob">Devolver o Pix</button>
        </div>
        <button v-if="['ativa', 'criando'].includes(cobAberta.status)" type="button" class="btn-secondary" :disabled="!!ocupado" @click="conferirCob">Consultar na Efí</button>
      </div>
    </Modal>
  </section>
</template>
