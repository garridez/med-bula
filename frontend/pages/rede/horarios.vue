<script setup lang="ts">
import { useRede, type EstadoRede, type FaixaHorario, type ModoRecebimento } from '~/composables/useRede'
import {
  DIAS_SEMANA,
  fusoDoNavegador,
  horaParaMinutos,
  minutosParaHora,
  nomeDoFuso,
  resumoHorarios,
  situacaoRecebimento,
} from '~/utils/horarios'

/**
 * "Definir meus horários": quando o médico recebe pedido da rede. O link vem
 * de toda oferta (painel, página do link e o botão do WhatsApp).
 */
useHead({ title: 'Meus horários na rede · med.bula', meta: [{ name: 'robots', content: 'noindex' }] })

const rede = useRede()
const aviso = useAviso()

const estado = ref<EstadoRede | null>(null)
const carregando = ref(true)
const erro = ref('')
const salvando = ref(false)

type FaixaTela = { de: string; ate: string }
const faixas = reactive<Record<number, FaixaTela[]>>({ 0: [], 1: [], 2: [], 3: [], 4: [], 5: [], 6: [] })
const fuso = ref('America/Sao_Paulo')
const mexeu = ref(false)

const recebimento = computed(() => estado.value?.medico?.recebimento ?? null)
const situacao = computed(() => (recebimento.value ? situacaoRecebimento(recebimento.value) : null))
const ativo = computed(() => estado.value?.medico?.status === 'ativo')

function preencher(lista: FaixaHorario[]) {
  for (const d of DIAS_SEMANA) faixas[d.dia] = []
  for (const f of lista) faixas[f.dia]?.push({ de: minutosParaHora(f.de), ate: minutosParaHora(f.ate) })
  mexeu.value = false
}

function aplicar(e: EstadoRede) {
  estado.value = e
  if (e.medico) preencher(e.medico.recebimento.horarios)
}

onMounted(async () => {
  fuso.value = fusoDoNavegador()
  try {
    aplicar((await rede.eu()).data)
  } catch (e: any) {
    erro.value = mensagemErro(e, 'Não foi possível carregar.')
  } finally {
    carregando.value = false
  }
})

// ---------------------------------------------------------------- edição
/**
 * Horas de 15 em 15 minutos, sempre em 24 h (o campo de hora do navegador
 * segue o idioma do aparelho e pode mostrar AM/PM). O fim vai até 24:00.
 */
const GRADE = Array.from({ length: 97 }, (_, i) => minutosParaHora(i * 15))
function opcoes(fim: boolean, atual: string) {
  const base = fim ? GRADE.slice(1) : GRADE.slice(0, -1)
  return atual && !base.includes(atual) ? [...base, atual].sort() : base
}
function adicionar(dia: number) {
  const lista = faixas[dia]
  const ultima = lista[lista.length - 1]
  if (!ultima) lista.push({ de: '08:00', ate: '18:00' })
  else {
    // A nova começa uma hora depois da última e vai até 2 horas depois.
    const fim = horaParaMinutos(ultima.ate, true) ?? 1080
    const de = Math.min(1380, fim + 60)
    lista.push({ de: minutosParaHora(de), ate: minutosParaHora(Math.min(1440, de + 120)) })
  }
  mexeu.value = true
}
function remover(dia: number, i: number) {
  faixas[dia].splice(i, 1)
  mexeu.value = true
}
function alternarDia(dia: number) {
  if (faixas[dia].length) faixas[dia] = []
  else faixas[dia] = [{ de: '08:00', ate: '18:00' }]
  mexeu.value = true
}
function copiar(de: number, para: number[]) {
  for (const d of para) faixas[d] = faixas[de].map((f) => ({ ...f }))
  mexeu.value = true
}
const DIAS_UTEIS = [1, 2, 3, 4, 5]
const TODOS = [0, 1, 2, 3, 4, 5, 6]

/** Faixas da tela em minutos, com o problema de cada dia (para mostrar no lugar). */
const conferido = computed(() => {
  const lista: FaixaHorario[] = []
  const problemas: Record<number, string> = {}
  for (const d of DIAS_SEMANA) {
    const doDia: FaixaHorario[] = []
    for (const f of faixas[d.dia]) {
      const de = horaParaMinutos(f.de)
      const ate = horaParaMinutos(f.ate, true)
      if (de == null || ate == null) {
        problemas[d.dia] = 'Preencha as horas.'
        continue
      }
      if (de >= ate) {
        problemas[d.dia] = 'A hora de início tem de ser antes da hora de fim.'
        continue
      }
      doDia.push({ dia: d.dia, de, ate })
    }
    doDia.sort((a, b) => a.de - b.de)
    for (let i = 1; i < doDia.length; i++) {
      if (doDia[i].de < doDia[i - 1].ate) problemas[d.dia] = 'Duas faixas se sobrepõem. Elas vão ser juntadas numa só ao salvar.'
    }
    lista.push(...doDia)
  }
  const bloqueia = Object.values(problemas).some((p) => !p.includes('juntadas'))
  return { lista, problemas, bloqueia }
})
const totalHoras = computed(() => {
  const min = conferido.value.lista.reduce((t, f) => t + (f.ate - f.de), 0)
  return Math.round((min / 60) * 10) / 10
})

