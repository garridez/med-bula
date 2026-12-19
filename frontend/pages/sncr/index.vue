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
 * Um cartão por tipo, com o que já está no med.bula e o que resta na
 * vigilância. O médico pede mais no cartão: entra no gov.br e volta em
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

// Um cartão por tipo de receituário. "Pedir mais" abre o pedido no próprio cartão.
const aberto = ref<TipoSncr | null>(null)
const quantidade = ref(10)
const enviando = ref(false)
const erroPedido = ref('')

interface CartaoSncr {
  tipo: TipoSncr
  titulo: string
  exemplos: string
  cor?: 'azul' | 'amarela'
  notificacao: boolean
  /** Receituário que o med.bula ainda não emite: não deixa gastar a cota à toa. */
  semEmissao?: boolean
}

// Na ordem em que o médico mais usa.
const DESCRICAO: Record<TipoSncr, { titulo: string; exemplos: string; cor?: 'azul' | 'amarela'; semEmissao?: boolean }> = {
  RCE: { titulo: 'Controle especial', exemplos: 'Sertralina, quetiapina, tramadol' },
  RET: { titulo: 'Retenção', exemplos: 'Antibióticos e GLP-1' },
  NRB: { titulo: 'Psicotrópico (B)', exemplos: 'Clonazepam, alprazolam, zolpidem', cor: 'azul' },
  NRB2: { titulo: 'Anorexígeno (B2)', exemplos: 'Sibutramina', cor: 'azul' },
  NRA: { titulo: 'Entorpecente (A)', exemplos: 'Morfina, metilfenidato, lisdexanfetamina', cor: 'amarela' },
  NRR: { titulo: 'Retinoide', exemplos: 'Isotretinoína, acitretina', semEmissao: true },
  NRT: { titulo: 'Talidomida', exemplos: 'Talidomida', semEmissao: true },
}
const ORDEM: TipoSncr[] = ['RCE', 'RET', 'NRB', 'NRB2', 'NRA', 'NRR', 'NRT']

const cartoes = computed<CartaoSncr[]>(() => {
  const doServidor = new Map((cfg.value?.tipos ?? []).map((t) => [t.tipo, t]))
  return ORDEM.filter((t) => doServidor.has(t)).map((t) => ({
    tipo: t,
    notificacao: doServidor.get(t)!.notificacao,
    ...DESCRICAO[t],
  }))
})

const OPCOES_QUANTIDADE = computed(() => {
  const min = cfg.value?.limites.nrMinPorPedido ?? 10
  const max = cfg.value?.limites.nrMaxPorPedido ?? 50
  return [10, 20, 30, 50].filter((q) => q >= min && q <= max)
})

const podePedir = computed(() => !!cfg.value?.prescritor && !!resumo.value?.crmVerificado)

/** Por que este tipo não pode ser pedido agora (ou vazio). */
function bloqueio(c: CartaoSncr): string {
  if (c.semEmissao) return 'Ainda não sai pelo med.bula: use o receituário físico.'
  if (!c.notificacao && !cfg.value?.cnpjConfigurado) {
    return 'O CNPJ da empresa ainda não foi configurado no servidor. Enquanto isso, esta receita sai sem número.'
  }
  return ''
}

function abrir(c: CartaoSncr) {
  erroPedido.value = ''
  quantidade.value = OPCOES_QUANTIDADE.value[0] ?? 10
  aberto.value = aberto.value === c.tipo ? null : c.tipo
}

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

