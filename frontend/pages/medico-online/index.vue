<script setup lang="ts">
import {
  contagem,
  PARENTESCOS,
  reaisPaciente,
  ROTULO_MODALIDADE,
  usePaciente,
  type Anexo,
  type EuPaciente,
  type Modalidade,
  type Pessoa,
  type Preco,
} from '~/composables/usePaciente'

/**
 * Médico online (consulta avulsa): o paciente que vem do bula.com.br entra
 * pelo celular e monta o pedido. Ordem: para quem, como, sinais de alarme,
 * o que sente e fotos, revisão com os termos. Só depois de enviar um médico
 * aceita, e só depois do aceite sai o Pix.
 */
definePageMeta({ layout: 'paciente' })
useHead({ title: 'Médico online · bula', meta: [{ name: 'robots', content: 'noindex' }] })

const paciente = usePaciente()
const route = useRoute()
const { apiBase } = useRuntimeConfig().public

type Passo = 'celular' | 'codigo' | 'cadastro' | 'quem' | 'modalidade' | 'alarme' | 'queixa' | 'revisao'
const passo = ref<Passo>('celular')
const ocupado = ref(false)
const erro = ref('')
const eu = ref<EuPaciente | null>(null)
const vitrine = ref<{
  precos: { video: Preco | null; escrita: Preco | null }
  disponibilidade: { video: number; escrita: number }
  /** Modalidades abertas ao paciente (no lançamento, só vídeo). */
  modalidades?: { video: boolean; escrita: boolean }
  minutosOferta: number
} | null>(null)

async function rodar(fn: () => Promise<void>, padrao = 'Não deu certo. Tente de novo.') {
  if (ocupado.value) return
  ocupado.value = true
  erro.value = ''
  try {
    await fn()
  } catch (e: any) {
    erro.value = mensagemErro(e, padrao)
  } finally {
    ocupado.value = false
  }
}

// --------------------------------------------------------------- entrada
const celular = ref('')
const celularMascarado = ref('')
const codigo = ref('')
const codigoDev = ref('')
const podeReenviarEm = ref(0)
const agora = ref(Date.now())
let relogio: ReturnType<typeof setInterval> | null = null

async function pedirCodigo() {
  await rodar(async () => {
    const r = await paciente.pedirCodigo(celular.value)
    celularMascarado.value = r.data.celular
    codigoDev.value = r.data.codigoDev ?? ''
    codigo.value = ''
    podeReenviarEm.value = Date.now() + 60_000
    passo.value = 'codigo'
  }, 'Não conseguimos enviar o código. Confira o número.')
}
async function entrar(c?: string) {
  const valor = c ?? codigo.value
  if (valor.length !== 6) return
  await rodar(async () => {
    try {
      await paciente.entrar(celular.value, valor)
    } catch (e) {
      codigo.value = ''
      throw e
    }
    await carregarConta()
  }, 'Código não aceito.')
}

// ------------------------------------------------------------------ conta
async function carregarConta() {
  const r = await paciente.eu()
  eu.value = r.data
  if (r.data.pedidoVivo) {
    await navigateTo(`/medico-online/pedido/${r.data.pedidoVivo.codigo}`)
    return
  }
  const titular = r.data.pessoas.find((p) => p.titular)
  if (!titular) {
    passo.value = 'cadastro'
    return
  }
  if (!pessoaId.value) pessoaId.value = titular.id
  passo.value = 'quem'
}

const pessoas = computed(() => eu.value?.pessoas ?? [])
const titular = computed(() => pessoas.value.find((p) => p.titular) ?? null)

