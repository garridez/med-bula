/**
 * Envio do link da sala pelo WhatsApp do bula (0045), pela API: travas,
 * o que vai para a Meta, status repassado, link trocado, recusa da Meta,
 * telefone fixo, sala encerrada, corrida de dois cliques e travas do banco.
 *
 *   rodar_sala.sh <banco> testar_sala_envio_api.ts
 *   (com WHATSAPP_TEMPLATE_SALA vazio, testa só o "não disponível")
 *
 * SÓ EM BANCO DESCARTÁVEL.
 */
import pg from 'pg'
import { createHmac } from 'node:crypto'

const API = process.env.API || 'http://127.0.0.1:3399'
const META = 'http://127.0.0.1:5598'
const TOKEN_META = process.env.WHATSAPP_TOKEN || ''
const TEMPLATE = process.env.WHATSAPP_TEMPLATE_SALA || ''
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
async function chamar(metodo: string, caminho: string, token?: string | null, corpo?: unknown, extra: Record<string, string> = {}): Promise<Resp> {
  const r = await fetch(`${API}${caminho}`, {
    method: metodo,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...extra },
    body: corpo === undefined ? undefined : typeof corpo === 'string' ? corpo : JSON.stringify(corpo),
  })
  const t = await r.text()
  let body: any = t
  try {
    body = t ? JSON.parse(t) : null
  } catch {}
  return { status: r.status, body }
}
const msg = (r: Resp) => r.body?.error || r.body?.message || JSON.stringify(r.body).slice(0, 200)
const meta = async (p: string, corpo?: unknown) =>
  (await fetch(`${META}${p}`, { method: corpo ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' }, body: corpo ? JSON.stringify(corpo) : undefined })).json()
function assinar(corpo: string) {
  const t = Math.floor(Date.now() / 1000)
  const chave = createHmac('sha256', TOKEN_META).update('medbula-status-v1').digest('hex')
  return `t=${t},v1=${createHmac('sha256', chave).update(`${t}.${corpo}`).digest('hex')}`
}
async function repassar(envio: string, wamid: string | null, status: string, erros?: unknown) {
  const corpo = JSON.stringify({ statuses: [{ envio, wamid, status, timestamp: String(Math.floor(Date.now() / 1000)), erros }] })
  return chamar('POST', '/api/webhooks/whatsapp/status', null, corpo, { 'X-MedBula-Assinatura': assinar(corpo) })
}
async function falhaNoBanco(sql: string, p: unknown[] = []) {
  try {
    await q(sql, p)
    return ''
  } catch (e: any) {
    return String(e.message)
  }
}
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
  const email = `envio${S}${n}@teste.local`
  const crm = `7${S.slice(-3)}${n}`
  const r = await chamar('POST', '/api/admin/clinics', ADM, {
    clinic: { name: `Consultório ${nome}`, plan: 'consultorio' },
    initialUser: { fullName: nome, email, password: 'senha-do-medico-1', cpf: cpfCom(`5${S}${n}000`.slice(0, 9)), crm, crmUf: 'MG' },
  })
  if (r.status !== 201) throw new Error(`médico: ${msg(r)}`)
  const u = await um(`SELECT id FROM users WHERE email = $1`, [email])
  const login = await chamar('POST', '/api/auth/login', null, { email, password: 'senha-do-medico-1' })
  return { id: Number(u.id), token: login.body.token as string, nome, crm }
}
async function consultaCom(A: { id: number; token: string }, nome: string, phone: string) {
  let r = await chamar('POST', '/api/patients', A.token, { fullName: nome, phone, birthDate: '1980-03-12' })
  const paciente = r.body?.data?.id ?? r.body?.id
  r = await chamar('POST', '/api/appointments', A.token, { doctorId: A.id, patientId: paciente, scheduledAt: new Date(Date.now() + 5 * 60_000).toISOString() })
  return Number(r.body?.data?.id ?? r.body?.id)
}
const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function main() {
  const login = await chamar('POST', '/api/auth/login', null, { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_SENHA })
  const ADM = login.body?.token
  ck('admin entra', !!ADM, msg(login))
  const A = await medico(ADM, 'Helena Prado Matos')
  const B = await medico(ADM, 'Otávio Reis Campos')
  await meta('/_reiniciar', {})

  const c1 = await consultaCom(A, 'Lúcia Ferreira Gomes', '(31) 98877-6655')

  if (!TEMPLATE) {
    console.log('\n[0] Sem WHATSAPP_TEMPLATE_SALA')
    const r0 = await chamar('POST', `/api/consultas/${c1}/sala`, A.token, {})
    ck('a sala diz que o envio pelo bula não está disponível', r0.status === 200 && r0.body.data.whatsapp?.disponivel === false && r0.body.data.whatsapp?.ultimo === null, JSON.stringify(r0.body?.data?.whatsapp))
    const r1 = await chamar('POST', `/api/consultas/${c1}/sala/whatsapp`, A.token, {})
    ck('enviar: 503 SEM_TEMPLATE', r1.status === 503 && r1.body.code === 'SEM_TEMPLATE', msg(r1))
    ck('nada chega na Meta e nada é gravado', ((await meta('/_mensagens')) as any[]).length === 0 && Number((await um(`SELECT count(*) FROM tele_sala_envios`)).count) === 0)
    return
  }

  console.log('\n[1] Antes da sala e de outro médico')
  let r = await chamar('POST', `/api/consultas/${c1}/sala/whatsapp`, A.token, {})
  ck('sem sala aberta: 404 SEM_SALA', r.status === 404 && r.body.code === 'SEM_SALA', msg(r))
  r = await chamar('POST', `/api/consultas/${c1}/sala`, A.token, {})
  const sala = r.body?.data
  const token1 = String(sala?.link ?? '').split('/sala/')[1] ?? ''
  ck('sala aberta mostra envio disponível e nenhum envio', r.status === 200 && sala?.whatsapp?.disponivel === true && sala.whatsapp.ultimo === null, JSON.stringify(sala?.whatsapp))
  r = await chamar('POST', `/api/consultas/${c1}/sala/whatsapp`, B.token, {})
  ck('outro médico não envia: 403', r.status === 403 && r.body.code === 'NAO_E_O_MEDICO', msg(r))
  r = await chamar('POST', `/api/consultas/${c1}/sala/whatsapp`, null, {})
  ck('sem login: 401', r.status === 401, String(r.status))

  console.log('\n[2] O envio')
  r = await chamar('POST', `/api/consultas/${c1}/sala/whatsapp`, A.token, {})
  const e1 = r.body?.data
  ck('200, aceito pela Meta, telefone mascarado', r.status === 200 && e1?.status === 'aceito' && e1.telefone === '(31) •••••-6655' && e1.linkTrocado === false, msg(r))
  ck('a resposta não traz o telefone inteiro nem o wamid', !JSON.stringify(r.body).includes('988776655') && !JSON.stringify(r.body).includes('wamid'))
  const ms = (await meta('/_mensagens')) as any[]
  const m = ms[ms.length - 1]
  ck('vai o template da sala, em pt_BR, para o celular do paciente', m?.template === TEMPLATE && m.idioma === 'pt_BR' && m.to === '5531988776655', JSON.stringify(m))
  ck('corpo: primeiro nome e médico com CRM', m?.corpo?.[0] === 'Lúcia' && m.corpo[1] === `Helena Prado Matos (CRM-MG ${A.crm})` && m.corpo.length === 2, JSON.stringify(m?.corpo))
  ck('botão: o token da sala (o mesmo do link)', m?.botao === token1 && token1.length === 32, String(m?.botao))
  const linha = await um(`SELECT * FROM tele_sala_envios WHERE id = $1`, [Number(e1?.id)])
  ck('callback medbula:sala:<id> e o wamid gravado', m?.callback === `medbula:sala:${e1?.id}` && linha?.wamid === m?.wamid, m?.callback)
  ck('o sobrenome não vai na mensagem', !JSON.stringify(m).includes('Ferreira'))
  ck('o banco guarda o hash do token, não o token', linha?.token_hash?.length === 64 && !JSON.stringify(linha).includes(token1))
  r = await chamar('POST', `/api/consultas/${c1}/sala/whatsapp`, A.token, {})
  ck('de novo em seguida: 429 AGUARDE', r.status === 429 && r.body.code === 'AGUARDE', msg(r))

  console.log('\n[3] Status repassado pelo bula')
  r = await repassar(`sala:${e1.id}`, linha.wamid, 'delivered')
  ck('entregue aplicado', r.status === 200 && r.body.aplicado === 1, JSON.stringify(r.body))
  r = await chamar('GET', `/api/consultas/${c1}/sala`, A.token)
  ck('a sala mostra entregue', r.body?.data?.whatsapp?.ultimo?.status === 'entregue', JSON.stringify(r.body?.data?.whatsapp))
  r = await repassar(`sala:${e1.id}`, linha.wamid, 'sent')
  ck('enviado depois de entregue não volta o status (só completa a hora)', r.body.complementado === 1 && (await um(`SELECT status, enviado_em FROM tele_sala_envios WHERE id = $1`, [e1.id])).status === 'entregue', JSON.stringify(r.body))
  r = await repassar(`sala:${e1.id}`, 'wamid.outro', 'read')
  ck('wamid diferente: ignorado', r.body.ignorado === 1, JSON.stringify(r.body))
  r = await repassar(`sala:${e1.id}`, linha.wamid, 'read')
  ck('lido aplicado', r.body.aplicado === 1 && (await um(`SELECT status FROM tele_sala_envios WHERE id = $1`, [e1.id])).status === 'lido', JSON.stringify(r.body))
  r = await repassar(`sala:${e1.id}`, linha.wamid, 'failed', [{ code: 131026, title: 'x' }])
  ck('falhou depois de lido: ignorado', r.body.ignorado === 1, JSON.stringify(r.body))
  r = await repassar(`sala:999999`, null, 'delivered')
  ck('envio inexistente: desconhecido', r.body.desconhecido === 1, JSON.stringify(r.body))
  r = await repassar('00000000-0000-4000-8000-000000000000', null, 'delivered')
  ck('documentos continuam pelo mesmo repasse (uuid desconhecido)', r.body.desconhecido === 1, JSON.stringify(r.body))

  console.log('\n[4] Link trocado depois do envio')
  r = await chamar('POST', `/api/consultas/${c1}/sala/novo-link`, A.token, {})
  ck('novo link: o último envio aparece como de link trocado', r.status === 200 && r.body.data.whatsapp?.ultimo?.linkTrocado === true, JSON.stringify(r.body?.data?.whatsapp))

  console.log('\n[5] Travas do banco')
  ck('envio não é apagado', (await falhaNoBanco(`DELETE FROM tele_sala_envios WHERE id = $1`, [e1.id])).includes('não é apagado'))
  ck('telefone não muda', (await falhaNoBanco(`UPDATE tele_sala_envios SET telefone = '5531999990000' WHERE id = $1`, [e1.id])).includes('não mudam'))
  ck('token do envio não muda', (await falhaNoBanco(`UPDATE tele_sala_envios SET token_hash = repeat('a', 64) WHERE id = $1`, [e1.id])).includes('não mudam'))
  ck('lido encerra: não vira outro status', (await falhaNoBanco(`UPDATE tele_sala_envios SET status = 'entregue' WHERE id = $1`, [e1.id])).includes('encerrado'))
  ck('telefone fora do padrão recusado', (await falhaNoBanco(`INSERT INTO tele_sala_envios (sala_id, clinic_id, enviado_por, telefone, template, idioma, token_hash) VALUES ($1, $2, $3, '3133334444', 't', 'pt_BR', repeat('a', 64))`, [sala.id, linha.clinic_id, A.id])).includes('telefone_chk'))
  ck('aceito sem wamid recusado', (await falhaNoBanco(`INSERT INTO tele_sala_envios (sala_id, clinic_id, enviado_por, telefone, template, idioma, token_hash, status) VALUES ($1, $2, $3, '5531988776655', 't', 'pt_BR', repeat('a', 64), 'aceito')`, [sala.id, linha.clinic_id, A.id])).includes('aceito_chk'))

  console.log('\n[6] A Meta recusa')
  const c2 = await consultaCom(A, 'Rui Teixeira Lopes', '31977665544')
  await chamar('POST', `/api/consultas/${c2}/sala`, A.token, {})
  await meta('/_falhar', { vezes: 1, codigo: 132001 })
  r = await chamar('POST', `/api/consultas/${c2}/sala/whatsapp`, A.token, {})
  ck('volta 200 com erro_envio e motivo (para a tela oferecer copiar)', r.status === 200 && r.body.data.status === 'erro_envio' && !!r.body.data.motivo, msg(r))
  ck('gravado com código e hora da falha', !!(await um(`SELECT 1 FROM tele_sala_envios WHERE id = $1 AND erro_codigo = 132001 AND falhou_em IS NOT NULL`, [Number(r.body.data.id)])))

  console.log('\n[7] Telefone fixo e sala encerrada')
  const c3 = await consultaCom(A, 'Marta Souza Lima', '(31) 3333-4444')
  await chamar('POST', `/api/consultas/${c3}/sala`, A.token, {})
  const antes = Number((await um(`SELECT count(*) FROM tele_sala_envios`)).count)
  r = await chamar('POST', `/api/consultas/${c3}/sala/whatsapp`, A.token, {})
  ck('fixo: 400 TELEFONE_INVALIDO, sem gravar', r.status === 400 && r.body.code === 'TELEFONE_INVALIDO' && Number((await um(`SELECT count(*) FROM tele_sala_envios`)).count) === antes, msg(r))
  await chamar('POST', `/api/consultas/${c2}/sala/encerrar`, A.token, {})
  r = await chamar('POST', `/api/consultas/${c2}/sala/whatsapp`, A.token, {})
  ck('sala encerrada: 404 SEM_SALA', r.status === 404 && r.body.code === 'SEM_SALA', msg(r))

  console.log('\n[8] Dois cliques ao mesmo tempo')
  const c4 = await consultaCom(A, 'Paulo Henrique Dias', '31966554433')
  await chamar('POST', `/api/consultas/${c4}/sala`, A.token, {})
  const metaAntes = ((await meta('/_mensagens')) as any[]).length
  const [x, y] = await Promise.all([
    chamar('POST', `/api/consultas/${c4}/sala/whatsapp`, A.token, {}),
    chamar('POST', `/api/consultas/${c4}/sala/whatsapp`, A.token, {}),
  ])
  const st = [x.status, y.status].sort()
  ck('um envia, o outro é barrado', st[0] === 200 && (st[1] === 409 || st[1] === 429), JSON.stringify(st))
  await esperar(300)
  ck('a Meta recebe uma mensagem só', ((await meta('/_mensagens')) as any[]).length === metaAntes + 1)
  const sala4 = await um(`SELECT id FROM tele_salas WHERE appointment_id = $1`, [c4])
  ck('e o banco tem um envio só', Number((await um(`SELECT count(*) FROM tele_sala_envios WHERE sala_id = $1`, [sala4.id])).count) === 1)
}

main()
  .catch((e) => {
    console.error(e)
    falhas++
  })
  .finally(async () => {
    await pool.end()
    console.log(`\n${total - falhas}/${total} ok`)
    process.exit(falhas ? 1 : 0)
  })
