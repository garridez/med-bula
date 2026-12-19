<script setup lang="ts">
const route = useRoute()
const { apiBase } = useRuntimeConfig().public

definePageMeta({ layout: false })

// Documento com nome do paciente: nunca indexar nem guardar em cache de busca.
useHead({
  title: 'Documento médico · med.bula',
  meta: [{ name: 'robots', content: 'noindex, nofollow, noarchive' }],
})

const token = computed(() => route.params.token as string)
/** ?baixa=1 = veio do QR do PDF (farmácia / laboratório / empresa) */
const isBaixa = computed(() => route.query.baixa === '1')

interface DispensingMeta {
  actorType: 'pharmacy' | 'lab' | 'employer'
  actor: string
  cnpjLabel: string
  nameLabel: string
  actionLabel: string
  description: string
}

const meta = ref<{
  type: string
  typeLabel: string
  status: string
  patientName: string
  patientCpf: string | null
  phoneHint: string
  assinado: boolean
  doctorName: string | null
  dispensing: DispensingMeta
  priorDispensings: number
} | null>(null)
const loading = ref(true)
const errorLoad = ref<string | null>(null)

// Fluxo paciente (OTP)
const otp = ref('')
const verifying = ref(false)
const otpError = ref<string | null>(null)

// Fluxo farmácia/lab/empresa (CNPJ)
const cnpj = ref('')
const pharmacyName = ref('')
const dispensing = ref(false)
const cnpjError = ref<string | null>(null)
const dispensedInfo = ref<{ cnpjFormatted: string } | null>(null)

// PDF compartilhado
const pdfPath = ref<string | null>(null)
const verified = ref(false)

/*
 | O PDF aparece como imagens (components/PdfPaginas.vue, pdf.js), não em
 | <iframe>. O iframe falhava em três lugares: no navegador interno do
 | WhatsApp (não mostra PDF dentro da página), no Safari do iPhone (só a 1ª
 | página) e com o X-Frame-Options: SAMEORIGIN que o Cloudflare põe na API.
 | O link do PDF (pdfPath) é https e leva a chave curta `k` (30 min), então
 | pode ir para a barra de endereço sem expor o código do paciente.
 */
const pdfFalhou = ref(false)
const pdfPronto = ref(false)
const visualizador = ref<{ recarregar: () => void } | null>(null)

/**
 * Navegador interno de app (WhatsApp, Instagram, Facebook): não imprime e não
 * abre PDF em outra aba. No iPhone ele não traz "Safari/" no user agent; no
 * Android traz "wv". Mesmo critério que a página do VIDaaS usa.
 */
