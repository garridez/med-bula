/**
 * VIDaaS, CFM, SNCR e Worker do TURN, falsos, para o teste da tela de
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
 *   POST /_vidaas { redirects }    troca os endereços de retorno cadastrados
 *   POST /_turn { turn }           a saúde do Worker diz turn true ou false
 *   GET  /_estado                  quantas chamadas cada um recebeu
 */
import http from 'node:http'

const porta = Number(process.argv[2] || 5597)
let redirects = ['http://127.0.0.1:3399/api/signature/callback']
let turn = true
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
