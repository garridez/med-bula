<script setup lang="ts">
import { motivoCurto, resumoHorarios } from '~/utils/horarios'
import {
  COR_STATUS,
  ROTULO_STATUS,
  reais,
  useRedeAdmin,
  type AcaoAdmin,
  type ConfigRede,
  type ConviteAdmin,
  type EfiResumo,
  type MedicoRedeDetalhe,
  type MedicoRedeLinha,
  type PrecoHistorico,
  type Precos,
  type ResumoRede,
  type StatusRede,
} from '~/composables/useRede'

/**
 * Rede bula (super_admin): convites para os médicos, fila de análise e as
 * decisões sobre cada um, preço por modalidade, regras e a Efí.
 * Toda decisão fica na trilha do médico, com o motivo.
 */
useHead({ title: 'Rede bula · Admin' })

const api = useRedeAdmin()
const aviso = useAviso()
const confirmar = useConfirmar()

type Aba = 'medicos' | 'convites' | 'precos' | 'regras' | 'pedidos' | 'dinheiro'
const ABAS: Array<{ id: Aba; rotulo: string }> = [
  { id: 'medicos', rotulo: 'Médicos' },
  { id: 'convites', rotulo: 'Convites' },
  { id: 'precos', rotulo: 'Preços' },
  { id: 'regras', rotulo: 'Regras e Efí' },
  { id: 'pedidos', rotulo: 'Pedidos' },
  { id: 'dinheiro', rotulo: 'Dinheiro' },
]
// ?aba=dinheiro abre direto na aba (links da tela de integridade).
const abaDaUrl = String(useRoute().query.aba ?? '')
const aba = ref<Aba>(ABAS.some((a) => a.id === abaDaUrl) ? (abaDaUrl as Aba) : 'medicos')

const resumo = ref<ResumoRede | null>(null)
const erro = ref('')
async function carregarResumo() {
  try {
    resumo.value = (await api.resumo()).data
  } catch (e: any) {
    erro.value = mensagemErro(e, 'Não foi possível carregar a rede.')
  }
}

// ------------------------------------------------------------ médicos
const filtro = ref<'' | StatusRede>('')
const FILTROS: Array<{ v: '' | StatusRede; r: string }> = [
  { v: '', r: 'Todos' },
  { v: 'em_analise', r: 'Em análise' },
  { v: 'ativo', r: 'Ativos' },
  { v: 'pausado', r: 'Pausados' },
  { v: 'cadastro', r: 'Cadastro' },
  { v: 'removido', r: 'Removidos' },
]
const medicos = ref<MedicoRedeLinha[]>([])
const carregandoMedicos = ref(false)
async function carregarMedicos() {
  carregandoMedicos.value = true
  try {
    medicos.value = (await api.medicos(filtro.value || undefined)).data
  } catch (e: any) {
    aviso.erro(mensagemErro(e))
  } finally {
    carregandoMedicos.value = false
  }
}
watch(filtro, carregarMedicos)

const detalhe = ref<MedicoRedeDetalhe | null>(null)
const abrindo = ref(0)
const motivo = ref('')
const obsCrm = ref('')
const decidindo = ref('')
async function abrir(id: number) {
  abrindo.value = id
  try {
    detalhe.value = (await api.medico(id)).data
    motivo.value = ''
    obsCrm.value = ''
  } catch (e: any) {
    aviso.erro(mensagemErro(e))
  } finally {
    abrindo.value = 0
  }
}
const ACOES: Record<StatusRede, Array<{ acao: AcaoAdmin; rotulo: string; motivo: boolean; perigo?: boolean; primaria?: boolean }>> = {
  convidado: [{ acao: 'remover', rotulo: 'Remover', motivo: true, perigo: true }],
  cadastro: [{ acao: 'remover', rotulo: 'Remover', motivo: true, perigo: true }],
  em_analise: [
    { acao: 'aprovar', rotulo: 'Aprovar', motivo: false, primaria: true },
    { acao: 'devolver', rotulo: 'Devolver com motivo', motivo: true },
    { acao: 'remover', rotulo: 'Remover', motivo: true, perigo: true },
  ],
  ativo: [
    { acao: 'pausar', rotulo: 'Pausar', motivo: true },
    { acao: 'remover', rotulo: 'Remover', motivo: true, perigo: true },
  ],
  pausado: [
    { acao: 'reativar', rotulo: 'Reativar', motivo: false, primaria: true },
    { acao: 'remover', rotulo: 'Remover', motivo: true, perigo: true },
  ],
  removido: [{ acao: 'reanalisar', rotulo: 'Voltar para análise', motivo: false }],
}
const acoes = computed(() => (detalhe.value ? ACOES[detalhe.value.status] : []))
const precisaMotivo = computed(() => acoes.value.some((a) => a.motivo))