// Cadastro do titular e de dependente
const form = reactive({ nome: '', nascimento: '', sexo: '' as '' | 'M' | 'F' | 'O', cpf: '', parentesco: '' as string })
function limparForm() {
  Object.assign(form, { nome: '', nascimento: '', sexo: '', cpf: '', parentesco: '' })
}
async function salvarTitular() {
  await rodar(async () => {
    const r = await paciente.criarPessoa({ nome: form.nome, nascimento: form.nascimento, sexo: form.sexo || null, cpf: form.cpf })
    pessoaId.value = r.data.id
    limparForm()
    await carregarConta()
  }, 'Não foi possível salvar os seus dados.')
}
const novoDependente = ref(false)
async function salvarDependente() {
  await rodar(async () => {
    const r = await paciente.criarPessoa({
      nome: form.nome,
      nascimento: form.nascimento,
      sexo: form.sexo || null,
      cpf: form.cpf || null,
      parentesco: (form.parentesco || null) as Pessoa['parentesco'],
    })
    novoDependente.value = false
    limparForm()
    await carregarConta()
    pessoaId.value = r.data.id
  }, 'Não foi possível salvar.')
}

// ------------------------------------------------------------------ pedido
const pessoaId = ref<number | null>(null)
const pessoa = computed(() => pessoas.value.find((p) => p.id === pessoaId.value) ?? null)
const modalidade = ref<Modalidade | null>(null)
const precos = computed(() => eu.value?.precos ?? vitrine.value?.precos ?? { video: null, escrita: null })
const disponiveis = computed(() => eu.value?.disponibilidade ?? vitrine.value?.disponibilidade ?? { video: 0, escrita: 0 })
const preco = computed(() => (modalidade.value ? precos.value[modalidade.value] : null))
const TODAS_MODALIDADES: Array<{ id: Modalidade; titulo: string; texto: string }> = [
  { id: 'video', titulo: 'Vídeo agora', texto: 'O médico chama você por vídeo, aqui no navegador, em poucos minutos.' },
  { id: 'escrita', titulo: 'Por escrito', texto: 'Você conta o caso e o médico responde por escrito, com receita se for o caso.' },
]
/** Só as modalidades abertas pelo bula. Com uma só, o passo "Como" é pulado. */
const abertas = computed(() => (eu.value as any)?.modalidades ?? vitrine.value?.modalidades ?? { video: true, escrita: true })
const MODALIDADES = computed(() => TODAS_MODALIDADES.filter((m) => abertas.value[m.id]))
const umaSo = computed(() => MODALIDADES.value.length === 1)
watch(
  MODALIDADES,
  (lista) => {
    if (lista.length === 1) modalidade.value = lista[0].id
    else if (modalidade.value && !lista.some((m) => m.id === modalidade.value)) modalidade.value = null
  },
  { immediate: true }
)

async function atualizarDisponibilidade() {
  if (!paciente.logado.value) return
  try {
    eu.value = (await paciente.eu()).data
  } catch {}
}

// Sinais de alarme
const alarmes = ref<string[]>([])
const alarme = ref<NonNullable<Awaited<ReturnType<typeof paciente.comecar>>['data']['alarme']> | null>(null)
const codigoPedido = ref('')
async function semAlarme() {
  alarmes.value = []
  await comecar()
}
async function comecar() {
  if (!pessoaId.value || !modalidade.value) return
  await rodar(async () => {
    const r = await paciente.comecar(pessoaId.value!, modalidade.value!, alarmes.value)
    if (r.data.status === 'alarme') {
      alarme.value = r.data.alarme
      return
    }
    codigoPedido.value = r.data.codigo
    queixa.value = r.data.queixa ?? queixa.value
    fotos.value = r.data.anexos
    await carregarMiniaturas()
    passo.value = 'queixa'
  })
}

