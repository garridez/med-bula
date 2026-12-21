/**
 * OpenAI falsa para os testes da escuta (SÓ TESTE).
 *
 *   npx tsx scripts/ia_falsa.ts 5596
 *
 * - POST /v1/audio/transcriptions: devolve, a cada trecho, a próxima fala de
 *   uma consulta roteirizada.
 * - POST /v1/chat/completions: para "organizar_consulta_em_soap", monta os
 *   blocos a partir das falas que aparecem no texto e pula o que o registro
 *   (no contexto) já tem, como o modelo de verdade é instruído a fazer.
 *   Outros pedidos recebem uma resposta mínima válida.
 * - GET /_estado: quantos pedidos de cada tipo chegaram.
 */
import http from 'node:http'

const porta = Number(process.argv[2] || 5596)
const FALAS = [
  'Bom dia, o que trouxe a senhora aqui hoje? Doutor, estou com dor de cabeça forte há três dias, latejante, do lado direito.',
  'Piora com a luz e tenho enjoo. Já tomei paracetamol e não melhorou. Vou medir a pressão: deu cento e trinta por oitenta.',
  'Pelo que a senhora descreve parece enxaqueca sem aura. Vou receitar dipirona e pedir para voltar em quinze dias.',
]
const BLOCOS: Array<{ bloco: string; marca: RegExp; texto: string }> = [
  { bloco: 'S', marca: /dor de cabe[cç]a/i, texto: 'Cefaleia latejante à direita há 3 dias, com fotofobia e náusea. Paracetamol sem melhora.' },
  { bloco: 'A', marca: /enxaqueca/i, texto: 'Enxaqueca sem aura.' },
  { bloco: 'P', marca: /dipirona/i, texto: 'Dipirona. Retorno em 15 dias.' },
]
let fala = 0
const estado: Record<string, number> = {}

function responder(res: http.ServerResponse, status: number, corpo: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(corpo))
}

http
  .createServer((req, res) => {
    const partes: Buffer[] = []
    req.on('data', (c) => partes.push(c))
    req.on('end', () => {
      const url = req.url ?? ''
      if (req.method === 'GET' && url === '/_estado') return responder(res, 200, { ...estado, fala })
      if (req.method === 'POST' && url === '/_reiniciar') {
        fala = 0
        for (const k of Object.keys(estado)) delete estado[k]
        return responder(res, 200, { ok: true })
      }
      if (req.method === 'POST' && url === '/v1/audio/transcriptions') {
        estado.transcricoes = (estado.transcricoes ?? 0) + 1
        const text = FALAS[fala % FALAS.length]
        fala++
        return responder(res, 200, { text })
      }
      if (req.method === 'POST' && url === '/v1/chat/completions') {
        let corpo: any = {}
        try {
          corpo = JSON.parse(Buffer.concat(partes).toString('utf8'))
        } catch {}
        const nome = corpo?.response_format?.json_schema?.name ?? 'sem_nome'
        estado[nome] = (estado[nome] ?? 0) + 1
        const usuario = String(corpo?.messages?.find((m: any) => m.role === 'user')?.content ?? '')
        let dados: any = {}
        if (nome === 'organizar_consulta_em_soap') {
          const [contexto, conversa = ''] = usuario.split('## Texto da consulta')
          const blocos = BLOCOS.filter((b) => b.marca.test(conversa) && !contexto.includes(b.texto)).map(({ bloco, texto }) => ({ bloco, texto }))
          dados = { blocos, duvidas: [] }
          if (/cento e trinta por oitenta/.test(conversa) && !/130\/80/.test(contexto)) dados.vitais = { bp: '130/80' }
        } else if (/resumo/.test(nome)) {
          dados = { resumo: 'Primeira consulta registrada no med.bula.', pontos: [] }
        } else {
          dados = { sugestoes: [], resposta: 'ok', fontes: [] }
        }
        return responder(res, 200, {
          choices: [{ message: { content: JSON.stringify(dados) }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 10 },
          model: corpo?.model ?? 'falso',
        })
      }
      responder(res, 404, { error: { message: 'rota falsa inexistente' } })
    })
  })
  .listen(porta, '127.0.0.1', () => console.log(`ia falsa em ${porta}`))
