<script setup lang="ts">
/**
 * "IA neste computador" na página Feito sem conexão: baixar o med.bula para
 * Windows ou, na janela dele, ligar e acompanhar a IA local
 * (claude/medbula-local-windows.md).
 */
const ia = useIaLocal()
const windows = ref(false)
const instalador = ref<{ versao: string; sha256: string; tamanho: number } | null>(null)
const semInstalador = ref(false)
const ligando = ref(false)
let relogio: ReturnType<typeof setInterval> | null = null

onMounted(async () => {
  windows.value = /Windows/i.test(navigator.userAgent)
  if (ia.temAgente.value) {
    await ia.atualizar()
    relogio = setInterval(() => {
      if (ia.conectado.value && baixando.value) void ia.atualizar()
    }, 3000)
  } else if (windows.value) {
    try {
      const r = await fetch('/baixar/med.bula-local.json', { cache: 'no-store' })
      if (r.ok) instalador.value = await r.json()
      else semInstalador.value = true
    } catch {
      semInstalador.value = true
    }
  }
})
onBeforeUnmount(() => relogio && clearInterval(relogio))

async function ligar() {
  ligando.value = true
  try {
    await ia.conectar()
  } finally {
    ligando.value = false
  }
}

const pecas = computed(() => ia.estado.value?.pecas ?? [])
const baixando = computed(() => pecas.value.some((p) => p.estado !== 'pronta'))
const feito = computed(() => pecas.value.reduce((s, p) => s + (p.feito || 0), 0))
const total = computed(() => pecas.value.reduce((s, p) => s + (p.total || 0), 0))
const gb = (n: number) => (n / 1024 ** 3).toLocaleString('pt-BR', { maximumFractionDigits: 1, minimumFractionDigits: 1 })
const mb = (n: number) => Math.round(n / 1024 ** 2)
const gbDecimal = (v: number) => v.toLocaleString('pt-BR', { maximumFractionDigits: 1 })
/** Nome curto do modelo de texto: "Gemma 4 E4B" ou "Gemma 4 E2B". */
const nomeModelo = (m: string | null | undefined) => (m ? (/E4B/i.test(m) ? 'Gemma 4 E4B' : /E2B/i.test(m) ? 'Gemma 4 E2B' : m) : '')
const modeloTexto = computed(() => nomeModelo(ia.estado.value?.texto.modelo))
const modeloDaFaixa = computed(() => nomeModelo(ia.estado.value?.texto.modeloDaFaixa))
/** Computador de 16 GB ainda baixando o modelo maior: o menor responde enquanto isso. */
const usandoMenor = computed(() => !!modeloDaFaixa.value && !!modeloTexto.value && modeloDaFaixa.value !== modeloTexto.value)
const semMemoria = computed(() => {
  const e = ia.estado.value
  if (!e) return null
  if (e.texto.semMemoria) return { tarefa: 'organizar o SOAP', ...e.texto.semMemoria }
  if (e.transcricao.semMemoria) return { tarefa: 'transcrever a escuta', ...e.transcricao.semMemoria }
  return null
})
</script>

