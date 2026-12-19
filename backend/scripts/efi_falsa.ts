/**
 * Efí falsa (só HTTP, sem certificado) para testar sem dinheiro de verdade.
 * Imita o que a Efí faz no que o med.bula usa:
 *
 *   POST  /oauth/token                          token + escopos
 *   PUT   /v3/gn/pix/:idEnvio                    envio; recusa chave de outro CPF e falta de saldo
 *   GET   /v2/gn/pix/enviados/id-envio/:idEnvio  REALIZADO (ou NAO_REALIZADO para "naorealiza...")
 *   PUT   /v2/cob/:txid  GET /v2/cob/:txid  PATCH /v2/cob/:txid   cobrança imediata
 *   GET   /v2/loc/:id/qrcode                     imagem do QR
 *   PUT   /v2/pix/:e2e/devolucao/:id  GET idem   devolução (mesmo id = a mesma devolução)
 *   GET   /v2/gn/saldo                           saldo da conta
 *   PUT   /v2/webhook/:chave  GET idem           exige x-skip-mtls-checking no PUT
 *
 * Para o teste:
 *   POST /_titular {chave, cpf, nome}     quem é dono de cada chave
 *   POST /_pagar {txid, semWebhook?}       o paciente paga a cob (e a Efí avisa o webhook)
 *   POST /_falhar {rota, vezes}           as próximas N chamadas da rota (cob|devolucao|envio) dão 500
 *   POST /_saldo {centavos}               ajusta o saldo
 *   GET  /_envios  GET /_estado  POST /_reiniciar
 * Chaves especiais: "erro500..." responde 500 no primeiro envio; "naorealiza..." termina NAO_REALIZADO.
 *
 *   npx tsx scripts/efi_falsa.ts 5599
 */
import http from 'node:http'

const porta = Number(process.argv[2] || 5599)
const ESCOPOS = 'cob.write cob.read pix.read pix.write pix.send gn.pix.send.read webhook.write webhook.read gn.balance.read'
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

let titulares = new Map<string, { cpf: string; nome: string }>()
let envios = new Map<string, { corpo: any; consultas: number; e2e: string; tentativas: number; debitado: boolean }>()
let cobs = new Map<string, any>()
let devolucoes = new Map<string, any>()
let webhooks = new Map<string, string>()
let falhasPendentes = new Set<string>()
let falhar: Record<string, number> = {}
let saldo = 100_000
let locSeq = 1000

const mascarar = (cpf: string) => `***.${cpf.slice(3, 6)}.${cpf.slice(6, 9)}-**`
const centavos = (v: string) => Math.round(Number(v) * 100)
const valorTexto = (c: number) => (c / 100).toFixed(2)
const e2eNovo = (p: string) => `${p}09089356${Date.now()}${Math.floor(Math.random() * 1e6)}`.slice(0, 32)

function responder(res: http.ServerResponse, status: number, corpo: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(corpo))
}

function deveFalhar(rota: string) {
  if ((falhar[rota] ?? 0) > 0) {
    falhar[rota]--
    return true
  }
  return false
}

/** Avisa o webhook cadastrado na chave (como a Efí faz depois de um Pix). */
function avisar(chave: string, corpo: unknown) {
  const url = webhooks.get(chave)
  if (!url) return
  setTimeout(() => {
    fetch(`${url}/pix`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) }).catch(() => {})
  }, 150)
}