// O que sente + fotos
const queixa = ref('')
const fotos = ref<Anexo[]>([])
const miniaturas = ref<Record<number, string>>({})
const enviandoFoto = ref(false)
const inputFoto = ref<HTMLInputElement | null>(null)
async function carregarMiniaturas() {
  for (const f of fotos.value) {
    if (!miniaturas.value[f.id]) {
      try {
        miniaturas.value[f.id] = await paciente.verFoto(f.id)
      } catch {}
    }
  }
}
async function escolherFotos(e: Event) {
  const lista = Array.from((e.target as HTMLInputElement).files ?? [])
  ;(e.target as HTMLInputElement).value = ''
  const max = eu.value?.regras.maxFotos ?? 8
  enviandoFoto.value = true
  erro.value = ''
  try {
    for (const arq of lista) {
      if (fotos.value.length >= max) {
        erro.value = `Até ${max} fotos por pedido.`
        break
      }
      if (arq.size > (eu.value?.regras.maxFotoMb ?? 10) * 1024 * 1024) {
        erro.value = `A foto ${arq.name} passa de ${eu.value?.regras.maxFotoMb ?? 10} MB.`
        continue
      }
      try {
        const r = await paciente.foto(codigoPedido.value, arq)
        fotos.value.push(r.data)
        miniaturas.value[r.data.id] = URL.createObjectURL(arq)
      } catch (x: any) {
        erro.value = mensagemErro(x, 'A foto não foi enviada.')
      }
    }
  } finally {
    enviandoFoto.value = false
  }
}
async function tirarFoto(f: Anexo) {
  await rodar(async () => {
    await paciente.apagarFoto(codigoPedido.value, f.id)
    fotos.value = fotos.value.filter((x) => x.id !== f.id)
  })
}
const queixaOk = computed(() => queixa.value.trim().length >= 10)
async function irParaRevisao() {
  await rodar(async () => {
    await paciente.queixa(codigoPedido.value, queixa.value)
    aceitos.value = []
    passo.value = 'revisao'
  })
}

// Revisão e envio
const aceitos = ref<string[]>([])
const todosAceitos = computed(() => (eu.value?.consentimentos.itens ?? []).every((c) => aceitos.value.includes(c.tipo)))
const semMedico = ref(false)
async function enviar() {
  if (!eu.value) return
  semMedico.value = false
  await rodar(async () => {
    try {
      const r = await paciente.enviar(codigoPedido.value, aceitos.value, eu.value!.consentimentos.versao)
      await navigateTo(`/medico-online/pedido/${r.data.codigo}`)
    } catch (e: any) {
      const code = e?.data?.code
      if (code === 'SEM_MEDICO_AGORA') {
        semMedico.value = true
        await atualizarDisponibilidade()
        return
      }
      if (code === 'TERMOS_NOVOS') {
        await atualizarDisponibilidade()
        aceitos.value = []
      }
      if (code === 'PEDIDO_EM_ANDAMENTO') {
        await carregarConta()
        return
      }
      throw e
    }
  }, 'O pedido não foi enviado.')
}

// ------------------------------------------------------------- navegação
const PASSOS_PEDIDO = computed<Passo[]>(() =>
  umaSo.value ? ['quem', 'alarme', 'queixa', 'revisao'] : ['quem', 'modalidade', 'alarme', 'queixa', 'revisao']
)
const numeroPasso = computed(() => PASSOS_PEDIDO.value.indexOf(passo.value) + 1)
function voltar() {
  erro.value = ''
  semMedico.value = false
  const i = PASSOS_PEDIDO.value.indexOf(passo.value)
  if (i > 0) passo.value = PASSOS_PEDIDO.value[i - 1]
  if (passo.value === 'modalidade') atualizarDisponibilidade()
}
function irPara(p: Passo) {
  erro.value = ''
  // Uma modalidade só: não há o que escolher.
  if (p === 'modalidade' && umaSo.value) p = 'alarme'
  passo.value = p
  if (p === 'modalidade' || umaSo.value) atualizarDisponibilidade()
}
function recomecar() {
  alarme.value = null
  alarmes.value = []
  passo.value = 'quem'
}

watch(passo, () => {
  if (import.meta.client) window.scrollTo({ top: 0 })
})

onMounted(async () => {
  paciente.guardarOrigem(route.query as Record<string, any>)
  relogio = setInterval(() => (agora.value = Date.now()), 1000)
  try {
    vitrine.value = (await $fetch<{ data: any }>(`${apiBase}/api/public/medico-online`)).data
  } catch {}
  if (paciente.logado.value) {
    try {
      await carregarConta()
    } catch {
      passo.value = 'celular'
    }
  }
})
onBeforeUnmount(() => {
  if (relogio) clearInterval(relogio)
  for (const u of Object.values(miniaturas.value)) URL.revokeObjectURL(u)
})

const segundosReenvio = computed(() => Math.max(0, Math.ceil((podeReenviarEm.value - agora.value) / 1000)))
const menorVideo = computed(() => precos.value.video?.totalCentavos ?? null)
void contagem
</script>

