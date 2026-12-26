// @ts-nocheck
/**
 * Contingência no navegador (23/12/2026): aparelho, catálogos, sincronização
 * (idempotência, ordem, conflitos por tipo), pendências e integridade.
 * Modelo: claude/medbula-contingencia-modelo.md.
 *
 *   rodar_exames.sh <banco> testar_contingencia_api.ts
 *
 * SÓ EM BANCO DESCARTÁVEL.
 */
import pg from 'pg'
import crypto from 'node:crypto'
import zlib from 'node:zlib'
import { canonico } from '../app/services/compartilhado/canonico.ts'

const API = process.env.API || 'http://127.0.0.1:3399'
const banco = process.env.DB_DATABASE || ''
if (!/(_teste|_test|_e\d+|_c\d+)$/.test(banco)) {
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
type Resp = { status: number; body: any; headers?: Headers; bruto?: Buffer }
async function chamar(metodo: string, caminho: string, token?: string | null, corpo?: unknown, extra: Record<string, string> = {}): Promise<Resp> {
  const r = await fetch(`${API}${caminho}`, {
    method: metodo,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...extra },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
  })
  const t = await r.text()
  let body: any = t
  try {
    body = t ? JSON.parse(t) : null
  } catch {}
  return { status: r.status, body, headers: r.headers }
}
const msg = (r: Resp) => r.body?.error || r.body?.message || JSON.stringify(r.body).slice(0, 300)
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
async function conta(ADM: string, nome: string) {
  n++
  const email = `ct${S}${n}@teste.local`
  const r = await chamar('POST', '/api/admin/clinics', ADM, {
    clinic: { name: `Consultório ${nome}`, plan: 'consultorio' },
    initialUser: { fullName: nome, email, password: 'senha-do-medico-1', cpf: cpfCom(`6${S}${n}000`.slice(0, 9)), crm: `6${S.slice(-3)}${n}`, crmUf: 'MG' },
  })
  if (r.status !== 201) throw new Error(`conta: ${msg(r)}`)
  const login = await chamar('POST', '/api/auth/login', null, { email, password: 'senha-do-medico-1' })
  const u = await um(`SELECT id, role, clinic_id FROM users WHERE email = $1`, [email])
  return { id: Number(u.id), role: u.role, clinicId: Number(u.clinic_id), token: login.body.token as string }
}
const uuid = () => crypto.randomUUID()
const hashValor = (v: unknown) => crypto.createHash('sha256').update(canonico(v ?? null)).digest('hex')
const ver = (iso: string) => String(Date.parse(iso))
let seqs = new Map<string, number>()
function op(aparelho: string, tipo: string, extra: Record<string, unknown> = {}) {
  const s = (seqs.get(aparelho) ?? 0) + 1
  seqs.set(aparelho, s)
  return { id: uuid(), seq: s, tipo, criadaEm: new Date().toISOString(), ...extra }
}
async function sinc(token: string, aparelhoId: string, ops: any[], extra: Record<string, unknown> = {}) {
  return chamar('POST', '/api/contingencia/sincronizar', token, { aparelhoId, protocolo: 1, versaoApp: 'teste-1', desvioRelogioS: 0, ops, ...extra })
}
const res = (r: Resp, i = 0) => r.body?.data?.resultados?.[i] ?? {}
function pdfMinimo(texto: string) {
  const corpo = `%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\n% ${texto}\ntrailer << /Root 1 0 R >>\n%%EOF\n`
  return Buffer.from(corpo)
}

