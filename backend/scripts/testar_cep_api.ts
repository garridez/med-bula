// @ts-nocheck
/**
 * Endereço pelo CEP (23/12/2026): GET /api/cep/:cep com ViaCEP e, se cair,
 * BrasilAPI (as duas falsas em 5597), cache, limite, falha na integridade e
 * a verificação de conexão "Busca de CEP".
 *
 *   rodar_exames.sh <banco> testar_cep_api.ts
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
type Resp = { status: number; body: any; headers?: Headers; bytes?: Buffer }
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
async function enviar(caminho: string, token: string, campos: Record<string, { nome: string; dados: Buffer; tipo: string }>): Promise<Resp> {
  const f = new FormData()
  for (const [k, v] of Object.entries(campos)) f.append(k, new Blob([v.dados], { type: v.tipo }), v.nome)
  const r = await fetch(`${API}${caminho}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, body: f })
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
async function conta(ADM: string, nome: string, plano = 'consultorio') {
  n++
  const email = `cep${S}${n}@teste.local`
  const r = await chamar('POST', '/api/admin/clinics', ADM, {
    clinic: { name: `Consultório ${nome}`, plan: plano },
    initialUser: { fullName: nome, email, password: 'senha-do-medico-1', cpf: cpfCom(`7${S}${n}000`.slice(0, 9)), crm: `7${S.slice(-3)}${n}`, crmUf: 'MG' },
  })
  if (r.status !== 201) throw new Error(`conta: ${msg(r)}`)
  const login = await chamar('POST', '/api/auth/login', null, { email, password: 'senha-do-medico-1' })
  const u = await um(`SELECT id, role FROM users WHERE email = $1`, [email])
  return { id: Number(u.id), role: u.role, token: login.body.token as string }
}


const FALSAS = 'http://127.0.0.1:5597'
const modo = (m: Record<string, string>) =>
  fetch(`${FALSAS}/_cep`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(m) })
const chamadas = async () => (await (await fetch(`${FALSAS}/_estado`)).json()) as Record<string, number>

async function main() {
  const adm = await chamar('POST', '/api/auth/login', null, { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_SENHA })
  const ADM = adm.body.token
  const med = await conta(ADM, 'Doutora Cep')
  await modo({ viacep: 'ok', brasilapi: 'ok' })

  console.log('\n[1] Busca')
  let r = await chamar('GET', '/api/cep/30130-010', med.token)
  ck('CEP com rua: 200 com rua, bairro, cidade e UF', r.status === 200 && r.body.data.logradouro === 'Avenida Afonso Pena' && r.body.data.bairro === 'Centro' && r.body.data.cidade === 'Belo Horizonte' && r.body.data.uf === 'MG', JSON.stringify(r.body))
  ck('...só os números no cep e a fonte', r.body.data?.cep === '30130010' && r.body.data.fonte === 'viacep')
  r = await chamar('GET', '/api/cep/36400000', med.token)
  ck('CEP geral da cidade: sem rua e sem bairro, com cidade', r.status === 200 && r.body.data.logradouro === '' && r.body.data.bairro === '' && r.body.data.cidade === 'Conselheiro Lafaiete', JSON.stringify(r.body))
  r = await chamar('GET', '/api/cep/39999990', med.token)
  ck('CEP que não existe: 404', r.status === 404 && r.body.code === 'CEP_NAO_ENCONTRADO', msg(r))
  r = await chamar('GET', '/api/cep/1234', med.token)
  ck('CEP curto: 422', r.status === 422 && r.body.code === 'CEP_INVALIDO')
  r = await chamar('GET', '/api/cep/00000000', med.token)
  ck('CEP de um número só repetido: 422 (nem vai para fora)', r.status === 422)
  r = await chamar('GET', '/api/cep/30130010', null)
  ck('sem login: 401', r.status === 401)

  console.log('\n[2] Cache e reserva')
  const antes = await chamadas()
  r = await chamar('GET', '/api/cep/30130010', med.token)
  const depois = await chamadas()
  ck('o mesmo CEP de novo não sai para fora', r.status === 200 && (depois.viacep ?? 0) === (antes.viacep ?? 0))
  r = await chamar('GET', '/api/cep/39999990', med.token)
  ck('o "não existe" também fica guardado', r.status === 404 && ((await chamadas()).viacep ?? 0) === (antes.viacep ?? 0))
  await modo({ viacep: 'fora', brasilapi: 'ok' })
  r = await chamar('GET', '/api/cep/01001000', med.token)
  ck('ViaCEP fora: a BrasilAPI responde', r.status === 200 && r.body.data.fonte === 'brasilapi' && r.body.data.cidade === 'São Paulo' && r.body.data.logradouro === 'Praça da Sé', JSON.stringify(r.body))
  await new Promise((ok) => setTimeout(ok, 400))
  let f = await um(`SELECT servico, operacao, http_status, mensagem FROM integracao_falhas WHERE servico = 'cep' ORDER BY id DESC LIMIT 1`)
  ck('a queda do ViaCEP vai para a integridade', f?.operacao === 'buscar CEP (ViaCEP)' && f.http_status === 500, JSON.stringify(f))
  ck('...sem o CEP na mensagem', !/01001/.test(JSON.stringify(f)))
  await modo({ viacep: 'lento', brasilapi: 'ok' })
  const t0 = Date.now()
  r = await chamar('GET', '/api/cep/36400000'.replace('36400000', '30130010'), med.token)
  ck('(guardado responde na hora mesmo com o ViaCEP lento)', r.status === 200 && Date.now() - t0 < 1000)
  await modo({ viacep: 'fora', brasilapi: 'fora' })
  r = await chamar('GET', '/api/cep/01310100', med.token)
  ck('as duas fora: 503 para preencher à mão', r.status === 503 && r.body.code === 'CEP_FORA', msg(r))
  await new Promise((ok) => setTimeout(ok, 400))
  f = await um(`SELECT count(*)::int AS n FROM integracao_falhas WHERE servico = 'cep' AND operacao = 'buscar CEP (BrasilAPI)'`)
  ck('...e as duas falhas ficam registradas', f.n >= 1)
  await modo({ viacep: 'ok', brasilapi: 'ok' })
  r = await chamar('GET', '/api/cep/01310100', med.token)
  ck('fora não fica guardado: voltou, busca de novo', r.status === 404, String(r.status))

  console.log('\n[3] Integridade')
  r = await chamar('POST', '/api/admin/integridade/verificar', ADM)
  let v = (r.body.data?.resultado ?? r.body.data?.verificacoes ?? []).find((x) => x.id === 'cep')
  ck('verificação "Busca de CEP": ok com as duas no ar', v?.estado === 'ok' && v.mensagem.includes('ViaCEP e BrasilAPI'), JSON.stringify(v ?? r.body).slice(0, 300))
  await modo({ viacep: 'fora', brasilapi: 'ok' })
  await new Promise((ok) => setTimeout(ok, 5200))
  r = await chamar('POST', '/api/admin/integridade/verificar', ADM)
  v = (r.body.data?.resultado ?? r.body.data?.verificacoes ?? []).find((x) => x.id === 'cep')
  ck('ViaCEP fora: aviso, a busca usa a BrasilAPI', v?.estado === 'aviso' && /BrasilAPI/.test(v.mensagem), JSON.stringify(v))
  await modo({ viacep: 'fora', brasilapi: 'fora' })
  await new Promise((ok) => setTimeout(ok, 5200))
  r = await chamar('POST', '/api/admin/integridade/verificar', ADM)
  v = (r.body.data?.resultado ?? r.body.data?.verificacoes ?? []).find((x) => x.id === 'cep')
  ck('as duas fora: aviso (o endereço continua sendo digitado), não erro', v?.estado === 'aviso' && /à mão|digitado/.test(v.mensagem), JSON.stringify(v))
  await modo({ viacep: 'ok', brasilapi: 'ok' })
  r = await chamar('GET', '/api/admin/integridade', ADM)
  const g = (r.body.data?.ambiente?.grupos ?? []).find((x) => x.id === 'cep')
  ck('as duas variáveis no catálogo, com o padrão', !!g && JSON.stringify(g).includes('CEP_VIACEP_URL') && JSON.stringify(g).includes('CEP_BRASILAPI_URL'), JSON.stringify(g ?? {}).slice(0, 300))

  console.log('\n[4] Limite por pessoa')
  // 150 buscas que saem para fora por hora; CEP guardado não conta.
  let ultimo = 0
  for (let i = 0; i < 160; i++) {
    const cep = String(40000000 + i)
    const x = await chamar('GET', `/api/cep/${cep}`, med.token)
    ultimo = x.status
    if (x.status === 429) break
  }
  ck('passou do limite: 429', ultimo === 429)
  r = await chamar('GET', '/api/cep/30130010', med.token)
  ck('...mas o CEP já guardado continua respondendo', r.status === 200)
  const outro = await conta(ADM, 'Doutor Outro Cep')
  r = await chamar('GET', '/api/cep/36400000', outro.token)
  ck('o limite é de cada pessoa', r.status === 200)

  console.log(`\n${total - falhas}/${total}`)
  await pool.end()
  process.exit(falhas ? 1 : 0)
}
main().catch((e) => {
  console.error(e)
  process.exit(1)
})
