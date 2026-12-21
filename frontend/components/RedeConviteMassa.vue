<script setup lang="ts">
import { ROTULO_FORA_DO_LOTE, useRedeAdmin, type ImportacaoConvites, type LoteConvite } from '~/composables/useRede'

/**
 * Convite em massa para a rede: a lista sai do bula (médicos verificados com
 * WhatsApp confirmado), entra aqui como um lote e o disparo usa o modelo de
 * marketing aprovado na Meta. Os números são por lote, sem nome nem telefone.
 */
const api = useRedeAdmin()
const aviso = useAviso()
const confirmar = useConfirmar()

const disponivel = ref(false)
const template = ref<string | null>(null)
const lotes = ref<LoteConvite[]>([])
const carregando = ref(true)
const importando = ref(false)
const importacao = ref<ImportacaoConvites | null>(null)
const ocupado = ref(0)
const arquivo = ref<HTMLInputElement | null>(null)

async function carregar() {
  try {
    const r = (await api.lotesDeConvite()).data
    disponivel.value = r.disponivel
    template.value = r.template
    lotes.value = r.lotes
  } catch (e: any) {
    aviso.erro(mensagemErro(e))
  } finally {
    carregando.value = false
  }
}
let relogio: ReturnType<typeof setInterval> | null = null
onMounted(async () => {
  await carregar()
  // Só consulta de novo enquanto algum lote está saindo.
  relogio = setInterval(() => {
    if (lotes.value.some((l) => l.rodando) && document.visibilityState === 'visible') void carregar()
  }, 3000)
})
onBeforeUnmount(() => relogio && clearInterval(relogio))

async function escolher(ev: Event) {
  const f = (ev.target as HTMLInputElement).files?.[0]
  if (!f) return
  if (f.size > 550_000) {
    aviso.erro('Arquivo grande demais. Envie até 2.000 médicos por vez.')
    return
  }
  importando.value = true
  importacao.value = null
  try {
    importacao.value = (await api.importarConvites(await f.text())).data
    await carregar()
  } catch (e: any) {
    aviso.erro(mensagemErro(e, 'Não foi possível ler o arquivo.'))
  } finally {
    importando.value = false
    if (arquivo.value) arquivo.value.value = ''
  }
}
const foraDoLote = computed(() =>
  Object.entries(importacao.value?.fora ?? {}).map(([k, n]) => `${n} ${ROTULO_FORA_DO_LOTE[k] ?? k}`)
)

async function disparar(l: LoteConvite) {
  const ok = await confirmar({
    titulo: `Enviar ${l.aEnviar} ${l.aEnviar === 1 ? 'convite' : 'convites'} por WhatsApp?`,
    mensagem:
      'É mensagem de marketing: a Meta cobra por conversa e conta no limite diário do número do bula. Use sempre uma lista recém-exportada do bula: ela já vem sem quem pediu para parar.',
    confirmar: 'Enviar convites',
  })
  if (!ok) return
  ocupado.value = l.lote
  try {
    const r = (await api.dispararConvites(l.lote)).data
    aviso.sucesso(`${r.naFila} ${r.naFila === 1 ? 'convite entrou' : 'convites entraram'} na fila de envio.`)
    await carregar()
  } catch (e: any) {
    aviso.erro(mensagemErro(e))
  } finally {
    ocupado.value = 0
  }
}
async function parar(l: LoteConvite) {
  ocupado.value = l.lote
  try {
    await api.pararConvites(l.lote)
    aviso.info('Envio interrompido. O que já saiu continua valendo.')
    await carregar()
  } catch (e: any) {
    aviso.erro(mensagemErro(e))
  } finally {
    ocupado.value = 0
  }
}
const pct = (n: number, de: number) => (de ? `${Math.round((n / de) * 100)}%` : '-')
</script>