async function main() {
  const adm = await chamar('POST', '/api/auth/login', null, { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_SENHA })
  const ADM = adm.body.token
  const A = await conta(ADM, 'Dra. Contingência')
  const B = await conta(ADM, 'Dr. Outra Clínica')
  const secR = await chamar('POST', '/api/users', A.token, { fullName: 'Sara Secretária Lima', email: `sec${S}@teste.local`, password: 'senha-da-secretaria-1', role: 'secretary' })
  const SEC = (await chamar('POST', '/api/auth/login', null, { email: `sec${S}@teste.local`, password: 'senha-da-secretaria-1' })).body.token
  ck('preparo: secretária criada', secR.status === 201 && !!SEC, msg(secR))

  // Paciente e consultas criados com o servidor no ar (o "pacote" do dia).
  const cpfPac = cpfCom(`5${S}1110`.slice(0, 9))
  const pac = (await chamar('POST', '/api/patients', A.token, { fullName: 'Lúcia Prado Neves', cpf: cpfPac, phone: '31988771100', birthDate: '1980-03-12' })).body.data
  const pac2 = (await chamar('POST', '/api/patients', A.token, { fullName: 'Rui Campos Leal', phone: '31977661100', birthDate: '1975-05-20' })).body.data
  const hora = (h: number) => {
    const d = new Date()
    d.setUTCHours(12 + h, 0, 0, 0)
    return d.toISOString()
  }
  const nova = async (pid: number, h: number) => (await chamar('POST', '/api/appointments', A.token, { doctorId: A.id, patientId: pid, scheduledAt: hora(h) })).body.data
  const c1 = await nova(pac.id, 0)
  const c2 = await nova(pac.id, 1)
  const c3 = await nova(pac2.id, 2)
  const c4 = await nova(pac2.id, 3)
  const c5 = await nova(pac2.id, 4)
  ck('preparo: 5 consultas', !!(c1?.id && c2?.id && c3?.id && c4?.id && c5?.id))

  console.log('\n[1] Aparelho sem cadastro')
  const AP = uuid()
  let r = await chamar('POST', '/api/contingencia/aparelho', A.token, { id: AP, versaoApp: 'teste-1' }, { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0 Safari/537.36' })
  const segredo = r.body?.data?.segredo
  ck('primeiro login registra o aparelho e devolve o segredo', r.status === 200 && typeof segredo === 'string' && segredo.length >= 40, msg(r))
  ck('...com nome automático', r.body?.data?.aparelho?.nome === 'Windows · Chrome', r.body?.data?.aparelho?.nome)
  ck('...com a hora do servidor, o protocolo e as versões dos catálogos', !!r.body?.data?.agora && r.body?.data?.protocolo === 1 && !!r.body?.data?.catalogos?.cid?.versao)
  ck('no banco, o segredo fica cifrado', !(await um(`SELECT segredo_cifrado FROM contingencia_aparelhos WHERE id = $1`, [AP])).segredo_cifrado.includes(segredo))
  r = await chamar('POST', '/api/contingencia/aparelho', A.token, { id: AP })
  ck('de novo: o mesmo segredo', r.status === 200 && r.body.data.segredo === segredo)
  r = await chamar('POST', '/api/contingencia/aparelho', B.token, { id: AP })
  ck('outro usuário com o mesmo id: 409, sem segredo', r.status === 409 && r.body.code === 'APARELHO_DE_OUTRO' && !r.body.data)
  r = await chamar('POST', '/api/contingencia/aparelho', A.token, { id: 'nao-e-uuid' })
  ck('id inválido: 422', r.status === 422)
  r = await chamar('POST', '/api/contingencia/aparelho', null, { id: uuid() })
  ck('sem login: 401', r.status === 401)
  const APS = uuid()
  await chamar('POST', '/api/contingencia/aparelho', SEC, { id: APS })
  r = await chamar('POST', '/api/contingencia/contato', A.token, { aparelhoId: AP, fila: 0 })
  ck('contato devolve a hora e as pendências', r.status === 200 && !!r.body.data.agora && r.body.data.pendencias === 0, msg(r))

  console.log('\n[2] Catálogos')
  const cat = await fetch(`${API}/api/contingencia/catalogo/cid`, { headers: { Authorization: `Bearer ${A.token}` } })
  const etag = cat.headers.get('etag')?.replace(/"/g, '')
  const corpoCat = await cat.json().catch(() => null)
  ck('CID: colunas e linhas, com versão', cat.status === 200 && corpoCat?.colunas?.[0] === 'codigo' && corpoCat?.linhas?.length > 10000 && corpoCat.versao === etag, `${cat.status} ${corpoCat?.linhas?.length}`)
  const c304 = await fetch(`${API}/api/contingencia/catalogo/cid?versao=${etag}`, { headers: { Authorization: `Bearer ${A.token}` } })
  ck('mesma versão: 304', c304.status === 304)
  const tuss = await fetch(`${API}/api/contingencia/catalogo/tuss`, { headers: { Authorization: `Bearer ${A.token}` } })
  ck('TUSS: 200', tuss.status === 200 && (await tuss.json()).linhas.length > 1000)
  r = await chamar('GET', '/api/contingencia/catalogo/pacientes', A.token)
  ck('catálogo que não existe: 404', r.status === 404)

  console.log('\n[3] Ordem, idempotência e protocolo')
  r = await sinc(A.token, AP, [op(AP, 'acesso.ficha', { alvo: { tipo: 'paciente', id: pac.id } })], { protocolo: 9 })
  seqs.set(AP, 0)
  ck('protocolo antigo: 409 APP_ANTIGO', r.status === 409 && r.body.code === 'APP_ANTIGO')
  const o1 = op(AP, 'acesso.ficha', { alvo: { tipo: 'paciente', id: pac.id } })
  const o3 = { ...op(AP, 'acesso.ficha', { alvo: { tipo: 'paciente', id: pac.id } }), seq: 3 }
  seqs.set(AP, 3)
  r = await sinc(A.token, AP, [o3, o1])
  ck('lote fora de ordem: aplica o 1 e o 3 espera (buraco no 2)', res(r, 0).seq === 1 && res(r, 0).resultado === 'aplicada' && res(r, 1).resultado === 'aguardando', JSON.stringify(r.body?.data?.resultados ?? r.body))
  const o2 = { ...op(AP, 'acesso.ficha', { alvo: { tipo: 'paciente', id: pac.id } }), seq: 2 }
  seqs.set(AP, 3)
  r = await sinc(A.token, AP, [o2, o3])
  ck('com o 2, o 3 entra', res(r, 0).resultado === 'aplicada' && res(r, 1).resultado === 'aplicada')
  r = await sinc(A.token, AP, [o1])
  ck('reenviar: ja_aplicada, sem aplicar de novo', res(r).resultado === 'ja_aplicada' && res(r).gravado === 'aplicada')
  ck('...uma linha só na trilha', Number((await um(`SELECT count(*) n FROM contingencia_operacoes WHERE id = $1`, [o1.id])).n) === 1)
  r = await sinc(A.token, AP, [{ ...o1, alvo: { tipo: 'paciente', id: pac2.id } }])
  ck('mesmo id com conteúdo trocado: OPERACAO_ADULTERADA', res(r).resultado === 'recusada' && res(r).motivo === 'OPERACAO_ADULTERADA')
  r = await sinc(A.token, AP, [{ ...op(AP, 'acesso.ficha', { alvo: { tipo: 'paciente', id: pac.id } }), seq: 2 }])
  seqs.set(AP, 3)
  ck('outro id com seq já usado: SEQ_REPETIDO', res(r).resultado === 'recusada' && res(r).motivo === 'SEQ_REPETIDO')
  r = await sinc(B.token, AP, [op(AP, 'acesso.ficha', { alvo: { tipo: 'paciente', id: pac.id } })])
  seqs.set(AP, 3)
  ck('aparelho de outro usuário: 404', r.status === 404 && r.body.code === 'APARELHO_DESCONHECIDO')
  const fut = op(AP, 'acesso.ficha', { alvo: { tipo: 'paciente', id: pac.id }, criadaEm: new Date(Date.now() + 3600e3).toISOString() })
  r = await sinc(A.token, AP, [fut])
  const gravadaFut = await um(`SELECT criada_no_aparelho_em, recebida_em FROM contingencia_operacoes WHERE id = $1`, [fut.id])
  ck('hora do aparelho no futuro: grava como agora', new Date(gravadaFut.criada_no_aparelho_em) <= new Date(gravadaFut.recebida_em))
  const desv = op(AP, 'acesso.ficha', { alvo: { tipo: 'paciente', id: pac.id } })
  r = await sinc(A.token, AP, [desv], { desvioRelogioS: 600 })
  const gravadaDesv = await um(`SELECT criada_no_aparelho_em, desvio_relogio_s FROM contingencia_operacoes WHERE id = $1`, [desv.id])
  ck('relógio 10 min adiantado: a hora gravada desconta o desvio', Math.abs(Date.parse(desv.criadaEm) - 600e3 - new Date(gravadaDesv.criada_no_aparelho_em).getTime()) < 2000 && gravadaDesv.desvio_relogio_s === 600)
  const consB = (await chamar('POST', '/api/appointments', B.token, { doctorId: B.id, patientId: (await chamar('POST', '/api/patients', B.token, { fullName: 'Paciente Outra Clínica' })).body.data.id, scheduledAt: hora(5) })).body.data
  r = await sinc(A.token, AP, [op(AP, 'consulta.status', { alvo: { tipo: 'consulta', id: consB.id }, dados: { status: 'in_progress' }, base: consB.updatedAt })])
  ck('consulta de outra clínica: CONSULTA_NAO_ENCONTRADA', res(r).resultado === 'recusada' && res(r).motivo === 'CONSULTA_NAO_ENCONTRADA')
  ck('...e nada mudou nela', (await um(`SELECT status FROM appointments WHERE id = $1`, [consB.id])).status === 'scheduled')

  console.log('\n[4] Paciente novo e encaixe sem conexão')
  const pLocal = `p_${uuid()}`
  const cLocal = `c_${uuid()}`
  const opPac = op(APS, 'paciente.criar', { dados: { localId: pLocal, fullName: 'Ana Reis Moura', phone: '31944331100', birthDate: '1990-01-15', cpf: cpfCom(`4${S}2220`.slice(0, 9)) } })
  const opEnc = op(APS, 'consulta.encaixe', { dados: { localId: cLocal, pacienteId: pLocal, doctorId: A.id, scheduledAt: hora(6), durationMinutes: 20 } })
  r = await sinc(SEC, APS, [opPac, opEnc])
  const pacNovo = res(r, 0).retorno?.pacienteId
  const encNovo = res(r, 1).retorno?.consultaId
  ck('secretária cadastra paciente sem conexão', res(r, 0).resultado === 'aplicada' && typeof pacNovo === 'number', JSON.stringify(res(r, 0)))
  ck('...e o encaixe no mesmo lote acha o paciente pelo id local', res(r, 1).resultado === 'aplicada' && typeof encNovo === 'number', JSON.stringify(res(r, 1)))
  const enc = await um(`SELECT origin, status, patient_id, doctor_id, contingencia_operacao_id FROM appointments WHERE id = $1`, [encNovo])
  ck('encaixe: origem contingência, confirmado, do médico certo', enc?.origin === 'contingencia' && enc.status === 'confirmed' && Number(enc.patient_id) === pacNovo && Number(enc.doctor_id) === A.id && enc.contingencia_operacao_id === opEnc.id)
  ck('paciente leva a operação', (await um(`SELECT contingencia_operacao_id FROM patients WHERE id = $1`, [pacNovo])).contingencia_operacao_id === opPac.id)
  r = await sinc(SEC, APS, [op(APS, 'paciente.criar', { dados: { localId: `p_${uuid()}`, fullName: 'Lúcia P. Neves', cpf: cpfPac, phone: '31900000000' } })])
  ck('CPF que já existe: usa o cadastro do servidor (conflito)', res(r).resultado === 'conflito' && res(r).motivo === 'PACIENTE_CPF_EXISTE' && res(r).retorno?.pacienteId === pac.id, JSON.stringify(res(r)))
  const pendCpf = await um(`SELECT para, detalhe FROM contingencia_pendencias WHERE operacao_id = $1`, [res(r).id])
  ck('...pendência para a secretária, só com o nome dos campos', pendCpf?.para === 'secretaria' && JSON.stringify(pendCpf.detalhe.campos.sort()) === JSON.stringify(['fullName', 'phone']), JSON.stringify(pendCpf))
  ck('...sem duplicar o paciente', Number((await um(`SELECT count(*) n FROM patients WHERE cpf = $1`, [cpfPac])).n) === 1)
  r = await sinc(SEC, APS, [op(APS, 'paciente.criar', { dados: { localId: `p_${uuid()}`, fullName: 'Rui Campos Leal', birthDate: '1975-05-20' } })])
  ck('sem CPF e mesmo nome e nascimento: cria e avisa (possível duplicado)', res(r).resultado === 'conflito' && res(r).motivo === 'PACIENTE_POSSIVEL_DUPLICADO' && res(r).retorno?.pacienteId !== pac2.id)
  r = await sinc(SEC, APS, [op(APS, 'consulta.encaixe', { dados: { localId: `c_${uuid()}`, pacienteId: pac2.id, doctorId: A.id, scheduledAt: c3.scheduledAt } })])
  ck('encaixe em horário já marcado no servidor: cria assim mesmo e avisa', res(r).resultado === 'conflito' && res(r).motivo === 'HORARIO_OCUPADO' && typeof res(r).retorno?.consultaId === 'number')
  ck('...as duas consultas existem', Number((await um(`SELECT count(*) n FROM appointments WHERE doctor_id = $1 AND scheduled_at = $2`, [A.id, c3.scheduledAt])).n) === 2)
  r = await sinc(SEC, APS, [op(APS, 'consulta.encaixe', { dados: { localId: `c_${uuid()}`, pacienteId: `p_${uuid()}`, doctorId: A.id, scheduledAt: hora(7) } })])
  ck('encaixe de paciente local que não chegou: recusa', res(r).resultado === 'recusada' && res(r).motivo === 'ALVO_LOCAL_DESCONHECIDO')
  r = await sinc(SEC, APS, [op(APS, 'consulta.encaixe', { dados: { localId: `c_${uuid()}`, pacienteId: pac.id, doctorId: B.id, scheduledAt: hora(7) } })])
  ck('encaixe com médico de outra clínica: recusa', res(r).resultado === 'recusada' && res(r).motivo === 'MEDICO_NAO_ENCONTRADO')

  console.log('\n[5] Situação da consulta')
  const g1 = (await chamar('GET', `/api/appointments/${c1.id}`, A.token)).body.data
  r = await sinc(A.token, AP, [op(AP, 'consulta.status', { alvo: { tipo: 'consulta', id: c1.id }, dados: { status: 'in_progress' }, base: g1.updatedAt, criadaEm: new Date(Date.now() - 20 * 60e3).toISOString() })])
  ck('iniciar atendimento sem conexão', res(r).resultado === 'aplicada' && !!res(r).retorno?.versao, JSON.stringify(res(r)))
  const t1 = await um(`SELECT status, atendimento_iniciado_em FROM appointments WHERE id = $1`, [c1.id])
  ck('...com a hora do aparelho (20 min atrás)', t1.status === 'in_progress' && Math.abs(Date.now() - 20 * 60e3 - new Date(t1.atendimento_iniciado_em).getTime()) < 5000)
  r = await sinc(A.token, AP, [op(AP, 'consulta.status', { alvo: { tipo: 'consulta', id: c1.id }, dados: { status: 'no_show' }, base: g1.updatedAt })])
  ck('segunda mudança do mesmo aparelho com a base antiga: não é conflito consigo', res(r).resultado === 'aplicada', JSON.stringify(res(r)))
  const g2 = (await chamar('GET', `/api/appointments/${c2.id}`, A.token)).body.data
  await chamar('PATCH', `/api/appointments/${c2.id}`, SEC, { status: 'cancelled' })
  r = await sinc(A.token, AP, [op(AP, 'consulta.status', { alvo: { tipo: 'consulta', id: c2.id }, dados: { status: 'in_progress' }, base: g2.updatedAt })])
  ck('consulta cancelada no servidor enquanto estava sem conexão: conflito', res(r).resultado === 'conflito' && res(r).motivo === 'CONSULTA_MUDOU')
  ck('...e continua cancelada', (await um(`SELECT status FROM appointments WHERE id = $1`, [c2.id])).status === 'cancelled')
  r = await sinc(SEC, APS, [op(APS, 'consulta.status', { alvo: { tipo: 'consulta', id: c4.id }, dados: { status: 'in_progress' }, base: c4.updatedAt })])
  ck('secretária não inicia atendimento', res(r).resultado === 'recusada' && res(r).motivo === 'SO_MEDICO')

  console.log('\n[6] Prontuário por bloco')
  const g3 = (await chamar('GET', `/api/appointments/${c3.id}`, A.token)).body.data
  await sinc(A.token, AP, [op(AP, 'consulta.status', { alvo: { tipo: 'consulta', id: c3.id }, dados: { status: 'in_progress' }, base: g3.updatedAt })])
  const online = await chamar('PATCH', `/api/medical-records/consulta/${c3.id}`, A.token, { modelo: 'p:cronico', campos: { subjective: 'Cefaleia há três dias.' } })
  const blocoTexto = (online.body?.data?.layoutSnapshot?.blocos ?? []).find((b: any) => b.base === null && b.tipo === 'texto')?.id
  ck('preparo: registro criado online, com bloco de texto do modelo', online.status === 200 && !!blocoTexto, msg(online))
  const regAntes = (await chamar('GET', `/api/medical-records?appointmentId=${c3.id}`, A.token)).body.data[0]
  const baseS = hashValor(regAntes.subjective)
  r = await sinc(A.token, AP, [op(AP, 'prontuario.bloco', { alvo: { tipo: 'consulta', id: c3.id }, dados: { bloco: 'campo:subjective', valor: 'Cefaleia há três dias. Piora à noite.' }, base: baseS })])
  ck('campo com a base certa: aplica', res(r).resultado === 'aplicada' && res(r).retorno?.hash === hashValor('Cefaleia há três dias. Piora à noite.'), JSON.stringify(res(r)))
  r = await sinc(A.token, AP, [op(AP, 'prontuario.bloco', { alvo: { tipo: 'consulta', id: c3.id }, dados: { bloco: 'campo:subjective', valor: 'Cefaleia há três dias. Piora à noite. Sem febre.' }, base: baseS })])
  ck('de novo, com a base velha do mesmo aparelho: aplica', res(r).resultado === 'aplicada', JSON.stringify(res(r)))
  r = await sinc(A.token, AP, [op(AP, 'prontuario.bloco', { alvo: { tipo: 'consulta', id: c3.id }, dados: { bloco: `b:${blocoTexto}`, valor: 'Hipótese: enxaqueca.' }, base: hashValor(null) })])
  ck('bloco do modelo vazio: aplica', res(r).resultado === 'aplicada', JSON.stringify(res(r)))
  r = await sinc(A.token, AP, [op(AP, 'prontuario.bloco', { alvo: { tipo: 'consulta', id: c3.id }, dados: { bloco: 'vitais', valor: { bp: '120/80', hr: 72 } }, base: hashValor(null) })])
  ck('sinais vitais: aplica', res(r).resultado === 'aplicada', JSON.stringify(res(r)))
  r = await sinc(A.token, AP, [op(AP, 'prontuario.bloco', { alvo: { tipo: 'consulta', id: c3.id }, dados: { bloco: 'cids', valor: [{ code: 'G43.9' }] }, base: hashValor(null) })])
  ck('CID: aplica', res(r).resultado === 'aplicada', JSON.stringify(res(r)))
  const reg = (await chamar('GET', `/api/medical-records?appointmentId=${c3.id}`, A.token)).body.data[0]
  ck('o registro tem tudo', reg.subjective === 'Cefaleia há três dias. Piora à noite. Sem febre.' && reg.blocks?.[blocoTexto] === 'Hipótese: enxaqueca.' && reg.vitals?.bp === '120/80' && reg.cids?.[0]?.code === 'G43.9', JSON.stringify({ s: reg.subjective, b: reg.blocks, v: reg.vitals, c: reg.cids }))
  ck('...e o hash que o aparelho calcula do registro bate com o do servidor', hashValor(reg.subjective) === hashValor('Cefaleia há três dias. Piora à noite. Sem febre.'))
  await chamar('PATCH', `/api/medical-records/consulta/${c3.id}`, A.token, { campos: { subjective: 'Texto escrito em outro computador.' } })
  r = await sinc(A.token, AP, [op(AP, 'prontuario.bloco', { alvo: { tipo: 'consulta', id: c3.id }, dados: { bloco: 'campo:subjective', valor: 'Texto escrito sem conexão.' }, base: hashValor(reg.subjective) })])
  const opConf = res(r)
  ck('outro computador mexeu no mesmo bloco: conflito, servidor fica como está', opConf.resultado === 'conflito' && opConf.motivo === 'BLOCO_EDITADO_NOS_DOIS')
  ck('...o registro continua com o texto do outro computador', (await chamar('GET', `/api/medical-records?appointmentId=${c3.id}`, A.token)).body.data[0].subjective === 'Texto escrito em outro computador.')
  const versao = await um(`SELECT valor, bloco_id FROM prontuario_versoes_contingencia WHERE operacao_id = $1`, [opConf.id])
  ck('...o texto sem conexão fica guardado', versao?.valor === 'Texto escrito sem conexão.' && versao.bloco_id === 'campo:subjective')
  r = await sinc(A.token, AP, [op(AP, 'prontuario.bloco', { alvo: { tipo: 'consulta', id: c3.id }, dados: { bloco: 'campo:subjetivo', valor: 'x' }, base: hashValor(null) })])
  ck('bloco que não existe: recusa', res(r).resultado === 'recusada' && res(r).motivo === 'DADOS_INVALIDOS')
  r = await sinc(SEC, APS, [op(APS, 'prontuario.bloco', { alvo: { tipo: 'consulta', id: c3.id }, dados: { bloco: 'campo:plan', valor: 'x' }, base: hashValor(null) })])
  ck('secretária não escreve no prontuário', res(r).resultado === 'recusada' && res(r).motivo === 'SO_MEDICO')

  console.log('\n[7] Pendências')
  let lista = await chamar('GET', '/api/contingencia/pendencias', A.token)
  const pBloco = lista.body.data.find((p: any) => p.tipo === 'bloco_editado_nos_dois')
  ck('médico vê a pendência do prontuário dele, com o paciente', !!pBloco && pBloco.paciente === 'Rui Campos Leal' && pBloco.resolucoes.includes('aplicada'), JSON.stringify(lista.body.data.map((p: any) => p.tipo)))
  ck('...e não vê as da secretária', !lista.body.data.some((p: any) => p.para === 'secretaria'))
  const listaSec = await chamar('GET', '/api/contingencia/pendencias', SEC)
  ck('secretária vê as dela (CPF, duplicado, horário, consulta mudou)', ['paciente_cpf_existe', 'paciente_possivel_duplicado', 'horario_ocupado'].every((t) => listaSec.body.data.some((p: any) => p.tipo === t)) && !listaSec.body.data.some((p: any) => p.para === 'medico'))
  r = await chamar('GET', `/api/contingencia/pendencias/${pBloco.id}`, SEC)
  ck('secretária não abre a do prontuário', r.status === 404)
  r = await chamar('GET', `/api/contingencia/pendencias/${pBloco.id}`, A.token)
  ck('detalhe: o texto do aparelho e o do registro', r.status === 200 && r.body.data.noAparelho === 'Texto escrito sem conexão.' && r.body.data.noRegistro === 'Texto escrito em outro computador.', JSON.stringify(r.body))
  r = await chamar('POST', `/api/contingencia/pendencias/${pBloco.id}/resolver`, A.token, { resolucao: 'adendo' })
  ck('resolução que não serve para o tipo: 422', r.status === 422)

  console.log('\n[8] Finalizar com pendência, resolver e adendo')
  r = await sinc(A.token, AP, [op(AP, 'consulta.finalizar', { alvo: { tipo: 'consulta', id: c3.id } })])
  ck('finalizar com texto em conflito: não finaliza', res(r).resultado === 'conflito' && res(r).motivo === 'FINALIZAR_PENDENTE')
  ck('...a consulta continua aberta', (await um(`SELECT status FROM appointments WHERE id = $1`, [c3.id])).status === 'in_progress')
  lista = await chamar('GET', '/api/contingencia/pendencias', A.token)
  const pFin = lista.body.data.find((p: any) => p.tipo === 'finalizar_pendente')
  r = await chamar('POST', `/api/contingencia/pendencias/${pFin.id}/resolver`, A.token, { resolucao: 'finalizada' })
  ck('finalizar antes de resolver o texto: 409', r.status === 409 && r.body.code === 'PENDENCIAS_ANTES')
  r = await chamar('POST', `/api/contingencia/pendencias/${pBloco.id}/resolver`, A.token, { resolucao: 'aplicada' })
  ck('aplicar o texto do aparelho', r.status === 200)
  ck('...o registro passa a ter o texto sem conexão', (await chamar('GET', `/api/medical-records?appointmentId=${c3.id}`, A.token)).body.data[0].subjective === 'Texto escrito sem conexão.')
  r = await chamar('POST', `/api/contingencia/pendencias/${pBloco.id}/resolver`, A.token, { resolucao: 'mantida' })
  ck('resolvida não muda: 409', r.status === 409)
  r = await chamar('POST', `/api/contingencia/pendencias/${pFin.id}/resolver`, A.token, { resolucao: 'finalizada' })
  ck('agora finaliza', r.status === 200, msg(r))
  ck('...consulta finalizada e registro fechado', (await um(`SELECT a.status, r.finalizado_em FROM appointments a JOIN medical_records r ON r.appointment_id = a.id WHERE a.id = $1`, [c3.id]))?.finalizado_em != null)
  const regFin = (await chamar('GET', `/api/medical-records?appointmentId=${c3.id}`, A.token)).body.data[0]
  r = await sinc(A.token, AP, [op(AP, 'prontuario.bloco', { alvo: { tipo: 'consulta', id: c3.id }, dados: { bloco: 'campo:plan', valor: 'Retorno em 30 dias.' }, base: hashValor(regFin.plan) })])
  const opFin = res(r)
  ck('texto que chega com o prontuário finalizado: guardado, não entra', opFin.resultado === 'conflito' && opFin.motivo === 'PRONTUARIO_FINALIZADO')
  lista = await chamar('GET', '/api/contingencia/pendencias', A.token)
  const pFinal = lista.body.data.find((p: any) => p.tipo === 'prontuario_finalizado')
  r = await chamar('POST', `/api/contingencia/pendencias/${pFinal.id}/resolver`, A.token, { resolucao: 'adendo' })
  ck('vira adendo', r.status === 200, msg(r))
  const ad = await um(`SELECT texto FROM medical_record_addenda a JOIN medical_records r ON r.id = a.medical_record_id WHERE r.appointment_id = $1 ORDER BY a.id DESC LIMIT 1`, [c3.id])
  ck('...com a hora do aparelho e o texto', !!ad && ad.texto.startsWith('Registrado sem conexão em ') && ad.texto.endsWith('Retorno em 30 dias.'), ad?.texto)

  console.log('\n[9] Finalizar sem pendência')
  const g5 = (await chamar('GET', `/api/appointments/${c5.id}`, A.token)).body.data
  r = await sinc(A.token, AP, [
    op(AP, 'consulta.status', { alvo: { tipo: 'consulta', id: c5.id }, dados: { status: 'in_progress' }, base: g5.updatedAt, criadaEm: new Date(Date.now() - 30 * 60e3).toISOString() }),
    op(AP, 'prontuario.bloco', { alvo: { tipo: 'consulta', id: c5.id }, dados: { bloco: 'campo:subjective', valor: 'Dor lombar.' }, base: hashValor(null) }),
    op(AP, 'consulta.finalizar', { alvo: { tipo: 'consulta', id: c5.id }, criadaEm: new Date(Date.now() - 5 * 60e3).toISOString() }),
  ])
  ck('iniciar, escrever e finalizar no mesmo lote', [0, 1, 2].every((i) => res(r, i).resultado === 'aplicada'), JSON.stringify(r.body?.data?.resultados))
  const f5 = await um(`SELECT a.status, a.atendimento_encerrado_em, r.finalizado_em FROM appointments a JOIN medical_records r ON r.appointment_id = a.id WHERE a.id = $1`, [c5.id])
  ck('...encerrada com a hora do aparelho e o registro fechado nela', f5.status === 'completed' && Math.abs(Date.now() - 5 * 60e3 - new Date(f5.atendimento_encerrado_em).getTime()) < 5000 && new Date(f5.finalizado_em).getTime() === new Date(f5.atendimento_encerrado_em).getTime())
  r = await sinc(A.token, AP, [op(AP, 'consulta.finalizar', { alvo: { tipo: 'consulta', id: c5.id } })])
  ck('finalizar de novo: nada muda', res(r).resultado === 'aplicada' && res(r).retorno?.jaFinalizada === true)

  console.log('\n[10] Papel assinado à mão')
  const pdf = pdfMinimo('Receita simples')
  const docId = uuid()
  const dadosPapel = { documentoId: docId, tipo: 'prescription', titulo: 'Receituário', payload: { items: [{ name: 'Paracetamol 750 mg', dose: '1 comprimido' }] }, pdfBase64: pdf.toString('base64'), pdfSha256: crypto.createHash('sha256').update(pdf).digest('hex'), impressoEm: new Date().toISOString() }
  r = await sinc(A.token, AP, [op(AP, 'documento.papel', { alvo: { tipo: 'consulta', id: c4.id }, dados: dadosPapel })])
  ck('receita em papel sobe', res(r).resultado === 'aplicada', JSON.stringify(res(r)))
  const doc = await um(`SELECT status, type, pdf_unsigned_sha256, appointment_id, impresso_no_aparelho_em FROM documents WHERE id = $1`, [docId])
  ck('...como documento em papel, com o hash do impresso', doc?.status === 'papel' && doc.type === 'prescription' && doc.pdf_unsigned_sha256 === dadosPapel.pdfSha256 && Number(doc.appointment_id) === c4.id && !!doc.impresso_no_aparelho_em)
  r = await chamar('GET', `/api/documents?appointmentId=${c4.id}`, A.token)
  ck('...aparece na lista de documentos da consulta', r.status === 200 && (r.body.data ?? []).some((d: any) => d.id === docId && d.status === 'papel'), msg(r))
  r = await sinc(A.token, AP, [op(AP, 'documento.papel', { alvo: { tipo: 'consulta', id: c4.id }, dados: { ...dadosPapel, documentoId: uuid(), pdfSha256: 'f'.repeat(64) } })])
  ck('PDF que não confere com o hash: recusa', res(r).resultado === 'recusada' && res(r).motivo === 'OPERACAO_ADULTERADA')
  r = await sinc(A.token, AP, [op(AP, 'documento.papel', { alvo: { tipo: 'consulta', id: c4.id }, dados: { ...dadosPapel, documentoId: uuid(), tipo: 'exam_request' } })])
  ck('pedido de exames em papel: recusa', res(r).resultado === 'recusada' && res(r).motivo === 'DADOS_INVALIDOS')
  r = await sinc(SEC, APS, [op(APS, 'documento.papel', { alvo: { tipo: 'consulta', id: c4.id }, dados: { ...dadosPapel, documentoId: uuid() } })])
  ck('secretária não emite papel', res(r).resultado === 'recusada' && res(r).motivo === 'SO_MEDICO')

  console.log('\n[11] Escuta gravada sem conexão')
  const g4 = (await chamar('GET', `/api/appointments/${c4.id}`, A.token)).body.data
  await sinc(A.token, AP, [op(AP, 'consulta.status', { alvo: { tipo: 'consulta', id: c4.id }, dados: { status: 'in_progress' }, base: g4.updatedAt })])
  const cinco = new Date(Date.now() - 5 * 3600e3).toISOString()
  r = await sinc(A.token, AP, [op(AP, 'escuta.abrir', { alvo: { tipo: 'consulta', id: c4.id }, dados: { consentimento: true, consentimentoEm: cinco, localId: 'e_1' }, criadaEm: cinco })])
  const escId = res(r).retorno?.escutaId
  ck('escuta de 5 h atrás abre na volta', res(r).resultado === 'aplicada' && typeof escId === 'number', JSON.stringify(res(r)))
  const esc = await um(`SELECT consentimento_termo, iniciada_em, aberta_no_servidor_em FROM ia_escutas WHERE id = $1`, [escId])
  ck('...com o termo da contingência e a hora do aparelho', esc.consentimento_termo === 'v2-contingencia' && Date.now() - new Date(esc.iniciada_em).getTime() > 4.9 * 3600e3 && !!esc.aberta_no_servidor_em)
  const audio = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), crypto.randomBytes(4000)])
  const ra = await fetch(`${API}/api/ia/escutas/${escId}/audio?segundos=4`, { method: 'POST', headers: { Authorization: `Bearer ${A.token}`, 'Content-Type': 'audio/webm' }, body: audio })
  const ta = await ra.json().catch(() => ({}))
  ck('...e o áudio guardado no aparelho é aceito (o prazo de 3 h conta da chegada)', ra.status === 200 && typeof ta?.data?.texto === 'string', `${ra.status} ${JSON.stringify(ta)}`)
  r = await sinc(A.token, AP, [op(AP, 'escuta.abrir', { alvo: { tipo: 'consulta', id: c4.id }, dados: { consentimento: false } })])
  ck('escuta sem o aviso ao paciente: recusa', res(r).resultado === 'recusada' && res(r).motivo === 'ESCUTA_SEM_CONSENTIMENTO')

  console.log('\n[12] Aparelho revogado')
  r = await chamar('GET', '/api/contingencia/aparelhos', A.token)
  ck('lista dos aparelhos do próprio usuário', r.status === 200 && r.body.data.some((a: any) => a.id === AP) && !r.body.data.some((a: any) => a.id === APS))
  r = await chamar('DELETE', `/api/contingencia/aparelhos/${APS}`, B.token)
  ck('médico de outra clínica não revoga', r.status === 404)
  r = await chamar('DELETE', `/api/contingencia/aparelhos/${APS}`, SEC)
  ck('o dono revoga', r.status === 200 && r.body.data.jaRevogado === false)
  r = await sinc(SEC, APS, [op(APS, 'acesso.ficha', { alvo: { tipo: 'paciente', id: pac.id } })])
  ck('aparelho revogado não sincroniza: 403', r.status === 403 && r.body.code === 'APARELHO_REVOGADO')
  r = await chamar('POST', '/api/contingencia/aparelho', SEC, { id: APS })
  ck('...nem pega o segredo de volta', r.status === 403 && !r.body.data)
  r = await chamar('POST', '/api/contingencia/contato', SEC, { aparelhoId: APS, fila: 0 })
  ck('...nem faz contato', r.status === 403)

  console.log('\n[13] Integridade')
  await chamar('POST', '/api/contingencia/contato', A.token, { aparelhoId: AP, fila: 3, maisAntiga: new Date(Date.now() - 2 * 3600e3).toISOString() })
  r = await chamar('GET', '/api/admin/integridade', ADM)
  const itens = Object.fromEntries((r.body?.data?.pendencias ?? []).map((p: any) => [p.id, p]))
  ck('fila parada há 2 h aparece', itens['contingencia:fila_parada']?.quantidade === 1 && itens['contingencia:fila_parada'].nivel === 'aviso', JSON.stringify(itens['contingencia:fila_parada']))
  ck('pendências abertas aparecem', itens['contingencia:pendencias']?.quantidade >= 4, JSON.stringify(itens['contingencia:pendencias']))
  ck('recusadas com os motivos, e adulterada é erro', itens['contingencia:recusadas']?.quantidade >= 5 && itens['contingencia:recusadas'].nivel === 'erro' && /OPERACAO_ADULTERADA/.test(itens['contingencia:recusadas'].detalhe ?? ''), JSON.stringify(itens['contingencia:recusadas']))
  ck('papel dos últimos 7 dias', itens['contingencia:papel']?.quantidade === 1)
  ck('relógio fora', itens['contingencia:desvio_relogio']?.quantidade >= 1)
  ck('aparelho sumido: nenhum ainda', !itens['contingencia:aparelho_sumido'] || itens['contingencia:aparelho_sumido'].quantidade === 0)
  await q(`UPDATE contingencia_aparelhos SET ultimo_contato_em = now() - interval '2 days' WHERE id = $1`, [AP])
  r = await chamar('GET', '/api/admin/integridade', ADM)
  const it2 = Object.fromEntries((r.body?.data?.pendencias ?? []).map((p: any) => [p.id, p]))
  ck('aparelho com fila e sem contato há 2 dias: erro', it2['contingencia:aparelho_sumido']?.quantidade === 1 && /3 operação/.test(it2['contingencia:aparelho_sumido'].detalhe ?? ''), JSON.stringify(it2['contingencia:aparelho_sumido']))

  console.log(`\n${total - falhas}/${total} conferências ok`)
  await pool.end()
  process.exit(falhas ? 1 : 0)
}
main().catch(async (e) => {
  console.error(e)
  await pool.end()
  process.exit(1)
})
