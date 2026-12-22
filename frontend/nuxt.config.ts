// Fora do defineNuxtConfig porque a tipagem de routeRules desta versão não
// declara `headers` (o Nitro aceita e aplica).
const regrasDeRota: Record<string, any> = {
  '/**': { ssr: false, headers: { 'X-Robots-Tag': 'noindex, nofollow' } },
  '/': { ssr: true, headers: { 'X-Robots-Tag': 'index, follow' } },
  '/r/**': { ssr: true, headers: { 'X-Robots-Tag': 'noindex, nofollow, noarchive' } },
  // Política de privacidade e termos: saem do servidor (leitura sem depender do JS).
  '/privacidade': { ssr: true },
  '/termos': { ssr: true },
  // Imagens da landing (inclusive a de compartilhamento) podem aparecer na busca.
  '/landing/**': { headers: { 'X-Robots-Tag': 'index, follow' } },
}

export default defineNuxtConfig({
  compatibilityDate: '2024-09-01',
  devtools: { enabled: true },
  modules: ['@nuxtjs/tailwindcss', '@pinia/nuxt'],
  css: ['~/assets/css/main.css'],
  ssr: true,
  // View Transitions na navegação. Só a passagem landing <-> login anima
  // (middleware/transicao.global.ts desliga no resto do app); quem pede
  // "reduzir movimento" não vê transição.
  experimental: {
    viewTransition: true,
  },
  // O login vive no localStorage, que o servidor não enxerga. Renderizar as
  // telas internas no servidor fazia todo acesso direto (F5, link, voltar ao
  // site já logado) cair no /login e depois ser redirecionado no navegador,
  // o que quebrava a hidratação e perdia a página pedida. Telas logadas viram
  // SPA; /r/* (verificação pública de documento) e / (landing, que o Google
  // indexa) continuam com SSR.
  // X-Robots-Tag: só a landing pode ser indexada. App e links de receita
  // (/r/..., com nome do paciente) nunca.
  routeRules: regrasDeRota,
  runtimeConfig: {
    /** URL interna pra Nuxt server falar com o backend (dentro da network do Docker). */
    backendInternalUrl:
      process.env.BACKEND_INTERNAL_URL || 'http://backend:3333',
    public: {
      apiBase: process.env.NUXT_PUBLIC_API_BASE || 'http://localhost:3333',
      /** Mostra as contas de demonstração no login. Só o compose de dev liga
       *  (NUXT_PUBLIC_SHOW_TEST_ACCOUNTS=true); em produção fica desligado. */
      showTestAccounts: false,
      /**
       * Quem responde pelos dados (política de privacidade e termos). Troca sem
       * rebuild: NUXT_PUBLIC_LEGAL_CONTROLADOR_NOME, ..._CNPJ, ..._CIDADE,
       * NUXT_PUBLIC_LEGAL_ENCARREGADO_NOME e NUXT_PUBLIC_LEGAL_ENCARREGADO_EMAIL.
       */
      legal: {
        controladorNome: '7 MOBILE LTDA',
        controladorCnpj: '23.681.861/0001-88',
        controladorCidade: 'Conselheiro Lafaiete/MG',
        encarregadoNome: 'Diego Garrido',
        encarregadoEmail: 'contato@bula.com.br',
      },
    },
  },
  app: {
    head: {
      // Sem isso o navegador trata a página como inglês: oferece tradução e
      // mostra data e hora dos campos no formato americano.
      htmlAttrs: { lang: 'pt-BR' },
      title: 'med.bula · Gestão de consultório',
      meta: [
        { charset: 'utf-8' },
        { name: 'viewport', content: 'width=device-width, initial-scale=1' },
        {
          name: 'description',
          content: 'Sistema de gestão de consultório médico',
        },
        // O app inteiro fica fora do Google; a landing (/) troca por index.
        { name: 'robots', content: 'noindex, nofollow' },
      ],
      link: [
        { rel: 'icon', type: 'image/svg+xml', href: '/medbula-simbolo.svg' },
        { rel: 'icon', type: 'image/png', href: '/favicon.png' },
        { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' },
        { rel: 'preconnect', href: 'https://fonts.googleapis.com' },
        { rel: 'preconnect', href: 'https://fonts.gstatic.com', crossorigin: '' },
        {
          rel: 'stylesheet',
          href: 'https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap',
        },
      ],
    },
  },
  tailwindcss: {
    cssPath: '~/assets/css/main.css',
    configPath: 'tailwind.config.ts',
  },
})
