<script setup lang="ts">
import { formatDateTimeBR } from '~/utils/format'
import {
  useIntegridade,
  type EstadoConexao,
  type GrupoAmbiente,
  type Integridade,
  type ListaFalhas,
  type Nivel,
  type Rodada,
  type VariavelVista,
} from '~/composables/useIntegridade'

definePageMeta({ layout: 'default' })

const api = useIntegridade()
const dados = ref<Integridade | null>(null)
const carregando = ref(true)
const verificando = ref(false)
const erro = ref('')
const falhas = ref<ListaFalhas | null>(null)
const filtroServico = ref<string | null>(null)
const dias = ref(7)
const abertos = ref<Record<string, boolean>>({})
const detalhesAbertos = ref<Record<string, boolean>>({})
const agora = ref(Date.now())
let relogio: ReturnType<typeof setInterval> | null = null

async function carregar() {
  erro.value = ''
  try {
    const r = await api.carregar()
    dados.value = r.data
    falhas.value = r.data.falhas
    filtroServico.value = null
    dias.value = 7
    // Grupo com problema já vem aberto.
    for (const g of r.data.ambiente.grupos) {
      if (abertos.value[g.id] === undefined) abertos.value[g.id] = g.estado !== 'ok'
    }
  } catch (e: any) {
    erro.value = e?.data?.error || 'Não foi possível carregar a integridade do sistema.'
  } finally {
    carregando.value = false
  }
}

async function verificar() {
  verificando.value = true
  erro.value = ''
  try {
    const r = await api.verificar()
    if (dados.value) dados.value.conexoes.ultima = r.data
    await recarregarFalhas()
  } catch (e: any) {
    erro.value = e?.data?.error || 'A verificação não terminou. Tente de novo.'
  } finally {
    verificando.value = false
  }
}

async function recarregarFalhas() {
  try {
    falhas.value = (await api.falhas(filtroServico.value, dias.value)).data
  } catch (e: any) {
    erro.value = e?.data?.error || 'Não foi possível carregar o registro de falhas.'
  }
}

function filtrar(servico: string | null) {
  filtroServico.value = servico
  recarregarFalhas()
}

onMounted(() => {
  carregar()
  relogio = setInterval(() => (agora.value = Date.now()), 30_000)
})
onBeforeUnmount(() => {
  if (relogio) clearInterval(relogio)
})

// ---------------------------------------------------------------- textos
function ha(iso: string | null | undefined): string {
  if (!iso) return ''
  const s = Math.max(0, Math.round((agora.value - new Date(iso).getTime()) / 1000))
  if (s < 60) return 'agora há pouco'
  const m = Math.round(s / 60)
  if (m < 60) return `há ${m} min`
  const h = Math.round(m / 60)
  if (h < 48) return `há ${h} h`
  return `há ${Math.round(h / 24)} dias`
}

const ROTULO_ESTADO: Record<EstadoConexao, string> = { ok: 'OK', aviso: 'Atenção', erro: 'Falhando', desligado: 'Desligado' }
const COR_ESTADO: Record<string, string> = {
  ok: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  aviso: 'bg-amber-50 text-amber-900 border-amber-200',
  erro: 'bg-red-50 text-red-800 border-red-200',
  desligado: 'bg-slate-100 text-slate-600 border-slate-200',
  info: 'bg-sky-50 text-sky-900 border-sky-200',
}
const PONTO: Record<string, string> = {
  ok: 'bg-emerald-500',
  aviso: 'bg-amber-500',
  erro: 'bg-red-600',
  desligado: 'bg-slate-400',
  info: 'bg-sky-500',
}
const ROTULO_NIVEL: Record<Nivel, string> = { erro: 'Erro', aviso: 'Atenção', info: 'Informação' }

function origemTexto(v: VariavelVista): string {
  switch (v.origem) {
    case 'segredo':
      return `Secrets Manager (${v.segredo})`
    case 'painel':
      return 'Painel do Coolify'
    case 'ambiente':
      return 'Ambiente do servidor'
    case 'padrao':
      return `Padrão do código${v.padrao ? `: ${v.padrao}` : ''}`
    default:
      return v.segredo ? `Vazia (pode vir de ${v.segredo})` : 'Vazia'
  }
}

