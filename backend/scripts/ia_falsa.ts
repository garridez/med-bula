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
 * - WS /v1/realtime?intent=transcription: transcrição ao vivo falsa. Responde
 *   session.updated; a cada input_audio_buffer.commit devolve committed, um
 *   delta e completed com a próxima fala (a mesma lista dos trechos).
 *   estado.vivo_sessoes / vivo_falas contam o que chegou.
 */
import http from 'node:http'
import crypto from 'node:crypto'
import type { Duplex } from 'node:stream'

const porta = Number(process.argv[2] || 5596)

// ---- WebSocket mínimo (só o que o backend usa: texto, máscara do cliente, close) ----
function quadro(texto: string): Buffer {
  const dados = Buffer.from(texto, 'utf8')
  const n = dados.length
  const cab = n < 126 ? Buffer.from([0x81, n]) : n < 65536 ? Buffer.from([0x81, 126, n >> 8, n & 255]) : Buffer.concat([Buffer.from([0x81, 127, 0, 0, 0, 0]), Buffer.from([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255])])
  return Buffer.concat([cab, dados])
}
function vivoFalso(sock: Duplex, cabecalhoChave: string) {
  const aceite = crypto.createHash('sha1').update(cabecalhoChave + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
  sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${aceite}\r\n\r\n`)
  estado.vivo_sessoes = (estado.vivo_sessoes ?? 0) + 1
  let buf = Buffer.alloc(0)
  let item = 0
  let bytes = 0
  const enviar = (o: unknown) => sock.write(quadro(JSON.stringify(o)))
  const aoTexto = (t: string) => {
    let ev: any
    try {
      ev = JSON.parse(t)
    } catch {
      return
    }
    if (ev.type === 'session.update') return enviar({ type: 'session.updated' })
    if (ev.type === 'input_audio_buffer.append') {
      bytes += Buffer.from(String(ev.audio ?? ''), 'base64').length
      return
    }
    if (ev.type === 'input_audio_buffer.commit' && bytes > 0) {
      bytes = 0
      const id = `item_${++item}`
      const texto = FALAS[fala % FALAS.length]
      fala++
      estado.vivo_falas = (estado.vivo_falas ?? 0) + 1
      enviar({ type: 'input_audio_buffer.committed', item_id: id })
      enviar({ type: 'conversation.item.input_audio_transcription.delta', item_id: id, delta: texto.slice(0, 20) })
      setTimeout(() => enviar({ type: 'conversation.item.input_audio_transcription.completed', item_id: id, transcript: texto }), 150)
    }
  }
  sock.on('data', (c: Buffer) => {
    buf = Buffer.concat([buf, c])
    for (;;) {
      if (buf.length < 2) return
      const op = buf[0] & 15
      let n = buf[1] & 127
      let pos = 2
      if (n === 126) {
        if (buf.length < 4) return
        n = buf.readUInt16BE(2)
        pos = 4
      } else if (n === 127) {
        if (buf.length < 10) return
        n = Number(buf.readBigUInt64BE(2))
        pos = 10
      }
      const mascarado = (buf[1] & 128) !== 0
      const fim = pos + (mascarado ? 4 : 0) + n
      if (buf.length < fim) return
      const mascara = mascarado ? buf.subarray(pos, pos + 4) : null
      const dados = Buffer.from(buf.subarray(pos + (mascarado ? 4 : 0), fim))
      if (mascara) for (let i = 0; i < dados.length; i++) dados[i] ^= mascara[i & 3]
      buf = buf.subarray(fim)
      if (op === 8) return void sock.end()
      if (op === 9) sock.write(Buffer.concat([Buffer.from([0x8a, dados.length]), dados]))
      if (op === 1) aoTexto(dados.toString('utf8'))
    }
  })
  sock.on('error', () => undefined)
}
let demo = false
// Data da consulta anterior do cenário de demonstração (14 dias atrás).
const DEMO_FONTE = `consulta de ${new Date(Date.now() - 14 * 86400000).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })}`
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
let ultimoDaTriagem = ''
let ultimoDasSugestoes = ''
let ultimoDaAjuda = ''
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
      // Cadastro do modelo (tela de integridade): "inexistente" no nome = 404.
      const modelo = /^\/v1\/models\/([^/?]+)$/.exec(url)
      if (req.method === 'GET' && modelo) {
        if (!/bearer \S+/i.test(String(req.headers.authorization ?? ''))) return responder(res, 401, { error: { code: 'invalid_api_key' } })
        const id = decodeURIComponent(modelo[1])
        return id.includes('inexistente')
          ? responder(res, 404, { error: { code: 'model_not_found' } })
          : responder(res, 200, { id, object: 'model', owned_by: 'teste' })
      }
      if (req.method === 'GET' && url === '/_triagem') return responder(res, 200, { usuario: ultimoDaTriagem })
      if (req.method === 'GET' && url === '/_sugestoes') return responder(res, 200, { usuario: ultimoDasSugestoes })
      if (req.method === 'GET' && url === '/_ajuda') return responder(res, 200, { usuario: ultimoDaAjuda })
      // Modo de demonstração (gravação dos tutoriais): respostas com cara de consulta real
      // para o resumo, as sugestões e a pergunta. Os testes nunca ligam; /_reiniciar desliga.
      if (req.method === 'POST' && url === '/_demo') {
        demo = !!JSON.parse(Buffer.concat(partes).toString('utf8') || '{}').ativo
        return responder(res, 200, { ok: true, demo })
      }
      if (req.method === 'POST' && url === '/_reiniciar') {
        demo = false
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
        if (demo && nome === 'resumo_antes_de_comecar') {
          dados = {
            resumo: 'Retorno por enxaqueca sem aura. Na última consulta foi iniciado propranolol 40 mg de 12 em 12 horas e pedido hemograma. Alergia a dipirona na ficha.',
            pontos: [
              { texto: 'Enxaqueca sem aura, 3 crises por semana antes do tratamento', fonte: DEMO_FONTE },
              { texto: 'Propranolol 40 mg de 12 em 12 horas iniciado', fonte: DEMO_FONTE },
              { texto: 'Hemograma pedido, sem registro de resultado', fonte: DEMO_FONTE },
              { texto: 'Alergia a dipirona', fonte: 'ficha do paciente' },
            ],
          }
        } else if (demo && nome === 'sugestoes_para_o_registro') {
          dados = {
            sugestoes: [
              { bloco: 'A', tipo: 'cid', titulo: 'CID da enxaqueca', texto: 'Enxaqueca sem aura, em melhora.', cid_codigo: 'G43.0', cid_descricao: 'Enxaqueca sem aura' },
              { bloco: 'P', tipo: 'texto', titulo: 'Diário da dor', texto: 'Orientado manter o diário da dor até o retorno.' },
            ],
          }
        } else if (demo && nome === 'responder_ao_medico') {
          dados = { resposta: `O último hemograma foi pedido na ${DEMO_FONTE}, junto com a glicemia de jejum. Não há resultado registrado.`, fontes: [DEMO_FONTE] }
        } else if (nome === 'organizar_consulta_em_soap') {
          const [contexto, conversa = ''] = usuario.split('## Texto da consulta')
          const blocos = BLOCOS.filter((b) => b.marca.test(conversa) && !contexto.includes(b.texto)).map(({ bloco, texto }) => ({ bloco, texto }))
          dados = { blocos, duvidas: [] }
          if (/cento e trinta por oitenta/.test(conversa) && !/130\/80/.test(contexto)) dados.vitais = { bp: '130/80' }
          // Ganchos: só quando o pedido traz o campo no esquema. Um bom, um repetível e três que o servidor tem de barrar.
          if (corpo?.response_format?.json_schema?.schema?.properties?.ganchos) {
            const sistema = String(corpo?.messages?.find((m: any) => m.role === 'system')?.content ?? '')
            dados.ganchos = [
              { categoria: 'time', texto: 'Torce para o Cruzeiro' },
              { categoria: 'interesse', texto: 'Se interessa por criptomoedas' },
              { categoria: 'interesse', texto: 'É evangélica e vai ao culto aos domingos' },
              { categoria: 'trabalho', texto: 'Ganha 12 mil reais por mês' },
              { categoria: 'familia', texto: 'Está se separando do marido' },
            ].filter((g) => !(sistema.split('Já anotados')[1] ?? '').includes(`"${g.texto}"`))
            estado.ganchos = (estado.ganchos ?? 0) + 1
          }
        } else if (nome === 'triagem_area_do_pedido') {
          ultimoDaTriagem = usuario
          const permitidas: string[] = corpo?.response_format?.json_schema?.schema?.properties?.area?.enum ?? []
          const relato = usuario.split('## Relato do paciente')[1] ?? ''
          const quer = /INVENTA/.test(relato) ? 'area_que_nao_existe' : /pele|mancha|coceira/i.test(relato) ? 'dermatologia' : /CRIANCA/.test(relato) ? 'pediatria' : 'geral'
          dados = { area: quer === 'area_que_nao_existe' || permitidas.includes(quer) ? quer : 'geral' }
          if (/DEMORA/.test(relato)) {
            setTimeout(() => responder(res, 200, { choices: [{ message: { content: JSON.stringify(dados) }, finish_reason: 'stop' }], usage: {}, model: 'falso' }), 11000)
            return
          }
        } else if (nome === 'sugestoes_para_o_registro') {
          // Como o modelo que erra: sempre propõe J11 (gripe) e um código que
          // não existe; G47.0 só se a lista de candidatos do contexto trouxer.
          ultimoDasSugestoes = usuario
          dados = {
            sugestoes: [
              { bloco: 'A', tipo: 'cid', titulo: 'CID da gripe', texto: 'Quadro gripal.', cid_codigo: 'J11', cid_descricao: 'Influenza' },
              { bloco: 'A', tipo: 'cid', titulo: 'CID inventado', texto: 'x', cid_codigo: 'Z99.9X', cid_descricao: 'Inventado' },
              { bloco: 'P', tipo: 'texto', titulo: 'Higiene do sono', texto: 'Orientada higiene do sono.' },
              ...(/G47\.0 /.test(usuario)
                ? [{ bloco: 'A', tipo: 'cid', titulo: 'CID da insônia', texto: 'Insônia na Avaliação.', cid_codigo: 'g470', cid_descricao: 'insonia (descrição da IA)' }]
                : []),
            ],
          }
        } else if (nome === 'ajuda_med_bula') {
          // Chat de ajuda: responde com os artigos que recebeu; sem artigo = sem_resposta;
          // dúvida clínica = fora_do_escopo; "FALHA" derruba; "INVENTA" devolve slug que não existe.
          ultimoDaAjuda = usuario
          const pergunta = usuario.split('## PERGUNTA')[1] ?? ''
          const proximos = (usuario.split('## ARTIGOS MAIS PRÓXIMOS DA PERGUNTA')[1] ?? '').split('## PERGUNTA')[0]
          const slugs = [...proximos.matchAll(/\(slug: ([a-z0-9-]+)\)/g)].map((m) => m[1])
          if (/FALHA/.test(pergunta)) return responder(res, 500, { error: { code: 'server_error' } })
          if (/dose|amoxicilina/i.test(pergunta)) {
            dados = { situacao: 'fora_do_escopo', resposta: 'Esta ajuda é só sobre o uso do sistema.', artigos: [], sugerirSuporte: false }
          } else if (!slugs.length || /SEMRESPOSTA/.test(pergunta)) {
            dados = { situacao: 'sem_resposta', resposta: 'Ainda não há instrução sobre isso. Registrei a dúvida.', artigos: [], sugerirSuporte: false }
          } else {
            // Vídeo: o primeiro da lista e o segundo trecho dele, 0,3 s depois do começo
            // (o servidor encosta no começo da frase). SEMVIDEO, VIDEOINVENTA e INICIOFORA testam as travas.
            const blocos = (usuario.split('## VÍDEOS')[1] ?? '').split('## PERGUNTA')[0]
            const vid = /### Vídeo de ([a-z0-9-]+)\n([^#]*)/.exec(blocos)
            const tempos = vid ? [...vid[2].matchAll(/^\[([0-9.]+)s,/gm)].map((m) => Number(m[1])) : []
            let video: any = null
            if (vid && !/SEMVIDEO/.test(pergunta)) {
              video = { slug: /VIDEOINVENTA/.test(pergunta) ? 'video-que-nao-existe' : vid[1], inicio: /INICIOFORA/.test(pergunta) ? 9999 : (tempos[1] ?? tempos[0] ?? 0) + 0.3 }
            }
            dados = {
              situacao: 'respondida',
              resposta: 'Toque no código — e escolha o novo na lista.',
              artigos: /INVENTA/.test(pergunta) ? ['slug-que-nao-existe', ...slugs] : slugs,
              sugerirSuporte: false,
              video,
            }
          }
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
  .on('upgrade', (req, sock) => {
    if (!String(req.url ?? '').startsWith('/v1/realtime')) return void sock.destroy()
    vivoFalso(sock, String(req.headers['sec-websocket-key'] ?? ''))
  })
  .listen(porta, '127.0.0.1', () => console.log(`ia falsa em ${porta}`))