// ---------------------------------------------------------------- salvar
async function enviar(body: { ligado?: boolean; modo?: ModoRecebimento; horarios?: FaixaHorario[]; fuso?: string }, ok: string) {
  if (salvando.value) return
  salvando.value = true
  try {
    aplicar((await rede.recebimento(body)).data)
    aviso.sucesso(ok)
  } catch (e: any) {
    aviso.erro(mensagemErro(e))
  } finally {
    salvando.value = false
  }
}
async function salvarHorarios() {
  if (conferido.value.bloqueia) return
  if (!conferido.value.lista.length) {
    aviso.erro('Marque pelo menos um dia com horário.')
    return
  }
  await enviar(
    { modo: 'horarios', horarios: conferido.value.lista, fuso: fuso.value, ...(recebimento.value?.ligado ? {} : { ligado: true }) },
    'Horários salvos. Você recebe pedidos só nesses horários.'
  )
}
async function oDiaTodo() {
  await enviar({ modo: 'sempre', ...(recebimento.value?.ligado ? {} : { ligado: true }) }, 'Agora você recebe pedidos o dia todo.')
}
async function alternarLigado() {
  const ligar = !recebimento.value?.ligado
  await enviar({ ligado: ligar }, ligar ? 'Pronto: você voltou a receber pedidos.' : 'Você não recebe mais pedidos até ligar de novo.')
}
</script>