// ---------------------------------------------------------------- contas
const rodada = computed<Rodada | null>(() => dados.value?.conexoes.ultima ?? null)
const conexoesComErro = computed(() => rodada.value?.resultado.filter((r) => r.estado === 'erro').length ?? 0)
const conexoesComAviso = computed(() => rodada.value?.resultado.filter((r) => r.estado === 'aviso').length ?? 0)
const pendenciasSerias = computed(() => (dados.value?.pendencias ?? []).filter((p) => p.nivel !== 'info'))
const gruposOrdenados = computed<GrupoAmbiente[]>(() => {
  const ordem = { erro: 0, aviso: 1, ok: 2 }
  return [...(dados.value?.ambiente.grupos ?? [])].sort((a, b) => ordem[a.estado] - ordem[b.estado])
})
const estadoGeral = computed<'ok' | 'aviso' | 'erro'>(() => {
  const d = dados.value
  if (!d) return 'ok'
  if (d.ambiente.erros || conexoesComErro.value || pendenciasSerias.value.some((p) => p.nivel === 'erro')) return 'erro'
  if (d.ambiente.avisos || conexoesComAviso.value || pendenciasSerias.value.length || (falhas.value?.ultimas24h ?? 0) > 0) return 'aviso'
  return 'ok'
})
const FRASE_GERAL = {
  ok: 'Tudo funcionando: configuração completa, conexões respondendo e nenhuma falha nas últimas 24 horas.',
  aviso: 'Funcionando, com pontos de atenção.',
  erro: 'Há algo quebrado. Comece pelos itens em vermelho.',
}
</script>

