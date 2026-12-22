<script setup lang="ts">
/**
 * Landing pública do med.bula (med.bula.com.br/), antes do login.
 *
 * Desenho: pacote med-bula-implementacao (dez/2026). Referência em 1440 px e
 * 414 px; estilos em assets/css/landing.css, todos com prefixo mb-.
 *
 * - Renderizada no servidor (routeRules '/' ssr: true); o resto do app é SPA.
 * - Preço vem do catálogo do admin (/admin/planos) via /api/public/plans.
 *   Item do plano terminado em "(em breve)" ganha o selo EM BREVE.
 * - Quem já entrou vai direto para o consultório; `?ver=1` mostra a landing
 *   mesmo logado (para o super_admin conferir o preço).
 * - IA e teleconsulta aparecem sem selo de "Em breve" (pedido do Diego, 16/12/2026).
 * - Ativos em public/landing (marca, médico, fundos, ilustrações, DM Sans).
 */
import { useAuthStore } from '~/stores/auth'
import { precoPartes, type Plano } from '~/composables/useLanding'

definePageMeta({ layout: false })

const auth = useAuthStore()
const route = useRoute()
const config = useRuntimeConfig()
const { apiBase } = config.public

const SITE = 'https://med.bula.com.br/'
const titulo = 'med.bula: agenda, prontuário e receita digital para consultório'
const descricao =
  'Agenda, prontuário eletrônico e prescrição digital em um só lugar. Mais tempo para ouvir seu paciente.'
/** Imagem de compartilhamento (1200 × 630), feita com as peças do hero. */
// ?v= muda quando a imagem muda: o Cloudflare e as redes sociais guardam pela URL.
const imagemOg = `${SITE}landing/og-medbula.jpg?v=2`
const imagemOgAlt = 'med.bula: seu consultório, do agendamento à receita assinada.'
useSeoMeta({
  title: titulo,
  description: descricao,
  robots: 'index, follow, max-image-preview:large',
  ogTitle: titulo,
  ogDescription: descricao,
  ogType: 'website',
  ogUrl: SITE,
  ogSiteName: 'med.bula',
  ogLocale: 'pt_BR',
  ogImage: imagemOg,
  ogImageSecureUrl: imagemOg,
  ogImageType: 'image/jpeg',
  ogImageWidth: 1200,
  ogImageHeight: 630,
  ogImageAlt: imagemOgAlt,
  twitterCard: 'summary_large_image',
  twitterTitle: titulo,
  twitterDescription: descricao,
  twitterImage: imagemOg,
  twitterImageAlt: imagemOgAlt,
  themeColor: '#061a3e',
})
useHead({
  htmlAttrs: { lang: 'pt-BR' },
  link: [
    { rel: 'canonical', href: SITE },
    { rel: 'preload', href: '/landing/fontes/dm-sans-700.woff2', as: 'font', type: 'font/woff2', crossorigin: '' },
    { rel: 'preload', href: '/landing/fontes/dm-sans-400.woff2', as: 'font', type: 'font/woff2', crossorigin: '' },
  ],
})

// ---------- Preço (catálogo do admin) ----------
// No servidor, pela rede interna do Docker (BACKEND_INTERNAL_URL); no navegador, pela URL pública.
const urlPlanos = import.meta.server
  ? `${config.backendInternalUrl}/api/public/plans`
  : `${apiBase}/api/public/plans`
const { data: planosResp } = await useFetch<{ data: Plano[] }>(urlPlanos, {
  key: 'planos-publicos',
  timeout: 5000,
  default: () => ({ data: [] as Plano[] }),
})
const planos = computed(() => planosResp.value?.data ?? [])
const umPlano = computed(() => (planos.value.length === 1 ? planos.value[0] : null))

const PERIODO: Record<Plano['period'], string> = { mensal: '/ mês', anual: '/ ano' }

/** "Teleconsulta e assistente de IA (em breve)" -> texto + selo. */
function itemPlano(f: string) {
  const m = f.match(/^(.*?)\s*\(em breve\)\s*$/i)
  return m ? { texto: m[1], emBreve: true } : { texto: f, emBreve: false }
}