const navegadorInterno = computed(() => {
  if (!import.meta.client) return false
  const ua = navigator.userAgent
  const ios = /iPhone|iPad|iPod/i.test(ua)
  return (
    (ios && !/Safari\//.test(ua)) ||
    (/Android/i.test(ua) && /\bwv\b/.test(ua)) ||
    /WhatsApp|Instagram|FBAN|FBAV|FB_IAB|Line\//i.test(ua)
  )
})

/** No navegador comum baixa o arquivo; no interno abre o PDF na própria tela. */
const linkPdf = computed(() => {
  const u = pdfPath.value
  if (!u) return null
  return navegadorInterno.value ? u : `${u}${u.includes('?') ? '&' : '?'}baixar=1`
})

watch(pdfPath, () => {
  pdfFalhou.value = false
  pdfPronto.value = false
})

async function loadMeta() {
  loading.value = true
  errorLoad.value = null
  try {
    const res = await $fetch<{ data: any }>(`${apiBase}/api/public/r/${token.value}`)
    meta.value = res.data
  } catch (e: any) {
    errorLoad.value =
      e?.data?.error || 'Este link não está mais disponível.'
  } finally {
    loading.value = false
  }
}

async function onOtpComplete(code: string) {
  if (verifying.value) return
  verifying.value = true
  otpError.value = null
  try {
    const res = await $fetch<{ data: { ok: boolean; pdfUrl: string } }>(
      `${apiBase}/api/public/r/${token.value}/verify`,
      { method: 'POST', body: { otp: code } }
    )
    pdfPath.value = `${apiBase}${res.data.pdfUrl}`
    verified.value = true
  } catch (e: any) {
    otpError.value = e?.data?.error || 'Código incorreto.'
    otp.value = ''
  } finally {
    verifying.value = false
  }
}

async function onDispense() {
  if (dispensing.value) return
  cnpjError.value = null
  if (!cnpj.value || cnpj.value.replace(/[^0-9A-Za-z]/g, '').length < 14) {
    cnpjError.value = 'Digite o CNPJ completo (14 caracteres).'
    return
  }
  dispensing.value = true
  try {
    const res = await $fetch<{
      data: { ok: boolean; dispensingId: string; cnpjFormatted: string; pdfUrl: string }
    }>(`${apiBase}/api/public/r/${token.value}/dispense`, {
      method: 'POST',
      body: { cnpj: cnpj.value, name: pharmacyName.value || null },
    })
    pdfPath.value = `${apiBase}${res.data.pdfUrl}`
    dispensedInfo.value = { cnpjFormatted: res.data.cnpjFormatted }
    verified.value = true
  } catch (e: any) {
    cnpjError.value = e?.data?.error || 'Não foi possível registrar. Tente de novo.'
  } finally {
    dispensing.value = false
  }
}


/** Imprime as páginas já desenhadas na tela (o resto da página some na impressão). */
function imprimir() {
  if (import.meta.client) window.print()
}

onMounted(loadMeta)

const titleByType = computed(() => {
  if (!meta.value) return 'Documento médico'
  return (
    {
      prescription: 'Receita médica',
      exam_request: 'Pedido de exame',
      medical_certificate: 'Atestado médico',
    } as any
  )[meta.value.type] ?? 'Documento'
})
</script>

<template>
  <div class="min-h-screen bg-slate-50 flex flex-col">
    <header class="bg-white border-b border-slate-200 px-6 py-4 print:hidden">
      <div class="max-w-3xl mx-auto flex items-center gap-3">
        <BulaLogo :height="30" />
        <span class="text-xs text-slate-500 border-l border-slate-200 pl-3">
          {{ isBaixa ? 'Registro de recebimento' : 'Documento médico' }}
        </span>
      </div>
    </header>

    <main class="flex-1 px-4 py-6 sm:py-12 print:p-0">
      <div class="max-w-md mx-auto print:max-w-none">
        <!-- Loading -->
        <div v-if="loading" class="card p-12 text-center text-slate-500">
          Carregando…
        </div>

        <!-- Erro -->
        <div v-else-if="errorLoad" class="card p-8 text-center">
          <div class="w-14 h-14 mx-auto rounded-full bg-red-100 flex items-center justify-center mb-3">
            <svg class="w-7 h-7 text-red-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
            </svg>
          </div>
          <h1 class="text-base font-semibold text-slate-900 mb-1">Link indisponível</h1>
          <p class="text-sm text-slate-600">{{ errorLoad }}</p>
        </div>

        <!-- Verificado: PDF -->
        <div v-else-if="verified && pdfPath" class="space-y-4">
          <div class="card p-4 flex items-center gap-3 print:hidden">
            <div class="w-10 h-10 rounded-full bg-emerald-100 flex items-center justify-center shrink-0">
              <svg class="w-5 h-5 text-emerald-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M5 13l4 4L19 7" />
              </svg>
            </div>
            <div class="flex-1 min-w-0">
              <div class="font-semibold text-slate-900 text-sm">{{ titleByType }}</div>
              <div class="text-xs text-slate-500 truncate">
                {{
                  dispensedInfo
                    ? `Baixa registrada · ${dispensedInfo.cnpjFormatted}`
                    : `Emitido por ${meta?.doctorName}`
                }}
              </div>
            </div>
          </div>

          <div class="card overflow-hidden print:border-0 print:shadow-none print:rounded-none">
            <PdfPaginas
              v-if="!pdfFalhou"
              ref="visualizador"
              :url="pdfPath"
              @pronto="pdfPronto = true"
              @falhou="pdfFalhou = true"
            />
            <div
              v-else
              class="flex flex-col items-center justify-center gap-2 px-6 py-10 text-center text-sm text-slate-600"
              role="status"
            >
              <p class="font-semibold text-slate-800">Não foi possível mostrar o documento aqui.</p>
              <p>Toque em <strong>Abrir o PDF</strong> para ver o arquivo.</p>
              <button type="button" class="btn-secondary mt-2" @click="pdfFalhou = false">
                Tentar de novo
              </button>
            </div>
          </div>

          <div class="grid gap-2 print:hidden" :class="navegadorInterno ? 'grid-cols-1' : 'grid-cols-2'">
            <a
              :href="linkPdf ?? undefined"
              class="btn-secondary !py-3 justify-center"
              :target="navegadorInterno ? undefined : '_blank'"
              rel="noopener"
            >
              <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                  d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
              </svg>
              {{ navegadorInterno ? 'Abrir o PDF' : 'Baixar o PDF' }}
            </a>
            <button
              v-if="!navegadorInterno"
              type="button"
              class="btn-primary !py-3"
              :disabled="!pdfPronto"
              @click="imprimir"
            >
              <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                  d="M17 17h2a2 2 0 002-2v-4a2 2 0 00-2-2H5a2 2 0 00-2 2v4a2 2 0 002 2h2m2 4h6a2 2 0 002-2v-4a2 2 0 00-2-2H9a2 2 0 00-2 2v4a2 2 0 002 2zm8-12V5a2 2 0 00-2-2H9a2 2 0 00-2 2v4h10z" />
              </svg>
              Imprimir
            </button>
          </div>
          <p
            v-if="navegadorInterno"
            class="text-xs text-slate-500 text-center px-2 print:hidden"
          >
            Para imprimir ou salvar, abra no navegador do celular: toque em
            <strong>⋯</strong> (ou no ícone de compartilhar) e escolha
            <strong>Abrir no navegador</strong>.
          </p>
        </div>

        <!-- Fluxo FARMÁCIA / LAB / EMPRESA (CNPJ) -->
        <div v-else-if="isBaixa && meta" class="space-y-5">
          <div class="card p-6 sm:p-8">
            <div class="text-center mb-5">
              <div class="w-12 h-12 mx-auto bg-bula-50 rounded-full flex items-center justify-center mb-3">
                <svg class="w-6 h-6 text-bula-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"
                    d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" />
                </svg>
              </div>
              <h1 class="text-lg font-bold text-slate-900">{{ titleByType }}</h1>
              <p class="text-sm text-slate-600 mt-1.5">
                {{ meta.dispensing.description }}
              </p>
            </div>

            <!-- Aviso se já foi dispensada antes -->
            <div
              v-if="meta.priorDispensings > 0"
              class="mb-4 p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800"
            >
              Atenção: este documento já foi registrado
              <strong>{{ meta.priorDispensings === 1 ? '1 vez' : `${meta.priorDispensings} vezes` }}</strong>
              antes.
            </div>

            <!-- Resumo do paciente -->
            <div class="mb-5 p-3 rounded-lg bg-slate-50 text-xs space-y-1">
              <div class="flex justify-between">
                <span class="text-slate-500">Paciente</span>
                <span class="font-medium text-slate-900">{{ meta.patientName }}</span>
              </div>
              <div v-if="meta.patientCpf" class="flex justify-between">
                <span class="text-slate-500">CPF</span>
                <span class="font-medium text-slate-900 font-mono">{{ meta.patientCpf }}</span>
              </div>
              <div class="flex justify-between">
                <span class="text-slate-500">Médico</span>
                <span class="font-medium text-slate-900">{{ meta.doctorName }}</span>
              </div>
            </div>

            <div class="space-y-3">
              <div>
                <label class="label">{{ meta.dispensing.cnpjLabel }}</label>
                <!-- CNPJ alfanumérico (desde 07/2026): aceita letras nas 12 primeiras posições -->
                <input
                  v-model="cnpj"
                  v-mask="'cnpj'"
                  type="text"
                  class="input font-mono uppercase"
                  placeholder="00.000.000/0000-00"
                  :disabled="dispensing"
                />
              </div>
              <div>
                <label class="label">{{ meta.dispensing.nameLabel }}</label>
                <input
                  v-model="pharmacyName"
                  type="text"
                  maxlength="200"
                  class="input"
                  placeholder="Nome / razão social"
                  :disabled="dispensing"
                />
              </div>
            </div>

            <p v-if="cnpjError" class="text-sm text-red-600 mt-3">{{ cnpjError }}</p>

            <button
              @click="onDispense"
              :disabled="dispensing"
              class="btn-primary w-full mt-5 !py-3 justify-center"
            >
              {{ dispensing ? 'Registrando…' : 'Registrar e abrir o documento' }}
            </button>
          </div>

          <p class="text-xs text-center text-slate-400 px-4">
            O registro fica gravado com o CNPJ, a data e a hora.
          </p>
        </div>

        <!-- Fluxo PACIENTE (OTP) -->
        <div v-else-if="meta" class="space-y-5">
          <div class="card p-6 sm:p-8">
            <div class="text-center mb-6">
              <div class="w-12 h-12 mx-auto bg-bula-50 rounded-full flex items-center justify-center mb-3">
                <svg class="w-6 h-6 text-bula-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"
                    d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
                </svg>
              </div>
              <h1 class="text-lg font-bold text-slate-900">{{ titleByType }}</h1>
              <p v-if="meta.assinado" class="text-sm text-slate-600 mt-1.5">
                Olá, <strong>{{ meta.patientName }}</strong>! Para abrir, digite os
                <strong>4 últimos dígitos</strong> do seu telefone {{ meta.phoneHint }}.
              </p>
              <p v-else class="text-sm text-slate-700 mt-3 p-3 rounded-xl bg-amber-50 border border-amber-200 text-left">
                O médico ainda não assinou este documento digitalmente. Se você recebeu a via impressa e
                assinada, é ela que vale. Em caso de dúvida, fale com o consultório.
              </p>
            </div>

            <OtpInput
              v-if="meta.assinado"
              v-model="otp"
              :error="!!otpError"
              :disabled="verifying"
              @complete="onOtpComplete"
            />

            <div v-if="verifying" class="text-center text-sm text-slate-500 mt-4">
              Verificando…
            </div>
            <div v-else-if="otpError" class="text-center text-sm text-red-600 mt-4">
              {{ otpError }}
            </div>
          </div>

          <p class="text-xs text-center text-slate-400 px-4">
            Você está acessando um documento médico privado. O acesso é registrado.
          </p>
        </div>
      </div>
    </main>

    <footer class="px-6 py-4 text-center text-xs text-slate-400 print:hidden">
      med.bula.com.br
    </footer>
  </div>
</template>
