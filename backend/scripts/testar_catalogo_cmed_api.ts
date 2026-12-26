// @ts-nocheck
/**
 * Catálogo pela lista de preços da CMED e medicamento fora do catálogo na
 * receita controlada (26/12/2026). Desenho: claude/catalogo-cmed-e-fora-do-catalogo.md.
 *
 *   rodar_catalogo.sh <banco>
 *
 * Sobe uma página da CMED falsa (porta 5604) com duas listas reduzidas feitas
 * da lista real de 24/12/2026, roda `node ace catalogo:cmed` e confere banco,
 * busca, classificação, emissão e integridade. SÓ EM BANCO DESCARTÁVEL.
 */
import pg from 'pg'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import os from 'node:os'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { lerPlanilhaXlsx } from '../app/services/catalogo/xlsx.ts'
import {
  tituloCmed,
  concentracaoDaApresentacao,
  formaDaApresentacao,
  embalagemDaApresentacao,
  unidadeDaApresentacao,
  uuidV5,
  acharArquivo,
  decidirLinha,
  montarReferencia,
  limparEspacos,
} from '../app/services/catalogo/cmed_texto.ts'
import { dosesDoTitulo, doseDaPosologia, chavePosologia, limparSugestoes, volumeDoSubtitulo } from '../app/services/catalogo/dose_aplicacao.ts'
import { classificarCatalogo, classificarItens, montarIndicePalavras, manualCompleto } from '../app/services/compartilhado/classificacao_sncr.ts'

const API = process.env.API || 'http://127.0.0.1:3399'
const FIX = process.env.CMED_FIXTURES || '/home/claude/cmed/fixtures'
const REAL = process.env.CMED_REAL || ''
const banco = process.env.DB_DATABASE || ''
if (!/(_teste|_test|_e\d+)$/.test(banco)) {
  console.error(`Banco "${banco}" não parece descartável.`)
  process.exit(2)
}
const pool = new pg.Pool({
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 5432),
  user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD || undefined,
  database: banco,
})
const q = (sql: string, p: unknown[] = []) => pool.query(sql, p)
const um = async (sql: string, p: unknown[] = []) => (await q(sql, p)).rows[0]
let falhas = 0
let total = 0
function ck(nome: string, ok: boolean, extra = '') {
  total++
  console.log((ok ? '  OK    ' : '  FALHA ') + nome + (extra ? ` -> ${extra}` : ''))
  if (!ok) falhas++
}
async function chamar(metodo: string, caminho: string, token?: string | null, corpo?: unknown) {
  const r = await fetch(`${API}${caminho}`, {
    method: metodo,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
  })
  const t = await r.text()
  let body: any = t
  try {
    body = t ? JSON.parse(t) : null
  } catch {}
  return { status: r.status, body }
}
const msg = (r: any) => r.body?.error || r.body?.message || JSON.stringify(r.body).slice(0, 300)
const S = String(Date.now() % 100000).padStart(5, '0')
function cpfCom(base9: string) {
  const d = base9.split('').map(Number)
  for (const t of [9, 10]) {
    let s = 0
    for (let i = 0; i < t; i++) s += d[i] * (t + 1 - i)
    d.push(((s * 10) % 11) % 10)
  }
  return d.join('')
}