// ---------- Ícones Lucide (licença em public/landing/LICENSE-lucide.txt) ----------
const ICONE = {
  seta: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
  entrar: '<path d="m10 17 5-5-5-5"/><path d="M15 12H3"/><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/>',
  menu: '<path d="M4 5h16"/><path d="M4 12h16"/><path d="M4 19h16"/>',
  fechar: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  calendarDays: '<path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/><path d="M8 14h.01"/><path d="M12 14h.01"/><path d="M16 14h.01"/><path d="M8 18h.01"/><path d="M12 18h.01"/><path d="M16 18h.01"/>',
  clipboardPlus: '<rect width="8" height="4" x="8" y="2" rx="1" ry="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M9 14h6"/><path d="M12 17v-6"/>',
  filePen: '<path d="M14.364 13.634a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506l4.013-4.009a1 1 0 0 0-3.004-3.004z"/><path d="M14.487 7.858A1 1 0 0 1 14 7V2"/><path d="M20 19.645V20a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l2.516 2.516"/><path d="M8 18h1"/>',
  video: '<path d="m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5"/><rect x="2" y="6" width="14" height="12" rx="2"/>',
  calendarRange: '<rect width="18" height="18" x="3" y="4" rx="2"/><path d="M16 2v4"/><path d="M3 10h18"/><path d="M8 2v4"/><path d="M17 14h-6"/><path d="M13 18H7"/><path d="M7 14h.01"/><path d="M17 18h.01"/>',
  clipboardList: '<rect width="8" height="4" x="8" y="2" rx="1" ry="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M12 11h4"/><path d="M12 16h4"/><path d="M8 11h.01"/><path d="M8 16h.01"/>',
  pill: '<path d="m10.5 20.5 10-10a4.95 4.95 0 1 0-7-7l-10 10a4.95 4.95 0 1 0 7 7Z"/><path d="m8.5 8.5 7 7"/>',
  wallet: '<path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1"/><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"/>',
  badgeCheck: '<path d="M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z"/><path d="m9 12 2 2 4-4"/>',
  shieldCheck: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>',
  cloudCheck: '<path d="m17 15-5.5 5.5L9 18"/><path d="M5.516 16.07A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 3.501 7.327"/>',
  stethoscope: '<path d="M11 2v2"/><path d="M5 2v2"/><path d="M5 3H4a2 2 0 0 0-2 2v4a6 6 0 0 0 12 0V5a2 2 0 0 0-2-2h-1"/><path d="M8 15a6 6 0 0 0 12 0v-3"/><circle cx="20" cy="10" r="2"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  lock: '<circle cx="12" cy="16" r="1"/><rect x="3" y="10" width="18" height="12" rx="2"/><path d="M7 10V7a5 5 0 0 1 10 0v3"/>',
}

const destaques: Array<{ icone: string; titulo: string; texto: string; emBreve?: boolean }> = [
  { icone: ICONE.calendarDays, titulo: 'Agenda integrada', texto: 'Organize consultas e retornos.' },
  { icone: ICONE.clipboardPlus, titulo: 'Prontuário eletrônico', texto: 'Acompanhe o histórico clínico.' },
  { icone: ICONE.filePen, titulo: 'Prescrição digital', texto: 'Assine e envie a receita.' },
  { icone: ICONE.video, titulo: 'Teleconsulta', texto: 'Atenda pelo prontuário.', emBreve: true },
]

const rotina = [
  // aviso: o cartão de vidro que aparece sobre a agenda quando chega a vez deste item (só desktop)
  { icone: ICONE.calendarRange, titulo: 'Agenda e recepção', texto: 'Sua secretária organiza os horários com acesso próprio.', aviso: ['Caio L. chegou', 'Recepção · check-in às 09:24'] },
  { icone: ICONE.clipboardList, titulo: 'Prontuário do paciente', texto: 'Consulte o histórico e registre a evolução clínica.', aviso: ['Prontuário de Rafael A.', 'Evolução salva às 08:52'] },
  { icone: ICONE.pill, titulo: 'Medicamentos e posologia', texto: 'Pesquise o medicamento enquanto prepara a receita.', aviso: ['Dipirona 500 mg', '1 comprimido a cada 6 horas, se dor'] },
  { icone: ICONE.wallet, titulo: 'Financeiro e convênios', texto: 'Confira recebimentos e acompanhe os pagamentos.', aviso: ['Pagamento recebido', 'Consulta particular · Pix'] },
]

const seguranca = [
  { icone: ICONE.filePen, titulo: 'Assinatura digital', texto: 'Certificado ICP-Brasil.' },
  { icone: ICONE.shieldCheck, titulo: 'Proteção de dados', texto: 'Acesso por perfil de usuário.' },
  { icone: ICONE.cloudCheck, titulo: 'Backup automático', texto: 'Cópias de segurança.' },
  { icone: ICONE.stethoscope, titulo: 'Responsável técnico', texto: 'Supervisão médica.' },
]