<template>
  <div class="space-y-5">
    <!-- Entrada -->
    <template v-if="passo === 'celular' || passo === 'codigo'">
      <div class="space-y-2">
        <h1 class="text-[26px] leading-tight font-extrabold text-marinho-900">Fale com um médico agora</h1>
        <p class="text-[15px] text-slate-600">
          {{ umaSo ? (modalidade === 'video' ? 'Por vídeo' : 'Por escrito') : 'Por vídeo ou por escrito' }}, com médico de CRM ativo.
          <template v-if="menorVideo">Vídeo por {{ reaisPaciente(menorVideo) }}, pago por Pix só depois que um médico aceitar.</template>
        </p>
        <p v-if="vitrine" class="flex items-center gap-2 text-[13.5px] font-semibold" :class="vitrine.disponibilidade.video + vitrine.disponibilidade.escrita > 0 ? 'text-emerald-700' : 'text-slate-500'">
          <span class="w-2 h-2 rounded-full" :class="vitrine.disponibilidade.video + vitrine.disponibilidade.escrita > 0 ? 'bg-emerald-500' : 'bg-slate-300'" />
          {{
            vitrine.disponibilidade.video + vitrine.disponibilidade.escrita > 0
              ? 'Há médicos disponíveis agora'
              : 'Nenhum médico disponível neste momento'
          }}
        </p>
      </div>

      <form v-if="passo === 'celular'" class="card p-5 space-y-4" @submit.prevent="pedirCodigo">
        <div>
          <label for="pc-celular" class="label">Seu celular com WhatsApp</label>
          <input id="pc-celular" v-model="celular" v-mask="'telefone'" type="tel" inputmode="numeric" autocomplete="tel-national" class="input" placeholder="(31) 99999-9999" required />
          <p class="text-[12.5px] text-slate-500 mt-1.5">Mandamos um código de 6 números pelo WhatsApp. Sem senha.</p>
        </div>
        <p v-if="erro" class="text-sm text-red-700" role="alert">{{ erro }}</p>
        <button type="submit" class="btn-primary w-full h-12" :disabled="ocupado">{{ ocupado ? 'Enviando…' : 'Receber código no WhatsApp' }}</button>
      </form>

      <form v-else class="card p-5 space-y-4" @submit.prevent="entrar()">
        <div class="space-y-1">
          <p class="text-[15px] font-bold text-slate-900">Digite o código</p>
          <p class="text-[13.5px] text-slate-600">Enviamos para {{ celularMascarado }} no WhatsApp. Vale por 10 minutos.</p>
        </div>
        <OtpInput v-model="codigo" :length="6" :disabled="ocupado" :error="!!erro" @complete="entrar" />
        <p v-if="codigoDev" class="text-[12.5px] text-amber-800 bg-amber-50 rounded-lg px-3 py-2">Ambiente de teste: o código é {{ codigoDev }}.</p>
        <p v-if="erro" class="text-sm text-red-700" role="alert">{{ erro }}</p>
        <button type="submit" class="btn-primary w-full h-12" :disabled="ocupado || codigo.length !== 6">{{ ocupado ? 'Conferindo…' : 'Entrar' }}</button>
        <div class="flex items-center justify-between text-[13px]">
          <button type="button" class="font-semibold text-slate-500 hover:text-slate-800" @click="irPara('celular')">Trocar número</button>
          <button type="button" class="font-semibold text-bula-600 disabled:text-slate-400" :disabled="segundosReenvio > 0 || ocupado" @click="pedirCodigo">
            {{ segundosReenvio > 0 ? `Reenviar em ${segundosReenvio}s` : 'Reenviar código' }}
          </button>
        </div>
      </form>
    </template>

    <!-- Cadastro do titular -->
    <template v-else-if="passo === 'cadastro'">
      <div class="space-y-1">
        <h1 class="text-[22px] font-extrabold text-marinho-900">Seus dados</h1>
        <p class="text-[14px] text-slate-600">De quem paga. O CPF vai no Pix e no recibo. Se a consulta for para um filho, você inclui ele no próximo passo.</p>
      </div>
      <form class="card p-5 space-y-4" @submit.prevent="salvarTitular">
        <div>
          <label for="t-nome" class="label">Nome completo</label>
          <input id="t-nome" v-model="form.nome" type="text" autocomplete="name" class="input" required />
        </div>
        <div class="grid grid-cols-2 gap-3">
          <div>
            <label for="t-nasc" class="label">Nascimento</label>
            <input id="t-nasc" v-model="form.nascimento" type="date" class="input" required />
          </div>
          <div>
            <label for="t-sexo" class="label">Sexo</label>
            <select id="t-sexo" v-model="form.sexo" class="input">
              <option value="">Não informar</option>
              <option value="F">Feminino</option>
              <option value="M">Masculino</option>
              <option value="O">Outro</option>
            </select>
          </div>
        </div>
        <div>
          <label for="t-cpf" class="label">CPF</label>
          <input id="t-cpf" v-model="form.cpf" v-mask="'cpf'" type="text" inputmode="numeric" class="input" required />
        </div>
        <p v-if="erro" class="text-sm text-red-700" role="alert">{{ erro }}</p>
        <button type="submit" class="btn-primary w-full h-12" :disabled="ocupado">Continuar</button>
      </form>
    </template>

    <!-- Pedido -->
    <template v-else-if="eu">
      <div v-if="!alarme" class="flex items-center justify-between gap-3">
        <button v-if="numeroPasso > 1" type="button" class="text-[13.5px] font-semibold text-slate-500 hover:text-slate-800" @click="voltar">Voltar</button>
        <span v-else />
        <span class="text-[12.5px] font-semibold text-slate-500">Passo {{ numeroPasso }} de {{ PASSOS_PEDIDO.length }}</span>
      </div>

      <!-- Alarme: encerra aqui -->
      <section v-if="alarme" class="card p-5 space-y-4 border-red-200" role="alert">
        <div class="flex items-start gap-3">
          <span class="w-10 h-10 rounded-full bg-red-100 text-red-700 flex items-center justify-center shrink-0">
            <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 9v4m0 4h.01" /><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" /></svg>
          </span>
          <div class="space-y-1">
            <h1 class="text-[20px] font-extrabold text-red-800">{{ alarme.titulo }}</h1>
            <p class="text-[15px] text-slate-800">{{ alarme.texto }}</p>
          </div>
        </div>
        <p v-if="alarme.autolesao" class="rounded-xl bg-red-50 px-4 py-3 text-[15px] font-semibold text-red-900">{{ alarme.autolesao }}</p>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <a href="tel:192" class="btn-danger h-12 inline-flex items-center justify-center">Ligar 192 (SAMU)</a>
          <a v-if="alarme.autolesao" href="tel:188" class="btn-secondary h-12 inline-flex items-center justify-center">Ligar 188 (CVV)</a>
        </div>
        <button type="button" class="text-[13px] font-semibold text-slate-500 hover:text-slate-800" @click="recomecar">Marquei errado, voltar</button>
      </section>

      <!-- 1. Para quem -->
      <section v-else-if="passo === 'quem'" class="space-y-4">
        <h1 class="text-[22px] font-extrabold text-marinho-900">Para quem é a consulta?</h1>
        <div class="space-y-2" role="radiogroup" aria-label="Para quem é a consulta">
          <button
            v-for="p in pessoas"
            :key="p.id"
            type="button"
            role="radio"
            :aria-checked="pessoaId === p.id"
            class="w-full card px-4 py-3.5 flex items-center justify-between gap-3 text-left"
            :class="pessoaId === p.id ? 'border-bula-500 ring-2 ring-bula-100' : ''"
            @click="pessoaId = p.id"
          >
            <span class="min-w-0">
              <span class="block text-[15px] font-bold text-slate-900 truncate">{{ p.titular ? `Para mim (${p.nome.split(' ')[0]})` : p.nome }}</span>
              <span class="block text-[13px] text-slate-500">{{ p.idade }} anos{{ p.titular ? '' : ` · ${PARENTESCOS.find((x) => x.valor === p.parentesco)?.rotulo ?? ''}` }}</span>
            </span>
            <span class="w-5 h-5 rounded-full border-2 shrink-0" :class="pessoaId === p.id ? 'border-bula-500 bg-bula-500 shadow-[inset_0_0_0_3px_white]' : 'border-slate-300'" />
          </button>
        </div>

        <button v-if="!novoDependente" type="button" class="text-[14px] font-bold text-bula-600" @click="novoDependente = true; limparForm()">+ Outra pessoa (filho, cônjuge, pai ou mãe)</button>
        <form v-else class="card p-5 space-y-4" @submit.prevent="salvarDependente">
          <p class="text-[15px] font-bold text-slate-900">Quem vai ser atendido</p>
          <div>
            <label for="d-nome" class="label">Nome completo</label>
            <input id="d-nome" v-model="form.nome" type="text" class="input" required />
          </div>
          <div class="grid grid-cols-2 gap-3">
            <div>
              <label for="d-nasc" class="label">Nascimento</label>
              <input id="d-nasc" v-model="form.nascimento" type="date" class="input" required />
            </div>
            <div>
              <label for="d-par" class="label">Parentesco</label>
              <select id="d-par" v-model="form.parentesco" class="input" required>
                <option value="" disabled>Escolha</option>
                <option v-for="p in PARENTESCOS" :key="p.valor!" :value="p.valor">{{ p.rotulo }}</option>
              </select>
            </div>
          </div>
          <div class="grid grid-cols-2 gap-3">
            <div>
              <label for="d-sexo" class="label">Sexo</label>
              <select id="d-sexo" v-model="form.sexo" class="input">
                <option value="">Não informar</option>
                <option value="F">Feminino</option>
                <option value="M">Masculino</option>
                <option value="O">Outro</option>
              </select>
            </div>
            <div>
              <label for="d-cpf" class="label">CPF (opcional)</label>
              <input id="d-cpf" v-model="form.cpf" v-mask="'cpf'" type="text" inputmode="numeric" class="input" />
            </div>
          </div>
          <p v-if="erro" class="text-sm text-red-700" role="alert">{{ erro }}</p>
          <div class="flex gap-2">
            <button type="submit" class="btn-primary flex-1 h-11" :disabled="ocupado">Salvar</button>
            <button type="button" class="btn-secondary h-11" @click="novoDependente = false">Cancelar</button>
          </div>
        </form>

        <p v-if="umaSo && modalidade && disponiveis[modalidade] === 0" class="rounded-xl bg-slate-100 px-4 py-3 text-[13.5px] text-slate-700" data-sem-medico-agora>
          {{ precos[modalidade] ? 'Nenhum médico disponível neste momento. Tente de novo em alguns minutos.' : 'O atendimento ainda não está aberto.' }}
          Em caso de urgência, ligue 192 ou vá ao pronto atendimento.
        </p>
        <button
          v-if="!novoDependente"
          type="button"
          class="btn-primary w-full h-12"
          :disabled="!pessoaId || (umaSo && !!modalidade && disponiveis[modalidade] === 0)"
          @click="irPara('modalidade')"
        >
          Continuar
        </button>
      </section>

      <!-- 2. Como -->
      <section v-else-if="passo === 'modalidade'" class="space-y-4">
        <h1 class="text-[22px] font-extrabold text-marinho-900">Como prefere ser atendido?</h1>
        <div class="space-y-2" role="radiogroup" aria-label="Modalidade">
          <button
            v-for="m in MODALIDADES"
            :key="m.id"
            type="button"
            role="radio"
            :aria-checked="modalidade === m.id"
            :disabled="!precos[m.id] || disponiveis[m.id] === 0"
            class="w-full card px-4 py-4 text-left space-y-1.5 disabled:opacity-60"
            :class="modalidade === m.id ? 'border-bula-500 ring-2 ring-bula-100' : ''"
            @click="modalidade = m.id"
          >
            <span class="flex items-center justify-between gap-3">
              <span class="text-[16px] font-extrabold text-slate-900">{{ m.titulo }}</span>
              <span v-if="precos[m.id]" class="text-[16px] font-extrabold text-marinho-900 whitespace-nowrap">{{ reaisPaciente(precos[m.id]!.totalCentavos) }}</span>
            </span>
            <span class="block text-[13.5px] text-slate-600">{{ m.texto }}</span>
            <span class="block text-[12.5px] font-semibold" :class="disponiveis[m.id] > 0 ? 'text-emerald-700' : 'text-slate-500'">
              {{ !precos[m.id] ? 'Ainda não disponível' : disponiveis[m.id] > 0 ? 'Médicos disponíveis agora' : 'Sem médico disponível agora' }}
            </span>
          </button>
        </div>
        <p class="text-[13px] text-slate-500">Nada é cobrado agora. O Pix só aparece quando um médico aceitar o seu pedido.</p>
        <button type="button" class="btn-primary w-full h-12" :disabled="!modalidade || disponiveis[modalidade] === 0" @click="irPara('alarme')">Continuar</button>
      </section>

      <!-- 3. Sinais de alarme -->
      <section v-else-if="passo === 'alarme'" class="space-y-4">
        <div class="space-y-1">
          <h1 class="text-[22px] font-extrabold text-marinho-900">{{ pessoa?.titular ? 'Você tem' : `${pessoa?.nome.split(' ')[0]} tem` }} algum destes agora?</h1>
          <p class="text-[14px] text-slate-600">Estes sinais pedem atendimento presencial com urgência, não consulta online.</p>
        </div>
        <div class="card divide-y divide-slate-100">
          <label v-for="a in eu.alarmes.itens" :key="a.codigo" class="flex items-start gap-3 px-4 py-3 cursor-pointer">
            <input v-model="alarmes" type="checkbox" :value="a.codigo" class="mt-0.5 w-5 h-5 shrink-0 accent-red-700" />
            <span class="text-[14.5px] text-slate-800">{{ a.texto }}</span>
          </label>
        </div>
        <p v-if="erro" class="text-sm text-red-700" role="alert">{{ erro }}</p>
        <button v-if="alarmes.length" type="button" class="btn-danger w-full h-12" :disabled="ocupado" @click="comecar">Tenho um destes</button>
        <button v-else type="button" class="btn-primary w-full h-12" :disabled="ocupado" @click="semAlarme">Não tenho nenhum destes</button>
      </section>

      <!-- 4. O que sente -->
      <section v-else-if="passo === 'queixa'" class="space-y-4">
        <h1 class="text-[22px] font-extrabold text-marinho-900">O que {{ pessoa?.titular ? 'você está' : `${pessoa?.nome.split(' ')[0]} está` }} sentindo?</h1>
        <div class="card p-5 space-y-4">
          <div>
            <label for="q-texto" class="label">Conte para o médico</label>
            <textarea
              id="q-texto"
              v-model="queixa"
              rows="6"
              maxlength="4000"
              class="input min-h-[150px] py-2.5"
              placeholder="O que sente, desde quando, remédios que usa, alergias."
            />
            <p class="text-[12.5px] mt-1" :class="queixaOk ? 'text-slate-500' : 'text-amber-800'">
              {{ queixaOk ? 'Só o médico que aceitar o pedido lê isto.' : 'Escreva pelo menos uma frase.' }}
            </p>
          </div>
          <div class="space-y-2">
            <p class="label mb-0">Fotos (opcional)</p>
            <p class="text-[12.5px] text-slate-500">Da pele, da garganta, de um exame ou de uma receita. Até {{ eu.regras.maxFotos }}. Tiramos a localização e os dados do aparelho antes de guardar.</p>
            <div class="flex flex-wrap gap-2">
              <div v-for="f in fotos" :key="f.id" class="relative w-20 h-20 rounded-xl overflow-hidden bg-slate-100 border border-slate-200">
                <img v-if="miniaturas[f.id]" :src="miniaturas[f.id]" alt="Foto anexada" class="w-full h-full object-cover" />
                <button type="button" class="absolute top-1 right-1 w-6 h-6 rounded-full bg-white/90 text-slate-700 text-[13px] font-bold shadow" aria-label="Tirar foto" @click="tirarFoto(f)">×</button>
              </div>
              <button
                v-if="fotos.length < eu.regras.maxFotos"
                type="button"
                class="w-20 h-20 rounded-xl border-2 border-dashed border-slate-300 text-slate-500 text-[12px] font-semibold flex flex-col items-center justify-center gap-1 hover:border-bula-400 hover:text-bula-600"
                :disabled="enviandoFoto"
                @click="inputFoto?.click()"
              >
                <span class="text-[20px] leading-none">+</span>
                {{ enviandoFoto ? 'Enviando' : 'Foto' }}
              </button>
            </div>
            <input ref="inputFoto" type="file" accept="image/jpeg,image/png,image/webp" multiple class="hidden" @change="escolherFotos" />
          </div>
        </div>
        <p v-if="erro" class="text-sm text-red-700" role="alert">{{ erro }}</p>
        <button type="button" class="btn-primary w-full h-12" :disabled="ocupado || !queixaOk || enviandoFoto" @click="irParaRevisao">Continuar</button>
      </section>

      <!-- 5. Revisão -->
      <section v-else-if="passo === 'revisao'" class="space-y-4">
        <h1 class="text-[22px] font-extrabold text-marinho-900">Confira e envie</h1>
        <div class="card p-5 space-y-3 text-[14.5px]">
          <div class="flex justify-between gap-3"><span class="text-slate-500">Para</span><span class="font-semibold text-right">{{ pessoa?.nome }}</span></div>
          <div class="flex justify-between gap-3"><span class="text-slate-500">Como</span><span class="font-semibold">{{ modalidade ? ROTULO_MODALIDADE[modalidade] : '' }}</span></div>
          <div class="flex justify-between gap-3"><span class="text-slate-500">Fotos</span><span class="font-semibold">{{ fotos.length || 'nenhuma' }}</span></div>
          <div v-if="preco" class="border-t border-slate-100 pt-3 space-y-1.5">
            <div class="flex justify-between gap-3"><span class="text-slate-600">Honorário do médico</span><span>{{ reaisPaciente(preco.honorarioCentavos) }}</span></div>
            <div class="flex justify-between gap-3"><span class="text-slate-600">Taxa de serviço</span><span>{{ reaisPaciente(preco.taxaCentavos) }}</span></div>
            <div class="flex justify-between gap-3 text-[16px] font-extrabold text-marinho-900"><span>Total no Pix</span><span>{{ reaisPaciente(preco.totalCentavos) }}</span></div>
          </div>
        </div>

        <div class="card divide-y divide-slate-100">
          <label v-for="c in eu.consentimentos.itens" :key="c.tipo" class="flex items-start gap-3 px-4 py-3.5 cursor-pointer">
            <input v-model="aceitos" type="checkbox" :value="c.tipo" class="mt-0.5 w-5 h-5 shrink-0 accent-[#c62828]" />
            <span class="space-y-0.5">
              <span class="block text-[14.5px] font-bold text-slate-900">{{ c.titulo }}</span>
              <span class="block text-[13.5px] leading-relaxed text-slate-600">{{ c.texto }}</span>
            </span>
          </label>
        </div>

        <div v-if="semMedico" class="rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-[14px] text-amber-900 space-y-2" role="alert">
          <p>{{ umaSo ? 'Os médicos ficaram ocupados agora.' : 'Os médicos desta modalidade ficaram ocupados agora.' }} Nada foi cobrado e o seu pedido continua salvo.</p>
          <div class="flex flex-wrap gap-2">
            <button type="button" class="btn-secondary h-10" :disabled="ocupado" @click="enviar">Tentar de novo</button>
            <button v-if="!umaSo" type="button" class="btn-ghost h-10" @click="irPara('modalidade')">Trocar a modalidade</button>
          </div>
        </div>
        <p v-if="erro" class="text-sm text-red-700" role="alert">{{ erro }}</p>
        <button type="button" class="btn-primary w-full h-12" :disabled="ocupado || !todosAceitos" @click="enviar">
          {{ ocupado ? 'Enviando…' : 'Enviar e procurar médico' }}
        </button>
        <p class="text-[12.5px] text-slate-500 text-center">O pedido vai para os médicos disponíveis. O primeiro que aceitar atende.</p>
      </section>
    </template>
  </div>
</template>
