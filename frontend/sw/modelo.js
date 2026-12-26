/*
 * Service worker do med.bula (modo contingência,
 * claude/medbula-contingencia-modelo.md, seção 9). Escrito à mão.
 *
 * - Guarda a casca do app (o HTML das telas logadas e os arquivos do build),
 *   para o app abrir sem servidor.
 * - NUNCA guarda resposta da API: dado de paciente só fica no IndexedDB cifrado.
 * - Versão nova instala no fundo e só entra quando todas as abas do app
 *   fecharem (sem skipWaiting): nunca no meio de uma consulta. A versão velha
 *   guarda todos os arquivos dela, então uma aba antiga não pede pedaço de JS
 *   que sumiu no deploy.
 *
 * O build (nuxt.config.ts, moduloServiceWorker) troca VERSAO e ARQUIVOS abaixo.
 */
const VERSAO = '__VERSAO__'
const ARQUIVOS = [] /* __ARQUIVOS__ */
const CACHE = `medbula-app-${VERSAO}`
const CASCA = '/inicio'

// Telas que não são do app logado: o SW não mexe (SSR, indexáveis, ou do paciente).
const FORA = [/^\/$/, /^\/r(\/|$)/, /^\/privacidade$/, /^\/termos$/, /^\/sala(\/|$)/, /^\/medico-online(\/|$)/, /^\/landing\//, /^\/api\//, /^\/baixar\//]
const ESTATICOS = /^\/(favicon\.(png|ico)|apple-touch-icon\.png|logo\.(png|svg)|medbula-[a-z-]+\.svg|manifest\.webmanifest|icone-[a-z0-9-]+\.png)$/

self.addEventListener('install', (evento) => {
  evento.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE)
      await cache.add(new Request(CASCA, { cache: 'reload', credentials: 'same-origin' }))
      // Um por um: arquivo que falhar não derruba a instalação inteira.
      for (const a of ARQUIVOS) {
        try {
          await cache.add(new Request(a, { cache: 'reload' }))
        } catch {}
      }
    })()
  )
})

self.addEventListener('activate', (evento) => {
  evento.waitUntil(
    (async () => {
      for (const nome of await caches.keys()) {
        if (nome.startsWith('medbula-app-') && nome !== CACHE) await caches.delete(nome)
      }
      await self.clients.claim()
    })()
  )
})

function comPrazo(promessa, ms) {
  return new Promise((ok, falha) => {
    const t = setTimeout(() => falha(new Error('prazo')), ms)
    promessa.then(
      (r) => {
        clearTimeout(t)
        ok(r)
      },
      (e) => {
        clearTimeout(t)
        falha(e)
      }
    )
  })
}

self.addEventListener('fetch', (evento) => {
  const req = evento.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return
  if (FORA.some((r) => r.test(url.pathname))) return

  // Arquivos do build: têm hash no nome, nunca mudam.
  if (url.pathname.startsWith('/_nuxt/')) {
    evento.respondWith(
      (async () => {
        const cache = await caches.open(CACHE)
        const achado = await cache.match(req)
        if (achado) return achado
        const r = await fetch(req)
        if (r.ok && !url.pathname.startsWith('/_nuxt/builds/latest')) cache.put(req, r.clone())
        return r
      })()
    )
    return
  }

  // Telas do app: rede primeiro; sem servidor, a casca guardada (o app é SPA).
  if (req.mode === 'navigate') {
    evento.respondWith(
      (async () => {
        const cache = await caches.open(CACHE)
        try {
          const r = await comPrazo(fetch(req), 6000)
          if (r.ok && (r.headers.get('content-type') || '').includes('text/html')) cache.put(CASCA, r.clone())
          return r
        } catch {
          const casca = await cache.match(CASCA)
          if (casca) return casca
          throw new Error('sem casca')
        }
      })()
    )
    return
  }

  if (ESTATICOS.test(url.pathname)) {
    evento.respondWith(
      (async () => {
        const cache = await caches.open(CACHE)
        const achado = await cache.match(req)
        const rede = fetch(req)
          .then((r) => {
            if (r.ok) cache.put(req, r.clone())
            return r
          })
          .catch(() => achado)
        return achado || rede
      })()
    )
  }
})