// ---- CMED falsa
const LISTA1 = 'lista_pmc_20261210_100000000.xlsx'
const LISTA2 = 'lista_pmc_20261224_100000000.xlsx'
const cmed = { lista: LISTA1, modo: 'ok' as 'ok' | '500' | 'semlink' | 'corrompido', pedidos: 0 }
const servidor = http.createServer((req, res) => {
  if (req.url === '/precos') {
    if (cmed.modo === '500') return res.writeHead(500).end('fora')
    const links =
      cmed.modo === 'semlink'
        ? '<p>Página nova sem os links</p>'
        : `<a href="/arquivos/lista_pmc_20251101_090000000.xlsx/@@download/file">antiga</a>
           <a href="/arquivos/${cmed.lista}/@@download/file">PMC</a>
           <a href="/arquivos/lista_pmvg_20261224_100000000.xlsx/@@download/file">PMVG</a>`
    return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<html><body>${links}</body></html>`)
  }
  const m = /^\/arquivos\/([^/]+)\/@@download\/file$/.exec(req.url ?? '')
  if (m) {
    cmed.pedidos++
    if (cmed.modo === 'corrompido') return res.writeHead(200).end(Buffer.from('isto não é um xlsx'.repeat(100)))
    const f = path.join(FIX, m[1])
    if (!fs.existsSync(f)) return res.writeHead(404).end()
    return res.writeHead(200, { 'content-length': fs.statSync(f).size }).end(fs.readFileSync(f))
  }
  res.writeHead(404).end()
})

// Assíncrono: a CMED falsa roda neste mesmo processo e precisa do event loop livre.
function aceCmed(...args: string[]): Promise<{ status: number | null; saida: string }> {
  return new Promise((ok) => {
    const p = spawn('node', ['ace', 'catalogo:cmed', ...args], { cwd: path.join(process.cwd(), 'build'), env: process.env })
    let saida = ''
    p.stdout.on('data', (d) => (saida += d))
    p.stderr.on('data', (d) => (saida += d))
    p.on('close', (status) => ok({ status, saida: saida.replace(/\x1b\[[0-9;]*m/g, '') }))
  })
}
const ultimaAtualizacao = () => um(`SELECT * FROM catalogo_atualizacoes ORDER BY id DESC LIMIT 1`)

async function main() {
  await new Promise((r) => servidor.listen(5604, '127.0.0.1', r))
  // ------------------------------------------------------------------ [1]
  console.log('[1] Texto da CMED → campos do catálogo')
  ck('título: marca', tituloCmed('SEMAVY') === 'Semavy')
  ck('título: genérico com "de"', tituloCmed('CLORIDRATO DE SERTRALINA') === 'Cloridrato de Sertralina')
  const c1 = concentracaoDaApresentacao('1,34 MG/ML SOL INJ SC CT CAR VD TRANS X 3 ML + CAN APLIC + 4 AGU')
  ck('concentração 1,34 mg/mL', c1.conc === '1,34 mg/mL', JSON.stringify(c1))
  ck('associação entre parênteses', concentracaoDaApresentacao('(50 + 1000) MG COM REV CT BL AL AL X 14').conc === '50 mg + 1000 mg')
  const formas: Array<[string, string | null]> = [
    ['SOL INJ SC CT CAR', 'Solução injetável'],
    ['COM REV LIB PROL CT ENV', 'Comprimido revestido de liberação prolongada'],
    ['PO LIOF SOL INJ IV CT FA', 'Pó liofilizado para solução injetável'],
    ['CAP DURA CT BL', 'Cápsula dura'],
    ['CAP GEL MOLE CT BL', 'Cápsula gelatinosa mole'],
    ['SOL GOT OR CT FR', 'Solução oral em gotas'],
    ['CREM DERM CT BG', 'Creme dermatológico'],
    ['POM DERM CT BG', 'Pomada dermatológica'],
    ['XPE CT FR', 'Xarope'],
    ['COMP REV CT BL', 'Comprimido revestido'],
    ['SUS SPR NAS CT FR', 'Suspensão nasal em spray'],
    ['CT 1 SER X 3 ML', null],
  ]
  for (const [a, f] of formas) ck(`forma: ${a}`, formaDaApresentacao(a) === f, String(formaDaApresentacao(a)))
  ck('embalagem: 2 × 3 mL', embalagemDaApresentacao('1,34 MG/ML SOL INJ SC CT 2 CAR VD TRANS X 3 ML + 2 CAN APLIC + 8 AGU') === '2 × 3 mL')
  ck('embalagem: 30 un', embalagemDaApresentacao('50 MG COM CT BL AL AL X 30') === '30 un')
  ck('unidade da caneta', unidadeDaApresentacao('Solução injetável', '1,34 MG/ML SOL INJ SC CT CAR VD TRANS X 3 ML + CAN APLIC')?.[0] === 'caneta')
  const u = uuidV5('cmed:540926070071207')
  ck('UUID v5 estável e válido', u === uuidV5('cmed:540926070071207') && /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(u), u)
  const pagina = acharArquivo(
    '<a href="/x/lista_pmc_20251101_1.xlsx/@@download/file">a</a> <a href="/x/lista_pmc_20261224_112947124.xlsx/@@download/file">b</a> <a href="/x/lista_pmvg_20261230_1.xlsx/@@download/file">c</a>',
    'https://www.gov.br/anvisa/pt-br/assuntos/medicamentos/cmed/precos'
  )
  ck('página: pega a lista PMC mais recente (e não a PMVG)', pagina?.nome === 'lista_pmc_20261224_112947124.xlsx' && pagina?.publicadaEm === '2026-12-24' && pagina.url.startsWith('https://www.gov.br/x/'), JSON.stringify(pagina))

  const ref = montarReferencia([
    { title: 'Ozempic 1,34 mg/mL', subtitle: 'Solução injetável • 1 un', description: 'Semaglutida 1,34 mg/mL', list_type: 'N/A', prescription_type: 'Receita em duas vias', ean1: '7897705202548' },
    { title: 'Zoloft 50 mg', subtitle: 'Comprimido revestido • 30 un', description: 'Cloridrato de Sertralina 50 mg', list_type: 'C1', prescription_type: 'Branca (Controle Especial)', ean1: '111' },
    { title: 'Dalacin T 10 mg/mL', subtitle: 'Solução tópica • 30 mL', description: 'Clindamicina 10 mg/mL', list_type: 'Antibiótico', prescription_type: 'Simples', ean1: '222' },
    { title: 'Dalacin C 300 mg', subtitle: 'Cápsula • 16 un', description: 'Cloridrato de Clindamicina 300 mg', list_type: 'Antibiótico', prescription_type: 'Antibiótico - 2 vias', ean1: '333' },
  ])
  const linha = (o: Record<string, string>) => ({
    'SUBSTÂNCIA': 'SEMAGLUTIDA', 'PRODUTO': 'SEMAVY', 'APRESENTAÇÃO': '1,34 MG/ML SOL INJ SC CT CAR VD TRANS X 3 ML + CAN APLIC + 4 AGU',
    'CÓDIGO GGREM': '540926070071307', 'EAN 1': '7891142985217', 'RESTRIÇÃO HOSPITALAR': 'Não', 'TARJA': 'Tarja Vermelha sob restrição',
    'LABORATÓRIO': 'COSMED INDUSTRIA', 'TIPO DE PRODUTO (STATUS DO PRODUTO)': 'Novo', 'REGISTRO': '1781710070027', ...o,
  })
  const d1 = decidirLinha(linha({}), ref, '2026-12-24')
  ck('Semavy entra, com o tipo herdado da semaglutida (retenção)', d1.entra && d1.linha.prescription_type === 'Receita em duas vias' && classificarCatalogo(d1.linha.list_type, d1.linha.prescription_type, d1.linha.description) === 'RET', JSON.stringify(d1.entra ? d1.linha : d1))
  ck('...título, subtítulo, descrição e unidade', d1.entra && d1.linha.title === 'Semavy 1,34 mg/mL' && d1.linha.subtitle === 'Solução injetável • 3 mL' && d1.linha.description === 'Semaglutida 1,34 mg/mL' && d1.linha.unit_singular === 'caneta')
  ck('EAN que o catálogo já tem fica de fora', decidirLinha(linha({ 'EAN 1': '7897705202548' }), ref, 'x').motivo === 'duplicado')
  ck('mesma marca e concentração com outro EAN fica de fora', decidirLinha(linha({ 'PRODUTO': 'OZEMPIC', 'EAN 1': '999' }), ref, 'x').motivo === 'duplicado')
  ck('restrição hospitalar fica de fora', decidirLinha(linha({ 'RESTRIÇÃO HOSPITALAR': 'Sim' }), ref, 'x').motivo === 'hospitalar')
  ck('substância desconhecida com Tarja Preta fica de fora (segurança)', decidirLinha(linha({ 'SUBSTÂNCIA': 'XYZOLAMIDA', 'TARJA': 'Tarja Preta' }), ref, 'x').motivo === 'seguranca')
  ck('...com "sob restrição" também', decidirLinha(linha({ 'SUBSTÂNCIA': 'XYZOLAMIDA' }), ref, 'x').motivo === 'seguranca')
  const dv = decidirLinha(linha({ 'SUBSTÂNCIA': 'XYZOLAMIDA', 'TARJA': 'Tarja Vermelha' }), ref, 'x')
  ck('...com Tarja Vermelha entra como receita simples', dv.entra && dv.linha.prescription_type === 'Simples' && dv.linha.list_type === null)
  const top = decidirLinha(linha({ 'SUBSTÂNCIA': 'CLINDAMICINA', 'PRODUTO': 'CLINDAGEL', 'APRESENTAÇÃO': '10 MG/ML SOL TOP CT FR X 30 ML', 'EAN 1': '444' }), ref, 'x')
  const cap = decidirLinha(linha({ 'SUBSTÂNCIA': 'CLORIDRATO DE CLINDAMICINA', 'PRODUTO': 'CLINDACAPS', 'APRESENTAÇÃO': '300 MG CAP DURA CT BL X 16', 'EAN 1': '555' }), ref, 'x')
  ck('herda da mesma forma: clindamicina tópica fica simples', top.entra && top.linha.prescription_type === 'Simples', JSON.stringify(top.entra && top.linha.prescription_type))
  ck('...e a cápsula fica antimicrobiano', cap.entra && cap.linha.prescription_type === 'Antibiótico - 2 vias')
  const sert = decidirLinha(linha({ 'SUBSTÂNCIA': 'CLORIDRATO DE SERTRALINA', 'PRODUTO': 'NOVAMARCA', 'APRESENTAÇÃO': '50 MG COM REV CT BL X 30', 'EAN 1': '666' }), ref, 'x')
  ck('marca nova de sertralina herda C1 (controle especial)', sert.entra && sert.linha.list_type === 'C1' && classificarCatalogo(sert.linha.list_type, sert.linha.prescription_type, sert.linha.description) === 'RCE')
  const indice = montarIndicePalavras([...(d1.entra ? [d1.linha] : []), ...(sert.entra ? [sert.linha] : [])])
  ck('índice: "Semavy 1 mg" em texto livre vira retenção', classificarItens([{ freeText: 'Semavy 1 mg', prescriptionType: 'simples' }], new Map(), indice)[0]?.tipo === 'RET')
  ck('"Receita em duas vias" conta como retenção', classificarItens([{ freeText: 'Vitamina qualquer', prescriptionType: 'duas_vias' }], new Map(), new Map())[0]?.tipo === 'RET')
  ck('fora do catálogo: princípio GLP-1 vira retenção mesmo com receita simples', classificarItens([{ freeText: 'x', prescriptionType: 'simples', manual: { nome: 'Zempneo', principio: 'semaglutida', concentracao: '1,34 mg/mL', forma: 'Solução injetável' } }], new Map(), new Map())[0]?.tipo === 'RET')
  {
    const linhasAssoc = [
      { title: 'Paracetamol 750 mg', description: 'Paracetamol 750 mg', list_type: 'N/A', prescription_type: 'Simples' },
      { title: 'Tylex 30 mg', description: 'Paracetamol 500 mg + Fosfato de Codeína 30 mg', list_type: 'A2', prescription_type: 'Branca (Controle Especial)' },
      { title: 'Omeprazol 20 mg', description: 'Omeprazol 20 mg', list_type: 'N/A', prescription_type: 'Simples' },
      { title: 'Omepramix', description: 'Omeprazol 20 mg / Claritromicina 500 mg / Amoxicilina 500 mg', list_type: 'Antibiótico', prescription_type: 'Antibiótico - 2 vias' },
      { title: 'Neupro 4 mg / 24 horas', description: 'Rotigotina 9 mg', list_type: 'C1', prescription_type: 'Branca (Controle Especial)' },
      { title: 'Prolopa 100 mg + 25 mg', description: 'Levodopa 100 mg + Cloridrato de Benserazida 25 mg', list_type: 'N/A', prescription_type: 'Simples' },
      { title: 'Stalevo 50mg + 12,5mg + 200mg', description: 'Levodopa 50 mg + Carbidopa 12,5 mg + Entacapona 200 mg', list_type: 'C1', prescription_type: 'Branca (Controle Especial)' },
    ]
    const ia = montarIndicePalavras(linhasAssoc)
    const tx = (t: string) => classificarItens([{ freeText: t, prescriptionType: 'simples' }], new Map(), ia)[0]?.tipo ?? null
    ck('associação: "Paracetamol 750 mg" não vira controlado por causa do Tylex', tx('Paracetamol 750 mg') === null)
    ck('...a codeína, que traz o controle, continua marcada', tx('Codeína 30 mg') === 'RCE')
    ck('...a marca da associação e a associação escrita inteira também', tx('Tylex 30 mg') === 'RCE' && tx('Paracetamol + codeína 30 mg') === 'RCE')
    ck('kit com barra: omeprazol sozinho livre, claritromicina e a marca marcadas', tx('Omeprazol 20 mg') === null && tx('Claritromicina 500 mg') === 'RET' && tx('Omepramix') === 'RET')
    ck('"/ 24 horas" no título não é associação: rotigotina e Neupro marcadas', tx('Rotigotina 2 mg') === 'RCE' && tx('Neupro') === 'RCE' && !ia.has('horas'))
    ck('componente de associação comum fica livre; o que só existe na controlada, marcado', tx('Levodopa 100 mg') === null && tx('Carbidopa 25 mg') === 'RCE' && tx('Stalevo') === 'RCE')
    ck('dose não vira palavra do índice ("200mg")', ![...ia.keys()].some((k) => /^\d/.test(k)))
  }
  {
    const refCaneta = montarReferencia([
      { title: 'Ozempic 1,34 mg/mL (0,25 e 0,5 mg/dose)', subtitle: 'Solução injetável • 1 un de 1,5 mL (caneta preenchida) + 6 agulhas', description: 'Semaglutida 1,34 mg/mL', list_type: 'N/A', prescription_type: 'Receita em duas vias', ean1: '1' },
      { title: 'Ozempic 1,34 mg/mL (1 mg/dose)', subtitle: 'Solução injetável • 1 un de 3 mL (caneta preenchida) + 4 agulhas', description: 'Semaglutida 1,34 mg/mL', list_type: 'N/A', prescription_type: 'Receita em duas vias', ean1: '2' },
    ])
    const s15 = decidirLinha(linha({ 'APRESENTAÇÃO': '1,34 MG/ML SOL INJ SC CT CAR VD TRANS X 1,5 ML + CAN APLIC + 6 AGU', 'EAN 1': '71' }), refCaneta, 'x')
    const s3 = decidirLinha(linha({}), refCaneta, 'x')
    ck('caneta: título com a dose por aplicação do mesmo volume, no padrão do catálogo', s15.entra && s15.linha.title === 'Semavy 1,34 mg/mL (0,25 e 0,5 mg/dose)' && s3.entra && s3.linha.title === 'Semavy 1,34 mg/mL (1 mg/dose)', `${s15.entra && s15.linha.title} | ${s3.entra && s3.linha.title}`)
    ck('...e a versão das regras vai na origem guardada', s3.entra && s3.linha.cmed.regras === '2')
    ck('dose do título, volume e dose da posologia', JSON.stringify(dosesDoTitulo('Ozempic 1,34 mg/mL (0,25 e 0,5 mg/dose)')?.doses) === '[0.25,0.5]' && dosesDoTitulo('Berotec 100 mcg/dose') === null && volumeDoSubtitulo('1 un de 1,5 mL (caneta)') === '1,5' && doseDaPosologia('Aplicar 0,25 mg, via subcutânea') === 0.25)
    ck('"1 vez" e "uma vez", "por via" e "via" são a mesma sugestão', chavePosologia('Aplicar 0,5 mg, via subcutânea, 1 vez por semana, uso contínuo.') === chavePosologia('Aplicar 0,5 mg,  por via subcutânea, uma vez por semana, uso contínuo'))
    const sug = limparSugestoes([
      { content: 'Aplicar 0,25 mg, 1 vez por semana.', indication: 'Diabetes tipo 2' },
      { content: 'Aplicar 0,25 mg, uma vez por semana', indication: 'Obesidade' },
      { content: 'Aplicar 1 mg, uma vez por semana.', indication: 'Diabetes tipo 2' },
    ], [0.25, 0.5], 8)
    ck('repetida vira uma só com os rótulos juntos; dose que a caneta não aplica sai', sug.length === 1 && sug[0].indication === 'Diabetes tipo 2 / Obesidade', JSON.stringify(sug))
    ck('"Diabetes mellitus tipo 2" e "Diabetes tipo 2" não viram dois rótulos', limparSugestoes([{ content: 'Aplicar 0,5 mg.', indication: 'Diabetes tipo 2' }, { content: 'Aplicar 0,5 mg', indication: 'Diabetes mellitus tipo 2' }], null, 8)[0].indication === 'Diabetes tipo 2')
    ck('filtro de dose que esvazia a lista não vale', limparSugestoes([{ content: 'Aplicar 1 mg por semana' }], [0.25], 8).length === 1)
  }
  ck('manualCompleto: os quatro campos', manualCompleto({ nome: 'a', principio: 'b', concentracao: 'c', forma: 'd' }) && !manualCompleto({ nome: 'a', principio: 'b', concentracao: ' ', forma: 'd' }))

  // ------------------------------------------------------------------ [2]
  if (REAL && fs.existsSync(REAL)) {
    console.log('[2] A lista real de 24/12/2026')
    let cab: string[] | null = null
    let n = 0
    const semavy: any[] = []
    const t0 = Date.now()
    await lerPlanilhaXlsx(fs.readFileSync(REAL), 'Lista PMC', (cel) => {
      if (!cab) {
        cab = cel.map((x) => limparEspacos(x).toUpperCase())
        return
      }
      n++
      const c: Record<string, string> = {}
      cab.forEach((k, i) => (c[k] = cel[i] ?? ''))
      if (c['PRODUTO'] === 'SEMAVY') semavy.push(decidirLinha(c, montarReferencia([]), '2026-12-24'))
    })
    ck('lê as 27.165 linhas', n === 27165, `${n} linhas em ${Date.now() - t0} ms`)
    ck('Semavy nas duas apresentações', semavy.length === 2)
  }

  // ------------------------------------------------------------------ preparo
  const antes = Number((await um(`SELECT count(*)::int AS n FROM medications WHERE origem = 'cliquerx'`)).n)
  ck('catálogo do Cliquerx importado (origem cliquerx)', antes > 20000, String(antes))
  const adm = await chamar('POST', '/api/auth/login', null, { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_SENHA })
  const ADM = adm.body.token
  const email = `cmed${S}@teste.local`
  const cpfMedico = cpfCom(`8${S}100`.slice(0, 9))
  let r = await chamar('POST', '/api/admin/clinics', ADM, {
    clinic: { name: 'Consultório CMED', plan: 'consultorio' },
    initialUser: { fullName: 'Dra. Catálogo Teste', email, password: 'senha-do-medico-1', cpf: cpfMedico, crm: `8${S.slice(-3)}1`, crmUf: 'MG' },
  })
  ck('preparo: consultório', r.status === 201, msg(r))
  const medico = await um(`SELECT id FROM users WHERE email = $1`, [email])
  const dono = await um(`SELECT id FROM users WHERE role = 'super_admin' ORDER BY id LIMIT 1`)
  await q(
    `UPDATE users SET crm_verificado_em = now(), crm_verificacao_fonte = 'manual', crm_verificado_por = $2,
            address = 'Rua dos Testes, 10 - Centro, Belo Horizonte/MG', phone = '3133334444' WHERE id = $1`,
    [medico.id, dono.id]
  )
  const TK = (await chamar('POST', '/api/auth/login', null, { email, password: 'senha-do-medico-1' })).body.token
  const pac = (
    await chamar('POST', '/api/patients', TK, {
      fullName: 'Ana Catálogo Prado', phone: '31988770000', birthDate: '1980-05-02', gender: 'F',
      cpf: cpfCom(`9${S}200`.slice(0, 9)), address: 'Rua das Flores, 20', city: 'Belo Horizonte', state: 'MG', zipcode: '30140000',
    })
  ).body.data
  ck('preparo: paciente', !!pac?.id)

  // ------------------------------------------------------------------ [3]
  console.log('[3] Primeira lista')
  let a = await aceCmed()
  let u1 = await ultimaAtualizacao()
  ck('comando roda e grava "ok"', a.status === 0 && u1?.status === 'ok' && u1.arquivo === LISTA1 && String(u1.publicada_em).length > 0, a.saida.slice(-300))
  const cm = Number((await um(`SELECT count(*)::int AS n FROM medications WHERE origem = 'cmed'`)).n)
  ck('itens novos gravados com origem cmed', cm > 0 && cm === u1.novos, `${cm} / ${u1.novos}`)
  ck('...e o Cliquerx continua igual', Number((await um(`SELECT count(*)::int AS n FROM medications WHERE origem = 'cliquerx'`)).n) === antes)
  const sv = (await q(`SELECT * FROM medications WHERE origem = 'cmed' AND title ILIKE 'Semavy%' ORDER BY subtitle`)).rows
  ck('Semavy nas duas apresentações, disponível', sv.length === 2 && sv.every((x) => x.available), sv.map((x) => x.subtitle).join(' | '))
  ck('...id do GGREM, tipo retenção e unidade caneta', sv.every((x) => x.id === uuidV5(`cmed:${x.cmed.ggrem}`) && x.prescription_type === 'Receita em duas vias' && x.unit_singular === 'caneta'))
  ck('...com a origem guardada (registro, apresentação, data da lista)', sv[0].cmed.registro && sv[0].cmed.apresentacao.includes('SOL INJ') && sv[0].cmed.lista === '2026-12-10')
  ck('Ozempic do Cliquerx não duplicou', Number((await um(`SELECT count(*)::int AS n FROM medications WHERE origem = 'cmed' AND title ILIKE 'Ozempic%'`)).n) === 0)
  ck('Tarja Preta de substância desconhecida ficou de fora', !(await um(`SELECT 1 FROM medications WHERE title ILIKE 'Xyzolin%'`)) && u1.ignorados >= 1)
  ck('Tarja Vermelha desconhecida entrou como simples', (await um(`SELECT prescription_type FROM medications WHERE title ILIKE 'Placebin%'`))?.prescription_type === 'Simples')
  ck('restrição hospitalar ficou de fora', !(await um(`SELECT 1 FROM medications WHERE title ILIKE 'Hospitalin%'`)))
  ck('banco recusa linha da CMED sem a origem guardada', await q(`UPDATE medications SET cmed = NULL WHERE id = $1`, [sv[0].id]).then(() => false, (e) => /medications_cmed_chk/.test(e.message)))
  ck('...e origem fora da lista', await q(`UPDATE medications SET origem = 'outra', cmed = NULL WHERE id = $1`, [sv[0].id]).then(() => false, (e) => /medications_origem_chk/.test(e.message)))

  const busca = await chamar('GET', '/api/medications/search?q=semavy', TK)
  ck('busca acha o Semavy', busca.status === 200 && busca.body?.data?.some((x) => /Semavy/.test(x.title)), msg(busca))
  ck('Semavy: título diz a dose de cada caneta', sv.map((x) => x.title).join(' | ') === 'Semavy 1,34 mg/mL (0,25 e 0,5 mg/dose) | Semavy 1,34 mg/mL (1 mg/dose)', sv.map((x) => x.title).join(' | '))

  console.log('[3b] Sugestões de posologia')
  const pos = async (id: string) => (await chamar('GET', `/api/medications/${id}/posologies`, TK)).body
  const p15 = await pos(sv.find((x) => x.subtitle.includes('1,5 mL')).id)
  const textos15 = (p15?.data ?? []).map((x) => x.content)
  ck('caneta de 1,5 mL: sem "Aplicar 1 mg", com 0,25 e 0,5', textos15.length > 0 && !textos15.some((t) => doseDaPosologia(t) === 1) && textos15.some((t) => doseDaPosologia(t) === 0.25) && textos15.some((t) => doseDaPosologia(t) === 0.5), textos15.join(' / '))
  ck('...sem sugestão repetida', new Set(textos15.map(chavePosologia)).size === textos15.length)
  ck('...na ordem do escalonamento (0,25 mg primeiro)', doseDaPosologia(textos15[0]) === 0.25)
  const origens15 = await q(`SELECT DISTINCT m.title FROM medication_posologies p JOIN medications m ON m.id = p.medication_id WHERE p.id = ANY($1::bigint[])`, [(p15?.data ?? []).map((x) => x.id)])
  ck('...de uma apresentação de origem só, a que o aviso diz', origens15.rows.length === 1 && origens15.rows[0].title === p15.sourceMedicationTitle, JSON.stringify(origens15.rows.map((r) => r.title)) + ' / ' + p15?.sourceMedicationTitle)
  const p3 = await pos(sv.find((x) => x.subtitle.includes('3 mL')).id)
  const textos3 = (p3?.data ?? []).map((x) => x.content)
  ck('caneta de 3 mL: só 1 mg', textos3.length > 0 && textos3.every((t) => doseDaPosologia(t) === 1), textos3.join(' / '))
  const oz = await um(`SELECT id FROM medications WHERE title = 'Ozempic 1,34 mg/mL (1 mg/dose)' LIMIT 1`)
  const pOz = oz ? await pos(oz.id) : null
  ck('Ozempic de 1 mg/dose (posologia própria): tira 0,25 e 0,5', !oz || ((pOz?.data ?? []).length > 0 && pOz.data.every((x) => doseDaPosologia(x.content) === 1)), JSON.stringify(pOz?.data?.map((x) => x.content)))

  // ------------------------------------------------------------------ [4]
  console.log('[4] Mesma lista no dia seguinte')
  const pedidosAntes = cmed.pedidos
  a = await aceCmed()
  let u2 = await ultimaAtualizacao()
  ck('sem lista nova: "sem_mudanca" e não baixa', a.status === 0 && u2.status === 'sem_mudanca' && cmed.pedidos === pedidosAntes, a.saida.slice(-200))
  await q(`UPDATE medications SET cmed = jsonb_set(cmed, '{regras}', '"1"') WHERE origem = 'cmed'`)
  a = await aceCmed()
  u2 = await ultimaAtualizacao()
  ck('mesma lista com regra de montagem antiga (deploy novo): aplica de novo sozinho', u2.status === 'ok' && u2.novos === 0 && Number((await um(`SELECT count(*)::int AS n FROM medications WHERE origem = 'cmed' AND cmed->>'regras' = '2'`)).n) === cm, JSON.stringify(u2))
  a = await aceCmed()
  ck('...e no dia seguinte volta a "sem_mudanca"', (await ultimaAtualizacao()).status === 'sem_mudanca')
  a = await aceCmed('--forcar')
  u2 = await ultimaAtualizacao()
  ck('--forcar baixa e aplica: nada novo', u2.status === 'ok' && u2.novos === 0 && u2.atualizados === cm && u2.desativados === 0, JSON.stringify(u2))

  // ------------------------------------------------------------------ [5]
  console.log('[5] Lista nova')
  cmed.lista = LISTA2
  a = await aceCmed()
  const u3 = await ultimaAtualizacao()
  ck('lista nova aplicada', u3.status === 'ok' && u3.arquivo === LISTA2 && u3.novos === 1 && u3.desativados === 1, JSON.stringify(u3))
  const sv3 = (await q(`SELECT subtitle, available FROM medications WHERE origem = 'cmed' AND title ILIKE 'Semavy%' ORDER BY subtitle`)).rows
  ck('apresentação que saiu da lista fica indisponível (não é apagada)', sv3.length === 2 && sv3.filter((x) => !x.available).length === 1 && sv3.find((x) => !x.available).subtitle.includes('3 mL'), JSON.stringify(sv3))
  const nova = await um(`SELECT * FROM medications WHERE title ILIKE 'Novamarca%'`)
  ck('marca nova de sertralina com controle especial (C1)', nova?.list_type === 'C1' && /Controle Especial/i.test(nova.prescription_type ?? ''))

  // ------------------------------------------------------------------ [6]
  console.log('[6] Importação do Cliquerx no boot')
  const imp = spawnSync('node', ['ace', 'medications:import', '--force', '--by=manual'], {
    cwd: path.join(process.cwd(), 'build'),
    env: { ...process.env, MEDICATIONS_DATA_DIR: '/mnt/user-data/uploads/med-bula/backend/scripts/cliquerx-scraper/data' },
    encoding: 'utf8',
  })
  const depoisImp = Number((await um(`SELECT count(*)::int AS n FROM medications WHERE origem = 'cmed'`)).n)
  ck('reimportar o Cliquerx não apaga os itens da CMED', imp.status === 0 && depoisImp === cm + 1, `${imp.status} ${depoisImp}`)
  a = await aceCmed()
  const u4 = await ultimaAtualizacao()
  ck('depois da reimportação, a mesma lista é aplicada de novo (refaz a comparação)', u4.status === 'ok' && u4.arquivo === LISTA2, JSON.stringify(u4))

  // ------------------------------------------------------------------ [7]
  console.log('[7] Falhas')
  cmed.modo = '500'
  a = await aceCmed()
  let ue = await ultimaAtualizacao()
  ck('página fora do ar: "erro" com a etapa', a.status === 1 && ue.status === 'erro' && /^pagina: .*HTTP 500/.test(ue.erro), ue.erro)
  ck('...e vai para o registro de falhas (cmed)', !!(await um(`SELECT 1 FROM integracao_falhas WHERE servico = 'cmed' AND operacao = 'pagina'`)))
  cmed.modo = 'semlink'
  a = await aceCmed()
  ue = await ultimaAtualizacao()
  ck('página sem o link: "erro" que explica', ue.status === 'erro' && /sem o link/.test(ue.erro), ue.erro)
  cmed.modo = 'corrompido'
  a = await aceCmed('--forcar')
  ue = await ultimaAtualizacao()
  ck('arquivo que não é xlsx: "erro" na leitura, catálogo intacto', ue.status === 'erro' && /^leitura: /.test(ue.erro) && Number((await um(`SELECT count(*)::int AS n FROM medications WHERE origem = 'cmed' AND available`)).n) === cm, ue.erro)
  ck('banco recusa "erro" sem mensagem', await q(`INSERT INTO catalogo_atualizacoes (fonte, status) VALUES ('cmed', 'erro')`).then(() => false, (e) => /catalogo_atualizacoes_erro_chk/.test(e.message)))
  ck('...e "ok" sem arquivo', await q(`INSERT INTO catalogo_atualizacoes (fonte, status) VALUES ('cmed', 'ok')`).then(() => false, (e) => /catalogo_atualizacoes_ok_chk/.test(e.message)))
  cmed.modo = 'ok'

  // ------------------------------------------------------------------ [8]
  console.log('[8] Integridade')
  let ig = await chamar('GET', '/api/admin/integridade', ADM)
  let txt = JSON.stringify(ig.body)
  ck('item tabelas:cmed com a data da lista', ig.status === 200 && /tabelas:cmed/.test(txt) && /Itens do catálogo que vieram da lista da CMED/.test(txt) && /24\/12\/2026/.test(txt), txt.match(/.{0,80}tabelas:cmed.{0,300}/)?.[0])
  ck('variáveis CATALOGO_CMED_AUTO e CMED_PAGINA_URL no catálogo da tela', /CATALOGO_CMED_AUTO/.test(txt) && /CMED_PAGINA_URL/.test(txt))
  await q(`UPDATE catalogo_atualizacoes SET criado_em = now() - interval '3 days'`)
  ig = await chamar('GET', '/api/admin/integridade', ADM)
  txt = JSON.stringify(ig.body)
  ck('rotina parada há mais de 2 dias: aviso', /A rotina diária da lista da CMED parou/.test(txt))
  await q(`UPDATE catalogo_atualizacoes SET criado_em = now() - interval '9 days' WHERE status = 'ok'`)
  await q(`UPDATE catalogo_atualizacoes SET criado_em = now() WHERE id = (SELECT max(id) FROM catalogo_atualizacoes)`)
  ig = await chamar('GET', '/api/admin/integridade', ADM)
  txt = JSON.stringify(ig.body)
  ck('falhando e sem sucesso há 8 dias: aviso com o erro', /A lista da CMED não está sendo lida/.test(txt) && /leitura: /.test(txt))

  // ------------------------------------------------------------------ [9]
  console.log('[9] Receita: classificação e fora do catálogo')
  const receita = (itens: any[]) => chamar('POST', '/api/documents', TK, { type: 'prescription', patientId: pac.id, payload: { items: itens } })
  r = await receita([{ freeText: 'Semavy 1 mg\nAplicar 1 mg por semana', prescriptionType: 'simples' }])
  ck('"Semavy 1 mg" em texto livre com receita simples não passa como comum', r.status === 422 && r.body?.code === 'SNCR_PENDENCIAS' && r.body.itens?.[0]?.tipo === 'RET', msg(r))
  ck('...e diz para escolher no catálogo ou preencher fora do catálogo', /preencha o medicamento fora do catálogo/.test(r.body?.error ?? ''), r.body?.error)
  ck('...e qual tipo de receita escolher para abrir os campos', /em "Tipo de receita", escolha "Receita em duas vias" ou "Controle antimicrobiano"/.test(r.body?.error ?? ''), r.body?.error)
  r = await receita([{ freeText: 'Ozivy 1 mg', prescriptionType: 'simples' }])
  ck('"Ozivy 1 mg" também (marca da CMED no índice)', r.status === 422 && r.body.itens?.[0]?.tipo === 'RET', msg(r))
  r = await receita([{ freeText: 'Vitamina D 2.000 UI', prescriptionType: 'duas_vias', posology: '1 ao dia', usageType: 'comprimidos', usageQuantity: 30 }])
  ck('"Receita em duas vias" vai para o caminho da retenção', r.status === 422 && r.body.itens?.[0]?.tipo === 'RET', msg(r))
  r = await receita([{ freeText: 'Paracetamol 750 mg', prescriptionType: 'simples' }, { freeText: 'Omeprazol 20 mg', prescriptionType: 'simples' }])
  ck('paracetamol e omeprazol em texto livre saem na receita simples (não pegam o tipo do Tylex e do kit)', r.status === 201 && !r.body?.data?.sncrTipo, msg(r))
  r = await receita([{ freeText: 'Paracetamol + codeína 30 mg', prescriptionType: 'simples' }])
  ck('"Paracetamol + codeína" em texto livre continua controlado', r.status === 422 && r.body.itens?.[0]?.tipo === 'RCE', msg(r))
  ck('...e a mensagem diz para escolher "Controle especial"', /escolha "Controle especial"/.test(r.body?.error ?? ''), r.body?.error)

  const semavy15 = sv.find((x) => x.subtitle.includes('1,5 mL'))
  r = await receita([{ medicationId: semavy15.id, medicationTitle: semavy15.title, posology: 'Aplicar 0,25 mg por semana', usageType: 'unidades', usageQuantity: 1, prescriptionType: 'controle_antimicrobiano' }])
  ck('Semavy do catálogo sai em retenção', r.status === 201 && r.body?.data?.sncrTipo === 'RET', msg(r))
  const pdfTexto = async (id: string) => {
    const doc = await um(`SELECT pdf_unsigned_base64 FROM documents WHERE id = $1`, [id])
    const f = path.join(os.tmpdir(), `cmed_${id}.pdf`)
    fs.writeFileSync(f, Buffer.from(doc.pdf_unsigned_base64, 'base64'))
    return execFileSync('pdftotext', ['-layout', f, '-'], { encoding: 'utf8' })
  }
  let t = r.status === 201 ? await pdfTexto(r.body.data.id) : ''
  ck('...PDF com nome, concentração, forma e "1 (uma) caneta"', /Semavy 1,34 mg\/mL/.test(t) && /Solução injetável/.test(t) && /1 \(uma\) caneta/.test(t), t.replace(/\s+/g, ' ').slice(0, 500))

  r = await receita([{ freeText: 'Zempneo', prescriptionType: 'duas_vias', posology: 'Aplicar 0,25 mg por semana', usageType: 'unidades', usageQuantity: 1, manual: { nome: 'Zempneo', principio: '', concentracao: '', forma: '' } }])
  ck('fora do catálogo incompleto: diz o que falta', r.status === 422 && /preencha o medicamento fora do catálogo \(nome, princípio ativo, concentração e forma farmacêutica\)/.test(r.body?.error ?? ''), msg(r))
  const manual = { nome: 'Zempneo', principio: 'semaglutida', concentracao: '1,34 mg/mL', forma: 'Solução injetável' }
  r = await receita([{ freeText: 'Zempneo (semaglutida) 1,34 mg/mL Solução injetável', prescriptionType: 'simples', posology: 'Aplicar 0,25 mg por semana', usageType: 'unidades', usageQuantity: 1, manual }])
  ck('fora do catálogo completo, com receita simples escolhida: sai em retenção', r.status === 201 && r.body?.data?.sncrTipo === 'RET', msg(r))
  t = r.status === 201 ? await pdfTexto(r.body.data.id) : ''
  ck('...PDF com "Zempneo (semaglutida)", a concentração e a forma informadas', /Zempneo \(semaglutida\)/.test(t) && /1,34 mg\/mL/.test(t) && /Solução injetável/.test(t), t.replace(/\s+/g, ' ').slice(0, 500))
  const salvo = await um(`SELECT payload, title FROM documents WHERE id = $1`, [r.body?.data?.id])
  ck('...documento guarda o fora do catálogo', salvo?.payload?.items?.[0]?.manual?.principio === 'semaglutida' && /Zempneo \(semaglutida\)/.test(salvo.title), JSON.stringify(salvo?.payload?.items?.[0]?.manual))

  r = await receita([{ freeText: 'Semaglutida', prescriptionType: 'duas_vias', posology: 'Aplicar 1 mg por semana', usageType: 'unidades', usageQuantity: 1, manual: { nome: 'Semaglutida', principio: 'semaglutida', concentracao: '1,34 mg/mL', forma: 'Solução injetável' } }])
  t = r.status === 201 ? await pdfTexto(r.body.data.id) : ''
  ck('nome igual ao princípio sai uma vez só', r.status === 201 && /Semaglutida/.test(t) && !/Semaglutida \(semaglutida\)/i.test(t), msg(r))

  const testo = { nome: 'Testosterona manipulada', principio: 'cipionato de testosterona', concentracao: '200 mg/mL', forma: 'Solução injetável' }
  r = await receita([{ freeText: 'x', prescriptionType: 'controle_especial', posology: '1 ampola a cada 14 dias', usageType: 'unidades', usageQuantity: 2, manual: testo }])
  ck('fora do catálogo anabolizante (C5) sem CID: pede o CID', r.status === 422 && /informe o CID-10/.test(r.body?.error ?? ''), msg(r))
  r = await receita([{ freeText: 'x', prescriptionType: 'controle_especial', posology: '1 ampola a cada 14 dias', usageType: 'unidades', usageQuantity: 2, cid: 'e29.1', manual: testo }])
  t = r.status === 201 ? await pdfTexto(r.body.data.id) : ''
  ck('...com CID sai em controle especial, com CID e CPF do prescritor', r.status === 201 && r.body?.data?.sncrTipo === 'RCE' && /CID-10: E29\.1/.test(t) && t.replace(/\D/g, '').includes(cpfMedico), msg(r))

  servidor.close()
  console.log(`\n${total - falhas}/${total} OK`)
  await pool.end()
  process.exit(falhas ? 1 : 0)
}

main().catch(async (e) => {
  console.error(e)
  servidor.close()
  await pool.end()
  process.exit(1)
})