const perguntas = [
  {
    p: 'Preciso instalar alguma coisa?',
    r: 'Não. O med.bula funciona no navegador, no computador, no tablet ou no celular. Você entra com e-mail e senha.',
  },
  {
    p: 'Como funciona a assinatura das receitas?',
    r: 'Você assina com o seu certificado digital em nuvem, padrão ICP-Brasil. A receita chega ao paciente por link, e a farmácia confere a autenticidade e registra a dispensação.',
  },
  {
    p: 'A secretária vê o prontuário do paciente?',
    r: 'Não. Ela tem login próprio para agenda, cadastro de pacientes e recepção. Prontuário, receitas e atestados ficam só com o médico.',
  },
  {
    p: 'Existe alguma taxa por consulta?',
    r: 'Não. Você paga a assinatura do sistema e o valor das suas consultas é todo seu.',
  },
  {
    p: 'Como funciona a teleconsulta?',
    r: 'O paciente entra por um link, sem baixar aplicativo, e o atendimento fica no mesmo prontuário do presencial, com receita assinada no fim. Feita para seguir a Resolução CFM nº 2.314/2022.',
  },
  {
    p: 'A IA escuta a consulta inteira?',
    r: 'Só com a autorização do paciente. A IA transcreve a conversa e monta um rascunho em S, O, A e P. Nada entra no prontuário sem você revisar.',
  },
]

// ---------- Dados estruturados (schema.org) ----------
// Mesmo conteúdo visível na página: produto, preço do catálogo e perguntas.
const jsonLd = computed(() => {
  const ofertas = planos.value.map((p) => ({
    '@type': 'Offer',
    name: p.name,
    price: (p.priceCents / 100).toFixed(2),
    priceCurrency: 'BRL',
    url: `${SITE}#preco`,
    availability: 'https://schema.org/InStock',
    priceSpecification: {
      '@type': 'UnitPriceSpecification',
      price: (p.priceCents / 100).toFixed(2),
      priceCurrency: 'BRL',
      referenceQuantity: { '@type': 'QuantitativeValue', value: 1, unitCode: p.period === 'anual' ? 'ANN' : 'MON' },
    },
  }))
  const dados = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        '@id': `${SITE}#organizacao`,
        name: 'med.bula',
        url: SITE,
        logo: `${SITE}landing/marca.svg`,
        email: 'comercial@bula.com.br',
      },
      {
        '@type': 'WebSite',
        '@id': `${SITE}#site`,
        name: 'med.bula',
        url: SITE,
        inLanguage: 'pt-BR',
        publisher: { '@id': `${SITE}#organizacao` },
      },
      {
        '@type': 'SoftwareApplication',
        name: 'med.bula',
        url: SITE,
        description: descricao,
        image: imagemOg,
        applicationCategory: 'BusinessApplication',
        operatingSystem: 'Web',
        inLanguage: 'pt-BR',
        publisher: { '@id': `${SITE}#organizacao` },
        ...(ofertas.length ? { offers: ofertas.length === 1 ? ofertas[0] : ofertas } : {}),
      },
      {
        '@type': 'FAQPage',
        mainEntity: perguntas.map((q) => ({
          '@type': 'Question',
          name: q.p,
          acceptedAnswer: { '@type': 'Answer', text: q.r },
        })),
      },
    ],
  }
  // "<" escapado: o nome do plano vem do admin e não pode fechar o <script>.
  return JSON.stringify(dados).replace(/</g, '\\u003c')
})
useHead(() => ({
  script: [{ key: 'ld-medbula', type: 'application/ld+json', innerHTML: jsonLd.value }],
}))

const navegacao = [
  { href: '#funcionalidades', rotulo: 'Funcionalidades' },
  { href: '#teleconsulta', rotulo: 'Teleconsulta' },
  { href: '#preco', rotulo: 'Preço' },
  { href: '#duvidas', rotulo: 'Dúvidas' },
]

// ---------- Menu compacto ----------
const menuAberto = ref(false)
const botaoMenu = ref<HTMLButtonElement | null>(null)
const painelMenu = ref<HTMLElement | null>(null)

function fecharMenu(devolverFoco = false) {
  menuAberto.value = false
  if (devolverFoco) botaoMenu.value?.focus()
}
async function alternarMenu() {
  menuAberto.value = !menuAberto.value
  if (menuAberto.value) {
    await nextTick()
    painelMenu.value?.querySelector<HTMLElement>('a')?.focus()
  }
}
function aoTeclar(e: KeyboardEvent) {
  if (e.key === 'Escape' && menuAberto.value) fecharMenu(true)
}
function aoClicarFora(e: MouseEvent) {
  if (!menuAberto.value) return
  // composedPath() guarda o caminho do momento do clique, mesmo que o Vue já
  // tenha trocado o ícone do botão quando o evento chega ao document.
  const caminho = e.composedPath()
  if ((painelMenu.value && caminho.includes(painelMenu.value)) || (botaoMenu.value && caminho.includes(botaoMenu.value))) return
  fecharMenu()
}

