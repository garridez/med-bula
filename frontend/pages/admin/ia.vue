<script setup lang="ts">
import { useAdmin, type AdminIa, type AdminIaUso } from '~/composables/useAdmin'
import { mensagemErro } from '~/utils/erros'

/**
 * Painel do dono: como a consulta é ouvida e quanto isso está custando.
 * Os interruptores valem na hora, para as escutas que começarem a partir daí.
 * Nenhum dado clínico aparece aqui: só minutos e contagens.
 */
definePageMeta({ layout: 'default' })

const adminApi = useAdmin()
const aviso = useAviso()
const dados = ref<AdminIa | null>(null)
const carregando = ref(true)
const erro = ref('')
const salvando = ref(false)

async function carregar() {
  erro.value = ''
  try {
    dados.value = (await adminApi.ia()).data
  } catch (e: any) {
    erro.value = mensagemErro(e, 'Não foi possível carregar.')
  } finally {
    carregando.value = false
  }
}
onMounted(carregar)

async function mudar(novo: Partial<AdminIa['escuta']>, mensagem: string) {
  if (!dados.value || salvando.value) return
  salvando.value = true
  try {
    dados.value.escuta = (await adminApi.updateIa(novo)).data.escuta
    aviso.sucesso(mensagem)
  } catch (e: any) {
    aviso.erro(mensagemErro(e, 'Não foi possível mudar.'))
  } finally {
    salvando.value = false
  }
}