<template>
  <div class="px-4 py-5 sm:p-6 lg:p-8">
    <div class="max-w-7xl mx-auto">
      <div class="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between mb-6">
        <div class="min-w-0">
          <h1 class="page-title mb-1">Integridade do sistema</h1>
          <p class="text-sm text-slate-500">
            Conexões com os serviços de fora, configuração do servidor e comunicações que falharam.
            Nenhum valor de senha ou chave aparece aqui.
          </p>
        </div>
        <div class="flex gap-2 shrink-0">
          <button type="button" class="btn-secondary" :disabled="carregando" @click="carregar">Atualizar</button>
          <button type="button" class="btn-primary" data-integ-verificar :disabled="verificando || carregando" @click="verificar">
            {{ verificando ? 'Verificando…' : 'Verificar conexões agora' }}
          </button>
        </div>
      </div>

      <div v-if="erro" class="mb-4 p-3 rounded-xl bg-red-50 border border-red-200 text-red-800 text-sm" role="alert">{{ erro }}</div>
      <div v-if="carregando" class="py-20 text-center text-slate-500 text-sm">Carregando…</div>

      <template v-else-if="dados">
        <!-- Resumo -->
        <div
          class="mb-4 rounded-2xl border px-4 py-3 text-[14.5px] font-semibold flex items-center gap-2.5"
          :class="COR_ESTADO[estadoGeral]"
          data-integ-geral
          :data-estado="estadoGeral"
        >
          <span class="w-2.5 h-2.5 rounded-full shrink-0" :class="PONTO[estadoGeral]" />
          <span>{{ FRASE_GERAL[estadoGeral] }}</span>
        </div>

        <div class="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 mb-8">
          <a href="#conexoes" class="card p-4 hover:border-slate-300 transition-colors" data-integ-card="conexoes">
            <div class="text-xs uppercase tracking-wide text-slate-500 font-semibold">Conexões</div>
            <div class="mt-1 text-xl sm:text-2xl font-extrabold" :class="conexoesComErro ? 'text-red-700' : conexoesComAviso ? 'text-amber-700' : 'text-slate-900'">
              {{ rodada ? (conexoesComErro ? `${conexoesComErro} falhando` : conexoesComAviso ? `${conexoesComAviso} com atenção` : 'Todas OK') : 'Não verificadas' }}
            </div>
            <div class="text-[12.5px] text-slate-500 mt-0.5">
              {{ rodada ? `${rodada.origem === 'automatica' ? 'Automática' : 'Manual'}, ${ha(rodada.terminadaEm)}` : 'Clique em verificar' }}
            </div>
          </a>
          <a href="#configuracao" class="card p-4 hover:border-slate-300 transition-colors" data-integ-card="configuracao">
            <div class="text-xs uppercase tracking-wide text-slate-500 font-semibold">Configuração</div>
            <div class="mt-1 text-xl sm:text-2xl font-extrabold" :class="dados.ambiente.erros ? 'text-red-700' : dados.ambiente.avisos ? 'text-amber-700' : 'text-slate-900'">
              {{ dados.ambiente.erros ? `${dados.ambiente.erros} erro${dados.ambiente.erros > 1 ? 's' : ''}` : dados.ambiente.avisos ? `${dados.ambiente.avisos} aviso${dados.ambiente.avisos > 1 ? 's' : ''}` : 'Completa' }}
            </div>
            <div class="text-[12.5px] text-slate-500 mt-0.5">
              {{ dados.ambiente.erros && dados.ambiente.avisos ? `e ${dados.ambiente.avisos} aviso${dados.ambiente.avisos > 1 ? 's' : ''}` : dados.ambiente.producao ? 'Servidor de produção' : 'Servidor fora de produção' }}
            </div>
          </a>
          <a href="#parado" class="card p-4 hover:border-slate-300 transition-colors" data-integ-card="pendencias">
            <div class="text-xs uppercase tracking-wide text-slate-500 font-semibold">Parado agora</div>
            <div class="mt-1 text-xl sm:text-2xl font-extrabold" :class="pendenciasSerias.some((p) => p.nivel === 'erro') ? 'text-red-700' : pendenciasSerias.length ? 'text-amber-700' : 'text-slate-900'">
              {{ pendenciasSerias.length ? `${pendenciasSerias.length} ite${pendenciasSerias.length > 1 ? 'ns' : 'm'}` : 'Nada' }}
            </div>
            <div class="text-[12.5px] text-slate-500 mt-0.5">Mensagens e Pix sem confirmação</div>
          </a>
          <a href="#falhas" class="card p-4 hover:border-slate-300 transition-colors" data-integ-card="falhas">
            <div class="text-xs uppercase tracking-wide text-slate-500 font-semibold">Falhas em 24 h</div>
            <div class="mt-1 text-xl sm:text-2xl font-extrabold" :class="(falhas?.ultimas24h ?? 0) > 0 ? 'text-amber-700' : 'text-slate-900'">
              {{ falhas?.ultimas24h ?? 0 }}
            </div>
            <div class="text-[12.5px] text-slate-500 mt-0.5">Chamadas a serviços de fora</div>
          </a>
        </div>

        <!-- Conexões -->
        <section id="conexoes" class="mb-10 scroll-mt-6">
          <div class="flex flex-wrap items-baseline justify-between gap-2 mb-3">
            <h2 class="section-title">Conexões</h2>
            <p class="text-[12.5px] text-slate-500">
              <template v-if="dados.servidor.verificacaoAutomaticaMin > 0">
                Verificação automática a cada {{ dados.servidor.verificacaoAutomaticaMin }} min{{ dados.conexoes.ultimaAutomatica ? `, a última ${ha(dados.conexoes.ultimaAutomatica)}` : '' }}.
              </template>
              <template v-else>Verificação automática desligada neste servidor.</template>
            </p>
          </div>
          <div v-if="!rodada" class="card p-6 text-sm text-slate-600">
            Nenhuma verificação ainda. Clique em <strong>Verificar conexões agora</strong>: leva poucos segundos e não muda nada nos serviços.
          </div>
          <div v-else class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3 sm:gap-4">
            <div
              v-for="c in rodada.resultado"
              :key="c.id"
              class="card p-4 flex flex-col min-w-0"
              :data-integ-conexao="c.id"
              :data-estado="c.estado"
            >
              <div class="flex items-start justify-between gap-3">
                <div class="font-bold text-slate-900 text-[15px] min-w-0">{{ c.nome }}</div>
                <span class="badge border shrink-0" :class="COR_ESTADO[c.estado]">
                  <span class="w-1.5 h-1.5 rounded-full" :class="PONTO[c.estado]" />{{ ROTULO_ESTADO[c.estado] }}
                </span>
              </div>
              <p class="text-[13.5px] text-slate-700 mt-1.5 leading-snug">{{ c.mensagem }}</p>
              <template v-if="c.detalhes.length">
                <button
                  type="button"
                  class="self-start mt-2 text-[12.5px] font-semibold text-bula-700 hover:underline"
                  :aria-expanded="!!detalhesAbertos[c.id]"
                  @click="detalhesAbertos[c.id] = !detalhesAbertos[c.id]"
                >
                  {{ detalhesAbertos[c.id] ? 'Esconder detalhes' : `Ver detalhes (${c.detalhes.length})` }}
                </button>
                <ul v-if="detalhesAbertos[c.id]" class="mt-2 space-y-1 text-[12.5px] text-slate-600 list-disc pl-4 break-words">
                  <li v-for="(d, i) in c.detalhes" :key="i">{{ d }}</li>
                </ul>
              </template>
              <div v-if="c.ms !== null" class="mt-auto pt-2 text-[11.5px] text-slate-400">{{ c.ms }} ms</div>
            </div>
          </div>
        </section>

        <!-- Configuração -->
        <section id="configuracao" class="mb-10 scroll-mt-6">
          <div class="flex flex-wrap items-baseline justify-between gap-2 mb-3">
            <h2 class="section-title">Configuração do servidor</h2>
            <p class="text-[12.5px] text-slate-500">
              Lida do ambiente no momento da abertura. Servidor no ar {{ ha(dados.servidor.iniciadoEm) }}, Node {{ dados.servidor.node }}.
            </p>
          </div>
          <p v-if="!dados.ambiente.segredosLidos && dados.ambiente.producao" class="mb-3 text-[13px] text-amber-900 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
            O servidor não informou de onde veio cada segredo (o deploy é anterior a esta tela). A origem aparece como "Ambiente do servidor".
          </p>
          <div class="space-y-3">
            <div v-for="g in gruposOrdenados" :key="g.id" class="card overflow-hidden" :data-integ-grupo="g.id" :data-estado="g.estado">
              <button
                type="button"
                class="w-full flex items-center justify-between gap-3 px-4 py-3 text-left hover:bg-slate-50"
                :aria-expanded="!!abertos[g.id]"
                @click="abertos[g.id] = !abertos[g.id]"
              >
                <span class="flex items-center gap-2.5 min-w-0">
                  <span class="w-2.5 h-2.5 rounded-full shrink-0" :class="PONTO[g.estado]" />
                  <span class="font-bold text-slate-900 text-[15px] truncate">{{ g.titulo }}</span>
                </span>
                <span class="flex items-center gap-2 shrink-0 text-[12.5px] text-slate-500">
                  <span v-if="g.achados.filter((a) => a.nivel === 'erro').length" class="badge border bg-red-50 text-red-800 border-red-200">
                    {{ g.achados.filter((a) => a.nivel === 'erro').length }} erro{{ g.achados.filter((a) => a.nivel === 'erro').length > 1 ? 's' : '' }}
                  </span>
                  <span v-if="g.achados.filter((a) => a.nivel === 'aviso').length" class="badge border bg-amber-50 text-amber-900 border-amber-200">
                    {{ g.achados.filter((a) => a.nivel === 'aviso').length }} aviso{{ g.achados.filter((a) => a.nivel === 'aviso').length > 1 ? 's' : '' }}
                  </span>
                  <span class="hidden sm:inline">{{ g.variaveis.length }} variáve{{ g.variaveis.length === 1 ? 'l' : 'is' }}</span>
                  <svg class="w-4 h-4 transition-transform" :class="abertos[g.id] ? 'rotate-180' : ''" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 9l6 6 6-6" /></svg>
                </span>
              </button>
              <div v-if="abertos[g.id]" class="border-t border-slate-100 px-4 py-3">
                <ul v-if="g.achados.length" class="space-y-2 mb-3">
                  <li
                    v-for="(a, i) in g.achados"
                    :key="i"
                    class="rounded-xl border px-3 py-2 text-[13.5px]"
                    :class="COR_ESTADO[a.nivel]"
                    :data-integ-achado="a.nivel"
                  >
                    <div class="font-semibold"><span class="sr-only">{{ ROTULO_NIVEL[a.nivel] }}: </span>{{ a.titulo }}</div>
                    <div v-if="a.detalhe" class="mt-0.5 opacity-90">{{ a.detalhe }}</div>
                    <div class="mt-1 flex flex-wrap gap-1">
                      <code v-for="n in a.vars" :key="n" class="text-[11.5px] bg-white/70 border border-black/10 rounded px-1.5 py-0.5">{{ n }}</code>
                    </div>
                  </li>
                </ul>
                <div v-if="g.variaveis.length" class="overflow-x-auto -mx-4 px-4">
                  <table class="w-full text-[13px] min-w-[640px]">
                    <thead>
                      <tr class="text-left text-[11.5px] uppercase tracking-wide text-slate-500">
                        <th class="py-1.5 pr-3 font-semibold">Variável</th>
                        <th class="py-1.5 pr-3 font-semibold">Situação</th>
                        <th class="py-1.5 pr-3 font-semibold">De onde vem</th>
                        <th class="py-1.5 font-semibold">Valor</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr v-for="v in g.variaveis" :key="v.nome" class="border-t border-slate-100 align-top" :data-integ-var="v.nome">
                        <td class="py-2 pr-3">
                          <code class="font-semibold text-slate-900 text-[12.5px]">{{ v.nome }}</code>
                          <div class="text-[12px] text-slate-500 mt-0.5 max-w-[30ch]">{{ v.descricao }}</div>
                        </td>
                        <td class="py-2 pr-3 whitespace-nowrap">
                          <span v-if="v.preenchida" class="text-emerald-700 font-semibold">Preenchida</span>
                          <span v-else-if="v.origem === 'padrao'" class="text-slate-600">Vazia, usa o padrão</span>
                          <span v-else class="text-slate-500">Vazia</span>
                          <div v-if="v.segredoFalhou" class="text-[12px] text-amber-800 mt-0.5">O segredo não carregou ({{ v.segredoFalhou }})</div>
                        </td>
                        <td class="py-2 pr-3 text-slate-600">{{ origemTexto(v) }}</td>
                        <td class="py-2 text-slate-700 break-all">
                          <span v-if="v.sensivel && v.preenchida" class="text-slate-400 italic">oculto</span>
                          <code v-else-if="v.valor" class="text-[12px]">{{ v.valor }}</code>
                          <span v-else class="text-slate-400">vazio</span>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>
        </section>

        <!-- Comunicações -->
        <section id="parado" class="mb-10 scroll-mt-6">
          <h2 class="section-title mb-1">Parado agora</h2>
          <p class="text-[12.5px] text-slate-500 mb-3">O que depende de uma resposta de fora que não chegou.</p>
          <div v-if="!dados.pendencias.length" class="card p-5 text-sm text-slate-600" data-integ-sem-pendencias>
            Nada parado: mensagens confirmadas, Pix conferidos e avisos da Efí processados.
          </div>
          <ul v-else class="card divide-y divide-slate-100">
            <li v-for="p in dados.pendencias" :key="p.id" class="px-4 py-3 flex items-start gap-3" :data-integ-pendencia="p.id" :data-nivel="p.nivel">
              <span class="mt-1.5 w-2.5 h-2.5 rounded-full shrink-0" :class="PONTO[p.nivel]" />
              <div class="min-w-0 flex-1">
                <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span class="font-semibold text-slate-900 text-[14px]"><span class="sr-only">{{ ROTULO_NIVEL[p.nivel] }}: </span>{{ p.titulo }}</span>
                  <span class="badge border bg-slate-50 text-slate-700 border-slate-200">{{ p.quantidade }}</span>
                </div>
                <p v-if="p.detalhe" class="text-[13px] text-slate-600 mt-0.5">{{ p.detalhe }}</p>
              </div>
              <NuxtLink v-if="p.link" :to="p.link" class="shrink-0 text-[13px] font-semibold text-bula-700 hover:underline">Abrir</NuxtLink>
            </li>
          </ul>
        </section>

        <section id="falhas" class="scroll-mt-6">
          <div class="flex flex-wrap items-end justify-between gap-3 mb-3">
            <div>
              <h2 class="section-title mb-1">Comunicações que falharam</h2>
              <p class="text-[12.5px] text-slate-500">O mesmo erro no mesmo minuto vira uma linha. Guardado por 30 dias, sem telefone, nome ou documento.</p>
            </div>
            <label class="flex items-center gap-2 text-[13px] text-slate-600">
              Período
              <select v-model.number="dias" class="input !w-auto !py-1.5 !min-h-0" data-integ-dias @change="recarregarFalhas">
                <option :value="1">24 horas</option>
                <option :value="7">7 dias</option>
                <option :value="30">30 dias</option>
              </select>
            </label>
          </div>
          <div v-if="falhas" class="flex flex-wrap gap-2 mb-3" role="group" aria-label="Filtrar por serviço">
            <button
              type="button"
              class="badge border px-3 py-1.5"
              :class="filtroServico === null ? 'bg-marinho-900 text-white border-marinho-900' : 'bg-white text-slate-700 border-slate-300 hover:border-slate-400'"
              :aria-pressed="filtroServico === null"
              @click="filtrar(null)"
            >
              Todos
            </button>
            <button
              v-for="t in falhas.totais"
              :key="t.servico"
              type="button"
              class="badge border px-3 py-1.5"
              :class="filtroServico === t.servico ? 'bg-marinho-900 text-white border-marinho-900' : 'bg-white text-slate-700 border-slate-300 hover:border-slate-400'"
              :aria-pressed="filtroServico === t.servico"
              :data-integ-filtro="t.servico"
              @click="filtrar(t.servico)"
            >
              {{ t.servicoNome }} · {{ t.vezes }}
            </button>
          </div>
          <div v-if="falhas && !falhas.falhas.length" class="card p-5 text-sm text-slate-600" data-integ-sem-falhas>
            Nenhuma falha de comunicação no período.
          </div>
          <div v-else-if="falhas" class="card overflow-hidden">
            <div class="overflow-x-auto">
              <table class="w-full text-[13px] min-w-[760px]">
                <thead class="bg-slate-50 text-left text-[11.5px] uppercase tracking-wide text-slate-500">
                  <tr>
                    <th class="px-4 py-2 font-semibold">Quando</th>
                    <th class="px-4 py-2 font-semibold">Serviço</th>
                    <th class="px-4 py-2 font-semibold">O quê</th>
                    <th class="px-4 py-2 font-semibold">Erro</th>
                    <th class="px-4 py-2 font-semibold text-right">Vezes</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="f in falhas.falhas" :key="f.id" class="border-t border-slate-100 align-top" :data-integ-falha="f.servico">
                    <td class="px-4 py-2.5 whitespace-nowrap text-slate-700">
                      {{ formatDateTimeBR(f.ultimaEm) }}
                      <span class="block text-[11.5px] text-slate-400">{{ ha(f.ultimaEm) }}</span>
                    </td>
                    <td class="px-4 py-2.5 whitespace-nowrap font-semibold text-slate-900">{{ f.servicoNome }}</td>
                    <td class="px-4 py-2.5 text-slate-700">
                      <code class="text-[12px]">{{ f.operacao }}</code>
                      <span v-if="f.ref" class="block text-[11.5px] text-slate-400">{{ f.ref }}</span>
                    </td>
                    <td class="px-4 py-2.5 text-slate-700">
                      {{ f.mensagem }}
                      <span v-if="f.httpStatus || f.codigo" class="block text-[11.5px] text-slate-400">
                        {{ [f.httpStatus ? `HTTP ${f.httpStatus}` : null, f.codigo ? `código ${f.codigo}` : null].filter(Boolean).join(' · ') }}
                      </span>
                    </td>
                    <td class="px-4 py-2.5 text-right font-semibold text-slate-900 tabular-nums">{{ f.repeticoes }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </section>
      </template>
    </div>
  </div>
</template>
