/**
 * VIDaaS, CFM, SNCR, Worker do TURN e as duas fontes de CEP, falsos, para o teste da tela de
 * integridade (SÓ TESTE).
 *
 *   npx tsx scripts/integracoes_falsas.ts 5597
 *
 *   VIDAAS_BASE_URL=http://127.0.0.1:5597/vidaas
 *     POST /vidaas/v0/oauth/client_token        client_credentials: token se o par for teste/segredo
 *     GET  /vidaas/v0/oauth/application/:id     cadastro com redirect_uris (lista em /_vidaas)
 *   CFM_WS_URL=http://127.0.0.1:5597/cfm        SOAP: chave "chave-cfm-boa" = 8101 (não encontrado), outra = 3010
 *   SNCR_API_URL=http://127.0.0.1:5597/sncr     qualquer coisa: 404
 *   TURN_WORKER_URL=http://127.0.0.1:5597/turn  GET /turn/saude
 *
 *     GET  /vidaas/v0/oauth/authorize            página de DEMONSTRAÇÃO (QR de exemplo); "aprova" sozinha
 *                                                em 4 s (ou ?demora=ms) e volta ao redirect_uri com code e state
 *     POST /vidaas/v0/oauth/token                code "codigo-demo" → access_token (expires_in = lifetime pedido)
 *     POST /vidaas/v0/oauth/signature            devolve o próprio PDF como "assinado" (não é assinatura de verdade)
 *
 *   CEP_VIACEP_URL=http://127.0.0.1:5597/viacep      GET /viacep/ws/:cep/json/
 *   CEP_BRASILAPI_URL=http://127.0.0.1:5597/brasilapi GET /brasilapi/api/cep/v2/:cep
 *     Três CEPs: 30130010 (rua em BH), 36400000 (CEP geral de Conselheiro Lafaiete,
 *     sem rua nem bairro) e 01001000 (Praça da Sé, a verificação da integridade).
 *     Outro CEP: não existe (ViaCEP {"erro": true}, BrasilAPI 404).
 *
 *   POST /_cep { viacep, brasilapi }  'ok' | 'fora' (500) | 'lento' (5 s) para cada fonte
 *   POST /_vidaas { redirects }    troca os endereços de retorno cadastrados
 *   POST /_turn { turn }           a saúde do Worker diz turn true ou false
 *   GET  /_estado                  quantas chamadas cada um recebeu
 */
import http from 'node:http'

const porta = Number(process.argv[2] || 5597)
let redirects = ['http://127.0.0.1:3399/api/signature/callback']
let turn = true
const cepModo: Record<string, string> = { viacep: 'ok', brasilapi: 'ok' }
const CEPS: Record<string, { rua: string; bairro: string; cidade: string; uf: string; ibge: string }> = {
  '30130010': { rua: 'Avenida Afonso Pena', bairro: 'Centro', cidade: 'Belo Horizonte', uf: 'MG', ibge: '3106200' },
  '36400000': { rua: '', bairro: '', cidade: 'Conselheiro Lafaiete', uf: 'MG', ibge: '3118304' },
  '01001000': { rua: 'Praça da Sé', bairro: 'Sé', cidade: 'São Paulo', uf: 'SP', ibge: '3550308' },
}
const lifetimes = new Map<string, number>()
const estado: Record<string, number> = {}

function responder(res: http.ServerResponse, status: number, corpo: unknown, tipo = 'application/json') {
  res.writeHead(status, { 'content-type': tipo })
  res.end(typeof corpo === 'string' ? corpo : JSON.stringify(corpo))
}

