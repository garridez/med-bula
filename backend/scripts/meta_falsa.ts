/**
 * Graph API da Meta, falsa, para teste local (etapa 4).
 *
 *   npx tsx scripts/meta_falsa.ts 5598
 *   WHATSAPP_PROVIDER=meta WHATSAPP_GRAPH_URL=http://127.0.0.1:5598 WHATSAPP_TOKEN=x WHATSAPP_PHONE_NUMBER_ID=1
 *
 *   POST /:versao/:phone/messages   grava e responde { messages: [{ id: 'wamid.…' }] }
 *   GET  /_mensagens                o que chegou (template, to, parâmetros, callback)
 *   POST /_falhar { vezes, codigo }  as próximas N respostas são erro da Meta (400)
 *   POST /_reiniciar
 *   GET  /:versao/:phone            dados do número (tela de integridade)
 *   GET  /:versao/:waba/message_templates   modelos da conta
 *   POST /_templates { lista }      troca a lista de modelos
 *   POST /_token_invalido { sim }   leitura do número responde erro 190
 */
import { createServer } from 'node:http'

const porta = Number(process.argv[2] || 5598)
let mensagens: any[] = []
let falhar = { vezes: 0, codigo: 131026 }
let seq = 1
const MODELOS_PADRAO = [
  { name: 'medbula_documento_paciente', status: 'APPROVED', language: 'pt_BR', category: 'UTILITY' },
  { name: 'codigo_verificacao', status: 'APPROVED', language: 'pt_BR', category: 'AUTHENTICATION' },
  { name: 'medbula_link_teleconsulta', status: 'APPROVED', language: 'pt_BR', category: 'UTILITY' },
  {
    name: 'medbula_oferta_pedido',
    status: 'APPROVED',
    language: 'pt_BR',
    category: 'UTILITY',
    components: [
      { type: 'BODY', text: 'Pedido de consulta' },
      {
        type: 'BUTTONS',
        buttons: [
          { type: 'URL', text: 'Ver o pedido', url: 'https://med.bula.com.br/rede/oferta/{{1}}' },
          { type: 'URL', text: 'Definir meus horários', url: 'https://med.bula.com.br/rede/horarios' },
        ],
      },
    ],
  },
  { name: 'medbula_convite_rede', status: 'APPROVED', language: 'pt_BR', category: 'MARKETING' },
]
let modelos = [...MODELOS_PADRAO]
let tokenInvalido = false

function responder(res: any, status: number, corpo: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(corpo))
}

createServer((req, res) => {
  let bruto = ''
  req.on('data', (c) => (bruto += c))
  req.on('end', () => {
    const url = (req.url || '').split('?')[0]
    const corpo = bruto ? JSON.parse(bruto) : {}
    if (req.method === 'GET' && url === '/_mensagens') return responder(res, 200, mensagens)
    if (req.method === 'POST' && url === '/_reiniciar') {
      mensagens = []
      falhar = { vezes: 0, codigo: 131026 }
      modelos = [...MODELOS_PADRAO]
      tokenInvalido = false
      return responder(res, 200, { ok: true })
    }
    if (req.method === 'POST' && url === '/_falhar') {
      falhar = { vezes: Number(corpo.vezes || 1), codigo: Number(corpo.codigo || 131026) }
      return responder(res, 200, { ok: true })
    }
    if (req.method === 'POST' && url === '/_templates') {
      modelos = Array.isArray(corpo.lista) ? corpo.lista : modelos
      return responder(res, 200, { ok: true })
    }
    if (req.method === 'POST' && url === '/_token_invalido') {
      tokenInvalido = !!corpo.sim
      return responder(res, 200, { ok: true })
    }
    const t = /^\/v[\d.]+\/([^/]+)\/message_templates$/.exec(url)
    if (req.method === 'GET' && t) return responder(res, 200, { data: modelos, paging: {} })
    const n = /^\/v[\d.]+\/(\d+)$/.exec(url)
    if (req.method === 'GET' && n) {
      if (tokenInvalido) return responder(res, 400, { error: { code: 190, message: 'Invalid OAuth access token.' } })
      return responder(res, 200, { id: n[1], display_phone_number: '+55 31 3939-3339', verified_name: 'Bula.com.br', quality_rating: 'GREEN' })
    }
    const m = /^\/v[\d.]+\/([^/]+)\/messages$/.exec(url)
    if (req.method === 'POST' && m) {
      const comp = corpo.template?.components ?? []
      const registro = {
        to: corpo.to,
        template: corpo.template?.name,
        idioma: corpo.template?.language?.code,
        corpo: (comp.find((c: any) => c.type === 'body')?.parameters ?? []).map((p: any) => p.text),
        botao: comp.find((c: any) => c.type === 'button')?.parameters?.[0]?.text ?? null,
        botao2: comp.find((c: any) => c.type === 'button' && c.index === '1')?.parameters?.[0]?.text ?? null,
        callback: corpo.biz_opaque_callback_data ?? null,
        autorizacao: req.headers.authorization ? 'sim' : 'nao',
        wamid: null as string | null,
      }
      if (falhar.vezes > 0) {
        falhar.vezes--
        mensagens.push({ ...registro, erro: falhar.codigo })
        return responder(res, 400, { error: { code: falhar.codigo, message: 'Erro simulado', error_data: { details: 'Erro simulado da Meta' } } })
      }
      registro.wamid = `wamid.teste${seq++}`
      mensagens.push(registro)
      return responder(res, 200, { messaging_product: 'whatsapp', contacts: [{ wa_id: corpo.to }], messages: [{ id: registro.wamid }] })
    }
    return responder(res, 404, { error: { message: 'rota falsa inexistente' } })
  })
}).listen(porta, '127.0.0.1', () => console.log(`meta falsa em ${porta}`))
