<script setup lang="ts">
import { useAuthStore } from '~/stores/auth'
import {
  CHAVE_CONVITE_GUARDADO,
  PENDENTES,
  COR_DINHEIRO,
  ROTULO_ENVIO,
  reais,
  useRecebimentos,
  useRede,
  quemDaOferta,
  ROTULO_MODALIDADE_REDE,
  ROTULO_PEDIDO_MEDICO,
  type EstadoRede,
  type OfertaMedico,
  type PedidoDoMedico,
  type Recebimentos,
  type TipoChave,
  type Validacao,
} from '~/composables/useRede'

/**
 * "Pacientes do bula": a entrada do médico na rede que atende a demanda do
 * bula.com.br. Termos, como atende, chave Pix conferida por um Pix de
 * R$ 0,01, envio para análise e, depois de aprovado, a disponibilidade.
 */
useHead({ title: 'Pacientes do bula · med.bula' })

const auth = useAuthStore()
const rede = useRede()
const confirmar = useConfirmar()
const aviso = useAviso()

const estado = ref<EstadoRede | null>(null)
const carregando = ref(true)
const erro = ref('')
const ocupado = ref('')

function aplicar(e: EstadoRede) {
  estado.value = e
  acompanharConferencia()
  if (e.medico && ['ativo', 'pausado', 'removido'].includes(e.medico.status) && !recebimentos.value) carregarRecebimentos()
}

// Recebimentos: crédito por pedido e envios de Pix (etapa 3).
const recebimentosApi = useRecebimentos()
const recebimentos = ref<Recebimentos | null>(null)
async function carregarRecebimentos() {
  try {
    recebimentos.value = (await recebimentosApi.carregar()).data
  } catch {
    recebimentos.value = null
  }
}
const ROTULO_CREDITO_CURTO: Record<string, string> = {
  previsto: 'Retido',
  liberado: 'A receber',
  em_pagamento: 'Enviando',
  pago: 'Pago',
  cancelado: 'Cancelado',
}
const ROTULO_MODO_REPASSE: Record<string, string> = {
  imediato: 'logo depois de cada atendimento concluído',
  semanal: 'uma vez por semana',
  mensal: 'uma vez por mês',
}

async function carregar() {
  erro.value = ''
  try {
    aplicar((await rede.eu()).data)
  } catch (e: any) {
    erro.value = mensagemErro(e, 'Não foi possível carregar.')
  } finally {
    carregando.value = false
  }
}
onMounted(carregar)

