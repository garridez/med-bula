// @ts-nocheck
/**
 * CID-10 oficial (0053, 22/12/2026): carga do DATASUS, busca, gravação no
 * prontuário, CID sugerido pela IA só da tabela e do que está na Avaliação, e
 * o aviso da integridade com a tabela vazia.
 *
 *   rodar_exames.sh <banco> testar_cid_api.ts   (IA falsa em 5596)
 *
 * SÓ EM BANCO DESCARTÁVEL.
 */
import pg from 'pg'

const API = process.env.API || 'http://127.0.0.1:3399'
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
type Resp = { status: number; body: any }
async function chamar(metodo: string, caminho: string, token?: string | null, corpo?: unknown): Promise<Resp> {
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
const msg = (r: Resp) => r.body?.error || r.body?.message || JSON.stringify(r.body).slice(0, 200)
const S = String(Date.now() % 100000).padStart(5, '0')
let n = 0
function cpfCom(base9: string) {
  const d = base9.split('').map(Number)
  for (const t of [9, 10]) {
    let s = 0
    for (let i = 0; i < t; i++) s += d[i] * (t + 1 - i)
    d.push(((s * 10) % 11) % 10)
  }
  return d.join('')
}
async function medico(ADM: string, nome: string) {
  n++
  const email = `cid${S}${n}@teste.local`
  const r = await chamar('POST', '/api/admin/clinics', ADM, {
    clinic: { name: `Consultório ${nome}`, plan: 'consultorio' },
    initialUser: { fullName: nome, email, password: 'senha-do-medico-1', cpf: cpfCom(`6${S}${n}000`.slice(0, 9)), crm: `8${S.slice(-3)}${n}`, crmUf: 'MG' },
  })
  if (r.status !== 201) throw new Error(`médico: ${msg(r)}`)
  const login = await chamar('POST', '/api/auth/login', null, { email, password: 'senha-do-medico-1' })
  const u = await um(`SELECT id FROM users WHERE email = $1`, [email])
  return { id: Number(u.id), token: login.body.token as string }
}

import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const BUILD = '/home/claude/medbula/backend/build'
const CSV = join(BUILD, 'database/dados/cid10_datasus_2008.csv')
const ace = (...args: string[]) => {
  try {
    return execFileSync('node', ['ace', 'cid:importar', ...args], { cwd: BUILD, env: process.env, encoding: 'utf8' })
  } catch (e: any) {
    return String(e.stdout ?? '') + String(e.stderr ?? '')
  }
}
const ia = (c: string) => fetch(`http://127.0.0.1:5596${c}`).then((r) => r.json())

async function main() {
  console.log('\n[1] Carga do DATASUS')
  ck('o boot já carregou', Number((await um(`SELECT count(*) AS n FROM cid10`)).n) === 14240, (await um(`SELECT count(*) AS n FROM cid10`)).n)
  const niveis = await um(`SELECT count(*) FILTER (WHERE nivel = 'categoria')::int AS cat, count(*) FILTER (WHERE nivel = 'subcategoria')::int AS sub, count(*) FILTER (WHERE sexo IS NOT NULL)::int AS sexo FROM cid10`)
  ck('2.048 categorias, 12.192 subcategorias, 848 com sexo', niveis.cat === 2048 && niveis.sub === 12192 && niveis.sexo === 848, JSON.stringify(niveis))
  ck('subcategoria com ponto e acento', (await um(`SELECT descricao FROM cid10 WHERE codigo = 'G47.0'`))?.descricao === 'Distúrbios do início e da manutenção do sono [insônias]')
  ck('códigos da COVID do Ministério da Saúde', (await um(`SELECT descricao FROM cid10 WHERE codigo = 'U07.1'`))?.descricao === 'COVID-19, vírus identificado')
  let saida = ace()
  ck('mesmo arquivo: pula', /já carregada/.test(saida) && Number((await um(`SELECT count(*) AS n FROM cid10_importacoes`)).n) === 1, saida.trim().slice(-120))
  const pasta = mkdtempSync(join(tmpdir(), 'cid-'))
  const alterado = readFileSync(CSV, 'utf8')
    .split('\n')
    .filter((l) => !l.startsWith('A00.1;'))
    .map((l) => (l.startsWith('A00.0;') ? l.replace('biótipo cholerae', 'biótipo cholerae (revisto)') : l))
    .join('\n')
  writeFileSync(join(pasta, 'cid10_datasus_2009.csv'), alterado)
  saida = ace(`--arquivo=${join(pasta, 'cid10_datasus_2009.csv')}`)
  ck('carga nova: 1 alterado, 1 fora do arquivo', /14239 códigos \(0 novos, 1 alterados, 1 fora do arquivo\)/.test(saida), saida.trim().slice(-160))
  ck('o que sumiu fica inativo, não some', (await um(`SELECT ativo FROM cid10 WHERE codigo = 'A00.1'`))?.ativo === false)
  writeFileSync(join(pasta, 'cid10_datasus_2010.csv'), 'codigo;nivel;descricao;sexo\nA00;categoria;Cólera;\n')
  saida = ace(`--arquivo=${join(pasta, 'cid10_datasus_2010.csv')}`)
  ck('arquivo incompleto: nada muda', /arquivo incompleto/.test(saida) && (await um(`SELECT ativo FROM cid10 WHERE codigo = 'A00.9'`))?.ativo === true, saida.trim().slice(-120))
  saida = ace('--force')
  ck('volta o oficial com --force', /1 novos|0 novos, 2 alterados|1 alterados/.test(saida) && (await um(`SELECT ativo FROM cid10 WHERE codigo = 'A00.1'`))?.ativo === true, saida.trim().slice(-160))
  ck('CHECK do código', await q(`INSERT INTO cid10 (codigo, nivel, descricao, versao) VALUES ('X1', 'categoria', 'x', 't')`).then(() => false, () => true))

  console.log('\n[2] Busca')
  const adm = (await chamar('POST', '/api/auth/login', null, { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_SENHA })).body.token
  const A = await medico(adm, 'Carla CID Moura')
  let r = await chamar('GET', '/api/cid?q=insonia')
  ck('sem login: 401', r.status === 401, String(r.status))
  const busca = async (q: string) => ((await chamar('GET', `/api/cid?q=${encodeURIComponent(q)}`, A.token)).body.data ?? []).map((x: any) => x.codigo)
  let c = await busca('insonia')
  ck('"insonia" traz G47.0 e F51.0 primeiro', c[0] === 'G47.0' && c[1] === 'F51.0', c.slice(0, 5).join(','))
  ck('e não traz "antiparkinsonianos"', !c.some((x: string) => /^(T42|Y46|X41|X61)/.test(x)), c.join(','))
  ck('erro de digitação ainda acha ("hipertensao arterail")', (await busca('hipertensao arterail')).length > 0)
  ck('com acento dá o mesmo', JSON.stringify(await busca('Insônia')) === JSON.stringify(c))
  c = await busca('G47')
  ck('"G47": a categoria e as subcategorias', c[0] === 'G47' && c.slice(1).every((x: string) => x.startsWith('G47.')), c.join(','))
  ck('"g470" acha G47.0', (await busca('g470'))[0] === 'G47.0')
  ck('"g47.0" acha G47.0', (await busca('g47.0'))[0] === 'G47.0')
  ck('"has" é hipertensão (I10)', (await busca('has'))[0] === 'I10')
  ck('"hipertensão" traz I10 primeiro', (await busca('hipertensão'))[0] === 'I10')
  ck('"dm2" é E11', (await busca('dm2'))[0] === 'E11')
  ck('"dor de cabeça" traz R51', (await busca('dor de cabeça'))[0] === 'R51')
  ck('"covid" traz U07.1', (await busca('covid'))[0] === 'U07.1')
  ck('"apneia sono" acha G47.3', (await busca('apneia sono')).includes('G47.3'))
  ck('palavra sem sentido: nada', (await busca('xqzwv')).length === 0)
  r = await chamar('GET', `/api/cid?q=${'a'.repeat(200)}`, A.token)
  ck('busca longa demais: 422', r.status === 422, String(r.status))

  console.log('\n[3] Gravação no prontuário')
  r = await chamar('POST', '/api/patients', A.token, { fullName: 'Rita Sono Andrade', phone: '31988771122', birthDate: '1985-06-01' })
  const paciente = Number(r.body?.data?.id ?? r.body?.id)
  const consultaNova = async () => {
    const x = await chamar('POST', '/api/appointments', A.token, { doctorId: A.id, patientId: paciente, scheduledAt: new Date(Date.now() + 60_000 + Math.random() * 3_600_000).toISOString() })
    const id = Number(x.body?.data?.id ?? x.body?.id)
    await chamar('PATCH', `/api/appointments/${id}`, A.token, { status: 'in_progress' })
    return id
  }
  const c1 = await consultaNova()
  r = await chamar('PATCH', `/api/medical-records/consulta/${c1}`, A.token, { campos: { subjective: 'Dificuldade para dormir há meses.', assessment: 'Insônia.' }, cids: [{ code: 'g470', description: '' }, { code: 'X99.9', description: 'Escrito à mão' }] })
  const reg = await um(`SELECT cids FROM medical_records WHERE appointment_id = $1`, [c1])
  ck('código normalizado e descrição oficial', reg?.cids?.[0]?.code === 'G47.0' && reg.cids[0].description === 'Distúrbios do início e da manutenção do sono [insônias]', JSON.stringify(reg?.cids))
  ck('código fora da tabela continua aceito', reg?.cids?.[1]?.code === 'X99.9' && reg.cids[1].description === 'Escrito à mão', JSON.stringify(reg?.cids))

  console.log('\n[4] CID sugerido pela IA')
  r = await chamar('POST', `/api/ia/consultas/${c1}/sugestoes`, A.token, {})
  const sug = r.body?.data?.sugestoes ?? []
  const cids = sug.filter((s: any) => s.tipo === 'cid')
  const ctx = (await ia('/_sugestoes')).usuario as string
  ck('o contexto leva os candidatos da tabela a partir da Avaliação', /CIDs da tabela oficial/.test(ctx) && /G47\.0 Distúrbios do início/.test(ctx), ctx.slice(-300))
  ck('só candidatos com a palavra da Avaliação (sem envenenamento por hipnóticos)', !/X41|T42/.test(ctx.split('CIDs da tabela oficial')[1] ?? ''), (ctx.split('CIDs da tabela oficial')[1] ?? '').slice(0, 300))
  ck('J11 (gripe) não passa: não está entre os candidatos', !cids.some((s: any) => s.dados?.code === 'J11'), JSON.stringify(cids.map((s: any) => s.dados)))
  ck('código inventado não passa', !cids.some((s: any) => /Z99/.test(s.dados?.code ?? '')))
  ck('G47.0 passa, com a descrição oficial', cids.length === 1 && cids[0].dados?.code === 'G47.0' && cids[0].dados?.description === 'Distúrbios do início e da manutenção do sono [insônias]', JSON.stringify(cids.map((s: any) => s.dados)))
  ck('as outras sugestões continuam', sug.some((s: any) => s.tipo === 'texto'))
  const c2 = await consultaNova()
  await chamar('PATCH', `/api/medical-records/consulta/${c2}`, A.token, { campos: { subjective: 'Tosse há três dias.' } })
  r = await chamar('POST', `/api/ia/consultas/${c2}/sugestoes`, A.token, {})
  const sug2 = r.body?.data?.sugestoes ?? []
  ck('sem Avaliação escrita: nenhum CID', r.status === 200 && !sug2.some((s: any) => s.tipo === 'cid'), JSON.stringify(sug2.map((s: any) => s.tipo)))
  ck('e o pedido à IA diz para não sugerir', /não sugira CID/.test((await ia('/_sugestoes')).usuario), '')

  console.log('\n[5] Integridade')
  r = await chamar('GET', '/api/admin/integridade', adm)
  ck('com a tabela carregada, nada de CID parado', !(r.body.data?.pendencias ?? []).some((p: any) => p.id === 'tabelas:cid10'))
  await q(`UPDATE cid10 SET ativo = false`)
  r = await chamar('GET', '/api/admin/integridade', adm)
  ck('tabela vazia: erro na integridade', (r.body.data?.pendencias ?? []).some((p: any) => p.id === 'tabelas:cid10' && p.nivel === 'erro'))
  await q(`UPDATE cid10 SET ativo = true WHERE codigo <> 'A00.1' OR true`)

  console.log(`\n${total - falhas} de ${total} verificações passaram.`)
  await pool.end()
  process.exit(falhas ? 1 : 0)
}

main().catch(async (e) => {
  console.error(e)
  await pool.end().catch(() => {})
  process.exit(1)
})