<template>
  <div class="card p-4 sm:p-5 space-y-3" data-ia-computador>
    <div class="space-y-1">
      <p class="font-semibold text-slate-900 text-[15px]">IA neste computador</p>
      <p class="text-[14px] text-slate-600">
        Sem conexão, a escuta vira texto e o SOAP é organizado aqui mesmo: o áudio não sai do computador. Com conexão, nada muda, a IA continua sendo a do servidor.
      </p>
    </div>

    <!-- Janela aberta pelo med.bula para Windows -->
    <template v-if="ia.temAgente.value">
      <template v-if="!ia.conectado.value">
        <p v-if="ia.permissao.value === 'denied'" class="text-[14px] text-amber-800" role="alert">
          O navegador bloqueou o acesso aos apps deste computador. Clique no cadeado ao lado do endereço, em Permissões do site, e libere "Apps neste dispositivo". Depois recarregue a página.
        </p>
        <template v-else>
          <p class="text-[14px] text-slate-700">O navegador vai perguntar se o med.bula pode acessar apps neste dispositivo. Clique em Permitir.</p>
          <p v-if="ia.erro.value" class="text-[13.5px] text-amber-800" role="alert">{{ ia.erro.value }}</p>
          <button type="button" class="btn-primary" :disabled="ligando" data-ligar-ia-local @click="ligar">{{ ligando ? 'Ligando…' : 'Ligar a IA deste computador' }}</button>
        </template>
      </template>
      <template v-else-if="ia.estado.value">
        <div v-if="baixando" class="space-y-1.5" data-ia-baixando>
          <p class="text-[14px] text-slate-700">
            Baixando a IA: {{ gb(feito) }} de {{ gb(total) }} GB. Pode usar o med.bula enquanto isso; o download continua de onde parou se a internet cair.
          </p>
          <div class="h-2 rounded-full bg-slate-200 overflow-hidden" role="progressbar" :aria-valuenow="Math.round((feito / (total || 1)) * 100)" aria-valuemin="0" aria-valuemax="100">
            <div class="h-full bg-marinho-900 transition-all" :style="{ width: `${Math.round((feito / (total || 1)) * 100)}%` }" />
          </div>
        </div>
        <p v-if="ia.estado.value.erro" class="text-[13.5px] text-amber-800" role="alert">{{ ia.estado.value.erro }}</p>
        <p v-if="semMemoria" class="text-[13.5px] text-amber-800" role="alert" data-ia-sem-memoria>
          Falta memória livre para a IA {{ semMemoria.tarefa }}: ela precisa de {{ gbDecimal(semMemoria.precisaGb) }} GB livres e há {{ gbDecimal(semMemoria.livreGb) }} GB.
          Feche alguns programas. Ela tenta de novo sozinha a cada minuto; o que foi ouvido não se perde.
        </p>
        <ul class="space-y-1 text-[14px]" data-ia-pronta>
          <li class="flex gap-2">
            <span :class="ia.estado.value.transcricao.pronta ? 'text-emerald-700' : 'text-slate-500'" class="font-semibold w-28 shrink-0">{{ ia.estado.value.transcricao.pronta ? 'Pronta' : 'Preparando' }}</span>
            <span class="text-slate-700">Transcrição da escuta</span>
          </li>
          <li class="flex gap-2">
            <template v-if="ia.estado.value.perfil === 'leve'">
              <span class="font-semibold w-28 shrink-0 text-slate-500">Fora</span>
              <span class="text-slate-700">SOAP e sugestões: precisam de 8 GB de memória, e este computador tem {{ ia.estado.value.maquina.memoriaGb.toLocaleString('pt-BR') }} GB</span>
            </template>
            <template v-else>
              <span :class="ia.estado.value.texto.pronta ? 'text-emerald-700' : 'text-slate-500'" class="font-semibold w-28 shrink-0">{{ ia.estado.value.texto.pronta ? 'Pronta' : 'Preparando' }}</span>
              <span class="text-slate-700" data-ia-modelo-texto>
                SOAP e sugestões{{ modeloTexto ? `, com o ${modeloTexto}` : '' }}<template v-if="usandoMenor">, enquanto o {{ modeloDaFaixa }} (mais preciso, para 16 GB) termina de baixar</template>
              </span>
            </template>
          </li>
        </ul>
        <p class="text-[12.5px] text-slate-500">
          {{ ia.estado.value.maquina.memoriaGb.toLocaleString('pt-BR') }} GB de memória<template v-if="ia.estado.value.maquina.memoriaLivreGb !== undefined"> ({{ gbDecimal(ia.estado.value.maquina.memoriaLivreGb) }} GB livres agora)</template>, {{ ia.estado.value.maquina.nucleos }} núcleos · med.bula para Windows {{ ia.estado.value.versao }} ·
          {{ pecas.map((p) => `${p.nome} (${p.licenca})`).join(', ') }}
        </p>
      </template>
    </template>

    <!-- Navegador comum no Windows: baixar -->
    <template v-else-if="windows">
      <p v-if="semInstalador" class="text-[14px] text-slate-600">Instalador indisponível agora. Tente mais tarde.</p>
      <template v-else>
        <a href="/baixar/med.bula-local.exe" download class="btn-primary inline-flex" data-baixar-local>
          Baixar o med.bula para Windows{{ instalador ? ` (${mb(instalador.tamanho)} MB)` : '' }}
        </a>
        <ul class="text-[13.5px] text-slate-600 list-disc pl-5 space-y-0.5">
          <li>Windows 10 ou 11, 8 GB de memória e 4 GB livres no disco. A IA (3,7 GB) baixa sozinha depois de instalar.</li>
          <li>O Windows avisa que o programa não tem assinatura digital: clique em Mais informações e em Executar assim mesmo.</li>
          <li>Abra o med.bula sempre pelo ícone que ele cria. Para tirar, use Configurações, Apps, med.bula.</li>
        </ul>
        <p v-if="instalador" class="text-[11.5px] text-slate-500 break-all">Versão {{ instalador.versao }} · sha256 {{ instalador.sha256 }}</p>
      </template>
    </template>
    <p v-else class="text-[14px] text-slate-600">
      A IA neste computador é para Windows. Aqui, o modo contingência funciona sem ela: a escuta fica gravada, cifrada, e vira texto quando a conexão volta.
    </p>
  </div>
</template>