// ---- Pedidos do bula: ofertas abertas (o laço é o do OfertasVigia) e os aceitos
const ofertas = useOfertas()
const pedidosMedico = ref<PedidoDoMedico[]>([])
const agora = ref(Date.now())
let lacoPedidos: ReturnType<typeof setInterval> | null = null
let relogioOfertas: ReturnType<typeof setInterval> | null = null
async function carregarPedidos() {
  try {
    pedidosMedico.value = (await rede.meusPedidos()).data
  } catch {
    // Fora da rede: lista vazia.
  }
}
onMounted(() => {
  carregarPedidos()
  lacoPedidos = setInterval(carregarPedidos, 10_000)
  relogioOfertas = setInterval(() => (agora.value = Date.now()), 1000)
})
onBeforeUnmount(() => {
  if (lacoPedidos) clearInterval(lacoPedidos)
  if (relogioOfertas) clearInterval(relogioOfertas)
})
watch(() => ofertas.lista.value.length, carregarPedidos)
const ofertasVivas = computed(() => ofertas.lista.value.filter((o) => !o.expiraEm || new Date(o.expiraEm).getTime() > agora.value))
function restaAte(iso: string | null) {
  const s = Math.max(0, Math.floor((new Date(iso ?? 0).getTime() - agora.value) / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
async function aceitarOferta(o: OfertaMedico) {
  if (ocupado.value) return
  ocupado.value = 'oferta'
  try {
    await ofertas.aceitar(o)
    aviso.sucesso('Pedido aceito. O paciente tem alguns minutos para pagar o Pix.')
  } catch (e: any) {
    aviso.erro(mensagemErro(e, 'Não foi possível aceitar.'))
    ofertas.tirar(o)
  } finally {
    ocupado.value = ''
    carregarPedidos()
  }
}
async function recusarOferta(o: OfertaMedico) {
  if (ocupado.value) return
  ocupado.value = 'oferta'
  try {
    await ofertas.recusar(o)
  } catch {
    // Já respondida ou vencida.
  } finally {
    ocupado.value = ''
  }
}
const COR_PEDIDO_MEDICO: Record<string, string> = {
  aceito: 'bg-amber-50 text-amber-800',
  pago: 'bg-emerald-50 text-emerald-700',
  em_atendimento: 'bg-emerald-50 text-emerald-700',
}

async function agir(nome: string, fn: () => Promise<{ data: EstadoRede }>, ok?: string) {
  if (ocupado.value) return
  ocupado.value = nome
  try {
    aplicar((await fn()).data)
    if (ok) aviso.sucesso(ok)
  } catch (e: any) {
    aviso.erro(mensagemErro(e))
  } finally {
    ocupado.value = ''
  }
}

const medico = computed(() => estado.value?.medico ?? null)
const status = computed(() => medico.value?.status ?? null)
const pendencias = computed(() => new Set((estado.value?.pendencias ?? []).map((p) => p.codigo)))
const emCadastro = computed(() => status.value === 'cadastro')

// ------------------------------------------------------------ entrar
async function participar() {
  let convite: string | null = null
  try {
    convite = sessionStorage.getItem(CHAVE_CONVITE_GUARDADO)
  } catch {}
  await agir('entrar', () => rede.entrar(convite))
  try {
    sessionStorage.removeItem(CHAVE_CONVITE_GUARDADO)
  } catch {}
}

// ------------------------------------------------------------ termos
const verTermos = ref(false)
async function aceitarTermos() {
  if (!estado.value) return
  await agir('termos', () => rede.aceitarTermos(estado.value!.termos.versao), 'Termos aceitos.')
  verTermos.value = false
}

// ------------------------------------------------------------ modalidades
async function alternarModalidade(qual: 'video' | 'escrita') {
  const m = medico.value
  if (!m) return
  const corpo = {
    aceitaVideo: qual === 'video' ? !m.aceitaVideo : m.aceitaVideo,
    aceitaEscrita: qual === 'escrita' ? !m.aceitaEscrita : m.aceitaEscrita,
  }
  await agir('modalidade', () => rede.modalidades(corpo))
}

async function salvarAreas(corpo: { areas: string[]; atendeGeral: boolean }) {
  await agir('areas', () => rede.areas(corpo), 'Áreas salvas.')
}

// ------------------------------------------------------------ chave Pix
const TIPOS: Array<{ valor: Exclude<TipoChave, 'cnpj'>; rotulo: string; dica: string }> = [
  { valor: 'cpf', rotulo: 'CPF', dica: 'O seu CPF, só números ou com pontos.' },
  { valor: 'celular', rotulo: 'Celular', dica: 'Com DDD, como está cadastrado no banco.' },
  { valor: 'email', rotulo: 'E-mail', dica: 'O e-mail cadastrado como chave no banco.' },
  { valor: 'aleatoria', rotulo: 'Chave aleatória', dica: 'Cole a chave que o banco gerou.' },
]
const formChave = reactive({ aberto: false, tipo: 'cpf' as Exclude<TipoChave, 'cnpj'>, chave: '' })
const chaves = computed(() => estado.value?.chaves ?? { vigente: null, proxima: null, pendente: null })
const pendente = computed(() => chaves.value.pendente)
const validacao = computed<Validacao | null>(() => pendente.value?.validacao ?? null)
const conferindo = computed(() => !!validacao.value && PENDENTES.includes(validacao.value.status))
const mostrarFormChave = computed(() => formChave.aberto || (!chaves.value.vigente && !chaves.value.proxima && !pendente.value))

function abrirFormChave() {
  formChave.aberto = true
  formChave.tipo = 'cpf'
  formChave.chave = ''
}
async function salvarChave() {
  const chave = formChave.chave.trim()
  if (!chave) return aviso.erro('Informe a chave Pix.')
  await agir('chave', () => rede.novaChave(formChave.tipo, chave))
  if (!ocupado.value) formChave.aberto = false
}
async function conferir() {
  const p = pendente.value
  if (!p || ocupado.value) return
  ocupado.value = 'conferir'
  try {
    const r = await rede.validarChave(p.id)
    aplicar(r.data.estado)
  } catch (e: any) {
    aviso.erro(mensagemErro(e))
  } finally {
    ocupado.value = ''
  }
}
async function descartar(id: number, troca: boolean) {
  const ok = await confirmar({
    titulo: troca ? 'Cancelar a troca de chave?' : 'Descartar esta chave?',
    mensagem: troca ? 'Você continua recebendo na chave atual.' : 'Ela não foi conferida ainda. Você pode cadastrar outra.',
    confirmar: troca ? 'Cancelar a troca' : 'Descartar',
    perigo: true,
  })
  if (!ok) return
  await agir('descartar', () => rede.descartarChave(id))
}

// Acompanha o Pix de conferência até o banco responder.
let relogio: ReturnType<typeof setTimeout> | null = null
let inicioConferencia = 0
function acompanharConferencia() {
  if (relogio) clearTimeout(relogio)
  relogio = null
  const v = validacao.value
  if (!v || !PENDENTES.includes(v.status)) return
  if (!inicioConferencia) inicioConferencia = Date.now()
  const espera = Date.now() - inicioConferencia < 120_000 ? 2000 : 10_000
  relogio = setTimeout(async () => {
    try {
      const r = await rede.validacao(v.id)
      const antes = v.status
      aplicar(r.data.estado)
      if (PENDENTES.includes(antes) && r.data.validacao.status === 'realizado') {
        inicioConferencia = 0
        aviso.sucesso('Chave conferida.')
      }
    } catch {
      relogio = setTimeout(acompanharConferencia, 10_000)
    }
  }, espera)
}
onBeforeUnmount(() => {
  if (relogio) clearTimeout(relogio)
})

const textoConferencia = computed(() => {
  const v = validacao.value
  if (!v) return ''
  if (v.status === 'enviando' || v.status === 'em_processamento') return 'Enviando R$ 0,01 para a sua chave…'
  if (v.status === 'incerto') return 'O banco ainda não confirmou o envio. Seguimos conferindo.'
  return ''
})
const falhaConferencia = computed(() => {
  const v = validacao.value
  if (!v) return ''
  if (v.status === 'recusado' || v.status === 'nao_realizado') return v.erro || 'O Pix de conferência não foi concluído.'
  if (v.status === 'nao_encontrado') return 'O envio não chegou ao banco. Tente de novo: o mesmo envio é repetido, sem cobrar duas vezes.'
  return ''
})

// ------------------------------------------------------------ análise
async function enviarAnalise() {
  await agir('analise', () => rede.enviarAnalise(), 'Enviado para análise.')
}

// ------------------------------------------------------------ disponibilidade
const opcoesHoras = computed(() => [1, 2, 4, 8, 12].filter((h) => h <= (estado.value?.regras.disponibilidadeMaxHoras ?? 4)))
const disponivel = computed(() => !!medico.value?.disponivelAte)
async function ficarDisponivel(horas: number) {
  await agir('disponivel', () => rede.ficarDisponivel(horas))
}
async function sairDisponivel() {
  await agir('disponivel', () => rede.sairDisponivel())
}
async function pausar() {
  const ok = await confirmar({
    titulo: 'Pausar a participação?',
    mensagem: 'Você para de receber pedidos até voltar. Os atendimentos em andamento continuam com você.',
    confirmar: 'Pausar',
  })
  if (!ok) return
  await agir('pausa', () => rede.pausar(), 'Participação pausada.')
}
async function retomar() {
  await agir('pausa', () => rede.retomar(), 'Você voltou para a rede.')
}

const horaAte = computed(() => (medico.value?.disponivelAte ? formatTimeBR(medico.value.disponivelAte) : ''))
const precoVideo = computed(() => estado.value?.precos.video ?? null)
const precoEscrita = computed(() => estado.value?.precos.escrita ?? null)
const ROTULO_REPASSE: Record<string, string> = {
  imediato: 'logo depois de cada atendimento',
  semanal: 'uma vez por semana',
  mensal: 'uma vez por mês',
}
</script>

<template>
  <div class="px-4 py-5 sm:p-6 lg:p-8">
    <div class="max-w-3xl mx-auto space-y-5">
      <div>
        <h1 class="page-title">Pacientes do bula</h1>
        <p class="text-sm text-slate-500 mt-0.5">
          Atenda por vídeo ou por escrito quem procura médico no bula.com.br, no tempo livre da sua agenda.
        </p>
      </div>

      <div v-if="carregando" class="py-20 text-center text-sm text-slate-500">Carregando…</div>
      <p v-else-if="erro" class="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700" role="alert">{{ erro }}</p>

      <template v-else-if="estado">
        <!-- Ainda não participa -->
        <section v-if="!medico" class="card p-5 sm:p-6 space-y-4">
          <h2 class="text-lg font-extrabold text-marinho-900">Como funciona</h2>
          <ul class="space-y-2.5 text-[14.5px] leading-relaxed text-slate-700">
            <li>Você escolhe quando está disponível. Os pedidos chegam no seu WhatsApp e aqui no painel.</li>
            <li>Quem aceitar primeiro atende. Você recusa ou deixa passar sem nenhuma penalidade.</li>
            <li>O atendimento entra no prontuário do med.bula, assinado com o seu certificado.</li>
            <li v-if="precoVideo || precoEscrita">
              Honorário:
              <strong v-if="precoVideo">{{ reais(precoVideo.honorarioCentavos) }} por vídeo</strong><template v-if="precoVideo && precoEscrita"> e </template>
              <strong v-if="precoEscrita">{{ reais(precoEscrita.honorarioCentavos) }} por escrito</strong>,
              por Pix {{ ROTULO_REPASSE[estado.regras.modoRepasse] }}.
            </li>
          </ul>
          <p v-if="!estado.podeEntrar" class="rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-900">
            {{ estado.motivoNaoPode }}
          </p>
          <button v-else type="button" class="btn-primary" :disabled="!!ocupado" @click="participar">
            {{ ocupado === 'entrar' ? 'Entrando…' : 'Quero participar' }}
          </button>
        </section>

        <template v-else>
          <!-- Situação -->
          <section v-if="status === 'cadastro'" class="card p-5 sm:p-6 space-y-3">
            <h2 class="text-lg font-extrabold text-marinho-900">Complete o seu cadastro</h2>
            <p v-if="medico.devolucao" class="rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-900">
              A análise devolveu o seu cadastro: {{ medico.devolucao.motivo || 'confira os dados abaixo' }}. Corrija e envie de novo.
            </p>
            <p v-else class="text-[14.5px] text-slate-600">
              São três passos. Depois a equipe do med.bula confere o seu CRM e libera os pedidos.
            </p>
          </section>

          <section v-else-if="status === 'em_analise'" class="card p-5 sm:p-6 space-y-2">
            <div class="flex flex-wrap items-center gap-2">
              <h2 class="text-lg font-extrabold text-marinho-900">Cadastro em análise</h2>
              <span class="badge bg-amber-50 text-amber-800">Em análise</span>
            </div>
            <p class="text-[14.5px] text-slate-600">
              A equipe do med.bula confere o seu CRM e a chave Pix. Quando aprovar, a disponibilidade aparece aqui.
            </p>
          </section>

          <section v-else-if="status === 'ativo'" class="card p-5 sm:p-6 space-y-4">
            <div class="flex flex-wrap items-center justify-between gap-3">
              <div class="flex flex-wrap items-center gap-2">
                <h2 class="text-lg font-extrabold text-marinho-900">{{ disponivel ? 'Você está disponível' : 'Você está indisponível' }}</h2>
                <span class="badge" :class="disponivel ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'">
                  {{ disponivel ? `até ${horaAte}` : 'sem receber pedidos' }}
                </span>
              </div>
              <button type="button" class="text-[13px] font-semibold text-slate-500 hover:text-slate-800" :disabled="!!ocupado" @click="pausar">
                Pausar participação
              </button>
            </div>
            <div v-if="disponivel" class="flex flex-wrap gap-2">
              <button type="button" class="btn-secondary" :disabled="!!ocupado" @click="sairDisponivel">Ficar indisponível</button>
            </div>
            <div v-else class="space-y-2">
              <p class="text-[14px] text-slate-600">Receber pedidos pelas próximas:</p>
              <div class="flex flex-wrap gap-2">
                <button
                  v-for="h in opcoesHoras"
                  :key="h"
                  type="button"
                  class="btn-secondary min-w-[88px]"
                  :disabled="!!ocupado"
                  @click="ficarDisponivel(h)"
                >
                  {{ h }} {{ h === 1 ? 'hora' : 'horas' }}
                </button>
              </div>
            </div>
            <p class="text-[13px] leading-relaxed text-slate-500">
              Enquanto você estiver disponível, os pedidos chegam pelo WhatsApp e aparecem aqui, com um aviso sonoro. Quem aceitar primeiro atende.
            </p>
          </section>

          <section v-else-if="status === 'pausado'" class="card p-5 sm:p-6 space-y-3">
            <div class="flex flex-wrap items-center gap-2">
              <h2 class="text-lg font-extrabold text-marinho-900">Participação pausada</h2>
              <span class="badge bg-orange-50 text-orange-800">Pausado</span>
            </div>
            <template v-if="medico.pausaOrigem === 'medico'">
              <p class="text-[14.5px] text-slate-600">Você pausou. Volte quando quiser receber pedidos.</p>
              <button type="button" class="btn-primary" :disabled="!!ocupado" @click="retomar">Voltar a receber pedidos</button>
            </template>
            <p v-else class="text-[14.5px] text-slate-600">
              {{ medico.pausaMotivo || 'A participação foi pausada pela plataforma.' }}. Para voltar, fale com o suporte do med.bula.
            </p>
          </section>

          <section v-else-if="status === 'removido'" class="card p-5 sm:p-6 space-y-2">
            <h2 class="text-lg font-extrabold text-marinho-900">Você não está mais na rede</h2>
            <p class="text-[14.5px] text-slate-600">
              {{ medico.removidoMotivo || 'A participação foi encerrada.' }} Os pacientes que você já atendeu continuam no seu prontuário.
            </p>
          </section>

          <!-- Pedidos do bula -->
          <section v-if="status === 'ativo' || pedidosMedico.length" class="card p-5 sm:p-6 space-y-4">
            <div class="flex flex-wrap items-center justify-between gap-3">
              <h2 class="section-title">Pedidos agora</h2>
              <button
                v-if="ofertas.permissao.value === 'default'"
                type="button"
                class="text-[13px] font-bold text-bula-600 hover:text-bula-700"
                @click="ofertas.pedirPermissao()"
              >
                Avisar também no navegador
              </button>
            </div>
            <p v-if="!ofertasVivas.length" class="text-[14px] text-slate-500">
              {{
                disponivel
                  ? 'Nenhum pedido aberto agora. Quando chegar, toca um aviso nesta tela e a mensagem vai para o seu WhatsApp.'
                  : 'Fique disponível para receber pedidos.'
              }}
            </p>
            <div v-for="o in ofertasVivas" :key="o.ofertaId" class="rounded-xl border border-bula-200 bg-bula-50/60 p-4 space-y-3">
              <div class="flex items-start justify-between gap-3">
                <div class="min-w-0">
                  <p class="text-[15px] font-extrabold text-slate-900">{{ ROTULO_MODALIDADE_REDE[o.modalidade] }} · {{ reais(o.honorarioCentavos) }}</p>
                  <p class="text-[13px] text-slate-600">{{ quemDaOferta(o) }}</p>
                </div>
                <span class="badge bg-amber-50 text-amber-800 tabular-nums shrink-0">{{ restaAte(o.expiraEm) }}</span>
              </div>
              <div class="flex gap-2">
                <button type="button" class="btn-primary flex-1 sm:flex-none sm:min-w-[140px] h-10" :disabled="!!ocupado" @click="aceitarOferta(o)">Aceitar</button>
                <button type="button" class="btn-secondary h-10" :disabled="!!ocupado" @click="recusarOferta(o)">Recusar</button>
              </div>
            </div>

            <div v-if="pedidosMedico.length" class="pt-3 border-t border-slate-100 space-y-2">
              <h3 class="text-[14px] font-bold text-slate-800">Seus pedidos</h3>
              <div v-for="p in pedidosMedico" :key="p.pedidoCodigo" class="flex items-start justify-between gap-3 text-[14px]">
                <div class="min-w-0">
                  <p class="font-semibold text-slate-900">{{ ROTULO_MODALIDADE_REDE[p.modalidade] }} · {{ reais(p.honorarioCentavos) }}</p>
                  <p class="text-[12.5px] text-slate-500">{{ quemDaOferta(p) }} · aceito {{ formatTimeBR(p.aceitoEm) }}</p>
                </div>
                <span class="badge shrink-0" :class="COR_PEDIDO_MEDICO[p.status] ?? 'bg-slate-100 text-slate-600'">
                  {{ ROTULO_PEDIDO_MEDICO[p.status] ?? p.status }}<template v-if="p.status === 'aceito'"> · {{ restaAte(p.pagamentoExpiraEm) }}</template>
                </span>
              </div>
            </div>
          </section>

          <!-- Recebimentos -->
          <section v-if="recebimentos" class="card p-5 sm:p-6 space-y-4">
            <div>
              <h2 class="section-title">Recebimentos</h2>
              <p class="mt-1 text-[13.5px] text-slate-600">O honorário cai por Pix na sua chave {{ ROTULO_MODO_REPASSE[recebimentos.modo] }}.</p>
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div class="rounded-xl border border-slate-200 p-4">
                <p class="text-[12.5px] font-semibold text-slate-500">A receber</p>
                <p class="mt-1 text-xl font-extrabold text-marinho-900">{{ reais(recebimentos.aReceberCentavos) }}</p>
              </div>
              <div class="rounded-xl border border-slate-200 p-4">
                <p class="text-[12.5px] font-semibold text-slate-500">Retido até o atendimento</p>
                <p class="mt-1 text-xl font-extrabold text-marinho-900">{{ reais(recebimentos.retidoCentavos) }}</p>
              </div>
              <div class="rounded-xl border border-slate-200 p-4">
                <p class="text-[12.5px] font-semibold text-slate-500">Recebido no mês</p>
                <p class="mt-1 text-xl font-extrabold text-marinho-900">{{ reais(recebimentos.pagoMesCentavos) }}</p>
              </div>
            </div>
            <ul v-if="recebimentos.creditos.length" class="divide-y divide-slate-100 rounded-xl border border-slate-200">
              <li v-for="c in recebimentos.creditos.slice(0, 15)" :key="c.id" class="flex items-start justify-between gap-3 px-4 py-3">
                <div class="min-w-0 flex-1">
                  <p class="text-[14px] font-semibold text-slate-900">{{ c.modalidade === 'video' ? 'Vídeo' : 'Por escrito' }}</p>
                  <p class="text-[12.5px] text-slate-500 truncate">{{ formatDateTimeBR(c.pagoEm || c.liberadoEm || c.criadoEm) }} · pedido {{ c.pedido }}</p>
                </div>
                <div class="shrink-0 text-right">
                  <p class="text-[14px] font-bold text-slate-900">{{ reais(c.valorCentavos) }}</p>
                  <span class="badge" :class="COR_DINHEIRO[c.status]">{{ ROTULO_CREDITO_CURTO[c.status] }}</span>
                </div>
              </li>
            </ul>
            <p v-else class="text-[13.5px] text-slate-500">Os atendimentos pelo bula aparecem aqui, com o honorário de cada um.</p>
            <div v-if="recebimentos.envios.length" class="space-y-2">
              <h3 class="text-[14px] font-bold text-slate-900">Pix enviados</h3>
              <ul class="divide-y divide-slate-100 rounded-xl border border-slate-200">
                <li v-for="e in recebimentos.envios.slice(0, 10)" :key="e.id" class="flex items-start justify-between gap-3 px-4 py-3">
                  <div class="min-w-0 flex-1">
                    <p class="text-[14px] font-semibold text-slate-900">{{ reais(e.valorCentavos) }}</p>
                    <p class="text-[12.5px] text-slate-500 truncate">{{ formatDateTimeBR(e.concluidoEm || e.criadoEm) }} · para {{ e.chave }}</p>
                  </div>
                  <span class="badge shrink-0" :class="COR_DINHEIRO[e.status]">{{ ROTULO_ENVIO[e.status] || e.status }}</span>
                </li>
              </ul>
            </div>
          </section>

          <template v-if="status !== 'removido'">
            <!-- 1. Termos -->
            <section class="card p-5 sm:p-6 space-y-3">
              <div class="flex items-start justify-between gap-3">
                <div>
                  <h2 class="section-title">1. Termos da rede</h2>
                  <p v-if="medico.termosAtuais" class="mt-1 text-[13.5px] text-emerald-700">
                    Aceitos em {{ formatDateBR(medico.termosAceitosEm) }}.
                  </p>
                  <p v-else-if="medico.termosVersao" class="mt-1 text-[13.5px] text-amber-800">
                    Os termos mudaram. Leia e aceite a versão nova para continuar recebendo pedidos.
                  </p>
                  <p v-else class="mt-1 text-[13.5px] text-slate-600">Como a rede funciona, o honorário e as regras de falta.</p>
                </div>
                <button v-if="medico.termosAtuais" type="button" class="text-[13px] font-semibold text-bula-600 shrink-0" @click="verTermos = !verTermos">
                  {{ verTermos ? 'Fechar' : 'Ler' }}
                </button>
              </div>
              <div v-if="!medico.termosAtuais || verTermos" class="rounded-xl border border-slate-200 bg-slate-50 p-4 max-h-[360px] overflow-y-auto space-y-4">
                <div v-for="s in estado.termos.secoes" :key="s.titulo">
                  <h3 class="text-[14px] font-bold text-slate-900">{{ s.titulo }}</h3>
                  <ul class="mt-1.5 space-y-1.5 text-[13.5px] leading-relaxed text-slate-700 list-disc pl-5">
                    <li v-for="(i, k) in s.itens" :key="k">{{ i }}</li>
                  </ul>
                </div>
              </div>
              <button v-if="!medico.termosAtuais" type="button" class="btn-primary" :disabled="!!ocupado" @click="aceitarTermos">
                {{ ocupado === 'termos' ? 'Salvando…' : 'Li e aceito' }}
              </button>
            </section>

            <!-- 2. Como atende -->
            <section class="card p-5 sm:p-6 space-y-3">
              <h2 class="section-title">2. Como você quer atender</h2>
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label
                  class="flex items-start gap-3 rounded-xl border p-4 cursor-pointer"
                  :class="medico.aceitaVideo ? 'border-bula-500 bg-bula-50/40' : 'border-slate-200'"
                >
                  <input type="checkbox" class="w-5 h-5 mt-0.5 shrink-0 accent-bula-600" :checked="medico.aceitaVideo" :disabled="!!ocupado" @change="alternarModalidade('video')" />
                  <span>
                    <span class="block text-[14.5px] font-bold text-slate-900">Por vídeo</span>
                    <span class="block text-[13px] text-slate-600 mt-0.5">Consulta na hora, pelo navegador.</span>
                    <span v-if="precoVideo" class="block text-[13px] font-semibold text-slate-800 mt-1">Honorário {{ reais(precoVideo.honorarioCentavos) }}</span>
                  </span>
                </label>
                <label
                  class="flex items-start gap-3 rounded-xl border p-4 cursor-pointer"
                  :class="medico.aceitaEscrita ? 'border-bula-500 bg-bula-50/40' : 'border-slate-200'"
                >
                  <input type="checkbox" class="w-5 h-5 mt-0.5 shrink-0 accent-bula-600" :checked="medico.aceitaEscrita" :disabled="!!ocupado" @change="alternarModalidade('escrita')" />
                  <span>
                    <span class="block text-[14.5px] font-bold text-slate-900">Por escrito</span>
                    <span class="block text-[13px] text-slate-600 mt-0.5">
                      Você responde dentro do prazo, até {{ estado.regras.escritasAbertasMax }} em aberto ao mesmo tempo.
                    </span>
                    <span v-if="precoEscrita" class="block text-[13px] font-semibold text-slate-800 mt-1">Honorário {{ reais(precoEscrita.honorarioCentavos) }}</span>
                    <span v-if="estado.regras.escritaAberta === false" class="block text-[12.5px] text-slate-500 mt-1" data-escrita-fechada>Ainda não aberto aos pacientes. Marcado, você já fica na lista quando abrir.</span>
                  </span>
                </label>
              </div>
              <RedeAreas
                :areas="medico.areas"
                :atende-geral="medico.atendeGeral"
                :escolhidas="medico.areasEscolhidas"
                :ocupado="!!ocupado"
                @salvar="salvarAreas"
              />
              <p v-if="pendencias.has('especialidade')" class="rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-900">
                Falta a sua especialidade.
                <NuxtLink to="/configuracoes#especialidade" class="font-semibold underline">Escolher em Configurações</NuxtLink>
              </p>
              <p v-else-if="estado.usuario.generalista || estado.usuario.especialidades.length" class="text-[13px] text-slate-500">
                Atende como:
                {{ estado.usuario.generalista ? 'generalista' : estado.usuario.especialidades.map((e) => e.nome).join(', ') }}.
                <NuxtLink to="/configuracoes#especialidade" class="font-semibold text-bula-600">Mudar</NuxtLink>
              </p>
            </section>

            <!-- 3. Chave Pix -->
            <section class="card p-5 sm:p-6 space-y-4">
              <div>
                <h2 class="section-title">3. Chave Pix para o honorário</h2>
                <p class="mt-1 text-[13.5px] text-slate-600">
                  A chave tem de estar no seu CPF<template v-if="estado.usuario.cpfMascarado"> ({{ estado.usuario.cpfMascarado }})</template>.
                  Para conferir, mandamos R$ 0,01 para ela e o banco devolve de quem é.
                </p>
              </div>

              <p v-if="pendencias.has('cpf')" class="rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-900">
                {{ estado.pendencias.find((p) => p.codigo === 'cpf')?.texto }}
              </p>

              <!-- Chave que recebe -->
              <div v-if="chaves.vigente" class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-4">
                <div class="min-w-0">
                  <p class="text-[12.5px] font-semibold uppercase tracking-wide text-emerald-700">Recebe nesta chave</p>
                  <p class="mt-0.5 text-[15px] font-bold text-slate-900 break-all">{{ chaves.vigente.tipoRotulo }}: {{ chaves.vigente.chaveMascarada }}</p>
                  <p v-if="chaves.vigente.titularDoc" class="text-[12.5px] text-slate-500">Titular {{ chaves.vigente.titularDoc }}</p>
                </div>
                <button v-if="!chaves.proxima && !pendente && !formChave.aberto" type="button" class="btn-secondary" @click="abrirFormChave">Trocar chave</button>
              </div>

              <!-- Troca conferida, esperando 24 h -->
              <div v-if="chaves.proxima" class="rounded-xl border border-bula-200 bg-bula-50/40 p-4 space-y-2">
                <p class="text-[14px] text-slate-800">
                  A troca para <strong class="break-all">{{ chaves.proxima.tipoRotulo }}: {{ chaves.proxima.chaveMascarada }}</strong>
                  vale a partir de {{ formatDateTimeBR(chaves.proxima.vigenteDesde) }}. Até lá, o honorário cai na chave atual.
                </p>
                <p class="text-[12.5px] text-slate-500">A espera de 24 horas protege o seu dinheiro se alguém entrar na sua conta.</p>
                <button type="button" class="text-[13px] font-semibold text-red-700" :disabled="!!ocupado" @click="descartar(chaves.proxima.id, true)">
                  Cancelar a troca
                </button>
              </div>

              <!-- Chave cadastrada, falta conferir -->
              <div v-if="pendente" class="rounded-xl border border-slate-200 p-4 space-y-3">
                <div class="flex flex-wrap items-start justify-between gap-3">
                  <div class="min-w-0">
                    <p class="text-[12.5px] font-semibold uppercase tracking-wide text-slate-500">{{ chaves.vigente ? 'Chave nova' : 'Chave cadastrada' }}</p>
                    <p class="mt-0.5 text-[15px] font-bold text-slate-900 break-all">{{ pendente.tipoRotulo }}: {{ pendente.chave }}</p>
                  </div>
                  <button v-if="!conferindo" type="button" class="text-[13px] font-semibold text-slate-500 hover:text-red-700" :disabled="!!ocupado" @click="descartar(pendente.id, false)">
                    Descartar
                  </button>
                </div>

                <div v-if="conferindo" class="flex items-center gap-3 text-[14px] text-slate-700" role="status">
                  <span class="inline-block w-4 h-4 rounded-full border-2 border-bula-500 border-t-transparent animate-spin" aria-hidden="true" />
                  {{ textoConferencia }}
                </div>
                <template v-else>
                  <p v-if="falhaConferencia" class="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700" role="alert">
                    {{ falhaConferencia }}
                  </p>
                  <template v-if="estado.regras.conferenciaPixLigada">
                    <button
                      v-if="!validacao || validacao.status === 'nao_encontrado' || validacao.status === 'nao_realizado'"
                      type="button"
                      class="btn-primary"
                      :disabled="!!ocupado"
                      @click="conferir"
                    >
                      {{ ocupado === 'conferir' ? 'Enviando…' : validacao ? 'Tentar de novo' : 'Conferir com R$ 0,01' }}
                    </button>
                    <button v-else-if="validacao.status === 'recusado'" type="button" class="btn-secondary" @click="abrirFormChave">
                      Cadastrar outra chave
                    </button>
                  </template>
                  <p v-else class="text-[13.5px] text-slate-600">
                    A conferência por Pix abre com o piloto. Assim que abrir, o botão aparece aqui.
                  </p>
                </template>
              </div>

              <!-- Cadastrar chave -->
              <form v-if="mostrarFormChave" class="space-y-3 rounded-xl border border-dashed border-slate-300 p-4" @submit.prevent="salvarChave">
                <fieldset>
                  <legend class="label">Tipo de chave</legend>
                  <div class="flex flex-wrap gap-2">
                    <button
                      v-for="t in TIPOS"
                      :key="t.valor"
                      type="button"
                      class="min-h-[40px] px-3.5 rounded-full border text-[13.5px] font-bold transition-colors"
                      :class="formChave.tipo === t.valor ? 'bg-marinho-900 border-marinho-900 text-white' : 'bg-white border-slate-300 text-slate-900 hover:bg-slate-50'"
                      :aria-pressed="formChave.tipo === t.valor"
                      @click="formChave.tipo = t.valor"
                    >
                      {{ t.rotulo }}
                    </button>
                  </div>
                </fieldset>
                <div>
                  <label for="chave-pix" class="label">Chave</label>
                  <input
                    id="chave-pix"
                    v-model="formChave.chave"
                    :type="formChave.tipo === 'email' ? 'email' : 'text'"
                    :inputmode="formChave.tipo === 'cpf' || formChave.tipo === 'celular' ? 'numeric' : undefined"
                    autocomplete="off"
                    maxlength="140"
                    class="input"
                  />
                  <p class="mt-1 text-[12.5px] text-slate-500">{{ TIPOS.find((t) => t.valor === formChave.tipo)?.dica }}</p>
                </div>
                <div class="flex flex-wrap gap-2">
                  <button type="submit" class="btn-primary" :disabled="!!ocupado">{{ ocupado === 'chave' ? 'Salvando…' : 'Salvar chave' }}</button>
                  <button v-if="formChave.aberto" type="button" class="btn-secondary" @click="formChave.aberto = false">Cancelar</button>
                </div>
              </form>
            </section>

            <!-- Assinatura digital -->
            <section class="card p-5 sm:p-6 space-y-2">
              <h2 class="section-title">Assinatura digital</h2>
              <p v-if="estado.vidaas.usou" class="text-[14px] text-emerald-700">Você já assina pelo med.bula com o VIDaaS.</p>
              <p v-else class="text-[14px] leading-relaxed text-slate-600">
                Prontuário e receita são assinados com o VIDaaS, o certificado ICP-Brasil em nuvem da Valid. Se ainda não tem,
                emita antes do primeiro atendimento: sem ele, o registro não é assinado.
              </p>
            </section>

            <!-- Enviar -->
            <section v-if="emCadastro" class="card p-5 sm:p-6 space-y-3">
              <h2 class="section-title">Enviar para análise</h2>
              <ul v-if="estado.pendencias.length" class="space-y-1.5 text-[14px] text-slate-700">
                <li v-for="p in estado.pendencias" :key="p.codigo" class="flex gap-2">
                  <span class="text-amber-600" aria-hidden="true">•</span>{{ p.texto }}
                </li>
              </ul>
              <p v-else class="text-[14px] text-slate-600">Tudo pronto. A equipe do med.bula confere o seu CRM e libera os pedidos.</p>
              <button type="button" class="btn-primary" :disabled="!!ocupado || estado.pendencias.length > 0" @click="enviarAnalise">
                {{ ocupado === 'analise' ? 'Enviando…' : 'Enviar para análise' }}
              </button>
            </section>
          </template>
        </template>
      </template>
    </div>
  </div>
</template>