onMounted(() => {
  if (!auth.token) auth.hydrateFromStorage()
  if (auth.isAuthenticated && !route.query.ver) {
    navigateTo(auth.homeRoute, { replace: true })
  }
  document.addEventListener('keydown', aoTeclar)
  document.addEventListener('click', aoClicarFora)
})
onBeforeUnmount(() => {
  document.removeEventListener('keydown', aoTeclar)
  document.removeEventListener('click', aoClicarFora)
})

// ---------- Contato ----------
const form = reactive({ name: '', phone: '', email: '', specialty: '', city: '', website: '' })
const planoEscolhido = ref<string | null>(null)
const enviando = ref(false)
const enviado = ref(false)
const erroForm = ref('')

function quero(plano?: Plano) {
  planoEscolhido.value = plano ? plano.name : null
}

const vazioNulo = (v: string) => (v.trim() ? v.trim() : null)

async function enviar() {
  erroForm.value = ''
  if (form.name.trim().length < 2) {
    erroForm.value = 'Informe seu nome.'
    return
  }
  if (form.phone.replace(/\D/g, '').length < 10) {
    erroForm.value = 'Informe seu WhatsApp com DDD.'
    return
  }
  enviando.value = true
  try {
    await $fetch(`${apiBase}/api/public/leads`, {
      method: 'POST',
      body: {
        name: form.name.trim(),
        phone: form.phone,
        email: vazioNulo(form.email),
        specialty: vazioNulo(form.specialty),
        city: vazioNulo(form.city),
        message: planoEscolhido.value ? `Interesse no plano ${planoEscolhido.value}` : null,
        source: typeof route.query.utm_source === 'string' ? route.query.utm_source.slice(0, 80) : null,
        website: form.website || null,
      },
    })
    enviado.value = true
  } catch (e) {
    erroForm.value = mensagemErro(e, 'Não foi possível enviar. Tente de novo.')
  } finally {
    enviando.value = false
  }
}

const ano = new Date().getFullYear()

// ---------- Movimento (abertura, paralaxe, entrada das seções) ----------
const raizLanding = ref<HTMLElement | null>(null)
useMovimento(raizLanding)
useRotinaCiclo(raizLanding)
useVidroLiquido(raizLanding)
</script>

