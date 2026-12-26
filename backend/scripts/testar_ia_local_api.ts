// @ts-nocheck
/**
 * IA do computador (med.bula Local, 24/12/2026): termo da escuta local,
 * operação `ia.local` (trilha da escuta e das sugestões) e o pacote de
 * contexto da IA. Modelo: claude/medbula-local-windows.md.
 *
 *   rodar_exames.sh <banco> testar_ia_local_api.ts
 *
 * SÓ EM BANCO DESCARTÁVEL.
 */
import pg from 'pg'
import crypto from 'node:crypto'
import { textoDoContexto, limpador } from '../app/services/compartilhado/contexto_ia.ts'
import { pedidoOrganizar } from '../app/services/compartilhado/tarefas_ia.ts'

const API = process.env.API || 'http://127.0.0.1:3399'
const IA = process.env.IA_FALSA || 'http://127.0.0.1:5596'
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
  const email = `il${S}${n}@teste.local`
  const r = await chamar('POST', '/api/admin/clinics', ADM, {
    clinic: { name: `Consultório ${nome}`, plan: 'consultorio' },
    initialUser: { fullName: nome, email, password: 'senha-do-medico-1', cpf: cpfCom(`7${S}${n}000`.slice(0, 9)), crm: `7${S.slice(-3)}${n}`, crmUf: 'MG' },
  })
  if (r.status !== 201) throw new Error(`conta: ${msg(r)}`)
  const login = await chamar('POST', '/api/auth/login', null, { email, password: 'senha-do-medico-1' })
  const u = await um(`SELECT id FROM users WHERE email = $1`, [email])
  return { id: Number(u.id), token: login.body.token as string }
}
const uuid = () => crypto.randomUUID()
const seqs = new Map<string, number>()
function op(aparelho: string, tipo: string, extra: Record<string, unknown> = {}) {
  const s = (seqs.get(aparelho) ?? 0) + 1
  seqs.set(aparelho, s)
  return { id: uuid(), seq: s, tipo, criadaEm: new Date().toISOString(), ...extra }
}
const sinc = (token: string, aparelhoId: string, ops: any[]) =>
  chamar('POST', '/api/contingencia/sincronizar', token, { aparelhoId, protocolo: 1, versaoApp: 'teste-1', desvioRelogioS: 0, ops })
const res = (r: any, i = 0) => r.body?.data?.resultados?.[i] ?? {}
const sid = () => `s_${crypto.randomBytes(8).toString('hex')}`
const eid = () => `e_${uuid()}`