<template>
  <div class="px-4 py-5 sm:p-6 lg:p-8">
    <div class="max-w-3xl mx-auto space-y-5">
      <div>
        <NuxtLink to="/rede" class="text-[13px] font-semibold text-slate-500 hover:text-slate-800">Pacientes do bula</NuxtLink>
        <h1 class="page-title mt-1">Meus horários</h1>
        <p class="text-sm text-slate-500 mt-0.5">Quando você quer receber pedidos de consulta dos pacientes do bula.</p>
      </div>

      <div v-if="carregando" class="py-20 text-center text-sm text-slate-500">Carregando…</div>
      <p v-else-if="erro" class="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700" role="alert">{{ erro }}</p>

      <section v-else-if="!estado?.medico" class="card p-5 sm:p-6 space-y-3">
        <p class="text-[14.5px] text-slate-600">Você ainda não participa da rede de atendimento do bula.</p>
        <NuxtLink to="/rede" class="btn-primary h-11 inline-flex items-center">Quero participar</NuxtLink>
      </section>

      <template v-else-if="recebimento">
        <!-- Situação e liga/desliga -->
        <section class="card p-5 sm:p-6 space-y-4" data-horarios-situacao>
          <div class="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
            <div class="min-w-0 flex-1">
              <h2 class="text-lg font-extrabold text-marinho-900 flex items-center gap-2">
                <span
                  v-if="ativo"
                  class="w-2.5 h-2.5 rounded-full shrink-0"
                  :class="situacao?.ok ? 'bg-emerald-500' : 'bg-slate-300'"
                  aria-hidden="true"
                />
                {{ ativo ? situacao?.titulo : 'Sua participação ainda não está ativa' }}
              </h2>
              <p class="mt-1 text-[14px] leading-relaxed text-slate-600" data-horarios-texto>
                {{ ativo ? situacao?.texto : 'Você pode deixar os horários prontos. Eles passam a valer quando a participação estiver ativa.' }}
              </p>
            </div>
            <label class="flex items-center gap-2.5 cursor-pointer select-none shrink-0">
              <span class="text-[13.5px] font-semibold text-slate-700">Receber pedidos</span>
              <button
                type="button"
                role="switch"
                :aria-checked="recebimento.ligado"
                aria-label="Receber pedidos"
                class="relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-60"
                :class="recebimento.ligado ? 'bg-emerald-600' : 'bg-slate-300'"
                :disabled="salvando"
                data-horarios-ligado
                @click="alternarLigado"
              >
                <span class="inline-block h-5 w-5 rounded-full bg-white shadow transition-transform" :class="recebimento.ligado ? 'translate-x-[22px]' : 'translate-x-0.5'" />
              </button>
            </label>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2" role="radiogroup" aria-label="Quando receber">
            <button
              type="button"
              role="radio"
              :aria-checked="recebimento.modo === 'sempre'"
              class="text-left rounded-xl border p-3.5 transition-colors disabled:opacity-60"
              :class="recebimento.modo === 'sempre' ? 'border-bula-600 bg-bula-50/60 ring-1 ring-bula-600' : 'border-slate-200 hover:border-slate-300'"
              :disabled="salvando"
              data-horarios-modo="sempre"
              @click="recebimento.modo !== 'sempre' && oDiaTodo()"
            >
              <span class="block text-[14.5px] font-bold text-slate-900">O dia todo</span>
              <span class="block text-[13px] text-slate-600 mt-0.5">Qualquer hora, todos os dias, inclusive de madrugada.</span>
            </button>
            <div
              role="radio"
              :aria-checked="recebimento.modo === 'horarios'"
              class="rounded-xl border p-3.5"
              :class="recebimento.modo === 'horarios' ? 'border-bula-600 bg-bula-50/60 ring-1 ring-bula-600' : 'border-slate-200'"
              data-horarios-modo="horarios"
            >
              <span class="block text-[14.5px] font-bold text-slate-900">Nos meus horários</span>
              <span class="block text-[13px] text-slate-600 mt-0.5">
                {{ recebimento.modo === 'horarios' && recebimento.horarios.length ? resumoHorarios(recebimento.horarios) : 'Marque abaixo e salve.' }}
              </span>
            </div>
          </div>
        </section>

        <!-- Editor da semana -->
        <section class="card p-5 sm:p-6 space-y-4" data-horarios-editor>
          <div class="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 class="section-title">Dias e horas</h2>
              <p class="mt-1 text-[13px] text-slate-500">
                Horário de {{ nomeDoFuso(fuso) }}. Para atravessar a meia-noite, termine às 24:00 e comece às 00:00 no dia seguinte.
              </p>
            </div>
            <div class="flex flex-wrap gap-2">
              <button type="button" class="btn-ghost h-9 text-[13px]" :disabled="!faixas[1].length" data-copiar-uteis @click="copiar(1, DIAS_UTEIS)">
                Copiar segunda para os dias úteis
              </button>
              <button type="button" class="btn-ghost h-9 text-[13px]" :disabled="!faixas[1].length" @click="copiar(1, TODOS)">Copiar para todos</button>
            </div>
          </div>

          <ul class="divide-y divide-slate-100 rounded-xl border border-slate-200">
            <li v-for="d in DIAS_SEMANA" :key="d.dia" class="p-3 sm:p-4" :data-dia="d.dia">
              <div class="flex flex-col sm:flex-row sm:items-start gap-2 sm:gap-3">
                <label class="flex items-center gap-2.5 sm:w-28 shrink-0 sm:pt-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    class="w-5 h-5 accent-bula-600"
                    :checked="faixas[d.dia].length > 0"
                    :data-dia-marcado="d.dia"
                    @change="alternarDia(d.dia)"
                  />
                  <span class="text-[14.5px] font-semibold text-slate-900">{{ d.nome }}</span>
                </label>
                <div class="flex-1 min-w-0 space-y-2">
                  <p v-if="!faixas[d.dia].length" class="sm:pt-2 text-[13.5px] text-slate-400">Não recebe</p>
                  <div v-for="(f, i) in faixas[d.dia]" :key="i" class="flex flex-wrap items-center gap-2" data-faixa>
                    <label class="sr-only" :for="`de-${d.dia}-${i}`">Início</label>
                    <select :id="`de-${d.dia}-${i}`" v-model="f.de" class="input !w-[104px] tabular-nums" @change="mexeu = true">
                      <option v-for="h in opcoes(false, f.de)" :key="h" :value="h">{{ h }}</option>
                    </select>
                    <span class="text-[13.5px] text-slate-500">às</span>
                    <label class="sr-only" :for="`ate-${d.dia}-${i}`">Fim</label>
                    <select :id="`ate-${d.dia}-${i}`" v-model="f.ate" class="input !w-[104px] tabular-nums" @change="mexeu = true">
                      <option v-for="h in opcoes(true, f.ate)" :key="h" :value="h">{{ h }}</option>
                    </select>
                    <button type="button" class="text-[13px] font-semibold text-slate-500 hover:text-red-700 px-1" :aria-label="`Tirar faixa de ${d.nome}`" @click="remover(d.dia, i)">
                      Tirar
                    </button>
                  </div>
                  <button v-if="faixas[d.dia].length && faixas[d.dia].length < 6" type="button" class="text-[13px] font-semibold text-bula-700 hover:text-bula-800" @click="adicionar(d.dia)">
                    Adicionar outra faixa
                  </button>
                  <p v-if="conferido.problemas[d.dia]" class="text-[13px]" :class="conferido.problemas[d.dia].includes('juntadas') ? 'text-amber-800' : 'text-red-700'" role="alert">
                    {{ conferido.problemas[d.dia] }}
                  </p>
                </div>
              </div>
            </li>
          </ul>

          <div class="flex flex-wrap items-center gap-3">
            <button
              type="button"
              class="btn-primary h-11"
              :disabled="salvando || conferido.bloqueia || !conferido.lista.length"
              data-salvar-horarios
              @click="salvarHorarios"
            >
              {{ salvando ? 'Salvando…' : recebimento.modo === 'horarios' ? 'Salvar horários' : 'Salvar e receber só nesses horários' }}
            </button>
            <span class="text-[13px] text-slate-500 tabular-nums">
              {{ conferido.lista.length ? `${totalHoras} h por semana` : 'Nenhum horário marcado' }}<template v-if="mexeu"> · alterações não salvas</template>
            </span>
          </div>
        </section>
      </template>
    </div>
  </div>
</template>