const usd = (v: number) => `US$ ${v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const min = (v: number) => `${v.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} min`
const linhas = computed(() => {
  if (!dados.value) return []
  const u = dados.value.uso
  const linha = (rotulo: string, hoje: AdminIaUso, mes: AdminIaUso) => ({ rotulo, hoje, mes })
  return [linha('Ao vivo', u.hoje.vivo, u.dias30.vivo), linha('Por trechos', u.hoje.trechos, u.dias30.trechos)]
})
/** Quanto os mesmos minutos ao vivo dos últimos 30 dias custariam por trechos. */
const economiaSeTrechos = computed(() => {
  if (!dados.value) return 0
  const p = dados.value.precoUsdPorMinuto
  return Math.max(0, dados.value.uso.dias30.vivo.minutos * (p.vivo - p.trechos))
})
</script>

<template>
  <div class="px-4 py-5 sm:p-6 lg:p-8">
    <div class="max-w-5xl mx-auto">
      <h1 class="page-title mb-1">IA</h1>
      <p class="text-sm text-slate-600 mb-6">Como a consulta é ouvida e quanto a escuta está consumindo. As mudanças valem na hora, para as escutas que começarem a partir de agora.</p>

      <div v-if="erro" class="mb-4 p-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-sm">{{ erro }}</div>
      <div v-if="carregando" class="py-20 text-center text-slate-600 text-sm">Carregando…</div>

      <template v-else-if="dados">
        <p v-if="!dados.ia.ativa" class="mb-4 p-3 rounded-lg bg-amber-50 border border-amber-300 text-amber-900 text-sm">
          A IA está desligada neste servidor: falta a chave (IA_API_KEY). Os interruptores abaixo passam a valer quando ela for configurada.
        </p>

        <section class="card p-6 mb-5" aria-labelledby="titulo-escuta">
          <h2 id="titulo-escuta" class="section-title mb-1">Escuta da consulta</h2>
          <p class="text-[13.5px] text-slate-600 mb-4">Escolha como o microfone da sala vira texto.</p>

          <div class="grid grid-cols-1 md:grid-cols-2 gap-3" role="radiogroup" aria-label="Modo da escuta">
            <button
              type="button"
              role="radio"
              :aria-checked="dados.escuta.modo === 'vivo'"
              :disabled="salvando"
              class="text-left rounded-2xl border-2 p-4 transition-colors disabled:opacity-60"
              :class="dados.escuta.modo === 'vivo' ? 'border-marinho-900 bg-[#eef2fb]' : 'border-slate-200 bg-white hover:border-slate-400'"
              data-modo="vivo"
              @click="dados.escuta.modo !== 'vivo' && mudar({ modo: 'vivo' }, 'Escuta ao vivo ligada.')"
            >
              <span class="flex items-center justify-between gap-2">
                <span class="text-[15px] font-extrabold text-slate-900">Ao vivo</span>
                <span v-if="dados.escuta.modo === 'vivo'" class="badge bg-marinho-900 text-white">Em uso</span>
              </span>
              <span class="block mt-1 text-[13px] leading-snug text-slate-700">O texto aparece enquanto médico e paciente falam. Modelo {{ dados.ia.modeloVivo }}, {{ usd(dados.precoUsdPorMinuto.vivo * 60) }} por hora de fala.</span>
            </button>
            <button
              type="button"
              role="radio"
              :aria-checked="dados.escuta.modo === 'trechos'"
              :disabled="salvando"
              class="text-left rounded-2xl border-2 p-4 transition-colors disabled:opacity-60"
              :class="dados.escuta.modo === 'trechos' ? 'border-marinho-900 bg-[#eef2fb]' : 'border-slate-200 bg-white hover:border-slate-400'"
              data-modo="trechos"
              @click="dados.escuta.modo !== 'trechos' && mudar({ modo: 'trechos' }, 'Escuta por trechos ligada.')"
            >
              <span class="flex items-center justify-between gap-2">
                <span class="text-[15px] font-extrabold text-slate-900">Por trechos</span>
                <span v-if="dados.escuta.modo === 'trechos'" class="badge bg-marinho-900 text-white">Em uso</span>
              </span>
              <span class="block mt-1 text-[13px] leading-snug text-slate-700">O texto aparece a cada pausa da conversa, com alguns segundos de atraso. Modelo {{ dados.ia.modeloTrechos }}, {{ usd(dados.precoUsdPorMinuto.trechos * 60) }} por hora de fala.</span>
            </button>
          </div>
          <p class="mt-3 text-[12.5px] leading-snug text-slate-600">
            Se o modo ao vivo falhar no meio de uma consulta, aquela escuta segue sozinha por trechos, sem perder o que já foi entendido. Silêncio não é enviado nem cobrado em nenhum dos modos.
          </p>

          <label class="mt-5 flex items-start gap-3 cursor-pointer">
            <input
              type="checkbox"
              class="mt-0.5 h-[18px] w-[18px] shrink-0 rounded border-slate-400 text-marinho-900 focus:ring-marinho-900"
              :checked="dados.escuta.soapAoVivo"
              :disabled="salvando"
              data-soap
              @change="mudar({ soapAoVivo: !dados.escuta.soapAoVivo }, dados.escuta.soapAoVivo ? 'SOAP durante a consulta desligado.' : 'SOAP durante a consulta ligado.')"
            />
            <span>
              <span class="block text-[14px] font-bold text-slate-900">Formar o SOAP durante a consulta</span>
              <span class="block text-[13px] leading-snug text-slate-600">
                Enquanto ouve, a IA organiza o que já foi dito em S, O, A e P, no máximo uma vez a cada {{ dados.ia.parcialS }} segundos e só quando há fala nova. Desligado, o SOAP sai só quando o médico encerra a escuta. Usa o modelo {{ dados.ia.modelo }} e não gasta o teto diário de pedidos do médico.
              </span>
            </span>
          </label>

          <label class="mt-4 flex items-start gap-3 cursor-pointer">
            <input
              type="checkbox"
              class="mt-0.5 h-[18px] w-[18px] shrink-0 rounded border-slate-400 text-marinho-900 focus:ring-marinho-900"
              :checked="dados.escuta.ganchos"
              :disabled="salvando"
              data-ganchos
              @change="mudar({ ganchos: !dados.escuta.ganchos }, dados.escuta.ganchos ? 'Assuntos de conversa desligados.' : 'Assuntos de conversa ligados.')"
            />
            <span>
              <span class="block text-[14px] font-bold text-slate-900">Anotar assuntos para o médico retomar a conversa</span>
              <span class="block text-[13px] leading-snug text-slate-600">
                No fim da escuta, a IA sugere ao médico o que o paciente contou de time, lazer, trabalho, família, bicho e viagem. O servidor barra saúde, religião, política, dinheiro e conflito. Nada fica guardado sem o médico aceitar e só ele vê. Desligado, vale para todos os médicos; o que já foi anotado continua com cada um.
              </span>
            </span>
          </label>
        </section>

        <section class="card p-6" aria-labelledby="titulo-consumo">
          <h2 id="titulo-consumo" class="section-title mb-1">Consumo da escuta</h2>
          <p class="text-[13.5px] text-slate-600 mb-4">Minutos de fala enviados para transcrição. Teto por médico: {{ dados.ia.escutaMinutosDia }} minutos por dia.</p>
          <div class="overflow-x-auto">
            <table class="w-full min-w-[640px] text-[13.5px]">
              <thead>
                <tr class="text-left text-slate-600 border-b border-slate-200">
                  <th class="py-2 pr-3 font-semibold">Modo</th>
                  <th class="py-2 pr-3 font-semibold">Hoje</th>
                  <th class="py-2 pr-3 font-semibold">Custo hoje</th>
                  <th class="py-2 pr-3 font-semibold">30 dias</th>
                  <th class="py-2 pr-3 font-semibold">Custo 30 dias</th>
                  <th class="py-2 pr-3 font-semibold">Escutas</th>
                  <th class="py-2 font-semibold">Falhas</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="l in linhas" :key="l.rotulo" class="border-b border-slate-100 tabular-nums">
                  <td class="py-2.5 pr-3 font-bold text-slate-900">{{ l.rotulo }}</td>
                  <td class="py-2.5 pr-3 text-slate-800">{{ min(l.hoje.minutos) }}</td>
                  <td class="py-2.5 pr-3 text-slate-800">{{ usd(l.hoje.custoUsd) }}</td>
                  <td class="py-2.5 pr-3 text-slate-800">{{ min(l.mes.minutos) }}</td>
                  <td class="py-2.5 pr-3 text-slate-800">{{ usd(l.mes.custoUsd) }}</td>
                  <td class="py-2.5 pr-3 text-slate-800">{{ l.mes.escutas }}</td>
                  <td class="py-2.5 text-slate-800">{{ l.mes.falhas }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-if="economiaSeTrechos >= 0.01" class="mt-3 text-[13px] text-slate-700">
            Os minutos ao vivo dos últimos 30 dias custariam {{ usd(economiaSeTrechos) }} a menos por trechos.
          </p>
          <p class="mt-3 text-[12.5px] leading-snug text-slate-600">
            Custo estimado pelo preço público da OpenAI por minuto de áudio, conferido em 18/12/2026. Não inclui o modelo de texto que organiza o SOAP; a conta de verdade é a fatura da OpenAI. Organizações do SOAP feitas durante as escutas nos últimos 30 dias: {{ dados.uso.dias30.vivo.parciais + dados.uso.dias30.trechos.parciais }}.
          </p>
        </section>
      </template>
    </div>
  </div>
</template>