http
  .createServer((req, res) => {
    let bruto = ''
    req.on('data', (c) => (bruto += c))
    req.on('end', () => {
      const url = (req.url || '').split('?')[0]
      const conta = (k: string) => (estado[k] = (estado[k] ?? 0) + 1)
      if (req.method === 'GET' && url === '/_estado') return responder(res, 200, estado)
      if (req.method === 'POST' && url === '/_vidaas') {
        redirects = JSON.parse(bruto || '{}').redirects ?? redirects
        return responder(res, 200, { ok: true })
      }
      if (req.method === 'POST' && url === '/_cep') {
        Object.assign(cepModo, JSON.parse(bruto || '{}'))
        return responder(res, 200, { ok: true, cepModo })
      }
      const mCep = /^\/(viacep)\/ws\/(\d{8})\/json\/?$|^\/(brasilapi)\/api\/cep\/v2\/(\d{8})$/.exec(url)
      if (req.method === 'GET' && mCep) {
        const fonte = mCep[1] ?? mCep[3]
        const cep = mCep[2] ?? mCep[4]
        conta(fonte)
        const responderCep = () => {
          if (cepModo[fonte] === 'fora') return responder(res, 500, { erro: 'fora' })
          const c = CEPS[cep]
          if (fonte === 'viacep') {
            if (!c) return responder(res, 200, { erro: 'true' })
            return responder(res, 200, {
              cep: `${cep.slice(0, 5)}-${cep.slice(5)}`, logradouro: c.rua, complemento: '', unidade: '', bairro: c.bairro,
              localidade: c.cidade, uf: c.uf, estado: '', regiao: '', ibge: c.ibge, gia: '', ddd: '31', siafi: '',
            })
          }
          if (!c) return responder(res, 404, { name: 'CepPromiseError', message: 'Todos os serviços de CEP retornaram erro.', type: 'service_error' })
          return responder(res, 200, { cep, state: c.uf, city: c.cidade, neighborhood: c.bairro || null, street: c.rua || null, service: 'falsa' })
        }
        if (cepModo[fonte] === 'lento') return void setTimeout(responderCep, 5000)
        return responderCep()
      }
      if (req.method === 'POST' && url === '/_turn') {
        turn = !!JSON.parse(bruto || '{}').turn
        return responder(res, 200, { ok: true })
      }

      if (req.method === 'POST' && url === '/vidaas/v0/oauth/client_token') {
        conta('vidaas_token')
        const f = new URLSearchParams(bruto)
        if (f.get('grant_type') !== 'client_credentials') return responder(res, 400, { error: 'unsupported_grant_type' })
        if (f.get('client_id') !== 'vidaas-teste' || f.get('client_secret') !== 'vidaas-segredo') {
          return responder(res, 401, { error: 'invalid_client' })
        }
        return responder(res, 200, { access_token: 'tok-aplicacao', token_type: 'Bearer', expires_in: 300 })
      }
      const app = /^\/vidaas\/v0\/oauth\/application\/([^/]+)$/.exec(url)
      if (req.method === 'GET' && app) {
        conta('vidaas_app')
        if (req.headers.authorization !== 'Bearer tok-aplicacao') return responder(res, 401, { error: 'invalid_token' })
        return responder(res, 200, { client_id: decodeURIComponent(app[1]), client_name: 'med.bula', redirect_uris: [...redirects, 'push://'] })
      }

      // Fluxo de assinatura de DEMONSTRAÇÃO (gravação dos tutoriais): não imita a página do VIDaaS,
      // só mostra um QR de exemplo e devolve o código, como se o médico tivesse aprovado no celular.
      if (req.method === 'GET' && url === '/vidaas/v0/oauth/authorize') {
        conta('vidaas_authorize')
        const q = new URL(req.url || '', 'http://x').searchParams
        const volta = q.get('redirect_uri') || ''
        if (!redirects.includes(volta)) return responder(res, 400, 'redirect_uri não cadastrado', 'text/plain')
        const destino = `${volta}?code=codigo-demo&state=${encodeURIComponent(q.get('state') || '')}`
        const demora = Math.min(Number(q.get('demora') || 4000), 20000)
        lifetimes.set('codigo-demo', Number(q.get('lifetime') || 0))
        const quadros = Array.from({ length: 21 * 21 }, (_, i) => {
          const x = i % 21, y = Math.floor(i / 21)
          const canto = (cx: number, cy: number) => x >= cx && x < cx + 7 && y >= cy && y < cy + 7 && !(x > cx && x < cx + 6 && y > cy && y < cy + 6 && !(x > cx + 1 && x < cx + 5 && y > cy + 1 && y < cy + 5))
          const cheio = canto(0, 0) || canto(14, 0) || canto(0, 14) || (!(x < 8 && y < 8) && !(x > 12 && y < 8) && !(x < 8 && y > 12) && ((x * 7 + y * 13 + x * y) % 5 < 2))
          return cheio ? `<rect x="${x}" y="${y}" width="1" height="1"/>` : ''
        }).join('')
        return responder(
          res,
          200,
          `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>Demonstração</title>
<body style="margin:0;font:15px system-ui,sans-serif;color:#0f172a;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;height:100vh;background:#fff">
<svg viewBox="-2 -2 25 25" width="190" height="190" fill="#0f172a" shape-rendering="crispEdges">${quadros}</svg>
<div style="font-size:13px;color:#64748b">QR code de demonstração</div>
<script>setTimeout(function(){location.href=${JSON.stringify(destino)}},${demora})</script></body></html>`,
          'text/html; charset=utf-8'
        )
      }
      if (req.method === 'POST' && url === '/vidaas/v0/oauth/token') {
        conta('vidaas_code')
        const f = new URLSearchParams(bruto)
        if (f.get('grant_type') !== 'authorization_code' || f.get('code') !== 'codigo-demo') return responder(res, 400, { error: 'invalid_grant' })
        const vida = lifetimes.get('codigo-demo') || 300
        return responder(res, 200, { access_token: 'tok-medico-demo', token_type: 'Bearer', expires_in: vida })
      }
      if (req.method === 'POST' && url === '/vidaas/v0/oauth/signature') {
        conta('vidaas_assinatura')
        if (req.headers.authorization !== 'Bearer tok-medico-demo') return responder(res, 401, { error: 'invalid_token' })
        const h = JSON.parse(bruto || '{}').hashes?.[0] ?? {}
        return responder(res, 200, { signatures: [{ id: h.id, file_base64_signed: h.base64_content }] })
      }

      if (req.method === 'POST' && url === '/cfm') {
        conta('cfm')
        const chave = /<chave>([^<]*)<\/chave>/.exec(bruto)?.[1] ?? ''
        const codigo = chave === 'chave-cfm-boa' ? '8101' : '3010'
        return responder(
          res,
          200,
          `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><ns2:ConsultarResponse xmlns:ns2="http://servico.cfm.org.br/"><return><codigoErro>${codigo}</codigoErro></return></ns2:ConsultarResponse></soap:Body></soap:Envelope>`,
          'text/xml'
        )
      }

      if (url.startsWith('/sncr')) {
        conta('sncr')
        return responder(res, 404, { erro: 'rota' })
      }

      if (req.method === 'GET' && url === '/turn/saude') {
        conta('turn')
        return responder(res, 200, { ok: true, turn })
      }
      return responder(res, 404, { erro: 'rota falsa inexistente' })
    })
  })
  .listen(porta, '127.0.0.1', () => console.log(`integrações falsas em ${porta}`))