async function main() {
  const adm = await chamar('POST', '/api/auth/login', null, { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_SENHA })
  const ADM = adm.body.token
  const A = await conta(ADM, 'Dra. Local Prado')
  const B = await conta(ADM, 'Dr. Outro Leal')
  await chamar('POST', '/api/users', A.token, { fullName: 'Sara Secretária Local', email: `secl${S}@teste.local`, password: 'senha-da-secretaria-1', role: 'secretary' })
  const SEC = (await chamar('POST', '/api/auth/login', null, { email: `secl${S}@teste.local`, password: 'senha-da-secretaria-1' })).body.token

  const pac = (
    await chamar('POST', '/api/patients', A.token, {
      fullName: 'Lúcia Prado Neves',
      phone: '31988771100',
      birthDate: '1988-03-12',
      gender: 'F',
      allergies: 'Dipirona',
      medicationsInUse: 'Losartana 50 mg 1x ao dia',
    })
  ).body.data
  const hora = (h: number) => {
    const d = new Date()
    d.setUTCHours(11 + h, 0, 0, 0)
    return d.toISOString()
  }
  const nova = async (token: string, med: number, pid: number, h: number) => (await chamar('POST', '/api/appointments', token, { doctorId: med, patientId: pid, scheduledAt: hora(h) })).body.data
  const c1 = await nova(A.token, A.id, pac.id, 0)
  const c2 = await nova(A.token, A.id, pac.id, 1)
  const c3 = await nova(A.token, A.id, pac.id, 2)
  const pacB = (await chamar('POST', '/api/patients', B.token, { fullName: 'Rui Campos Leal', phone: '31977661100' })).body.data
  const cB = await nova(B.token, B.id, pacB.id, 0)
  ck('preparo: consultas', !!(c1?.id && c2?.id && c3?.id && cB?.id))
  for (const c of [c1, c2, c3]) await chamar('PATCH', `/api/appointments/${c.id}`, A.token, { status: 'in_progress' })
  await chamar('PATCH', `/api/medical-records/consulta/${c1.id}`, A.token, { campos: { subjective: 'Dor de garganta há 5 dias. Lúcia nega febre.', assessment: 'Amigdalite aguda' } })

  const AP = uuid()
  let r = await chamar('POST', '/api/contingencia/aparelho', A.token, { id: AP, versaoApp: 'teste-1' })
  ck('aparelho do médico', r.status === 200, msg(r))
  const APS = uuid()
  await chamar('POST', '/api/contingencia/aparelho', SEC, { id: APS })
  const APB = uuid()
  await chamar('POST', '/api/contingencia/aparelho', B.token, { id: APB })

  console.log('\n[1] Termo da escuta local')
  const e1 = eid()
  r = await sinc(A.token, AP, [op(AP, 'escuta.abrir', { alvo: { tipo: 'consulta', id: c1.id }, dados: { consentimento: true, localId: e1, termo: 'v3-local' } })])
  const esc1 = res(r).retorno?.escutaId
  ck('escuta com o termo v3-local abre', res(r).resultado === 'aplicada' && typeof esc1 === 'number', JSON.stringify(res(r)))
  ck('...e grava o termo', (await um(`SELECT consentimento_termo FROM ia_escutas WHERE id = $1`, [esc1])).consentimento_termo === 'v3-local')
  r = await sinc(A.token, AP, [op(AP, 'escuta.abrir', { alvo: { tipo: 'consulta', id: c2.id }, dados: { consentimento: true, localId: eid() } })])
  const esc2 = res(r).retorno?.escutaId
  ck('sem termo: o da contingência (como antes)', (await um(`SELECT consentimento_termo FROM ia_escutas WHERE id = $1`, [esc2])).consentimento_termo === 'v2-contingencia')
  r = await sinc(A.token, AP, [op(AP, 'escuta.abrir', { alvo: { tipo: 'consulta', id: c2.id }, dados: { consentimento: true, localId: eid(), termo: 'v9-inventado' } })])
  ck('termo desconhecido: recusa', res(r).resultado === 'recusada' && res(r).motivo === 'DADOS_INVALIDOS')

  console.log('\n[2] Trilha da escuta')
  const escuta = (id: unknown, extra = {}) => ({ id, segundos: 600, trechos: 20, caracteres: 9000, falhas: 1, modelo: 'whisper-large-v3-turbo-q5_0', ...extra })
  const opE = op(AP, 'ia.local', { alvo: { tipo: 'consulta', id: c1.id }, dados: { escuta: escuta(e1) } })
  r = await sinc(A.token, AP, [opE])
  ck('pelo id local da escuta: aplicada', res(r).resultado === 'aplicada' && res(r).retorno?.escutaId === esc1, `${r.status} ${JSON.stringify(r.body).slice(0, 400)}`)
  let e = await um(`SELECT * FROM ia_escutas WHERE id = $1`, [esc1])
  ck('...soma nos contadores locais', e.local_segundos === 600 && e.local_trechos === 20 && e.local_caracteres === 9000 && e.local_falhas === 1 && e.local_modelo === 'whisper-large-v3-turbo-q5_0')
  ck('...e não mexe nos do servidor (teto do dia)', Number(e.segundos) === 0 && Number(e.trechos) === 0)
  r = await sinc(A.token, AP, [opE])
  ck('reenvio da mesma operação: já aplicada, sem somar de novo', res(r).resultado === 'ja_aplicada' && (await um(`SELECT local_segundos FROM ia_escutas WHERE id = $1`, [esc1])).local_segundos === 600)
  r = await sinc(A.token, AP, [op(AP, 'ia.local', { alvo: { tipo: 'consulta', id: c1.id }, dados: { escuta: escuta(esc1, { segundos: 30, trechos: 1, caracteres: 400, falhas: 0, modelo: null }) } })])
  e = await um(`SELECT * FROM ia_escutas WHERE id = $1`, [esc1])
  ck('pelo id do servidor: soma, e o modelo fica', res(r).resultado === 'aplicada' && e.local_segundos === 630 && e.local_trechos === 21 && e.local_modelo === 'whisper-large-v3-turbo-q5_0')
  r = await sinc(A.token, AP, [op(AP, 'ia.local', { alvo: { tipo: 'consulta', id: c2.id }, dados: { escuta: escuta(esc1) } })])
  ck('escuta de outra consulta: recusa', res(r).resultado === 'recusada' && res(r).motivo === 'ESCUTA_NAO_ENCONTRADA')
  r = await sinc(A.token, AP, [op(AP, 'ia.local', { alvo: { tipo: 'consulta', id: c1.id }, dados: { escuta: escuta(eid()) } })])
  ck('escuta local que não chegou: recusa', res(r).resultado === 'recusada' && res(r).motivo === 'ALVO_LOCAL_DESCONHECIDO')
  for (const [nome, extra] of [
    ['segundos negativos', { segundos: -1 }],
    ['trechos com fração', { trechos: 1.5 }],
    ['modelo com caractere estranho', { modelo: 'whisper<script>' }],
  ] as const) {
    r = await sinc(A.token, AP, [op(AP, 'ia.local', { alvo: { tipo: 'consulta', id: c1.id }, dados: { escuta: escuta(esc1, extra) } })])
    ck(`${nome}: recusa`, res(r).resultado === 'recusada' && res(r).motivo === 'DADOS_INVALIDOS', JSON.stringify(res(r)))
  }
  r = await sinc(SEC, APS, [op(APS, 'ia.local', { alvo: { tipo: 'consulta', id: c1.id }, dados: { escuta: escuta(esc1) } })])
  ck('secretária: recusa', res(r).resultado === 'recusada' && res(r).motivo === 'SO_MEDICO')
  r = await sinc(B.token, APB, [op(APB, 'ia.local', { alvo: { tipo: 'consulta', id: c1.id }, dados: { escuta: escuta(esc1) } })])
  ck('médico de outra clínica: recusa', res(r).resultado === 'recusada' && res(r).motivo === 'CONSULTA_NAO_ENCONTRADA')
  r = await sinc(A.token, AP, [op(AP, 'ia.local', { alvo: { tipo: 'consulta', id: c1.id }, dados: {} })])
  ck('sem nada para registrar: recusa', res(r).resultado === 'recusada' && res(r).motivo === 'DADOS_INVALIDOS')

  console.log('\n[3] Trilha das sugestões')
  const agora = Date.now()
  const sug = (extra = {}) => ({
    localId: sid(),
    origem: 'transcricao',
    bloco: 'S',
    tipo: 'texto',
    titulo: 'Subjetivo, a partir do texto da consulta',
    texto: 'Dor de garganta há 5 dias.',
    status: 'pendente',
    criadaEm: new Date(agora - 600e3).toISOString(),
    ...extra,
  })
  const s1 = sug()
  const s2 = sug({ bloco: 'A', titulo: 'Avaliação', texto: 'Amigdalite bacteriana.', status: 'aceita', decididaEm: new Date(agora - 300e3).toISOString() })
  const s3 = sug({ bloco: null, tipo: 'duvida', titulo: 'Conferir com o paciente', texto: 'Dose do paracetamol?', status: 'ignorada', decididaEm: new Date(agora - 200e3).toISOString() })
  const s4 = sug({ bloco: 'O', tipo: 'vitais', titulo: 'Sinais vitais citados no texto', texto: 'bp: 130/85', dados: { bp: '130/85' } })
  const opS = op(AP, 'ia.local', { alvo: { tipo: 'consulta', id: c1.id }, dados: { modelo: 'gemma-4-E2B-it-Q4_0', sugestoes: [s1, s2, s3, s4] } })
  r = await sinc(A.token, AP, [opS])
  ck('quatro sugestões: aplicada', res(r).resultado === 'aplicada' && res(r).retorno?.sugestoes === 4, JSON.stringify(res(r)))
  const linhas = (await q(`SELECT * FROM ia_sugestoes WHERE appointment_id = $1 ORDER BY id`, [c1.id])).rows
  ck('...todas do computador, com aparelho, operação e id local', linhas.length === 4 && linhas.every((l) => l.onde === 'computador' && l.aparelho_id === AP && l.contingencia_operacao_id === opS.id && l.local_id && l.modelo_ia === 'gemma-4-E2B-it-Q4_0'))
  const porLocal = new Map(linhas.map((l) => [l.local_id, l]))
  ck('...com a situação e a hora da decisão do aparelho', porLocal.get(s1.localId).status === 'pendente' && !porLocal.get(s1.localId).decidida_em && porLocal.get(s2.localId).status === 'aceita' && Math.abs(new Date(porLocal.get(s2.localId).decidida_em).getTime() - (agora - 300e3)) < 2000 && porLocal.get(s3.localId).status === 'ignorada')
  ck('...e a hora em que foi sugerida', Math.abs(new Date(porLocal.get(s1.localId).created_at).getTime() - (agora - 600e3)) < 2000)
  ck('...nunca como aceita automaticamente', linhas.every((l) => l.aceita_automaticamente === false))
  ck('...os dados do sinal vital', porLocal.get(s4.localId).dados?.bp === '130/85')
  r = await chamar('POST', `/api/ia/consultas/${c1.id}/painel`, A.token, {})
  const noPainel = (r.body?.data?.sugestoes ?? []).filter((x: any) => x.onde === 'computador')
  ck('pendentes aparecem no painel online, marcadas do computador', r.status === 200 && noPainel.length === 2 && noPainel.every((x: any) => x.status === 'pendente'), msg(r))
  r = await chamar('POST', `/api/ia/sugestoes/${porLocal.get(s1.localId).id}/decidir`, A.token, { decisao: 'aceita' })
  ck('e o médico decide online como qualquer outra', [200, 201].includes(r.status) && (await um(`SELECT status FROM ia_sugestoes WHERE id = $1`, [porLocal.get(s1.localId).id])).status === 'aceita', msg(r))
  r = await sinc(A.token, AP, [op(AP, 'ia.local', { alvo: { tipo: 'consulta', id: c1.id }, dados: { modelo: 'gemma-4-E2B-it-Q4_0', sugestoes: [{ ...s4, status: 'ignorada', decididaEm: new Date().toISOString() }, { ...s1, status: 'ignorada' }] } })])
  ck('a mesma sugestão de novo: não duplica', res(r).resultado === 'aplicada' && res(r).retorno?.sugestoes === 0 && (await um(`SELECT count(*)::int AS n FROM ia_sugestoes WHERE appointment_id = $1`, [c1.id])).n === 4)
  ck('...a pendente passa a ignorada', (await um(`SELECT status FROM ia_sugestoes WHERE local_id = $1`, [s4.localId])).status === 'ignorada')
  ck('...a já decidida não muda', (await um(`SELECT status FROM ia_sugestoes WHERE local_id = $1`, [s1.localId])).status === 'aceita')
  const casos: Array<[string, any]> = [
    ['id local repetido no mesmo envio', [s1, s1]],
    ['bloco vazio sem ser dúvida', [sug({ bloco: null })]],
    ['dúvida com bloco', [sug({ tipo: 'duvida' })]],
    ['tipo desconhecido', [sug({ tipo: 'receita' })]],
    ['situação substituída vinda do aparelho', [sug({ status: 'substituida' })]],
    ['texto vazio', [sug({ texto: '   ' })]],
    ['texto grande demais', [sug({ texto: 'x'.repeat(4001) })]],
    ['id local fora do formato', [sug({ localId: 'abc' })]],
    ['lista grande demais', Array.from({ length: 41 }, () => sug())],
  ]
  for (const [nome, lista] of casos) {
    r = await sinc(A.token, AP, [op(AP, 'ia.local', { alvo: { tipo: 'consulta', id: c1.id }, dados: { modelo: 'gemma-4-E2B-it-Q4_0', sugestoes: lista } })])
    ck(`${nome}: recusa`, res(r).resultado === 'recusada' && res(r).motivo === 'DADOS_INVALIDOS', JSON.stringify(res(r)))
  }
  r = await sinc(A.token, AP, [op(AP, 'ia.local', { alvo: { tipo: 'consulta', id: c1.id }, dados: { sugestoes: [sug()] } })])
  ck('sugestões sem o modelo: recusa', res(r).resultado === 'recusada' && res(r).motivo === 'DADOS_INVALIDOS')
  ck('nada das recusas ficou no banco', (await um(`SELECT count(*)::int AS n FROM ia_sugestoes WHERE appointment_id = $1`, [c1.id])).n === 4)

  // Consulta finalizada antes de a trilha chegar: pendente vira substituída.
  await chamar('PATCH', `/api/medical-records/consulta/${c3.id}`, A.token, { campos: { subjective: 'Retorno.' } })
  const fim = await chamar('POST', `/api/atendimentos/${c3.id}/finalizar`, A.token, {})
  const s5 = sug()
  const s6 = sug({ status: 'aceita', decididaEm: new Date().toISOString() })
  r = await sinc(A.token, AP, [op(AP, 'ia.local', { alvo: { tipo: 'consulta', id: c3.id }, dados: { modelo: 'gemma-4-E2B-it-Q4_0', sugestoes: [s5, s6] } })])
  ck('consulta finalizada: a trilha entra', [200, 201].includes(fim.status) && res(r).resultado === 'aplicada', `${fim.status} ${JSON.stringify(res(r))}`)
  ck('...a pendente fica substituída e a aceita, aceita', (await um(`SELECT status FROM ia_sugestoes WHERE local_id = $1`, [s5.localId])).status === 'substituida' && (await um(`SELECT status FROM ia_sugestoes WHERE local_id = $1`, [s6.localId])).status === 'aceita')

  console.log('\n[4] Travas no banco')
  const tenta = async (sql: string, p: unknown[]) => {
    try {
      await q(sql, p)
      return 'passou'
    } catch (e: any) {
      return e.code
    }
  }
  const base = [A.id, c1.id]
  ck('do servidor com id local: barra', (await tenta(`INSERT INTO ia_sugestoes (clinic_id, doctor_id, appointment_id, origem, bloco, tipo, titulo, texto, local_id) SELECT clinic_id, $1, $2, 'registro', 'S', 'texto', 't', 'x', 's_1' FROM appointments WHERE id = $2`, base)) === '23514')
  ck('do computador sem operação: barra', (await tenta(`INSERT INTO ia_sugestoes (clinic_id, doctor_id, appointment_id, origem, bloco, tipo, titulo, texto, onde, local_id) SELECT clinic_id, $1, $2, 'registro', 'S', 'texto', 't', 'x', 'computador', 's_2' FROM appointments WHERE id = $2`, base)) === '23514')
  ck('do computador aceita automaticamente: barra', (await tenta(`UPDATE ia_sugestoes SET aceita_automaticamente = true, status = 'aceita' WHERE local_id = $1`, [s2.localId])) === '23514')
  ck('onde fora da lista: barra', (await tenta(`UPDATE ia_sugestoes SET onde = 'nuvem' WHERE local_id = $1`, [s2.localId])) === '23514')
  ck('contador local negativo: barra', (await tenta(`UPDATE ia_escutas SET local_segundos = -1 WHERE id = $1`, [esc1])) === '23514')
  ck('mesmo id local duas vezes na consulta: barra', (await tenta(`INSERT INTO ia_sugestoes (clinic_id, doctor_id, appointment_id, origem, bloco, tipo, titulo, texto, onde, local_id, contingencia_operacao_id) SELECT clinic_id, $1, $2, 'registro', 'S', 'texto', 't', 'x', 'computador', $3, $4 FROM appointments WHERE id = $2`, [...base, s2.localId, opS.id])) === '23505')
  r = await chamar('POST', `/api/ia/consultas/${c2.id}/sugestoes`, A.token, {})
  ck('sugestão do servidor continua nascendo do servidor', r.status === 200 && (await um(`SELECT onde FROM ia_sugestoes WHERE appointment_id = $1 ORDER BY id DESC LIMIT 1`, [c2.id]))?.onde !== 'computador', msg(r))

  console.log('\n[5] Pacote de contexto da IA')
  r = await chamar('GET', `/api/contingencia/ia-contexto?consultas=${c1.id},${c2.id},${cB.id},abc,-3`, A.token)
  const itens = r.body?.data ?? []
  ck('o médico recebe as próprias consultas, e só elas', r.status === 200 && itens.length === 2 && itens.every((x: any) => [c1.id, c2.id].includes(x.consultaId)), msg(r))
  const i1 = itens.find((x: any) => x.consultaId === c1.id)
  ck('...com a ficha, o registro atual e a especialidade', i1?.dados?.paciente?.alergias === 'Dipirona' && /Dor de garganta/.test(i1?.dados?.registroAtual?.subjective ?? '') && 'especialidade' in (r.body?.medico ?? {}))
  ck('...e a dica da transcrição com os termos da ficha', /Termos que podem aparecer: .*Losartana/.test(i1?.dica ?? '') && !/Lúcia|Prado/.test(i1?.dica ?? ''), i1?.dica)
  // O texto que sai dos dados é o mesmo que o servidor manda ao provedor.
  await fetch(`${IA}/_reiniciar`, { method: 'POST' })
  await chamar('POST', `/api/ia/consultas/${c1.id}/sugestoes`, A.token, {})
  const enviado = (await (await fetch(`${IA}/_sugestoes`)).json()).usuario as string
  const local = textoDoContexto(i1.dados).texto
  ck('textoDoContexto(dados do pacote) = contexto que o servidor manda à IA', enviado.startsWith(local) && /^\n\n(CIDs da tabela|A Avaliação ainda)/.test(enviado.slice(local.length)), `${local.length} x ${enviado.length}`)
  ck('...sem o nome da paciente', !/Lúcia|Prado|Neves/.test(local) && local.includes('[paciente]'))
  const p = pedidoOrganizar(local, limpador('Lúcia Prado Neves')('A Lúcia disse que a dor piora.'), {})
  ck('pedido de organizar montado no aparelho sai sem o nome', !/Lúcia/.test(p.usuario) && p.nome === 'organizar_consulta_em_soap')
  r = await chamar('GET', `/api/contingencia/ia-contexto?consultas=${c1.id}`, SEC)
  ck('secretária: 403', r.status === 403)
  r = await chamar('GET', `/api/contingencia/ia-contexto?consultas=${cB.id}`, B.token)
  ck('o outro médico vê só a dele', r.status === 200 && r.body.data.length === 1 && r.body.data[0].consultaId === cB.id)
  r = await chamar('GET', `/api/contingencia/ia-contexto?consultas=${Array.from({ length: 61 }, (_, i) => i + 1).join(',')}`, A.token)
  ck('mais de 60 consultas: 422', r.status === 422, `${r.status} ${msg(r)}`)
  r = await chamar('GET', `/api/contingencia/ia-contexto?consultas=${c1.id}`, null)
  ck('sem login: 401', r.status === 401)

  console.log('\n[6] Integridade')
  r = await chamar('GET', '/api/admin/integridade', ADM)
  const integ = Object.fromEntries((r.body?.data?.pendencias ?? []).map((p: any) => [p.id, p]))
  // Escuta 1: 21 trechos e 1 falha (soma das duas operações aceitas).
  ck('trechos que a IA do computador não transcreveu', integ['contingencia:ia_local_falhas']?.quantidade === 1 && /1 de 22 trechos/.test(integ['contingencia:ia_local_falhas'].detalhe ?? '') && integ['contingencia:ia_local_falhas'].nivel === 'info', JSON.stringify(integ['contingencia:ia_local_falhas']))
  ck('sugestões da IA do computador, com as aceitas', integ['contingencia:ia_local_sugestoes']?.quantidade === 6 && /3 aceitas/.test(integ['contingencia:ia_local_sugestoes'].detalhe ?? ''), JSON.stringify(integ['contingencia:ia_local_sugestoes']))
  await q(`UPDATE ia_escutas SET local_falhas = 10 WHERE id = $1`, [esc1])
  r = await chamar('GET', '/api/admin/integridade', ADM)
  const f2 = (r.body?.data?.pendencias ?? []).find((p: any) => p.id === 'contingencia:ia_local_falhas')
  ck('acima de 20% de falhas: aviso', f2?.nivel === 'aviso' && f2?.quantidade === 10, JSON.stringify(f2))

  console.log(`\n${total - falhas}/${total} OK${falhas ? `  (${falhas} FALHAS)` : ''}`)
  await pool.end()
  process.exit(falhas ? 1 : 0)
}
main().catch(async (e) => {
  console.error(e)
  await pool.end()
  process.exit(1)
})