<template>
  <div class="card p-5 space-y-4" data-convite-massa>
    <div>
      <h2 class="section-title">Convite em massa</h2>
      <p class="mt-1 text-[13px] text-slate-500">
        A lista vem do bula (médicos verificados, com WhatsApp confirmado). Colunas: nome, crm, uf, celular. Opcionais: email e id. Quem já tem conta, convite aberto ou pediu para não receber fica de fora.
      </p>
    </div>
    <p v-if="!carregando && !disponivel" class="rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-900">
      O envio está desligado: falta o modelo de convite aprovado na Meta (variável WHATSAPP_TEMPLATE_CONVITE). A lista já pode ser importada.
    </p>
    <div class="flex flex-wrap items-center gap-3">
      <label class="btn-secondary cursor-pointer" :class="importando ? 'opacity-60 pointer-events-none' : ''">
        {{ importando ? 'Lendo…' : 'Importar lista (CSV)' }}
        <input ref="arquivo" type="file" accept=".csv,text/csv,text/plain" class="sr-only" :disabled="importando" data-convite-arquivo @change="escolher" />
      </label>
      <span v-if="template" class="text-[12.5px] text-slate-500">Modelo: {{ template }}</span>
    </div>
    <p v-if="importacao" class="rounded-xl bg-slate-50 border border-slate-200 px-4 py-3 text-[13.5px] text-slate-800" data-convite-importacao>
      <strong>{{ importacao.criados }}</strong> de {{ importacao.linhas }} {{ importacao.linhas === 1 ? 'médico entrou' : 'médicos entraram' }}{{ importacao.lote ? ` no lote ${importacao.lote}` : '' }}.
      <span v-if="foraDoLote.length">De fora: {{ foraDoLote.join(', ') }}.</span>
    </p>

    <p v-if="!carregando && !lotes.length" class="text-[13.5px] text-slate-500">Nenhum lote ainda.</p>
    <div v-else-if="lotes.length" class="overflow-x-auto -mx-5 px-5">
      <table class="w-full text-[13.5px]">
        <thead>
          <tr class="text-left text-[12px] font-semibold text-slate-500 border-b border-slate-200">
            <th class="py-2 pr-3">Lote</th>
            <th class="py-2 px-2 text-right">Convites</th>
            <th class="py-2 px-2 text-right">Enviados</th>
            <th class="py-2 px-2 text-right">Entregues</th>
            <th class="py-2 px-2 text-right">Lidos</th>
            <th class="py-2 px-2 text-right">Abriram</th>
            <th class="py-2 px-2 text-right">Cadastraram</th>
            <th class="py-2 px-2 text-right">Recusaram</th>
            <th class="py-2 px-2 text-right">Falhas</th>
            <th class="py-2 pl-3"></th>
          </tr>
        </thead>
        <tbody class="divide-y divide-slate-100">
          <tr v-for="l in lotes" :key="l.lote" :data-lote="l.lote">
            <td class="py-2.5 pr-3 whitespace-nowrap">
              <span class="font-bold text-slate-900">{{ l.lote }}</span>
              <span class="block text-[12px] text-slate-500">{{ formatDateTimeBR(l.criadoEm) }}</span>
            </td>
            <td class="py-2.5 px-2 text-right tabular-nums">{{ l.convites }}</td>
            <td class="py-2.5 px-2 text-right tabular-nums">{{ l.enviados }}</td>
            <td class="py-2.5 px-2 text-right tabular-nums">{{ l.entregues }} <span class="text-slate-400">{{ pct(l.entregues, l.enviados) }}</span></td>
            <td class="py-2.5 px-2 text-right tabular-nums">{{ l.lidos }}</td>
            <td class="py-2.5 px-2 text-right tabular-nums">{{ l.abriram }}</td>
            <td class="py-2.5 px-2 text-right tabular-nums font-bold text-emerald-700">{{ l.cadastraram }}</td>
            <td class="py-2.5 px-2 text-right tabular-nums">{{ l.recusaram }}</td>
            <td class="py-2.5 px-2 text-right tabular-nums" :class="l.falhas ? 'text-red-700 font-bold' : ''" :title="l.erros.map((e) => `${e.total}x ${e.titulo ?? ''} (${e.codigo ?? 's/ código'})`).join('\n')">
              {{ l.falhas }}
            </td>
            <td class="py-2.5 pl-3 text-right whitespace-nowrap">
              <button v-if="l.rodando" type="button" class="btn-ghost h-9 text-red-700" :disabled="ocupado === l.lote" data-lote-parar @click="parar(l)">Parar envio</button>
              <button v-else-if="l.aEnviar" type="button" class="btn-primary h-9" :disabled="!disponivel || ocupado === l.lote" data-lote-disparar @click="disparar(l)">
                Enviar {{ l.aEnviar }}
              </button>
              <span v-else class="text-[12.5px] text-slate-500">Enviado</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-for="l in lotes.filter((x) => x.parouPor)" :key="`p${l.lote}`" class="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-[13.5px] text-red-900" role="alert" data-lote-parou>
      Lote {{ l.lote }}: {{ l.parouPor }}
    </p>
    <p class="text-[12.5px] text-slate-500">
      "Enviado" é o que a Meta aceitou. Entregue e lido chegam depois, pelo WhatsApp do bula. Erro de envio pode ser reenviado pelo botão do lote. O envio só sai entre 8h e 21h de Brasília.
    </p>
  </div>
</template>