async function decidir(acao: AcaoAdmin, exigeMotivo: boolean, perigo?: boolean) {
  const d = detalhe.value
  if (!d) return
  if (exigeMotivo && motivo.value.trim().length < 5) return aviso.erro('Escreva o motivo (o médico vê na tela dele).')
  if (perigo && !(await confirmar({ titulo: `Remover ${d.nome} da rede?`, mensagem: motivo.value, confirmar: 'Remover', perigo: true }))) return
  decidindo.value = acao
  try {
    detalhe.value = (await api.decidir(d.id, acao, exigeMotivo ? motivo.value.trim() : undefined)).data
    motivo.value = ''
    aviso.sucesso('Decisão registrada.')
    await Promise.all([carregarMedicos(), carregarResumo()])
  } catch (e: any) {
    aviso.erro(mensagemErro(e))
  } finally {
    decidindo.value = ''
  }
}
async function verificarCrm(fonte: 'manual' | 'cfm') {
  const d = detalhe.value
  if (!d) return
  if (fonte === 'manual' && obsCrm.value.trim().length < 5) return aviso.erro('Diga onde conferiu (ex.: portal do CFM, situação regular).')
  decidindo.value = 'crm'
  try {
    await api.verificarCrm(d.userId, fonte === 'manual' ? { fonte, observacao: obsCrm.value.trim() } : { fonte })
    await abrir(d.id)
    aviso.sucesso('CRM verificado.')
    await carregarMedicos()
  } catch (e: any) {
    aviso.erro(mensagemErro(e))
  } finally {
    decidindo.value = ''
  }
}
const ROTULO_VALIDACAO: Record<string, string> = {
  enviando: 'Enviando',
  em_processamento: 'No banco',
  incerto: 'Incerto',
  recusado: 'Recusado',
  nao_encontrado: 'Não saiu',
  nao_realizado: 'Não concluído',
  realizado: 'Conferido',
}
const ROTULO_ATOR: Record<string, string> = { medico: 'médico', admin: 'admin', sistema: 'sistema' }

// ------------------------------------------------------------ convites
const convites = ref<ConviteAdmin[]>([])
const formConvite = reactive({ nome: '', crm: '', crmUf: '', celular: '', email: '', validadeDias: 14 })
const criandoConvite = ref(false)
const linkCriado = ref<ConviteAdmin | null>(null)
async function carregarConvites() {
  try {
    convites.value = (await api.convites()).data
  } catch (e: any) {
    aviso.erro(mensagemErro(e))
  }
}
async function convidar() {
  if (formConvite.nome.trim().split(/\s+/).length < 2) return aviso.erro('Nome completo do médico.')
  if (!formConvite.crm.trim() || formConvite.crmUf.trim().length !== 2) return aviso.erro('CRM e UF.')
  if (formConvite.celular.replace(/\D+/g, '').length !== 11) return aviso.erro('Celular com DDD e o 9.')
  criandoConvite.value = true
  try {
    linkCriado.value = (
      await api.convidar({
        nome: formConvite.nome.trim(),
        crm: formConvite.crm.trim(),
        crmUf: formConvite.crmUf.trim().toUpperCase(),
        celular: formConvite.celular,
        email: formConvite.email.trim() || null,
        validadeDias: Number(formConvite.validadeDias) || 14,
      })
    ).data
    Object.assign(formConvite, { nome: '', crm: '', crmUf: '', celular: '', email: '' })
    await Promise.all([carregarConvites(), carregarResumo()])
  } catch (e: any) {
    aviso.erro(mensagemErro(e))
  } finally {
    criandoConvite.value = false
  }
}
async function novoLink(c: ConviteAdmin) {
  if (!(await confirmar({ titulo: `Gerar link novo para ${c.nome}?`, mensagem: 'O link anterior para de funcionar.', confirmar: 'Gerar link' }))) return
  try {
    linkCriado.value = (await api.novoLink(c.id)).data
    await carregarConvites()
  } catch (e: any) {
    aviso.erro(mensagemErro(e))
  }
}
async function copiar(texto: string) {
  try {
    await navigator.clipboard.writeText(texto)
    aviso.sucesso('Link copiado.')
  } catch {
    aviso.erro('Não foi possível copiar. Selecione o link e copie à mão.')
  }
}
const ROTULO_CONVITE: Record<string, string> = { pendente: 'Aguardando', usado: 'Usado', expirado: 'Vencido' }
const COR_CONVITE: Record<string, string> = {
  pendente: 'bg-amber-50 text-amber-800',
  usado: 'bg-emerald-50 text-emerald-700',
  expirado: 'bg-slate-100 text-slate-600',
}

// ------------------------------------------------------------ preços
const vigentes = ref<Precos | null>(null)
const historico = ref<PrecoHistorico[]>([])
const formPreco = reactive({ modalidade: 'video' as 'video' | 'escrita', honorario: null as number | null, taxa: null as number | null, desde: '' })
const salvandoPreco = ref(false)
async function carregarPrecos() {
  try {
    const r = (await api.precos()).data
    vigentes.value = r.vigentes
    historico.value = r.historico
  } catch (e: any) {
    aviso.erro(mensagemErro(e))
  }
}
const totalNovo = computed(() =>
  formPreco.honorario == null ? null : Math.round((Number(formPreco.honorario) + Number(formPreco.taxa ?? 0)) * 100)
)
async function salvarPreco() {
  if (formPreco.honorario == null || formPreco.honorario < 1) return aviso.erro('Honorário de pelo menos R$ 1,00.')
  const ok = await confirmar({
    titulo: `Novo preço de ${formPreco.modalidade === 'video' ? 'vídeo' : 'escrita'}?`,
    mensagem: `Honorário ${reais(Math.round(formPreco.honorario * 100))} + taxa ${reais(Math.round((formPreco.taxa ?? 0) * 100))} = paciente paga ${reais(totalNovo.value)}. Pedido já criado mantém o preço dele.`,
    confirmar: 'Salvar preço',
  })
  if (!ok) return
  salvandoPreco.value = true
  try {
    const r = (
      await api.novoPreco({
        modalidade: formPreco.modalidade,
        honorarioCentavos: Math.round(Number(formPreco.honorario) * 100),
        taxaCentavos: Math.round(Number(formPreco.taxa ?? 0) * 100),
        vigenteDesde: formPreco.desde ? new Date(formPreco.desde).toISOString() : null,
      })
    ).data
    vigentes.value = r.vigentes
    historico.value = r.historico
    formPreco.honorario = null
    formPreco.taxa = null
    formPreco.desde = ''
    aviso.sucesso('Preço salvo.')
    await carregarResumo()
  } catch (e: any) {
    aviso.erro(mensagemErro(e))
  } finally {
    salvandoPreco.value = false
  }
}