http
  .createServer((req, res) => {
    let bruto = ''
    req.on('data', (p) => (bruto += p))
    req.on('end', () => {
      const corpo = bruto ? JSON.parse(bruto) : {}
      const url = (req.url || '').split('?')[0]

      // ------------------------------------------------------------ teste
      if (req.method === 'POST' && url === '/_titular') {
        titulares.set(corpo.chave, { cpf: corpo.cpf, nome: corpo.nome })
        return responder(res, 204, {})
      }
      if (req.method === 'GET' && url === '/_envios') {
        return responder(res, 200, Object.fromEntries([...envios].map(([k, v]) => [k, { ...v, corpo: v.corpo }])))
      }
      if (req.method === 'GET' && url === '/_estado') {
        return responder(res, 200, {
          saldo,
          cobs: Object.fromEntries(cobs),
          devolucoes: Object.fromEntries(devolucoes),
          envios: Object.fromEntries([...envios].map(([k, v]) => [k, { valor: v.corpo.valor, chave: v.corpo.favorecido.chave, tentativas: v.tentativas }])),
          webhooks: Object.fromEntries(webhooks),
        })
      }
      if (req.method === 'POST' && url === '/_reiniciar') {
        titulares = new Map()
        envios = new Map()
        cobs = new Map()
        devolucoes = new Map()
        webhooks = new Map()
        falhasPendentes = new Set()
        falhar = {}
        saldo = 100_000
        return responder(res, 204, {})
      }
      if (req.method === 'POST' && url === '/_falhar') {
        falhar[corpo.rota] = Number(corpo.vezes ?? 1)
        return responder(res, 204, {})
      }
      if (req.method === 'POST' && url === '/_saldo') {
        saldo = Number(corpo.centavos)
        return responder(res, 204, {})
      }
      if (req.method === 'POST' && url === '/_pagar') {
        const c = cobs.get(corpo.txid)
        if (!c) return responder(res, 404, { erro: 'cob não existe' })
        if (c.status !== 'ATIVA' && !corpo.forcar) return responder(res, 409, { erro: `cob ${c.status}` })
        const e2e = e2eNovo('E')
        c.status = 'CONCLUIDA'
        c.pix = [
          {
            endToEndId: e2e,
            txid: c.txid,
            valor: c.valor.original,
            chave: c.chave,
            horario: new Date().toISOString(),
            gnExtras: { pagador: { nome: c.devedor?.nome ?? 'PAGADOR TESTE', cpf: '12345678909' } },
          },
        ]
        saldo += centavos(c.valor.original)
        if (!corpo.semWebhook) avisar(c.chave, { pix: [{ endToEndId: e2e, txid: c.txid, chave: c.chave, valor: c.valor.original, horario: c.pix[0].horario }] })
        return responder(res, 200, { e2e })
      }

      // ------------------------------------------------------------ auth
      if (req.method === 'POST' && url === '/oauth/token') {
        const auth = String(req.headers.authorization || '')
        if (!auth.startsWith('Basic ')) return responder(res, 401, { error: 'invalid_client' })
        return responder(res, 200, { access_token: 'tok-falso', expires_in: 3600, scope: ESCOPOS })
      }
      if (req.headers.authorization !== 'Bearer tok-falso') return responder(res, 401, { nome: 'nao_autorizado' })

      // ------------------------------------------------------------ saldo
      if (req.method === 'GET' && url === '/v2/gn/saldo') return responder(res, 200, { saldo: valorTexto(saldo) })

      // ------------------------------------------------------------ webhook
      let m = /^\/v2\/webhook\/(.+)$/.exec(url)
      if (m) {
        const chave = decodeURIComponent(m[1])
        if (req.method === 'PUT') {
          if (req.headers['x-skip-mtls-checking'] !== 'true') return responder(res, 400, { nome: 'webhook_invalido', mensagem: 'Falha no mTLS' })
          webhooks.set(chave, corpo.webhookUrl)
          return responder(res, 200, { webhookUrl: corpo.webhookUrl })
        }
        if (req.method === 'GET') {
          const w = webhooks.get(chave)
          return w ? responder(res, 200, { webhookUrl: w, chave, criacao: new Date().toISOString() }) : responder(res, 404, { nome: 'webhook_nao_encontrado' })
        }
      }

      // ------------------------------------------------------------ cob
      m = /^\/v2\/cob\/([a-zA-Z0-9]{26,35})$/.exec(url)
      if (m) {
        const txid = m[1]
        if (req.method === 'PUT') {
          if (deveFalhar('cob')) return responder(res, 500, {})
          if (cobs.has(txid)) return responder(res, 400, { nome: 'txid_duplicado', mensagem: 'Campo txid informado já foi utilizado' })
          if (!/^\d+\.\d{2}$/.test(String(corpo?.valor?.original ?? ''))) return responder(res, 400, { nome: 'valor_invalido', mensagem: 'valor.original inválido' })
          const loc = locSeq++
          const c = {
            txid,
            status: 'ATIVA',
            calendario: { criacao: new Date().toISOString(), expiracao: corpo.calendario?.expiracao },
            valor: corpo.valor,
            chave: corpo.chave,
            devedor: corpo.devedor,
            infoAdicionais: corpo.infoAdicionais,
            solicitacaoPagador: corpo.solicitacaoPagador,
            loc: { id: loc },
            pixCopiaECola: `00020101021226830014BR.GOV.BCB.PIX2561qrpix-h.bpp.com.br/v2/${txid}5204000053039865406${corpo.valor.original}5802BR`,
          }
          cobs.set(txid, c)
          return responder(res, 201, c)
        }
        const c = cobs.get(txid)
        if (!c) return responder(res, 404, { nome: 'cobranca_nao_encontrada', mensagem: 'Nenhuma cobrança encontrada para o txid informado' })
        if (req.method === 'GET') return responder(res, 200, c)
        if (req.method === 'PATCH') {
          if (c.status === 'CONCLUIDA') return responder(res, 400, { nome: 'cobranca_nao_pode_ser_alterada', mensagem: 'Cobrança concluída' })
          c.status = corpo.status
          return responder(res, 200, c)
        }
      }
      m = /^\/v2\/loc\/(\d+)\/qrcode$/.exec(url)
      if (req.method === 'GET' && m) return responder(res, 200, { qrcode: 'copia-e-cola', imagemQrcode: PNG })

      // ------------------------------------------------------------ devolução
      m = /^\/v2\/pix\/([^/]+)\/devolucao\/([a-zA-Z0-9]{1,35})$/.exec(url)
      if (m) {
        const e2e = decodeURIComponent(m[1])
        const id = m[2]
        const cob = [...cobs.values()].find((c) => c.pix?.[0]?.endToEndId === e2e)
        if (!cob) return responder(res, 404, { nome: 'pix_nao_encontrado', mensagem: 'Pix não encontrado' })
        if (req.method === 'PUT') {
          if (deveFalhar('devolucao')) return responder(res, 500, {})
          const ja = devolucoes.get(`${e2e}:${id}`)
          if (ja) return responder(res, 201, ja)
          const v = centavos(corpo.valor)
          const jaDevolvido = [...devolucoes.values()].filter((d) => d.e2e === e2e).reduce((s, d) => s + centavos(d.valor), 0)
          if (v + jaDevolvido > centavos(cob.pix[0].valor)) return responder(res, 400, { nome: 'valor_devolucao_atingido', mensagem: 'Valor acima do disponível para devolução' })
          const d = { id, e2e, rtrId: e2eNovo('D'), valor: corpo.valor, horario: { solicitacao: new Date().toISOString() }, status: 'EM_PROCESSAMENTO', consultas: 0 }
          devolucoes.set(`${e2e}:${id}`, d)
          saldo -= v
          avisar(cob.chave, { pix: [{ endToEndId: e2e, txid: cob.txid, chave: cob.chave, valor: cob.pix[0].valor, devolucoes: [{ id, rtrId: d.rtrId, valor: d.valor, status: 'DEVOLVIDO' }] }] })
          return responder(res, 201, d)
        }
        if (req.method === 'GET') {
          const d = devolucoes.get(`${e2e}:${id}`)
          if (!d) return responder(res, 404, { nome: 'devolucao_nao_encontrada' })
          d.consultas++
          d.status = 'DEVOLVIDO'
          return responder(res, 200, d)
        }
      }

      // ------------------------------------------------------------ envio
      m = /^\/v3\/gn\/pix\/([a-zA-Z0-9]{1,35})$/.exec(url)
      if (req.method === 'PUT' && m) {
        const id = m[1]
        const chave = corpo?.favorecido?.chave
        const cpf = corpo?.favorecido?.cpf
        if (id.startsWith('mbval') && corpo?.valor !== '0.01') return responder(res, 400, { nome: 'valor_invalido', mensagem: 'Valor fora do esperado no teste' })
        if (deveFalhar('envio')) return responder(res, 500, {})
        if (String(chave).startsWith('erro500') && !falhasPendentes.has(id) && !envios.has(id)) {
          falhasPendentes.add(id)
          return responder(res, 500, {})
        }
        const t = titulares.get(chave)
        if (!t) return responder(res, 400, { nome: 'chave_favorecido_nao_encontrada', mensagem: 'A chave do favorecido não foi encontrada' })
        if (t.cpf !== cpf) {
          return responder(res, 400, { nome: 'documento_favorecido_divergente', mensagem: 'O cpf do favorecido é diferente do documento em posse da chave' })
        }
        const ja = envios.get(id)
        if (ja) {
          ja.tentativas++
          return responder(res, 201, { idEnvio: id, e2eId: ja.e2e, valor: corpo.valor, status: 'EM_PROCESSAMENTO' })
        }
        if (centavos(corpo.valor) > saldo) return responder(res, 400, { nome: 'saldo_insuficiente', mensagem: 'Saldo insuficiente para realizar o envio' })
        const e2e = e2eNovo('E')
        envios.set(id, { corpo, consultas: 0, e2e, tentativas: 1, debitado: false })
        const pagadora = corpo?.pagador?.chave
        avisar(pagadora, { pix: [{ endToEndId: e2e, gnExtras: { idEnvio: id }, status: 'REALIZADO', valor: corpo.valor }] })
        return responder(res, 201, { idEnvio: id, e2eId: e2e, valor: corpo.valor, horario: { solicitacao: new Date().toISOString() }, status: 'EM_PROCESSAMENTO' })
      }

      m = /^\/v2\/gn\/pix\/enviados\/id-envio\/([a-zA-Z0-9]{1,35})$/.exec(url)
      if (req.method === 'GET' && m) {
        const e = envios.get(m[1])
        if (!e) return responder(res, 404, { nome: 'envio_nao_encontrado', mensagem: 'Envio não encontrado' })
        e.consultas++
        const t = titulares.get(e.corpo.favorecido.chave)!
        const naoRealiza = String(e.corpo.favorecido.chave).startsWith('naorealiza')
        if (!naoRealiza && !e.debitado) {
          saldo -= centavos(e.corpo.valor)
          e.debitado = true
        }
        return responder(res, 200, {
          endToEndId: e.e2e,
          idEnvio: m[1],
          valor: e.corpo.valor,
          status: naoRealiza ? 'NAO_REALIZADO' : 'REALIZADO',
          gnExtras: naoRealiza ? { erro: { motivo: 'Conta do recebedor encerrada' } } : undefined,
          horario: { solicitacao: new Date().toISOString(), liquidacao: new Date().toISOString() },
          favorecido: { chave: e.corpo.favorecido.chave, identificacao: { nome: t.nome, cpf: mascarar(t.cpf) } },
        })
      }
      responder(res, 404, { nome: 'rota_desconhecida' })
    })
  })
  .listen(porta, '127.0.0.1', () => console.log(`efi falsa em http://127.0.0.1:${porta}`))
