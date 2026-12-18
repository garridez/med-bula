<script setup lang="ts">
import {
  CHAVE_PEDIDO_SNCR,
  urlLoginSncr,
  useSncr,
  type ConfigSncr,
  type LoteSncr,
  type ResumoSncr,
  type StatusLoteSncr,
} from '~/composables/useSncr'
import { ROTULO_CURTO_SNCR, type TipoSncr } from '~/utils/sncr'
import { mensagemErro } from '~/utils/erros'

/**
 * Números do SNCR (Anvisa) para receituário controlado.
 *
 * O médico pede um lote: escolhe o tipo, entra no gov.br e volta em
 * /sncr/retorno, onde o pedido é feito. Notificações (azul, amarela,
 * retinoides, talidomida) dependem de cota liberada antes pela vigilância
 * sanitária; Controle Especial e Retenção vêm em blocos de 1.000.
 *
 * Com SNCR_EMISSAO ligada no servidor, cada item controlado da receita usa
 * um número daqui (app/services/sncr/emissao.ts).
 */
const sncr = useSncr()

const cfg = ref<ConfigSncr | null>(null)
const resumo = ref<ResumoSncr | null>(null)
const carregando = ref(true)
const erro = ref('')

const tipo = ref<TipoSncr>('RCE')
const quantidade = ref(10)
const enviando = ref(false)

const tipoEhNotificacao = computed(
  () => !!cfg.value?.tipos.find((t) => t.tipo === tipo.value)?.notificacao
)

async function carregar() {
  carregando.value = true
  erro.value = ''
  try {
    const [c, r] = await Promise.all([sncr.config(), sncr.resumo()])
    cfg.value = c.data
    resumo.value = r.data
  } catch (e) {
    erro.value = mensagemErro(e, 'Não foi possível carregar o SNCR.')
  } finally {
    carregando.value = false
  }
}

async function pedir() {
  if (!cfg.value) return
  enviando.value = true
  erro.value = ''
  try {
    const qtd = tipoEhNotificacao.value ? quantidade.value : null
    const { data: lote } = await sncr.criarPedido(tipo.value, qtd)
    const retorno = `${window.location.origin}${cfg.value.retornoPath}`
    sessionStorage.setItem(
      CHAVE_PEDIDO_SNCR,
      JSON.stringify({ id: lote.id, apiUrl: cfg.value.apiUrl })
    )
    window.location.href = urlLoginSncr(cfg.value.apiUrl, retorno, lote.id)
  } catch (e) {
    erro.value = mensagemErro(e, 'Não foi possível criar o pedido.')
    enviando.value = false
  }
}

const ROTULO_STATUS: Record<StatusLoteSncr, string> = {
  criado: 'Aguardando login',
  enviado: 'Enviado',
  concluido: 'Recebido',
  sem_saldo: 'Sem números',
  erro: 'Recusado',
  incerto: 'Conferir',
  expirado: 'Expirado',
}

const COR_STATUS: Record<StatusLoteSncr, string> = {
  criado: 'bg-slate-100 text-slate-700',
  enviado: 'bg-slate-100 text-slate-700',
  concluido: 'bg-emerald-50 text-emerald-700',
  sem_saldo: 'bg-amber-50 text-amber-800',
  erro: 'bg-red-50 text-red-700',
  incerto: 'bg-amber-50 text-amber-800',
  expirado: 'bg-slate-100 text-slate-500',
}

function quando(l: LoteSncr) {
  const iso = l.respondidoEm ?? l.criadoEm
  return iso ? new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '-'
}

function diaCurto(iso: string) {
  return new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })
}

onMounted(carregar)
</script>