// ------------------------------------------------------------ regras e Efí
const config = ref<ConfigRede | null>(null)
const limites = ref<Record<string, [number, number]>>({})
const salvandoConfig = ref(false)
const efi = ref<EfiResumo | null>(null)
const testandoEfi = ref(false)
const CAMPOS: Array<{ k: keyof ConfigRede; rotulo: string; unidade: string; dica: string }> = [
  { k: 'escritasAbertasMax', rotulo: 'Escritas em aberto por médico', unidade: 'pedidos', dica: 'Atendimentos por escrito ao mesmo tempo.' },
  { k: 'prazoEscritaHoras', rotulo: 'Prazo da resposta escrita', unidade: 'horas', dica: 'Depois disso o pedido volta para a fila.' },
  { k: 'minutosOferta', rotulo: 'Tempo da oferta', unidade: 'min', dica: 'Quanto a oferta fica aberta no WhatsApp.' },
  { k: 'minutosOfertaArea', rotulo: 'Só para médicos da área', unidade: 'min', dica: 'Tempo em que o pedido fica só com quem atende a área da triagem. Depois abre para toda a rede.' },
  { k: 'medicoEntraEmMin', rotulo: 'Prazo para o médico entrar no vídeo', unidade: 'min', dica: 'Pix pago e médico fora da sala nesse tempo: o pedido é devolvido ao paciente.' },
  { k: 'minutosPagamento', rotulo: 'Prazo do Pix do paciente', unidade: 'min', dica: 'Pix não pago nesse tempo cancela o pedido.' },
  { k: 'toleranciaFaltaMin', rotulo: 'Tolerância de atraso no vídeo', unidade: 'min', dica: 'Depois disso conta como ausência.' },
  { k: 'remarcacoesMax', rotulo: 'Remarcações por pedido', unidade: 'vezes', dica: 'Tentativas depois de uma ausência.' },
  { k: 'averiguacaoDiasAlerta', rotulo: 'Alerta de valor retido', unidade: 'dias', dica: 'Pedido em averiguação há mais tempo que isso aparece em vermelho.' },
]
async function carregarRegras() {
  try {
    const [c, e] = await Promise.all([api.config(), api.efi()])
    config.value = { ...c.data.config }
    limites.value = c.data.limites
    efi.value = e.data
  } catch (er: any) {
    aviso.erro(mensagemErro(er))
  }
}
async function salvarConfig() {
  if (!config.value) return
  salvandoConfig.value = true
  try {
    const r = (await api.salvarConfig(config.value)).data
    config.value = { ...r.config }
    aviso.sucesso('Regras salvas.')
    await carregarResumo()
  } catch (e: any) {
    aviso.erro(mensagemErro(e))
  } finally {
    salvandoConfig.value = false
  }
}
async function testarEfi() {
  testandoEfi.value = true
  try {
    efi.value = (await api.efi(true)).data
  } catch (e: any) {
    aviso.erro(mensagemErro(e))
  } finally {
    testandoEfi.value = false
  }
}

const carregadas = new Set<Aba>()
async function carregarAba(a: Aba) {
  if (carregadas.has(a)) return
  carregadas.add(a)
  if (a === 'medicos') await carregarMedicos()
  if (a === 'convites') await carregarConvites()
  if (a === 'precos') await carregarPrecos()
  if (a === 'regras') await carregarRegras()
}
watch(aba, carregarAba)
onMounted(async () => {
  await carregarResumo()
  await carregarAba('medicos')
})

const numeros = computed(() => {
  const r = resumo.value
  if (!r) return []
  return [
    { rotulo: 'Em análise', valor: r.medicos.em_analise, alerta: r.medicos.em_analise > 0 },
    { rotulo: 'Ativos', valor: r.medicos.ativo, alerta: false },
    { rotulo: 'Disponíveis agora', valor: r.disponiveisAgora, alerta: false },
    { rotulo: 'Convites aguardando', valor: r.convites.pendentes, alerta: false },
  ]
})
</script>