<template>
  <div class="mb-root">
    <div ref="raizLanding" class="mb-landing">
      <!-- ================= Cabeçalho ================= -->
      <header class="mb-header">
        <div class="mb-header-row">
          <NuxtLink to="/" class="mb-brand">
            <img class="vt-marca" src="/landing/marca.svg" alt="med.bula" width="163" height="36" />
          </NuxtLink>
          <nav class="mb-nav" aria-label="Seções da página">
            <a v-for="n in navegacao" :key="n.href" :href="n.href">{{ n.rotulo }}</a>
          </nav>
          <div class="mb-header-actions">
            <NuxtLink to="/login" class="mb-login">
              <svg class="mb-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="ICONE.entrar" />
              Entrar
            </NuxtLink>
            <a href="#contato" class="mb-btn mb-btn-red mb-btn-header" @click="quero()">
              Quero conhecer
              <svg class="mb-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.15" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="ICONE.seta" />
            </a>
            <button
              ref="botaoMenu"
              type="button"
              class="mb-menu-btn"
              :aria-expanded="menuAberto ? 'true' : 'false'"
              aria-controls="mb-menu"
              :aria-label="menuAberto ? 'Fechar menu' : 'Abrir menu'"
              @click="alternarMenu"
            >
              <svg v-show="!menuAberto" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="ICONE.menu" />
              <svg v-show="menuAberto" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="ICONE.fechar" />
            </button>
          </div>
        </div>
        <div v-show="menuAberto" id="mb-menu" ref="painelMenu" class="mb-menu">
          <a v-for="n in navegacao" :key="n.href" :href="n.href" @click="fecharMenu()">{{ n.rotulo }}</a>
          <NuxtLink to="/login" class="mb-menu-login" @click="fecharMenu()">
            <svg class="mb-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="ICONE.entrar" />
            Entrar
          </NuxtLink>
        </div>
      </header>

      <main>
        <!-- ================= Abertura ================= -->
        <section class="mb-hero" aria-labelledby="mb-titulo">
          <div class="mb-hero-frame">
            <div class="mb-hero-copy">
              <p class="mb-kicker">
                <!-- path escrito aqui (e não via ICONE) por causa do pathLength: o ECG se desenha na abertura -->
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path pathLength="1" d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2" />
                </svg>
                Sistema para consultórios
              </p>
              <h1 id="mb-titulo" class="mb-title">
                <span>Seu consultório,</span>
                <span>do agendamento</span>
                <span class="mb-title-accent">à receita assinada.</span>
              </h1>
              <p class="mb-lead">
                Agenda, prontuário eletrônico e prescrição digital em<br class="mb-br-wide" />
                um só lugar. Mais tempo para ouvir seu paciente.
              </p>
              <div class="mb-hero-actions">
                <a href="#contato" class="mb-btn mb-btn-red mb-btn-hero" @click="quero()">
                  Quero conhecer
                  <svg class="mb-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.15" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="ICONE.seta" />
                </a>
                <a href="#preco" class="mb-btn mb-btn-glass">Ver preço</a>
              </div>
              <ul class="mb-perks">
                <li v-for="t in ['Sem fidelidade', 'Sem taxa por consulta']" :key="t">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="ICONE.check" />
                  {{ t }}
                </li>
              </ul>
            </div>
            <div class="mb-art" aria-hidden="true">
              <picture>
                <source type="image/webp" srcset="/landing/medico.webp" />
                <img class="mb-doctor" src="/landing/medico.png" width="1122" height="1402" alt="" fetchpriority="high" decoding="async" />
              </picture>
              <!-- Cartões de vidro: o fundo é CSS (desfoque do que está atrás); o SVG traz só o conteúdo. -->
              <div class="mb-ai mb-vidro" data-lente="30">
                <img src="/landing/ilustracoes/cartao-ia-conteudo.svg?v=1" width="200" height="128" alt="" />
              </div>
              <div class="mb-signed mb-vidro" data-lente="24">
                <img src="/landing/ilustracoes/cartao-receita-conteudo.svg?v=1" width="222" height="78" alt="" />
              </div>
            </div>
          </div>
        </section>

        <!-- ================= Destaques ================= -->
        <section class="mb-highlights" aria-label="Principais recursos">
          <ul class="mb-container mb-highlights-list">
            <li v-for="d in destaques" :key="d.titulo">
              <span class="mb-highlight-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="d.icone" />
              </span>
              <span class="mb-highlight-text">
                <span class="mb-highlight-title">
                  {{ d.titulo }}
                  <span v-if="d.emBreve" class="mb-soon mb-soon-sm">Em breve</span>
                </span>
                <span class="mb-highlight-desc">{{ d.texto }}</span>
              </span>
            </li>
          </ul>
        </section>

        <!-- ================= Rotina ================= -->
        <section id="funcionalidades" class="mb-routine" aria-labelledby="mb-rotina-titulo">
          <div class="mb-container mb-routine-grid">
            <div class="mb-routine-copy">
              <p class="mb-label">Funcionalidades</p>
              <h2 id="mb-rotina-titulo" class="mb-h2">A rotina do consultório<br class="mb-br-wide" /> em um só lugar.</h2>
              <ul class="mb-features">
                <li v-for="r in rotina" :key="r.titulo">
                  <span class="mb-feature-icon">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="r.icone" />
                  </span>
                  <span>
                    <span class="mb-feature-title">{{ r.titulo }}</span>
                    <span class="mb-feature-desc">{{ r.texto }}</span>
                  </span>
                </li>
              </ul>
              <!-- Barra de progresso líquida da rotina (desktop, com movimento). As formas
                   são posicionadas por useRotinaCiclo; o filtro "goo" faz as gotas se fundirem. -->
              <div class="mb-roteiro-barra" aria-hidden="true">
                <svg viewBox="0 0 300 24" focusable="false">
                  <defs>
                    <filter id="mb-gota" x="-8%" y="-80%" width="116%" height="260%" color-interpolation-filters="sRGB">
                      <feGaussianBlur in="SourceGraphic" stdDeviation="3.2" result="borrado" />
                      <!-- limiar de alfa: o desfoque vira borda nítida e o que está perto se funde -->
                      <feColorMatrix in="borrado" mode="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 24 -10" />
                    </filter>
                    <linearGradient id="mb-gota-cor" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="300" y2="0">
                      <stop offset="0" stop-color="#155ebb" />
                      <stop offset="1" stop-color="#2b9ff0" />
                    </linearGradient>
                  </defs>
                  <g filter="url(#mb-gota)">
                    <circle v-for="r in rotina" :key="r.titulo" class="mb-gota-ponto" cx="0" cy="12" r="4.5" />
                    <!-- o ponto seguinte "estica" na direção da gota quando ela chega perto -->
                    <circle class="mb-gota-atrai" cx="0" cy="12" r="0" />
                    <rect class="mb-gota-ponte" x="12" y="8.6" width="0" height="6.8" />
                    <circle class="mb-gota-cauda" cx="12" cy="12" r="5.6" />
                    <circle class="mb-gota-cabeca" cx="12" cy="12" r="5.6" />
                  </g>
                </svg>
              </div>
            </div>
            <img class="mb-routine-art" src="/landing/ilustracoes/agenda.svg?v=2" width="766" height="631" alt="" loading="lazy" decoding="async" />
            <!-- Rotina passando sozinha (desktop): um aviso por item, trocado por useRotinaCiclo -->
            <div class="mb-roteiro" aria-hidden="true">
              <div v-for="(r, i) in rotina" :key="r.titulo" class="mb-roteiro-cartao mb-vidro" :data-i="i">
                <span class="mb-roteiro-icone">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" v-html="r.icone" />
                </span>
                <span class="mb-roteiro-textos">
                  <span class="mb-roteiro-titulo">{{ r.aviso[0] }}</span>
                  <span class="mb-roteiro-texto">{{ r.aviso[1] }}</span>
                </span>
              </div>
            </div>
          </div>
        </section>

        <!-- ================= Inteligência artificial ================= -->
        <section class="mb-ai-section" aria-labelledby="mb-ia-titulo">
          <div class="mb-container mb-ai-grid">
            <img class="mb-ai-panel" src="/landing/ilustracoes/painel-ia.svg?v=3" width="603" height="402" alt="" loading="lazy" decoding="async" />
            <div class="mb-ai-copy">
              <div class="mb-label-row">
                <p class="mb-label">Inteligência artificial</p>
              </div>
              <h2 id="mb-ia-titulo" class="mb-h2">Você conversa com o<br class="mb-br-wide" /> paciente. A IA escreve.</h2>
              <p class="mb-text">
                Com a autorização do paciente, a IA transcreve a<br class="mb-br-wide" />
                consulta e organiza um rascunho para o prontuário.
              </p>
              <ul class="mb-checks mb-checks-blue">
                <li v-for="t in ['Separe a queixa principal do histórico clínico.', 'Confira e edite as anotações da consulta.', 'Salve no prontuário depois da sua revisão.']" :key="t">
                  <span class="mb-check-dot"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="ICONE.check" /></span>
                  {{ t }}
                </li>
              </ul>
            </div>
          </div>
        </section>

        <!-- ================= Teleconsulta ================= -->
        <section id="teleconsulta" class="mb-tele" aria-labelledby="mb-tele-titulo">
          <div class="mb-container mb-tele-grid">
            <div class="mb-tele-copy">
              <div class="mb-label-row">
                <p class="mb-label">Teleconsulta</p>
              </div>
              <h2 id="mb-tele-titulo" class="mb-h2">Atenda por vídeo sem<br class="mb-br-wide" /> sair do prontuário.</h2>
              <p class="mb-text">
                Durante a chamada, acesse o histórico do paciente,<br class="mb-br-wide" />
                faça suas anotações e prepare a receita digital.
              </p>
              <ul class="mb-checks mb-checks-red">
                <li v-for="t in ['Convite por link para o paciente.', 'Consulta registrada no mesmo histórico.', 'Receita disponível no celular após a assinatura.']" :key="t">
                  <span class="mb-check-dot"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="ICONE.check" /></span>
                  {{ t }}
                </li>
              </ul>
            </div>
            <figure class="mb-call" aria-hidden="true">
              <div class="mb-call-video">
                <picture>
                  <source type="image/webp" srcset="/landing/teleconsulta.webp" />
                  <img src="/landing/teleconsulta.jpg" width="1672" height="940" alt="" loading="lazy" decoding="async" />
                </picture>
              </div>
              <img class="mb-call-controls" src="/landing/ilustracoes/controles-video.svg?v=2" width="606" height="394" alt="" loading="lazy" decoding="async" />
              <div class="mb-call-thumb">
                <picture>
                  <source type="image/webp" srcset="/landing/medico.webp" />
                  <img src="/landing/medico.png" width="1122" height="1402" alt="" loading="lazy" decoding="async" />
                </picture>
              </div>
            </figure>
          </div>
        </section>

        <!-- ================= Integração com o bula.com.br ================= -->
        <section class="mb-portal" aria-labelledby="mb-portal-titulo">
          <div class="mb-container mb-portal-grid">
            <div class="mb-portal-copy">
              <p class="mb-label mb-label-cyan">Integração com o Bula.com.br</p>
              <h2 id="mb-portal-titulo" class="mb-h2">A receita chega ao<br class="mb-br-wide" /> celular do paciente.</h2>
              <p class="mb-text">
                Depois que você assina, seu paciente pode acessar<br class="mb-br-wide" />
                a receita pelo Bula.com.br e apresentá-la na farmácia.
              </p>
              <p class="mb-verified">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="ICONE.badgeCheck" />
                <span>Seu perfil médico verificado no portal</span>
              </p>
            </div>
            <img class="mb-portal-art" src="/landing/ilustracoes/celular.svg?v=2" width="532" height="414" alt="" loading="lazy" decoding="async" />
            <p class="mb-alcance mb-vidro">
              <span class="mb-alcance-numero">1 milhão</span>
              <span class="mb-alcance-texto">de visitas por mês no Bula.com.br</span>
            </p>
          </div>
        </section>

        <!-- ================= Segurança ================= -->
        <section class="mb-trust" aria-label="Segurança e suporte">
          <ul class="mb-container mb-trust-list">
            <li v-for="s in seguranca" :key="s.titulo">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="s.icone" />
              <span>
                <span class="mb-trust-title">{{ s.titulo }}</span>
                <span class="mb-trust-desc">{{ s.texto }}</span>
              </span>
            </li>
          </ul>
        </section>

        <!-- ================= Preço ================= -->
        <section id="preco" class="mb-price" aria-labelledby="mb-preco-titulo">
          <div class="mb-container">
            <p class="mb-price-label">Preço</p>
            <h2 id="mb-preco-titulo" class="mb-price-title">
              {{ planos.length > 1 ? 'Planos para o consultório.' : 'Um plano para o consultório.' }}
            </h2>
            <p class="mb-price-sub">Sem fidelidade e sem taxa por consulta.</p>

            <!-- Um plano só -->
            <div v-if="umPlano" class="mb-plan">
              <div class="mb-plan-side">
                <h3 class="mb-plan-name">{{ umPlano.name }}</h3>
                <p v-if="umPlano.description" class="mb-plan-desc">{{ umPlano.description }}</p>
                <p class="mb-plan-price">
                  <span class="mb-plan-cur">R$</span>
                  <span class="mb-plan-int">{{ precoPartes(umPlano.priceCents).reais }}</span>
                  <span class="mb-plan-cents">,{{ precoPartes(umPlano.priceCents).centavos }}</span>
                  <span class="mb-plan-per">{{ PERIODO[umPlano.period] }}</span>
                </p>
                <p v-if="umPlano.priceNote" class="mb-plan-note">{{ umPlano.priceNote }}</p>
                <a href="#contato" class="mb-btn mb-btn-red mb-btn-plan" @click="quero(umPlano)">
                  Quero assinar
                  <svg class="mb-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.15" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="ICONE.seta" />
                </a>
              </div>
              <div class="mb-plan-body">
                <h3 class="mb-plan-includes">O que está incluído</h3>
                <ul class="mb-checks mb-checks-green">
                  <li v-for="f in umPlano.features" :key="f">
                    <span class="mb-check-dot"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="ICONE.check" /></span>
                    {{ itemPlano(f).texto }}
                    <span v-if="itemPlano(f).emBreve" class="mb-soon">Em breve</span>
                  </li>
                </ul>
              </div>
            </div>

            <!-- Vários planos -->
            <div v-else-if="planos.length > 1" class="mb-plans">
              <article v-for="p in planos" :key="p.id" class="mb-plans-card" :class="{ 'is-highlight': p.highlighted }">
                <span v-if="p.highlighted" class="mb-plans-badge">Mais escolhido</span>
                <h3 class="mb-plan-name">{{ p.name }}</h3>
                <p v-if="p.description" class="mb-plan-desc">{{ p.description }}</p>
                <p class="mb-plan-price">
                  <span class="mb-plan-cur">R$</span>
                  <span class="mb-plan-int">{{ precoPartes(p.priceCents).reais }}</span>
                  <span class="mb-plan-cents">,{{ precoPartes(p.priceCents).centavos }}</span>
                  <span class="mb-plan-per">{{ PERIODO[p.period] }}</span>
                </p>
                <p v-if="p.priceNote" class="mb-plan-note">{{ p.priceNote }}</p>
                <ul class="mb-checks mb-checks-green">
                  <li v-for="f in p.features" :key="f">
                    <span class="mb-check-dot"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="ICONE.check" /></span>
                    {{ itemPlano(f).texto }}
                    <span v-if="itemPlano(f).emBreve" class="mb-soon">Em breve</span>
                  </li>
                </ul>
                <a href="#contato" class="mb-btn mb-btn-red mb-btn-plan" @click="quero(p)">
                  Quero assinar
                  <svg class="mb-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.15" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="ICONE.seta" />
                </a>
              </article>
            </div>

            <!-- Catálogo vazio ou fora do ar -->
            <div v-else class="mb-plans-empty">
              <h3 class="mb-plan-includes">Preço sob medida para o seu consultório</h3>
              <p>Conte como você atende e a gente apresenta o plano.</p>
              <a href="#contato" class="mb-btn mb-btn-red mb-btn-plan" @click="quero()">
                Falar com a equipe
                <svg class="mb-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.15" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="ICONE.seta" />
              </a>
            </div>
          </div>
        </section>

        <!-- ================= Dúvidas ================= -->
        <section id="duvidas" class="mb-faq" aria-labelledby="mb-faq-titulo">
          <div class="mb-container mb-faq-grid">
            <div class="mb-faq-head">
              <p class="mb-label">Dúvidas</p>
              <h2 id="mb-faq-titulo" class="mb-h2">Perguntas<br class="mb-br-wide" /> frequentes</h2>
            </div>
            <div class="mb-faq-list">
              <details v-for="q in perguntas" :key="q.p" class="mb-faq-item">
                <summary>
                  <span>{{ q.p }}</span>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="ICONE.plus" />
                </summary>
                <p>{{ q.r }}</p>
              </details>
            </div>
          </div>
        </section>

        <!-- ================= Contato ================= -->
        <section id="contato" class="mb-contact" aria-labelledby="mb-contato-titulo">
          <div class="mb-container">
            <div class="mb-contact-box">
              <div class="mb-contact-copy">
                <p class="mb-label mb-label-cyan">Fale com a equipe</p>
                <h2 id="mb-contato-titulo" class="mb-h2">Quer ver o med.bula<br class="mb-br-wide" /> em ação?</h2>
                <p class="mb-text">
                  Conte um pouco sobre a sua rotina. Nossa equipe<br class="mb-br-wide" />
                  vai mostrar como o med.bula funciona e tirar<br class="mb-br-wide" />
                  suas dúvidas.
                </p>
              </div>

              <div class="mb-form-card">
                <div v-if="enviado" class="mb-form-done" role="status">
                  <span class="mb-check-dot"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="ICONE.check" /></span>
                  <h3>Recebido!</h3>
                  <p>A gente fala com você pelo WhatsApp em breve.</p>
                </div>
                <form v-else class="mb-form" novalidate @submit.prevent="enviar">
                  <p v-if="planoEscolhido" class="mb-form-plan">Plano: {{ planoEscolhido }}</p>
                  <div class="mb-field mb-field-full">
                    <label for="lead-nome">Nome</label>
                    <input id="lead-nome" v-model="form.name" type="text" autocomplete="name" maxlength="120" required />
                  </div>
                  <div class="mb-field">
                    <label for="lead-zap">WhatsApp</label>
                    <input id="lead-zap" v-model="form.phone" v-mask="'telefone'" type="tel" autocomplete="tel-national" required />
                  </div>
                  <div class="mb-field">
                    <label for="lead-email">E-mail</label>
                    <input id="lead-email" v-model="form.email" type="email" autocomplete="email" maxlength="160" />
                  </div>
                  <div class="mb-field">
                    <label for="lead-esp">Especialidade</label>
                    <input id="lead-esp" v-model="form.specialty" type="text" maxlength="120" />
                  </div>
                  <div class="mb-field">
                    <label for="lead-cidade">Cidade e estado</label>
                    <input id="lead-cidade" v-model="form.city" type="text" autocomplete="address-level2" maxlength="120" />
                  </div>
                  <!-- isca para robô: escondida de gente e de leitor de tela -->
                  <div class="mb-hp" aria-hidden="true">
                    <label for="lead-site">Site</label>
                    <input id="lead-site" v-model="form.website" type="text" tabindex="-1" autocomplete="off" />
                  </div>
                  <p v-if="erroForm" class="mb-form-error" role="alert">{{ erroForm }}</p>
                  <button type="submit" class="mb-btn mb-btn-red mb-btn-submit" :disabled="enviando">
                    {{ enviando ? 'Enviando…' : 'Quero conhecer o med.bula' }}
                    <svg class="mb-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.15" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="ICONE.seta" />
                  </button>
                  <p class="mb-form-note">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="ICONE.lock" />
                    Usaremos seus dados para responder ao seu contato.
                  </p>
                </form>
              </div>
            </div>
          </div>
        </section>
      </main>

      <!-- ================= Rodapé ================= -->
      <footer class="mb-footer">
        <div class="mb-container">
          <div class="mb-footer-top">
            <img src="/landing/marca.svg" alt="med.bula" width="161" height="35" loading="lazy" />
            <nav class="mb-footer-nav" aria-label="Rodapé">
              <a v-for="n in navegacao" :key="n.href" :href="n.href">{{ n.rotulo }}</a>
              <a href="#contato">Contato</a>
            </nav>
          </div>
          <div class="mb-footer-bottom">
            <span>© {{ ano }} med.bula · <NuxtLink to="/privacidade" style="color: inherit; text-decoration: underline; text-underline-offset: 2px">Política de privacidade</NuxtLink> · <NuxtLink to="/termos" style="color: inherit; text-decoration: underline; text-underline-offset: 2px">Termos de uso</NuxtLink></span>
            <span>Responsável técnico: Dr. Gustavo Felipe de Matos Neto · CRM/MG 49967</span>
          </div>
        </div>
      </footer>
    </div>
  </div>
</template>

<style src="../assets/css/landing.css"></style>