<template>
  <div class="p-8">
    <div class="max-w-5xl mx-auto">
      <div class="mb-6">
        <h1 class="page-title">Receituário controlado · SNCR</h1>
        <p class="text-sm text-slate-500 mt-0.5">
          Números da Anvisa para receita azul, amarela, de controle especial e de retenção.
        </p>
      </div>

      <div
        v-if="erro"
        class="mb-4 p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm"
      >
        {{ erro }}
      </div>

      <div v-if="carregando" class="card p-8 text-center text-sm text-slate-500">Carregando…</div>

      <template v-else-if="cfg && resumo">
        <div
          v-if="cfg.ambiente === 'hmg'"
          class="mb-4 p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-sm"
        >
          Ambiente de treinamento da Anvisa. Os números daqui servem para teste e não valem
          em receita real.
        </div>

        <div class="mb-6 p-4 rounded-xl bg-slate-50 border border-slate-200 text-sm text-slate-700">
          <template v-if="cfg.emissao === 'ativa'">
            Emissão ligada: cada item controlado da receita sai em documento próprio, no modelo
            da Anvisa, usando um número daqui.
          </template>
          <template v-else-if="cfg.emissao === 'treinamento'">
            Emissão em treinamento: os itens controlados saem com estes números e o PDF marcado
            "sem validade". Não entregue esses documentos a pacientes.
          </template>
          <template v-else>
            Emissão numerada desligada no servidor. Azul e amarela não saem pelo med.bula: use o
            receituário físico.
            <span v-if="cfg.emTransicao">
              Controle Especial e Retenção saem sem número até
              {{ cfg.transicaoAte.split('-').reverse().join('/') }}, como a Anvisa permite.
            </span>
          </template>
        </div>

        <div class="grid gap-6 md:grid-cols-2">
          <!-- Pedido -->
          <div class="card p-6">
            <h2 class="section-title">Pedir números</h2>

            <p v-if="!cfg.prescritor" class="text-sm text-red-700 mt-3">
              Cadastre o número do CRM e a UF em
              <NuxtLink to="/configuracoes" class="underline">Configurações</NuxtLink>
              antes de pedir.
            </p>

            <p
              v-else-if="!resumo.crmVerificado"
              class="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mt-3"
            >
              Seu CRM {{ cfg.prescritor.documento }}/{{ cfg.prescritor.uf }} ainda não foi verificado pelo
              med.bula. Sem a verificação, o pedido de números e a receita controlada ficam bloqueados.
              Fale com o suporte.
            </p>

            <template v-else>
              <p class="text-sm text-slate-600 mt-1">
                CRM {{ cfg.prescritor.documento }}/{{ cfg.prescritor.uf }}
              </p>

              <div class="mt-4">
                <label class="label" for="sncr-tipo">Tipo</label>
                <select id="sncr-tipo" v-model="tipo" class="input">
                  <option v-for="t in cfg.tipos" :key="t.tipo" :value="t.tipo">
                    {{ t.rotulo }}
                  </option>
                </select>
              </div>

              <div v-if="tipoEhNotificacao" class="mt-4">
                <label class="label" for="sncr-qtd">Quantidade</label>
                <input
                  id="sncr-qtd"
                  v-model.number="quantidade"
                  type="number"
                  :min="cfg.limites.nrMinPorPedido"
                  :max="cfg.limites.nrMaxPorPedido"
                  class="input"
                />
                <p class="text-xs text-slate-500 mt-1.5">
                  De {{ cfg.limites.nrMinPorPedido }} a {{ cfg.limites.nrMaxPorPedido }} por pedido,
                  até {{ cfg.limites.nrMaxPorDia }} por dia. Só sai o que a vigilância sanitária
                  já liberou para o seu CRM.
                </p>
              </div>
              <p v-else class="text-xs text-slate-500 mt-3">
                Vem um bloco de {{ cfg.limites.brancaPorPedido.toLocaleString('pt-BR') }} números. O SNCR permite
                {{ cfg.limites.brancaPedidosPorMes }} pedidos por mês de cada tipo, somando
                todas as plataformas que você usa.
              </p>

              <p
                v-if="!tipoEhNotificacao && !cfg.cnpjConfigurado"
                class="text-xs text-red-700 mt-3"
              >
                O CNPJ da empresa ainda não foi configurado no servidor. Este tipo fica
                indisponível até lá.
              </p>

              <button
                type="button"
                class="btn-primary w-full mt-5"
                :disabled="enviando || (!tipoEhNotificacao && !cfg.cnpjConfigurado)"
                @click="pedir"
              >
                {{ enviando ? 'Abrindo o gov.br…' : 'Entrar com gov.br e pedir' }}
              </button>
              <p class="text-xs text-slate-500 mt-2">
                O acesso do gov.br ao SNCR vale 30 segundos: o pedido sai assim que você volta.
              </p>
            </template>
          </div>

          <!-- Saldo -->
          <div class="card p-6">
            <h2 class="section-title">Seus números no med.bula</h2>
            <table class="w-full text-sm mt-3">
              <thead>
                <tr class="text-left text-xs text-slate-500">
                  <th class="py-1.5 font-semibold">Tipo</th>
                  <th class="py-1.5 font-semibold text-right">Disponíveis</th>
                  <th class="py-1.5 font-semibold text-right">Usados</th>
                  <th class="py-1.5 font-semibold text-right">Na vigilância</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="t in cfg.tipos"
                  :key="t.tipo"
                  class="border-t border-slate-100"
                >
                  <td class="py-2">{{ ROTULO_CURTO_SNCR[t.tipo] }}</td>
                  <td class="py-2 text-right font-semibold">
                    {{ (resumo.saldo[t.tipo]?.disponivel ?? 0).toLocaleString('pt-BR') }}
                  </td>
                  <td class="py-2 text-right text-slate-500">
                    {{ (resumo.saldo[t.tipo]?.usado ?? 0).toLocaleString('pt-BR') }}
                  </td>
                  <td class="py-2 text-right">
                    <template v-if="resumo.naVigilancia?.[t.tipo]">
                      <span class="font-semibold">{{ resumo.naVigilancia[t.tipo]!.saldo.toLocaleString('pt-BR') }}</span>
                      <span class="block text-[11px] text-slate-500">em {{ diaCurto(resumo.naVigilancia[t.tipo]!.em) }}</span>
                    </template>
                    <span v-else class="text-slate-400 text-xs">sem pedido ainda</span>
                  </td>
                </tr>
              </tbody>
            </table>
            <p class="text-xs text-slate-500 mt-3">
              "Disponíveis" são os números já trazidos para o med.bula, prontos para sair em receita.
              "Na vigilância" é o que ainda resta da sua cota no SNCR: a Anvisa só informa esse saldo
              na resposta de um pedido, por isso vale o do último.
            </p>
            <p
              v-if="cfg.tipos.some((t) => (resumo!.saldo[t.tipo]?.outroCrm ?? 0) > 0)"
              class="text-xs text-slate-500 mt-3"
            >
              Números pedidos com outro CRM ou UF não entram na conta: não saem em receita com o CRM atual.
            </p>
          </div>
        </div>

        <!-- Pedidos -->
        <div class="card mt-6 overflow-hidden">
          <div class="px-6 pt-5 pb-3">
            <h2 class="section-title">Últimos pedidos</h2>
          </div>
          <p v-if="!resumo.lotes.length" class="px-6 pb-6 text-sm text-slate-500">
            Nenhum pedido ainda.
          </p>
          <table v-else class="w-full text-sm">
            <tbody>
              <tr v-for="l in resumo.lotes" :key="l.id" class="border-t border-slate-100 align-top">
                <td class="px-6 py-3 whitespace-nowrap text-slate-500">{{ quando(l) }}</td>
                <td class="py-3 pr-4">
                  <div class="font-medium text-slate-900">{{ ROTULO_CURTO_SNCR[l.tipo] }}</div>
                  <div v-if="l.mensagem" class="text-xs text-slate-500 mt-0.5">{{ l.mensagem }}</div>
                  <details v-if="l.respostaCrua" class="mt-1">
                    <summary class="text-xs font-semibold text-slate-600 cursor-pointer">Ver a resposta do SNCR</summary>
                    <code class="block mt-1 p-2 rounded-lg bg-slate-50 border border-slate-200 text-[11px] text-slate-700 break-all whitespace-pre-wrap">{{ l.respostaCrua }}</code>
                  </details>
                </td>
                <td class="py-3 pr-4 whitespace-nowrap text-right">
                  <span v-if="l.quantidadeRecebida" class="font-semibold">
                    {{ l.quantidadeRecebida.toLocaleString('pt-BR') }}
                  </span>
                </td>
                <td class="py-3 pr-6 whitespace-nowrap text-right">
                  <span class="badge" :class="COR_STATUS[l.status]">{{ ROTULO_STATUS[l.status] }}</span>
                  <span v-if="l.ambiente === 'hmg'" class="block text-[10px] text-amber-700 mt-1">
                    treinamento
                  </span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>
    </div>
  </div>
</template>