<template>
  <div class="px-4 py-5 sm:p-6 lg:p-8">
    <div class="max-w-6xl mx-auto space-y-5">
      <div>
        <h1 class="page-title">Rede bula</h1>
        <p class="text-sm text-slate-500 mt-0.5">
          Médicos que atendem a demanda do bula.com.br: convite, análise, preço e regras.
        </p>
      </div>

      <p v-if="erro" class="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700" role="alert">{{ erro }}</p>

      <div v-if="resumo" class="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div v-for="n in numeros" :key="n.rotulo" class="card p-4">
          <p class="text-[12.5px] font-semibold text-slate-500">{{ n.rotulo }}</p>
          <p class="mt-1 text-2xl font-extrabold" :class="n.alerta ? 'text-amber-700' : 'text-marinho-900'">{{ n.valor }}</p>
        </div>
      </div>
      <p v-if="resumo && (!resumo.precos.video || !resumo.precos.escrita)" class="rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-900">
        Falta o preço de {{ !resumo.precos.video && !resumo.precos.escrita ? 'vídeo e escrita' : !resumo.precos.video ? 'vídeo' : 'escrita' }}: sem ele, o convite não mostra o honorário.
      </p>

      <div class="flex gap-1 border-b border-slate-200 overflow-x-auto" role="tablist">
        <button
          v-for="a in ABAS"
          :key="a.id"
          type="button"
          role="tab"
          :aria-selected="aba === a.id"
          class="px-4 h-11 -mb-px border-b-2 text-[14px] font-bold whitespace-nowrap"
          :class="aba === a.id ? 'border-bula-600 text-bula-700' : 'border-transparent text-slate-500 hover:text-slate-800'"
          @click="aba = a.id"
        >
          {{ a.rotulo }}
        </button>
      </div>

      <RedeDinheiro v-if="aba === 'dinheiro'" />
      <RedePedidos v-if="aba === 'pedidos'" />

      <!-- Médicos -->
      <section v-if="aba === 'medicos'" class="space-y-4">
        <div class="flex flex-wrap gap-2">
          <button
            v-for="f in FILTROS"
            :key="f.v"
            type="button"
            class="min-h-[36px] px-3.5 rounded-full border text-[13px] font-bold"
            :class="filtro === f.v ? 'bg-marinho-900 border-marinho-900 text-white' : 'bg-white border-slate-300 text-slate-800 hover:bg-slate-50'"
            @click="filtro = f.v"
          >
            {{ f.r }}
          </button>
        </div>
        <div v-if="carregandoMedicos" class="py-12 text-center text-sm text-slate-500">Carregando…</div>
        <div v-else-if="!medicos.length" class="card p-8 text-center text-sm text-slate-500">Nenhum médico {{ filtro ? 'nessa situação' : 'na rede ainda' }}.</div>
        <div v-else class="card overflow-hidden">
          <table class="w-full text-sm">
            <thead class="bg-slate-50 text-left text-[12.5px] text-slate-500">
              <tr>
                <th class="px-4 py-2.5 font-semibold">Médico</th>
                <th class="px-4 py-2.5 font-semibold hidden md:table-cell">Especialidade</th>
                <th class="px-4 py-2.5 font-semibold hidden lg:table-cell">Atende</th>
                <th class="px-4 py-2.5 font-semibold hidden md:table-cell">Pix</th>
                <th class="px-4 py-2.5 font-semibold">Situação</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              <tr v-for="m in medicos" :key="m.id" class="hover:bg-slate-50 cursor-pointer" @click="abrir(m.id)">
                <td class="px-4 py-3">
                  <p class="font-bold text-slate-900">{{ m.nome }}</p>
                  <p class="text-[12.5px] text-slate-500">
                    CRM {{ m.crm }}/{{ m.crmUf }}
                    <span :class="m.crmVerificado ? 'text-emerald-700' : 'text-amber-700'">{{ m.crmVerificado ? '· verificado' : '· sem verificação' }}</span>
                    <span v-if="m.plano === 'consultorio'"> · assinante</span>
                  </p>
                </td>
                <td class="px-4 py-3 text-slate-700 hidden md:table-cell">{{ m.especialidade || '-' }}</td>
                <td class="px-4 py-3 text-slate-700 hidden lg:table-cell">
                  {{ [m.aceitaVideo ? 'vídeo' : '', m.aceitaEscrita ? 'escrita' : ''].filter(Boolean).join(' e ') || 'nada' }}
                </td>
                <td class="px-4 py-3 text-slate-700 hidden md:table-cell">
                  {{ m.chaveVigente || 'sem chave' }}
                  <span v-if="m.nomeDivergente" class="block text-[12px] font-semibold text-amber-700">nome do titular diferente</span>
                </td>
                <td class="px-4 py-3">
                  <span class="badge" :class="COR_STATUS[m.status]">{{ ROTULO_STATUS[m.status] }}</span>
                  <span v-if="m.disponivel" class="block mt-1 text-[12px] font-semibold text-emerald-700" data-recebe="agora">recebendo agora</span>
                  <span v-else-if="m.status === 'ativo' && !m.recebe.ligado" class="block mt-1 text-[12px] font-semibold text-amber-700" data-recebe="desligado">
                    {{ m.recebe.desligadoMotivo === 'faltou_video' ? 'desligado: não entrou no vídeo' : 'desligou o recebimento' }}
                  </span>
                  <span v-else-if="m.status === 'ativo' && m.recebe.modo === 'horarios'" class="block mt-1 text-[12px] text-slate-500" data-recebe="fora">fora do horário</span>
                  <span v-if="!m.termosAtuais && m.status !== 'cadastro'" class="block mt-1 text-[12px] text-amber-700">termos antigos</span>
                  <span v-if="abrindo === m.id" class="block mt-1 text-[12px] text-slate-400">abrindo…</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <!-- Convites -->
      <section v-if="aba === 'convites'" class="space-y-4">
        <RedeConviteMassa />
        <form class="card p-5 space-y-4" @submit.prevent="convidar">
          <div>
            <h2 class="section-title">Convidar médico</h2>
            <p class="mt-1 text-[13px] text-slate-500">O link sai uma vez só. Mande pelo seu WhatsApp. O CRM tem de ser o dele: o cadastro recusa outro.</p>
          </div>
          <div class="grid grid-cols-1 md:grid-cols-6 gap-3">
            <div class="md:col-span-3">
              <label class="label" for="cv-nome">Nome</label>
              <input id="cv-nome" v-model="formConvite.nome" class="input" maxlength="200" />
            </div>
            <div class="md:col-span-2">
              <label class="label" for="cv-crm">CRM</label>
              <input id="cv-crm" v-model="formConvite.crm" class="input" inputmode="numeric" maxlength="20" />
            </div>
            <div>
              <label class="label" for="cv-uf">UF</label>
              <input id="cv-uf" v-model="formConvite.crmUf" v-mask="'uf'" class="input uppercase" maxlength="2" />
            </div>
            <div class="md:col-span-2">
              <label class="label" for="cv-cel">Celular (WhatsApp)</label>
              <input id="cv-cel" v-model="formConvite.celular" v-mask="'telefone'" type="tel" class="input" />
            </div>
            <div class="md:col-span-3">
              <label class="label" for="cv-email">E-mail (opcional)</label>
              <input id="cv-email" v-model="formConvite.email" type="email" class="input" />
            </div>
            <div>
              <label class="label" for="cv-dias">Vale por</label>
              <select id="cv-dias" v-model.number="formConvite.validadeDias" class="input">
                <option :value="7">7 dias</option>
                <option :value="14">14 dias</option>
                <option :value="30">30 dias</option>
              </select>
            </div>
          </div>
          <button type="submit" class="btn-primary" :disabled="criandoConvite">{{ criandoConvite ? 'Gerando…' : 'Gerar convite' }}</button>
        </form>

        <div v-if="linkCriado?.link" class="card p-5 space-y-3 border-bula-300">
          <p class="text-[14px] text-slate-800">Link de <strong>{{ linkCriado.nome }}</strong>. Copie agora: ele não aparece de novo.</p>
          <p class="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 text-[13px] font-mono break-all select-all">{{ linkCriado.link }}</p>
          <div class="flex flex-wrap gap-2">
            <a v-if="linkCriado.whatsapp" :href="linkCriado.whatsapp" target="_blank" rel="noopener" class="btn-primary">Abrir no WhatsApp</a>
            <button type="button" class="btn-secondary" @click="copiar(linkCriado.link!)">Copiar link</button>
            <button type="button" class="btn-ghost" @click="linkCriado = null">Fechar</button>
          </div>
        </div>

        <div v-if="!convites.length" class="card p-8 text-center text-sm text-slate-500">Nenhum convite ainda.</div>
        <div v-else class="card overflow-hidden">
          <table class="w-full text-sm">
            <thead class="bg-slate-50 text-left text-[12.5px] text-slate-500">
              <tr>
                <th class="px-4 py-2.5 font-semibold">Médico</th>
                <th class="px-4 py-2.5 font-semibold hidden md:table-cell">Celular</th>
                <th class="px-4 py-2.5 font-semibold hidden md:table-cell">Abriu</th>
                <th class="px-4 py-2.5 font-semibold">Situação</th>
                <th class="px-4 py-2.5" />
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              <tr v-for="c in convites" :key="c.id">
                <td class="px-4 py-3">
                  <p class="font-bold text-slate-900">{{ c.nome }}</p>
                  <p class="text-[12.5px] text-slate-500">CRM {{ c.crm }}/{{ c.crmUf }} · enviado {{ formatDateBR(c.enviadoEm || c.criadoEm) }}</p>
                </td>
                <td class="px-4 py-3 text-slate-700 hidden md:table-cell">{{ c.celular ? maskPhone(c.celular) : '-' }}</td>
                <td class="px-4 py-3 text-slate-700 hidden md:table-cell">{{ c.abertoEm ? formatDateTimeBR(c.abertoEm) : 'não abriu' }}</td>
                <td class="px-4 py-3">
                  <span class="badge" :class="COR_CONVITE[c.situacao]">{{ ROTULO_CONVITE[c.situacao] }}</span>
                  <span v-if="c.medicoStatus" class="block mt-1 text-[12px] text-slate-500">na rede: {{ ROTULO_STATUS[c.medicoStatus] }}</span>
                </td>
                <td class="px-4 py-3 text-right">
                  <button v-if="c.situacao !== 'usado'" type="button" class="text-[13px] font-semibold text-bula-600" @click="novoLink(c)">Novo link</button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <!-- Preços -->
      <section v-if="aba === 'precos'" class="space-y-4">
        <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div v-for="mod in (['video', 'escrita'] as const)" :key="mod" class="card p-5">
            <p class="text-[12.5px] font-semibold uppercase tracking-wide text-slate-500">{{ mod === 'video' ? 'Vídeo' : 'Escrita' }}</p>
            <template v-if="vigentes?.[mod]">
              <p class="mt-1 text-2xl font-extrabold text-marinho-900">{{ reais(vigentes[mod]!.totalCentavos) }}</p>
              <p class="text-[13px] text-slate-600">
                Honorário {{ reais(vigentes[mod]!.honorarioCentavos) }} + taxa {{ reais(vigentes[mod]!.taxaCentavos) }} · desde {{ formatDateTimeBR(vigentes[mod]!.vigenteDesde) }}
              </p>
            </template>
            <p v-else class="mt-1 text-[14px] text-amber-800">Sem preço vigente.</p>
          </div>
        </div>

        <form class="card p-5 space-y-4" @submit.prevent="salvarPreco">
          <div>
            <h2 class="section-title">Novo preço</h2>
            <p class="mt-1 text-[13px] text-slate-500">
              Honorário é 100% do médico. A taxa é da plataforma e aparece separada para o paciente. Pedido já criado mantém o preço com que foi criado.
            </p>
          </div>
          <div class="grid grid-cols-1 md:grid-cols-4 gap-3">
            <div>
              <label class="label" for="pr-mod">Modalidade</label>
              <select id="pr-mod" v-model="formPreco.modalidade" class="input">
                <option value="video">Vídeo</option>
                <option value="escrita">Escrita</option>
              </select>
            </div>
            <div>
              <label class="label" for="pr-hon">Honorário (R$)</label>
              <CampoNumero id="pr-hon" v-model="formPreco.honorario" :casas="2" :inteiros="4" moeda class="input" placeholder="32,00" />
            </div>
            <div>
              <label class="label" for="pr-taxa">Taxa (R$)</label>
              <CampoNumero id="pr-taxa" v-model="formPreco.taxa" :casas="2" :inteiros="4" moeda class="input" placeholder="7,90" />
            </div>
            <div>
              <label class="label" for="pr-desde">Vale a partir de</label>
              <input id="pr-desde" v-model="formPreco.desde" type="datetime-local" class="input" />
            </div>
          </div>
          <div class="flex flex-wrap items-center gap-3">
            <button type="submit" class="btn-primary" :disabled="salvandoPreco">{{ salvandoPreco ? 'Salvando…' : 'Salvar preço' }}</button>
            <span v-if="totalNovo != null" class="text-[13.5px] text-slate-600">Paciente paga {{ reais(totalNovo) }}{{ formPreco.desde ? '' : ', a partir de agora' }}.</span>
          </div>
        </form>

        <div v-if="historico.length" class="card overflow-hidden">
          <table class="w-full text-sm">
            <thead class="bg-slate-50 text-left text-[12.5px] text-slate-500">
              <tr>
                <th class="px-4 py-2.5 font-semibold">Desde</th>
                <th class="px-4 py-2.5 font-semibold">Modalidade</th>
                <th class="px-4 py-2.5 font-semibold">Honorário</th>
                <th class="px-4 py-2.5 font-semibold">Taxa</th>
                <th class="px-4 py-2.5 font-semibold">Total</th>
                <th class="px-4 py-2.5 font-semibold hidden md:table-cell">Por</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              <tr v-for="p in historico" :key="p.id">
                <td class="px-4 py-2.5 text-slate-700">
                  {{ formatDateTimeBR(p.vigenteDesde) }}
                  <span v-if="p.futuro" class="badge bg-bula-50 text-bula-700 ml-1">agendado</span>
                </td>
                <td class="px-4 py-2.5 text-slate-700">{{ p.modalidade === 'video' ? 'Vídeo' : 'Escrita' }}</td>
                <td class="px-4 py-2.5 text-slate-700">{{ reais(p.honorarioCentavos) }}</td>
                <td class="px-4 py-2.5 text-slate-700">{{ reais(p.taxaCentavos) }}</td>
                <td class="px-4 py-2.5 font-bold text-slate-900">{{ reais(p.totalCentavos) }}</td>
                <td class="px-4 py-2.5 text-slate-500 hidden md:table-cell">{{ p.criadoPor || '-' }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <!-- Regras e Efí -->
      <section v-if="aba === 'regras'" class="space-y-4">
        <form v-if="config" class="card p-5 space-y-5" @submit.prevent="salvarConfig">
          <h2 class="section-title">Regras de operação</h2>
          <label class="flex items-start gap-3 rounded-xl border border-slate-200 p-4 cursor-pointer">
            <input v-model="config.pixValidacaoAtiva" type="checkbox" class="w-5 h-5 mt-0.5 shrink-0 accent-bula-600" />
            <span>
              <span class="block text-[14.5px] font-bold text-slate-900">Conferir a chave Pix com R$ 0,01</span>
              <span class="block text-[13px] text-slate-600 mt-0.5">Cada conferência é um envio de Pix pela Efí (tarifa de envio). Sem a Efí configurada, não liga.</span>
            </span>
          </label>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label class="flex items-start gap-3 rounded-xl border border-slate-200 p-4 cursor-pointer">
              <input v-model="config.videoAberto" type="checkbox" class="w-5 h-5 mt-0.5 shrink-0 accent-bula-600" data-config-video />
              <span>
                <span class="block text-[14.5px] font-bold text-slate-900">Consulta por vídeo aberta ao paciente</span>
                <span class="block text-[13px] text-slate-600 mt-0.5">Desligada, o paciente não consegue pedir vídeo e o botão some do bula.</span>
              </span>
            </label>
            <label class="flex items-start gap-3 rounded-xl border border-slate-200 p-4 cursor-pointer">
              <input v-model="config.escritaAberta" type="checkbox" class="w-5 h-5 mt-0.5 shrink-0 accent-bula-600" data-config-escrita />
              <span>
                <span class="block text-[14.5px] font-bold text-slate-900">Consulta por escrito aberta ao paciente</span>
                <span class="block text-[13px] text-slate-600 mt-0.5">Fechada no lançamento: o atendimento por escrito ainda não tem tela de resposta.</span>
              </span>
            </label>
          </div>
          <div>
            <label class="label" for="rg-repasse">Repasse do honorário</label>
            <select id="rg-repasse" v-model="config.modoRepassePadrao" class="input max-w-xs">
              <option value="imediato">Logo depois de cada atendimento</option>
              <option value="semanal">Uma vez por semana</option>
              <option value="mensal">Uma vez por mês</option>
            </select>
          </div>
          <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div v-for="c in CAMPOS" :key="c.k">
              <label class="label" :for="`rg-${c.k}`">{{ c.rotulo }}</label>
              <div class="flex items-center gap-2">
                <input
                  :id="`rg-${c.k}`"
                  v-model.number="(config as any)[c.k]"
                  type="number"
                  :min="limites[c.k]?.[0]"
                  :max="limites[c.k]?.[1]"
                  class="input w-28"
                />
                <span class="text-[13px] text-slate-500">{{ c.unidade }} ({{ limites[c.k]?.[0] }} a {{ limites[c.k]?.[1] }})</span>
              </div>
              <p class="mt-1 text-[12.5px] text-slate-500">{{ c.dica }}</p>
            </div>
          </div>
          <button type="submit" class="btn-primary" :disabled="salvandoConfig">{{ salvandoConfig ? 'Salvando…' : 'Salvar regras' }}</button>
        </form>

        <div v-if="efi" class="card p-5 space-y-3">
          <div class="flex flex-wrap items-center gap-2">
            <h2 class="section-title">Efí (envio de Pix)</h2>
            <span class="badge" :class="efi.configurada ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-800'">
              {{ efi.configurada ? 'configurada' : 'não configurada' }}
            </span>
            <span class="badge bg-slate-100 text-slate-700">{{ efi.ambiente }}</span>
          </div>
          <ul class="text-[13.5px] text-slate-700 space-y-1">
            <li>Credencial: {{ efi.temCredencial ? 'presente' : 'falta (EFI_CLIENT_ID e EFI_CLIENT_SECRET)' }}</li>
            <li>Certificado: {{ efi.temCertificado ? 'presente' : 'falta (EFI_CERTIFICADO)' }}</li>
            <li>Chave pagadora: {{ efi.chavePagadora || 'falta (EFI_CHAVE_PAGADORA)' }}</li>
          </ul>
          <p class="text-[12.5px] text-slate-500">Os valores ficam no Secrets Manager (med-bula/efi). Esta tela só mostra se estão presentes.</p>
          <div v-if="efi.teste" class="rounded-xl border px-4 py-3 text-sm" :class="efi.teste.ok ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-red-50 border-red-200 text-red-700'">
            {{ efi.teste.mensagem }}
          </div>
          <button type="button" class="btn-secondary" :disabled="testandoEfi || !efi.configurada" @click="testarEfi">
            {{ testandoEfi ? 'Testando…' : 'Testar conexão' }}
          </button>
        </div>
      </section>
    </div>

    <!-- Detalhe do médico -->
    <Modal :open="!!detalhe" :title="detalhe?.nome" :subtitle="detalhe ? `CRM ${detalhe.crm}/${detalhe.crmUf} · ${detalhe.email}` : ''" size="lg" @close="detalhe = null">
      <div v-if="detalhe" class="px-4 sm:px-6 py-5 space-y-6">
        <div class="flex flex-wrap items-center gap-2">
          <span class="badge" :class="COR_STATUS[detalhe.status]">{{ ROTULO_STATUS[detalhe.status] }}</span>
          <span class="badge bg-slate-100 text-slate-700">{{ detalhe.plano === 'consultorio' ? 'Assinante Consultório' : 'Só a rede' }}</span>
          <span v-if="!detalhe.usuarioAtivo" class="badge bg-red-50 text-red-700">usuário desativado</span>
          <span v-if="detalhe.convite" class="text-[12.5px] text-slate-500">convite de {{ formatDateBR(detalhe.convite.criadoEm) }}</span>
        </div>

        <p v-if="detalhe.pausaMotivo" class="rounded-xl bg-orange-50 border border-orange-200 px-4 py-3 text-sm text-orange-900">
          Pausa ({{ ROTULO_ATOR[detalhe.pausaOrigem || ''] || detalhe.pausaOrigem }}): {{ detalhe.pausaMotivo }}
        </p>
        <p v-if="detalhe.removidoMotivo && detalhe.status === 'removido'" class="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">
          Removido: {{ detalhe.removidoMotivo }}
        </p>

        <dl class="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3 text-[13.5px]">
          <div><dt class="text-slate-500">CPF</dt><dd class="font-semibold text-slate-900">{{ detalhe.cpfMascarado || 'sem CPF' }}</dd></div>
          <div><dt class="text-slate-500">Celular</dt><dd class="font-semibold text-slate-900">{{ detalhe.celular ? maskPhone(detalhe.celular) : '-' }}</dd></div>
          <div>
            <dt class="text-slate-500">Especialidade</dt>
            <dd class="font-semibold text-slate-900">
              {{ detalhe.generalista ? 'Generalista' : detalhe.especialidades.map((e) => e.nome + (e.rqe ? ` (RQE ${e.rqe})` : '')).join(', ') || '-' }}
            </dd>
          </div>
          <div>
            <dt class="text-slate-500">Atende</dt>
            <dd class="font-semibold text-slate-900">{{ [detalhe.aceitaVideo ? 'vídeo' : '', detalhe.aceitaEscrita ? 'escrita' : ''].filter(Boolean).join(' e ') || 'nada' }}</dd>
          </div>
          <div>
            <dt class="text-slate-500">Recebe pedidos</dt>
            <dd class="font-semibold" :class="detalhe.recebimento.recebendoAgora ? 'text-emerald-700' : 'text-slate-900'" data-detalhe-recebe>
              {{ !detalhe.recebimento.ligado ? (detalhe.recebimento.desligadoMotivo === 'faltou_video' ? 'desligado (não entrou no vídeo)' : 'desligado pelo médico') : detalhe.recebimento.modo === 'sempre' ? 'o dia todo' : resumoHorarios(detalhe.recebimento.horarios) }}
              <span class="block text-[12.5px] font-normal text-slate-500">{{ motivoCurto(detalhe.recebimento) }}</span>
            </dd>
          </div>
          <div>
            <dt class="text-slate-500">Termos</dt>
            <dd class="font-semibold" :class="detalhe.termosAtuais ? 'text-slate-900' : 'text-amber-700'">
              {{ detalhe.termosAceitosEm ? `versão ${detalhe.termosVersao}, ${formatDateBR(detalhe.termosAceitosEm)}` : 'não aceitos' }}{{ detalhe.termosAceitosEm && !detalhe.termosAtuais ? ' (antiga)' : '' }}
            </dd>
          </div>
          <div>
            <dt class="text-slate-500">VIDaaS</dt>
            <dd class="font-semibold text-slate-900">{{ detalhe.usouVidaas ? 'já assinou no med.bula' : 'ainda não assinou' }}</dd>
          </div>
        </dl>

        <div v-if="detalhe.pendencias.length" class="rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-900">
          Falta: {{ detalhe.pendencias.map((p) => p.texto).join(' ') }}
        </div>

        <!-- CRM -->
        <div class="rounded-xl border border-slate-200 p-4 space-y-3">
          <h3 class="text-[14px] font-bold text-slate-900">CRM</h3>
          <p v-if="detalhe.crmVerificado" class="text-[13.5px] text-emerald-700">
            Verificado em {{ formatDateTimeBR(detalhe.crmVerificadoEm) }} ({{ detalhe.crmVerificacaoFonte }}){{ detalhe.crmVerificacaoObs ? `: ${detalhe.crmVerificacaoObs}` : '' }}
          </p>
          <template v-else>
            <p class="text-[13.5px] text-amber-800">Sem verificação. A aprovação exige o CRM verificado.</p>
            <div class="flex flex-wrap items-end gap-2">
              <button v-if="detalhe.cfmConfigurado" type="button" class="btn-secondary" :disabled="!!decidindo" @click="verificarCrm('cfm')">Conferir no CFM</button>
              <div class="flex-1 min-w-[220px]">
                <label class="label" for="obs-crm">Conferido à mão</label>
                <input id="obs-crm" v-model="obsCrm" class="input" placeholder="Portal do CFM: situação regular" maxlength="300" />
              </div>
              <button type="button" class="btn-secondary" :disabled="!!decidindo" @click="verificarCrm('manual')">Marcar verificado</button>
            </div>
          </template>
        </div>

        <!-- Pix -->
        <div class="rounded-xl border border-slate-200 p-4 space-y-3">
          <h3 class="text-[14px] font-bold text-slate-900">Chave Pix</h3>
          <p class="text-[13.5px] text-slate-700">
            <template v-if="detalhe.chaves.vigente">Recebe em {{ detalhe.chaves.vigente.tipoRotulo }} {{ detalhe.chaves.vigente.chave }} (titular {{ detalhe.chaves.vigente.titularDoc || '?' }}).</template>
            <template v-else>Sem chave conferida.</template>
            <template v-if="detalhe.chaves.proxima"> Troca para {{ detalhe.chaves.proxima.chave }} em {{ formatDateTimeBR(detalhe.chaves.proxima.vigenteDesde) }}.</template>
          </p>
          <div v-if="detalhe.validacoes.length" class="overflow-x-auto">
            <table class="w-full text-[12.5px]">
              <thead class="text-left text-slate-500">
                <tr>
                  <th class="py-1.5 pr-3 font-semibold">Enviado</th>
                  <th class="py-1.5 pr-3 font-semibold">Situação</th>
                  <th class="py-1.5 pr-3 font-semibold">Recebedor no banco</th>
                  <th class="py-1.5 font-semibold">idEnvio</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-100">
                <tr v-for="v in detalhe.validacoes" :key="v.id">
                  <td class="py-1.5 pr-3 text-slate-700 whitespace-nowrap">{{ v.enviadoEm ? formatDateTimeBR(v.enviadoEm) : '-' }}</td>
                  <td class="py-1.5 pr-3" :class="v.status === 'realizado' ? 'text-emerald-700' : v.status === 'recusado' || v.status === 'nao_realizado' ? 'text-red-700' : 'text-slate-700'">
                    {{ ROTULO_VALIDACAO[v.status] || v.status }}<template v-if="v.tentativas > 1"> ({{ v.tentativas }}x)</template>
                    <span v-if="v.erro" class="block text-slate-500">{{ v.erro }}</span>
                  </td>
                  <td class="py-1.5 pr-3 text-slate-700">
                    {{ v.recebedorNome || '-' }} {{ v.recebedorDoc || '' }}
                    <span v-if="v.nomeConfere === false" class="block font-semibold text-amber-700">nome diferente do cadastro</span>
                  </td>
                  <td class="py-1.5 font-mono text-slate-500 break-all">{{ v.idEnvio }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <!-- Decisão -->
        <div v-if="acoes.length" class="rounded-xl border border-slate-200 p-4 space-y-3">
          <h3 class="text-[14px] font-bold text-slate-900">Decisão</h3>
          <div v-if="precisaMotivo">
            <label class="label" for="motivo">Motivo (o médico vê)</label>
            <textarea id="motivo" v-model="motivo" rows="2" maxlength="300" class="input" placeholder="Ex.: confirme o RQE de pediatria" />
          </div>
          <div class="flex flex-wrap gap-2">
            <button
              v-for="a in acoes"
              :key="a.acao"
              type="button"
              :class="a.primaria ? 'btn-primary' : a.perigo ? 'btn-danger' : 'btn-secondary'"
              :disabled="!!decidindo || (a.acao === 'aprovar' && !detalhe.crmVerificado)"
              :title="a.acao === 'aprovar' && !detalhe.crmVerificado ? 'Verifique o CRM antes' : undefined"
              @click="decidir(a.acao, a.motivo, a.perigo)"
            >
              {{ decidindo === a.acao ? 'Salvando…' : a.rotulo }}
            </button>
          </div>
        </div>

        <!-- Trilha -->
        <div class="space-y-2">
          <h3 class="text-[14px] font-bold text-slate-900">Histórico</h3>
          <ol class="space-y-1.5 text-[13px]">
            <li v-for="e in detalhe.eventos" :key="e.id" class="flex flex-wrap gap-x-2 text-slate-700">
              <span class="text-slate-500 whitespace-nowrap">{{ formatDateTimeBR(e.em) }}</span>
              <span>{{ e.de ? `${ROTULO_STATUS[e.de]} para ${ROTULO_STATUS[e.para]}` : `Entrou em ${ROTULO_STATUS[e.para]}` }}</span>
              <span class="text-slate-500">por {{ e.atorNome || ROTULO_ATOR[e.atorTipo] || e.atorTipo }}</span>
              <span v-if="e.motivo" class="w-full pl-0 text-slate-600">"{{ e.motivo }}"</span>
            </li>
          </ol>
        </div>
      </div>
    </Modal>
  </div>
</template>
