// @ts-nocheck
/**
 * Equivalência dos pedidos à IA antes e depois de mover para compartilhado/
 * (claude/medbula-local-windows.md, seção 10). Grava em <saida.json>:
 *  - o contexto montado de cada consulta do banco (montarContexto);
 *  - o corpo enviado ao provedor e o resultado lido, para respostas falsas
 *    que passam por todos os caminhos de leitura.
 *   DB_DATABASE=<banco com dados> npx tsx scripts/capturar_ia_equivalencia.ts <saida.json>
 * Só lê o banco.
 */
import 'reflect-metadata'
import http from 'node:http'
import { writeFileSync } from 'node:fs'
import { Ignitor } from '@adonisjs/core'

const saida = process.argv[2] || '/tmp/ia_equivalencia.json'
const corpos: any[] = []
let resposta: any = {}
const falso = http.createServer((req, res) => {
  let b = ''
  req.on('data', (c) => (b += c))
  req.on('end', () => {
    corpos.push(JSON.parse(b))
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ model: 'falso-1', usage: { prompt_tokens: 11, completion_tokens: 7 }, choices: [{ message: { content: JSON.stringify(resposta) } }] }))
  })
})
await new Promise((ok) => falso.listen(5611, '127.0.0.1', ok))
process.env.IA_BASE_URL = 'http://127.0.0.1:5611'
process.env.IA_API_KEY = 'chave-falsa'
process.env.IA_MODEL = 'falso-1'

const APP_ROOT = new URL('../', import.meta.url)
const IMPORTER = (f: string) => (f.startsWith('./') || f.startsWith('../') ? import(new URL(f, APP_ROOT).href) : import(f))
const app = new Ignitor(APP_ROOT, { importer: IMPORTER }).createApp('console')
await app.init()
app.booting(async () => {
  await import('#start/env')
})
await app.boot()
await app.start(async () => {})

const { montarContexto, dicasParaEscuta } = await import('#services/ia/contexto')
const { gerarResumo, gerarSugestoes, organizarTranscricao, responderPergunta } = await import('#services/ia/tarefas')
const Appointment = (await import('#models/appointment')).default
const { DateTime, Settings } = await import('luxon')

// Relógio fixo: a data de hoje e a idade não podem variar entre as duas rodadas.
const fixo = DateTime.fromISO('2026-12-24T10:00:00-03:00').toMillis()
Settings.now = () => fixo

const out: any = { contextos: [], dicas: [], pedidos: [] }
const consultas = await Appointment.query().preload('patient').preload('doctor').orderBy('id', 'asc')
for (const c of consultas) {
  if (!c.patient || !c.doctor) continue
  const ctx = await montarContexto(c, c.doctor, c.patient)
  out.contextos.push({ id: c.id, ...ctx })
  out.dicas.push({ id: c.id, ...(await dicasParaEscuta(c.doctor, c.patient)) })
}

const contexto = out.contextos.find((x) => x.texto.includes('Consulta de'))?.texto ?? out.contextos[0]?.texto ?? 'contexto vazio'
async function rodar(nome: string, r: any, fn: () => Promise<any>) {
  resposta = r
  const antes = corpos.length
  let resultado: any
  try {
    resultado = await fn()
  } catch (e: any) {
    resultado = { erro: e?.constructor?.name, codigo: e?.codigo, msg: e?.message }
  }
  out.pedidos.push({ nome, corpo: corpos.slice(antes), resultado })
}
const blocos = [
  { bloco: 'S', texto: 'Dor de garganta há 5 dias — piora ao engolir.' },
  { bloco: 'o', texto: 'Amígdalas hiperemiadas com placas.' },
  { bloco: 'X', texto: 'inválido' },
  { bloco: 'A', texto: '' },
  { bloco: 'P', texto: 'Amoxicilina 500 mg 8/8 h por 10 dias.' + 'x'.repeat(5000) },
]
const vitais = { bp: '130/85', hr: 400, rr: 18, temp: '38.2', spo2: 98, weight: null, height: 170 }
await rodar('organizar', { blocos, vitais, duvidas: ['Dose do paracetamol?', '', 'a', 'b', 'c'] }, () => organizarTranscricao(contexto, 'texto da consulta', {}))
await rodar('organizar_parcial', { blocos: blocos.slice(0, 2) }, () => organizarTranscricao(contexto, 'texto parcial', { parcial: true }))
await rodar(
  'organizar_ganchos',
  { blocos, vitais: { bp: '12/8' }, ganchos: [{ categoria: 'time', texto: 'Torce para o Flamengo' }, { categoria: 'pet', texto: '' }, { texto: 'x'.repeat(300) }] },
  () => organizarTranscricao(contexto, 'texto com ganchos', { ganchos: { existentes: ['Gosta de pescar', 'Tem um cão chamado Rex'] } })
)
await rodar('organizar_ganchos_vazios', { blocos: [] }, () => organizarTranscricao(contexto, 'texto', { ganchos: { existentes: [] } }))
await rodar(
  'sugestoes',
  {
    sugestoes: [
      { bloco: 'A', tipo: 'cid', titulo: 'CID da amigdalite', texto: 'Cabe no A.', cid_codigo: 'j03.9', cid_descricao: 'Amigdalite aguda' },
      { bloco: 'A', tipo: 'cid', titulo: 'CID inválido', texto: 'x', cid_codigo: '123' },
      { bloco: 'S', tipo: 'orientacao', titulo: 'Orientação', texto: 'Beba água — muita.' },
      { bloco: 'O', tipo: 'texto', titulo: 'Complemento', texto: 'Linfonodos cervicais dolorosos.' },
      { bloco: 'Z', tipo: 'texto', titulo: 'Bloco errado', texto: 'x' },
      { bloco: 'P', tipo: 'vitais', titulo: 'Tipo errado', texto: 'x' },
      { bloco: 'P', tipo: 'texto', titulo: '', texto: 'sem título' },
      { bloco: 'P', tipo: 'texto', titulo: 'Sexta', texto: 'fica de fora' },
    ],
  },
  () => gerarSugestoes(contexto)
)
await rodar('resumo', { resumo: 'Paciente – hipertensa.', pontos: Array.from({ length: 7 }, (_, i) => ({ texto: `ponto ${i}`, fonte: 'ficha do paciente' })) }, () => gerarResumo(contexto))
await rodar('resumo_vazio', { resumo: '', pontos: [] }, () => gerarResumo(contexto))
await rodar('pergunta', { resposta: 'Sim.', fontes: ['ficha do paciente'] }, () => responderPergunta(contexto, 'Ela tem alergia?'))

writeFileSync(saida, JSON.stringify(out, null, 1))
console.log(`contextos ${out.contextos.length}, dicas ${out.dicas.length}, pedidos ${out.pedidos.length} -> ${saida}`)
falso.close()
await app.terminate()
process.exit(0)