async function pedir(c: CartaoSncr) {
  if (!cfg.value) return
  enviando.value = true
  erroPedido.value = ''
  try {
    const qtd = c.notificacao ? quantidade.value : null
    const { data: lote } = await sncr.criarPedido(c.tipo, qtd)
    const retorno = `${window.location.origin}${cfg.value.retornoPath}`
    sessionStorage.setItem(
      CHAVE_PEDIDO_SNCR,
      JSON.stringify({ id: lote.id, apiUrl: cfg.value.apiUrl })
    )
    window.location.href = urlLoginSncr(cfg.value.apiUrl, retorno, lote.id)
  } catch (e) {
    erroPedido.value = mensagemErro(e, 'Não foi possível criar o pedido.')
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
  <div class="px-4 py-5 sm:p-6 lg:p-8">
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

        <p v-if="!cfg.prescritor" class="mb-4 p-3 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">
          Cadastre o número do CRM e a UF em
          <NuxtLink to="/configuracoes" class="underline font-semibold">Configurações</NuxtLink>
          antes de pedir números.
        </p>
        <p
          v-else-if="!resumo.crmVerificado"
          class="mb-4 p-3 rounded-xl bg-amber-50 border border-amber-200 text-sm text-amber-900"
        >
          Seu CRM {{ cfg.prescritor.documento }}/{{ cfg.prescritor.uf }} ainda não foi verificado pelo
          med.bula. Sem a verificação, o pedido de números e a receita controlada ficam bloqueados.
          Fale com o suporte.
        </p>

        <div class="flex flex-wrap items-baseline justify-between gap-2 mb-3">
          <h2 class="section-title">Suas numerações</h2>
          <p v-if="cfg.prescritor" class="text-sm text-slate-600">
            CRM {{ cfg.prescritor.documento }}/{{ cfg.prescritor.uf }}
          </p>
        </div>

        <div class="grid gap-4 md:grid-cols-2 items-start">
          <section
            v-for="c in cartoes"
            :key="c.tipo"
            class="card p-5 min-h-[176px]"
            :class="c.semEmissao ? 'opacity-70' : ''"
            :aria-label="c.titulo"
          >
            <div class="flex items-start justify-between gap-3">
              <div class="min-w-0">
                <h3 class="text-[15px] font-bold text-slate-900 flex flex-wrap items-center gap-2">
                  {{ c.titulo }}
                  <span
                    v-if="c.cor === 'azul'"
                    class="badge bg-blue-50 text-blue-800 border border-blue-200"
                  >Receita azul</span>
                  <span
                    v-else-if="c.cor === 'amarela'"
                    class="badge bg-amber-50 text-amber-900 border border-amber-200"
                  >Receita amarela</span>
                </h3>
                <p class="text-xs text-slate-500 mt-0.5">{{ c.exemplos }}</p>
              </div>
              <button
                v-if="!bloqueio(c)"
                type="button"
                class="btn-secondary shrink-0"
                :disabled="!podePedir || enviando"
                :aria-expanded="aberto === c.tipo"
                @click="abrir(c)"
              >
                {{ aberto === c.tipo ? 'Fechar' : 'Pedir mais' }}
              </button>
            </div>

            <div class="mt-4 flex items-end gap-6">
              <div>
                <p class="text-[28px] leading-none font-extrabold tracking-tight text-slate-900 tabular-nums">
                  {{ (resumo.saldo[c.tipo]?.disponivel ?? 0).toLocaleString('pt-BR') }}
                </p>
                <p class="text-xs text-slate-600 mt-1">
                  {{ (resumo.saldo[c.tipo]?.disponivel ?? 0) === 1 ? 'numeração' : 'numerações' }} no med.bula
                </p>
              </div>
              <div v-if="c.notificacao && !c.semEmissao">
                <template v-if="resumo.naVigilancia?.[c.tipo]">
                  <p class="text-[17px] leading-none font-bold text-slate-700 tabular-nums">
                    {{ resumo.naVigilancia[c.tipo]!.saldo.toLocaleString('pt-BR') }}
                  </p>
                  <p class="text-xs text-slate-600 mt-1">
                    na vigilância, em {{ diaCurto(resumo.naVigilancia[c.tipo]!.em) }}
                  </p>
                </template>
                <p v-else class="text-xs text-slate-500">Saldo na vigilância aparece depois do primeiro pedido.</p>
              </div>
              <p
                v-if="(resumo.saldo[c.tipo]?.usado ?? 0) > 0"
                class="ml-auto text-xs text-slate-500"
              >
                {{ (resumo.saldo[c.tipo]?.usado ?? 0).toLocaleString('pt-BR') }}
                {{ (resumo.saldo[c.tipo]?.usado ?? 0) === 1 ? 'usada' : 'usadas' }}
              </p>
            </div>

            <p v-if="bloqueio(c)" class="mt-3 text-xs text-slate-600">{{ bloqueio(c) }}</p>

            <!-- Pedido deste tipo -->
            <div v-if="aberto === c.tipo" class="mt-4 pt-4 border-t border-slate-200">
              <template v-if="c.notificacao">
                <p class="label">Quantas numerações pedir</p>
                <div class="flex flex-wrap gap-2" role="radiogroup" aria-label="Quantidade">
                  <button
                    v-for="q in OPCOES_QUANTIDADE"
                    :key="q"
                    type="button"
                    role="radio"
                    :aria-checked="quantidade === q"
                    class="h-10 min-w-[52px] px-3 rounded-lg border text-sm font-bold"
                    :class="
                      quantidade === q
                        ? 'border-bula-500 bg-bula-50 text-bula-700'
                        : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
                    "
                    @click="quantidade = q"
                  >
                    {{ q }}
                  </button>
                </div>
                <p class="text-xs text-slate-500 mt-2">
                  Até {{ cfg.limites.nrMaxPorDia }} por dia. Sai da cota que a vigilância sanitária liberou
                  para o seu CRM, a mesma que os outros sistemas que você usa.
                </p>
              </template>
              <p v-else class="text-xs text-slate-600">
                Vem um bloco de {{ cfg.limites.brancaPorPedido.toLocaleString('pt-BR') }} numerações. O SNCR permite
                {{ cfg.limites.brancaPedidosPorMes }} pedidos por mês, somando todos os sistemas que você usa.
              </p>

              <p v-if="erroPedido" class="mt-3 p-2.5 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">
                {{ erroPedido }}
              </p>

              <button type="button" class="btn-primary w-full mt-4" :disabled="enviando" @click="pedir(c)">
                {{ enviando ? 'Abrindo o gov.br…' : 'Entrar com gov.br e pedir' }}
              </button>
              <p class="text-xs text-slate-500 mt-2">
                Entre com a sua própria conta gov.br. O acesso ao SNCR vale 30 segundos: o pedido sai assim
                que você volta.
              </p>
            </div>
          </section>
        </div>

        <p class="text-xs text-slate-500 mt-4">
          "No med.bula" são as numerações já trazidas, prontas para sair em receita. "Na vigilância" é o
          que ainda resta da sua cota no SNCR: a Anvisa só informa esse saldo na resposta de um pedido,
          por isso vale o do último. Numeração puxada por outro sistema fica nele.
        </p>
        <p
          v-if="cfg.tipos.some((t) => (resumo!.saldo[t.tipo]?.outroCrm ?? 0) > 0)"
          class="text-xs text-slate-500 mt-2"
        >
          Números pedidos com outro CRM ou UF não entram na conta: não saem em receita com o CRM atual.
        </p>

        <!-- Pedidos -->
        <div class="card mt-6 overflow-x-auto">
          <div class="px-6 pt-5 pb-3">
            <h2 class="section-title">Últimos pedidos</h2>
          </div>
          <p v-if="!resumo.lotes.length" class="px-6 pb-6 text-sm text-slate-500">
            Nenhum pedido ainda.
          </p>
          <table v-else class="w-full min-w-[640px] text-sm">
            <tbody>
              <tr v-for="l in resumo.lotes" :key="l.id" class="border-t border-slate-100 align-top">
                <td class="px-6 py-3 whitespace-nowrap text-slate-500">{{ quando(l) }}</td>
                <td class="py-3 pr-4">
                  <div class="font-medium text-slate-900">{{ DESCRICAO[l.tipo]?.titulo ?? ROTULO_CURTO_SNCR[l.tipo] }}</div>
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
