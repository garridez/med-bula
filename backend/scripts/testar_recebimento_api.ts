// @ts-nocheck
/**
 * Quando o médico recebe pedido (migration 0052, 21/12/2026): o dia todo,
 * nos meus horários ou desligado. Banco (funções e CHECKs), API do painel,
 * admin, tela do paciente sem preço e os itens novos da integridade.
 *
 *   rodar_integridade.sh <banco> testar_recebimento_api.ts
 *
 * SÓ EM BANCO DESCARTÁVEL.
 */
import pg from 'pg'
import { DateTime } from 'luxon'
import { dentroDoHorario, normalizarFaixas, proximasMudancas } from '../app/services/rede/horarios.ts'
import { TERMOS_VERSAO } from '../app/services/rede/termos.ts'

const API = process.env.API || 'http://127.0.0.1:3399'
const EFI = process.env.EFI || 'http://127.0.0.1:5599'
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
const dorme = (ms: number) => new Promise((r) => setTimeout(r, ms))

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
const msg = (r: Resp) => r.body?.error || r.body?.errors?.[0]?.message || JSON.stringify(r.body).slice(0, 240)
const fake = (porta: number, caminho: string, corpo?: unknown) =>
  fetch(`http://127.0.0.1:${porta}${caminho}`, {
    method: corpo === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
  }).then((r) => r.text())

function cpfCom(base9: string) {
  const d = base9.split('').map(Number)
  for (const t of [9, 10]) {
    let s = 0
    for (let i = 0; i < t; i++) s += d[i] * (t + 1 - i)
    d.push(((s * 10) % 11) % 10)
  }
  return d.join('')
}
const S = String(Date.now() % 1000000).padStart(6, '0')
let n = 0
const prox = () => ++n

async function como(ator: string, atorId: number | null, sql: string, params: unknown[] = []) {
  const c = await pool.connect()
  try {
    await c.query('BEGIN')
    await c.query(`SELECT set_config('tele.ator_tipo', $1, true), set_config('tele.ator_id', $2, true), set_config('tele.motivo', '', true)`, [
      ator,
      atorId == null ? '' : String(atorId),
    ])
    const r = await c.query(sql, params)
    await c.query('COMMIT')
    return r
  } catch (e) {
    await c.query('ROLLBACK')
    throw e
  } finally {
    c.release()
  }
}

/** Médico com login, chave conferida e termos atuais; `ativar` false para ficar em análise. */
async function medico(ADM: string, nome: string, ativar = true) {
  const cpf = cpfCom(`6${S}${prox()}0000`.slice(0, 9))
  const email = `rec${S}${prox()}@teste.local`
  const r = await chamar('POST', '/api/admin/clinics', ADM, {
    clinic: { name: `Consultório ${nome}`, plan: 'consultorio' },
    initialUser: { fullName: nome, email, password: 'senha-do-medico-1', cpf, crm: `8${S}${prox()}`, crmUf: 'MG' },
  })
  if (r.status !== 201) throw new Error(`médico não criado: ${msg(r)}`)
  const u = await um(`SELECT id, clinic_id FROM users WHERE email = $1`, [email])
  await q(`UPDATE users SET crm_verificado_em = now(), crm_verificacao_fonte = 'manual', crm_verificado_por = 1 WHERE id = $1`, [u.id])
  const m = await um(
    `INSERT INTO tele_medicos (user_id, clinic_id, aceita_video, aceita_escrita, termos_versao, termos_aceitos_em) VALUES ($1, $2, true, false, $3, now()) RETURNING id`,
    [u.id, u.clinic_id, TERMOS_VERSAO]
  )
  const ch = await um(`INSERT INTO tele_medico_chaves (medico_id, chave, tipo) VALUES ($1, $2, 'cpf') RETURNING id`, [m.id, cpf])
  const e2e = `E${S}r${prox()}`.padEnd(32, '0')
  const v = await um(`INSERT INTO tele_chave_validacoes (chave_id, medico_id, id_envio) VALUES ($1, $2, $3) RETURNING id`, [ch.id, m.id, `mbrteste${S}x${prox()}`])
  await q(`UPDATE tele_chave_validacoes SET status = 'realizado', e2e = $2, concluido_em = now() WHERE id = $1`, [v.id, e2e])
  await q(`UPDATE tele_medico_chaves SET validada_em = now(), validacao_e2e = $2, titular_doc_mascarado = '***' WHERE id = $1`, [ch.id, e2e])
  await como('medico', null, `UPDATE tele_medicos SET status = 'em_analise' WHERE id = $1`, [m.id])
  if (ativar) await como('admin', 1, `UPDATE tele_medicos SET status = 'ativo', aprovado_em = now(), aprovado_por = 1 WHERE id = $1`, [m.id])
  const login = await chamar('POST', '/api/auth/login', null, { email, password: 'senha-do-medico-1' })
  return { medico: Number(m.id), user: Number(u.id), token: login.body.token as string }
}

/** Faixas aleatórias válidas (sem sobreposição no mesmo dia). */
function faixasAleatorias(rand: () => number) {
  const lista = []
  for (let dia = 0; dia < 7; dia++) {
    let t = Math.floor(rand() * 600)
    while (t < 1440 && rand() < 0.7) {
      const de = t
      const ate = Math.min(1440, de + 15 + Math.floor(rand() * 480))
      lista.push({ dia, de, ate })
      t = ate + Math.floor(rand() * 240)
    }
  }
  return lista
}
function semente(s: number) {
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648
    return s / 2147483648
  }
}
const FUSOS = ['America/Sao_Paulo', 'America/Manaus', 'America/Rio_Branco', 'America/Noronha', 'America/Fortaleza']

async function main() {
  // ---------------------------------------------------------------- banco
  console.log('\n[1] Funções e travas do banco')
  const valida = async (h: unknown) => (await um(`SELECT tele_horarios_validos($1::jsonb) AS v`, [JSON.stringify(h)])).v
  ck('faixa simples vale', (await valida([{ dia: 1, de: 480, ate: 720 }])) === true)
  ck('faixas encostadas valem', (await valida([{ dia: 1, de: 480, ate: 720 }, { dia: 1, de: 720, ate: 900 }])) === true)
  ck('até a meia-noite (1440) vale', (await valida([{ dia: 6, de: 1320, ate: 1440 }])) === true)
  for (const [nome, h] of [
    ['lista vazia', []],
    ['não é lista', { dia: 1, de: 1, ate: 2 }],
    ['dia 7', [{ dia: 7, de: 480, ate: 720 }]],
    ['início 1440', [{ dia: 1, de: 1440, ate: 1440 }]],
    ['fim 1441', [{ dia: 1, de: 480, ate: 1441 }]],
    ['início depois do fim', [{ dia: 1, de: 720, ate: 480 }]],
    ['início igual ao fim', [{ dia: 1, de: 480, ate: 480 }]],
    ['chave a mais', [{ dia: 1, de: 480, ate: 720, x: 1 }]],
    ['chave faltando', [{ dia: 1, de: 480 }]],
    ['número quebrado', [{ dia: 1, de: 480.5, ate: 720 }]],
    ['texto no lugar de número', [{ dia: 1, de: '480', ate: 720 }]],
    ['sobreposição no mesmo dia', [{ dia: 1, de: 480, ate: 720 }, { dia: 1, de: 600, ate: 900 }]],
    ['71 faixas', Array.from({ length: 71 }, (_, i) => ({ dia: i % 7, de: Math.floor(i / 7) * 60, ate: Math.floor(i / 7) * 60 + 30 }))],
  ] as const) {
    ck(`recusa: ${nome}`, (await valida(h)) === false)
  }

  const recebe = async (ligado: boolean, modo: string, h: unknown, fuso: string, quando: string) =>
    (await um(`SELECT tele_recebe_agora($1, $2, $3::jsonb, $4, $5::timestamptz) AS v`, [ligado, modo, h == null ? null : JSON.stringify(h), fuso, quando])).v
  // 21/12/2026 é segunda-feira.
  const seg2330 = '2026-12-21T23:30:00-03:00'
  ck('o dia todo: recebe a qualquer hora', (await recebe(true, 'sempre', null, 'America/Sao_Paulo', seg2330)) === true)
  ck('desligado: nunca recebe', (await recebe(false, 'sempre', null, 'America/Sao_Paulo', seg2330)) === false)
  const noite = [{ dia: 1, de: 1380, ate: 1440 }]
  ck('segunda 23:30 em Brasília dentro de 23:00-24:00', (await recebe(true, 'horarios', noite, 'America/Sao_Paulo', seg2330)) === true)
  ck('a mesma hora em Manaus é 22:30: fora', (await recebe(true, 'horarios', noite, 'America/Manaus', seg2330)) === false)
  ck('começo da faixa conta', (await recebe(true, 'horarios', noite, 'America/Sao_Paulo', '2026-12-21T23:00:00-03:00')) === true)
  ck('fim da faixa não conta (00:00 de terça)', (await recebe(true, 'horarios', noite, 'America/Sao_Paulo', '2026-12-22T00:00:00-03:00')) === false)
  ck('23:59 conta', (await recebe(true, 'horarios', noite, 'America/Sao_Paulo', '2026-12-21T23:59:59-03:00')) === true)
  ck('domingo é dia 0', (await recebe(true, 'horarios', [{ dia: 0, de: 600, ate: 660 }], 'America/Sao_Paulo', '2026-12-27T10:30:00-03:00')) === true)

  // A regra do banco e a do painel (TS) dão o mesmo resultado.
  const rand = semente(20261221)
  let iguais = 0
  let testados = 0
  let dentro = 0
  for (let i = 0; i < 80; i++) {
    const faixas = normalizarFaixas(faixasAleatorias(rand))
    if (!faixas.length) continue
    const fuso = FUSOS[i % FUSOS.length]
    for (let j = 0; j < 12; j++) {
      const quando = DateTime.fromISO('2026-12-21T00:00:00Z').plus({ minutes: Math.floor(rand() * 7 * 1440) })
      const sql = await recebe(true, 'horarios', faixas, fuso, quando.toISO())
      const ts = dentroDoHorario(faixas, fuso, quando)
      testados++
      if (sql === ts) iguais++
      if (ts) dentro++
    }
  }
  ck(`banco e painel concordam em ${testados} horários sorteados (${dentro} dentro)`, iguais === testados && dentro > 50 && testados - dentro > 50, `${iguais}/${testados}`)

  // proximasMudancas: fecha e abre.
  const sp = (iso: string) => DateTime.fromISO(iso, { zone: 'America/Sao_Paulo' })
  const util = normalizarFaixas([1, 2, 3, 4, 5].flatMap((dia) => [{ dia, de: 480, ate: 720 }, { dia, de: 840, ate: 1080 }]))
  let pm = proximasMudancas(util, 'America/Sao_Paulo', sp('2026-12-21T10:00'))
  ck('dentro: fecha às 12:00 de hoje', pm.fechaEm?.toFormat('ccc HH:mm', { locale: 'en' }) === 'Mon 12:00' && !pm.abreEm, JSON.stringify(pm))
  pm = proximasMudancas(util, 'America/Sao_Paulo', sp('2026-12-21T12:30'))
  ck('no almoço: abre às 14:00', pm.abreEm?.toFormat('ccc HH:mm', { locale: 'en' }) === 'Mon 14:00', JSON.stringify(pm))
  pm = proximasMudancas(util, 'America/Sao_Paulo', sp('2026-12-25T19:00'))
  ck('sexta à noite: abre segunda 08:00', pm.abreEm?.toFormat('ccc dd HH:mm', { locale: 'en' }) === 'Mon 28 08:00', JSON.stringify(pm))
  const virada = normalizarFaixas([{ dia: 1, de: 1320, ate: 1440 }, { dia: 2, de: 0, ate: 120 }])
  pm = proximasMudancas(virada, 'America/Sao_Paulo', sp('2026-12-21T23:00'))
  ck('faixa que atravessa a meia-noite fecha às 02:00 de terça', pm.fechaEm?.toFormat('ccc HH:mm', { locale: 'en' }) === 'Tue 02:00', JSON.stringify(pm))
  ck('juntar faixas sobrepostas e encostadas', JSON.stringify(normalizarFaixas([{ dia: 3, de: 600, ate: 700 }, { dia: 3, de: 480, ate: 620 }, { dia: 3, de: 700, ate: 800 }])) === '[{"dia":3,"de":480,"ate":800}]')

  // CHECKs da tabela
  const tenta = async (sql: string, p: unknown[] = []) => {
    try {
      await q(sql, p)
      return 'ok'
    } catch (e: any) {
      return e.constraint || e.message
    }
  }

  // ------------------------------------------------------------------ API
  console.log('\n[2] Padrão: aprovado já recebe o dia todo')
  const ADM = (await chamar('POST', '/api/auth/login', null, { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_SENHA })).body.token
  const A = await medico(ADM, 'Amanda Horário Lopes')
  let r = await chamar('GET', '/api/rede/eu', A.token)
  let rec = r.body.data?.medico?.recebimento
  ck('ligado, o dia todo e recebendo', rec?.ligado === true && rec?.modo === 'sempre' && rec?.recebendoAgora === true && rec?.motivo === null && rec?.fuso === 'America/Sao_Paulo', JSON.stringify(rec))
  ck('o estado não traz mais a janela de horas', !('disponivelAte' in (r.body.data?.medico ?? {})) && !('disponibilidadeMaxHoras' in (r.body.data?.regras ?? {})))
  r = await chamar('POST', '/api/rede/disponibilidade', A.token, { horas: 2 })
  ck('a rota antiga de horas não existe mais', r.status === 404, String(r.status))

  ck('CHECK: modo horários sem faixas', (await tenta(`UPDATE tele_medicos SET recebe_modo = 'horarios' WHERE id = $1`, [A.medico])) === 'tele_medicos_recebe_horarios_modo_chk')
  ck('CHECK: fuso de fora do Brasil', (await tenta(`UPDATE tele_medicos SET recebe_fuso = 'Europe/Lisbon' WHERE id = $1`, [A.medico])) === 'tele_medicos_recebe_fuso_chk')
  ck('CHECK: desligado sem data', (await tenta(`UPDATE tele_medicos SET recebe_ofertas = false WHERE id = $1`, [A.medico])) === 'tele_medicos_recebe_desligado_chk')
  ck('CHECK: motivo desconhecido', (await tenta(`UPDATE tele_medicos SET recebe_ofertas = false, recebe_desligado_em = now(), recebe_desligado_motivo = 'cansou' WHERE id = $1`, [A.medico])) === 'tele_medicos_recebe_motivo_chk')
  ck('CHECK: faixas inválidas', (await tenta(`UPDATE tele_medicos SET recebe_horarios = '[{"dia":1,"de":900,"ate":600}]' WHERE id = $1`, [A.medico])) === 'tele_medicos_recebe_horarios_chk')

  console.log('\n[3] Sem preço, o paciente não vê médico')
  r = await chamar('GET', '/api/public/medico-online')
  ck('vitrine sem preço: 0 médico, mesmo com a Amanda recebendo', r.body.data?.precos?.video === null && r.body.data?.disponibilidade?.video === 0, JSON.stringify(r.body.data))
  r = await chamar('GET', '/api/admin/integridade', ADM)
  let pend = r.body.data?.pendencias ?? []
  ck('integridade: vídeo aberto sem preço é erro', pend.some((p) => p.id === 'rede:sem_preco:video' && p.nivel === 'erro' && p.link === '/admin/rede?aba=precos'), JSON.stringify(pend.map((p) => p.id)))
  ck('integridade: escrita fechada não acusa preço', !pend.some((p) => p.id === 'rede:sem_preco:escrita'))
  r = await chamar('POST', '/api/admin/rede/precos', ADM, { modalidade: 'video', honorarioCentavos: 3200, taxaCentavos: 790 })
  ck('preço cadastrado', r.status === 201, msg(r))
  r = await chamar('GET', '/api/admin/integridade', ADM)
  pend = r.body.data?.pendencias ?? []
  ck('com preço e médico recebendo: nada da rede parado', !pend.some((p) => String(p.id).startsWith('rede:')), JSON.stringify(pend.map((p) => p.id)))
  r = await chamar('GET', '/api/admin/rede', ADM)
  ck('admin: 1 recebendo agora', r.body.data?.disponiveisAgora === 1, msg(r))

  console.log('\n[4] Nos meus horários')
  const agora = DateTime.now().setZone('America/Sao_Paulo')
  const dia = agora.weekday % 7
  const min = agora.hour * 60 + agora.minute
  // Faixa que contém agora (de 1 min atrás até 2 h depois, sem passar da meia-noite).
  const cobre = { dia, de: Math.max(0, min - 1), ate: Math.min(1440, min + 120) }
  r = await chamar('PUT', '/api/rede/recebimento', A.token, { modo: 'horarios', horarios: [cobre], fuso: 'America/Sao_Paulo' })
  rec = r.body.data?.medico?.recebimento
  ck('faixa que cobre agora: recebendo, com hora de fechar', r.status === 200 && rec?.modo === 'horarios' && rec?.recebendoAgora === true && !!rec?.fechaEm, msg(r))
  // Faixa só em outro dia da semana.
  const outroDia = (dia + 3) % 7
  r = await chamar('PUT', '/api/rede/recebimento', A.token, { horarios: [{ dia: outroDia, de: 480, ate: 720 }] })
  rec = r.body.data?.medico?.recebimento
  const esperado = proximasMudancas([{ dia: outroDia, de: 480, ate: 720 }], 'America/Sao_Paulo').abreEm?.toISO()
  ck('fora do horário: não recebe e diz quando abre', rec?.recebendoAgora === false && rec?.motivo === 'fora_do_horario' && !!rec?.abreEm && new Date(rec.abreEm).getTime() === new Date(esperado).getTime(), JSON.stringify(rec))
  r = await chamar('GET', '/api/admin/rede', ADM)
  ck('admin: 0 recebendo agora', r.body.data?.disponiveisAgora === 0, msg(r))
  r = await chamar('GET', '/api/admin/integridade', ADM)
  pend = r.body.data?.pendencias ?? []
  const semMed = pend.find((p) => p.id === 'rede:sem_medico:video')
  ck('integridade: ninguém recebendo, com o motivo', semMed?.nivel === 'aviso' && /1 médico\(s\) ativo\(s\): 1 fora do horário que marcou/.test(semMed?.detalhe ?? ''), JSON.stringify(semMed))
  r = await chamar('GET', '/api/admin/rede/medicos', ADM)
  const linha = (r.body.data ?? []).find((m) => m.id === A.medico)
  ck('lista do admin: não recebe, modo horários', linha?.disponivel === false && linha?.recebe?.modo === 'horarios' && linha?.recebe?.ligado === true, JSON.stringify(linha?.recebe))
  r = await chamar('GET', `/api/admin/rede/medicos/${A.medico}`, ADM)
  ck('detalhe do admin traz o recebimento', r.body.data?.recebimento?.motivo === 'fora_do_horario' && r.body.data.recebimento.horarios.length === 1, JSON.stringify(r.body.data?.recebimento))

  r = await chamar('PUT', '/api/rede/recebimento', A.token, { horarios: [{ dia: 2, de: 480, ate: 720 }, { dia: 2, de: 600, ate: 900 }, { dia: 4, de: 60, ate: 120 }] })
  const comoTexto = (l) => JSON.stringify((l ?? []).map((f) => [f.dia, f.de, f.ate]))
  ck('sobrepostas viram uma faixa só', comoTexto(r.body.data?.medico?.recebimento?.horarios) === '[[2,480,900],[4,60,120]]', comoTexto(r.body.data?.medico?.recebimento?.horarios))
  r = await chamar('PUT', '/api/rede/recebimento', A.token, { horarios: [{ dia: 2, de: 900, ate: 600 }] })
  ck('início depois do fim: 422', r.status === 422 && r.body.code === 'HORARIO_INVALIDO', msg(r))
  r = await chamar('PUT', '/api/rede/recebimento', A.token, { horarios: [{ dia: 7, de: 60, ate: 120 }] })
  ck('dia 7: 422', r.status === 422, msg(r))
  r = await chamar('PUT', '/api/rede/recebimento', A.token, { horarios: [] })
  ck('apagar todas as faixas em modo horários: 422', r.status === 422 && r.body.code === 'SEM_HORARIOS', msg(r))
  r = await chamar('PUT', '/api/rede/recebimento', A.token, { fuso: 'Europe/Lisbon' })
  ck('fuso de fora: 422', r.status === 422 && r.body.code === 'FUSO', msg(r))
  r = await chamar('PUT', '/api/rede/recebimento', A.token, { fuso: 'America/Manaus' })
  ck('fuso de Manaus aceito', r.status === 200 && r.body.data.medico.recebimento.fuso === 'America/Manaus', msg(r))
  r = await chamar('PUT', '/api/rede/recebimento', A.token, { modo: 'sempre' })
  rec = r.body.data?.medico?.recebimento
  ck('o dia todo de novo: recebe e guarda as faixas', rec?.modo === 'sempre' && rec?.recebendoAgora === true && rec?.horarios?.length === 2, JSON.stringify(rec))
  r = await chamar('PUT', '/api/rede/recebimento', A.token, { modo: 'horarios' })
  ck('volta para os horários que tinha', r.status === 200 && r.body.data.medico.recebimento.modo === 'horarios' && r.body.data.medico.recebimento.horarios.length === 2, msg(r))
  await chamar('PUT', '/api/rede/recebimento', A.token, { modo: 'sempre', fuso: 'America/Sao_Paulo' })

  console.log('\n[5] Liga e desliga')
  r = await chamar('PUT', '/api/rede/recebimento', A.token, { ligado: false })
  rec = r.body.data?.medico?.recebimento
  ck('desligado pelo médico', rec?.ligado === false && rec?.motivo === 'desligado' && rec?.desligadoMotivo === 'medico' && !!rec?.desligadoEm, JSON.stringify(rec))
  r = await chamar('PUT', '/api/rede/recebimento', A.token, { modo: 'horarios' })
  ck('trocar o modo desligado não liga', r.status === 200 && r.body.data.medico.recebimento.ligado === false && r.body.data.medico.recebimento.desligadoMotivo === 'medico', msg(r))
  await chamar('PUT', '/api/rede/recebimento', A.token, { modo: 'sempre' })
  r = await chamar('GET', '/api/admin/integridade', ADM)
  pend = r.body.data?.pendencias ?? []
  ck('integridade: o motivo é ter desligado', /1 desligou o recebimento/.test(pend.find((p) => p.id === 'rede:sem_medico:video')?.detalhe ?? ''), JSON.stringify(pend.find((p) => p.id === 'rede:sem_medico:video')))
  // Como o varredor faz quando o médico não entra no vídeo.
  await q(`UPDATE tele_medicos SET recebe_desligado_motivo = 'faltou_video' WHERE id = $1`, [A.medico])
  r = await chamar('PUT', '/api/rede/recebimento', A.token, { ligado: false })
  ck('desligar de novo mantém o motivo "não entrou no vídeo"', r.body.data?.medico?.recebimento?.desligadoMotivo === 'faltou_video', JSON.stringify(r.body.data?.medico?.recebimento))
  r = await chamar('GET', '/api/admin/integridade', ADM)
  pend = r.body.data?.pendencias ?? []
  ck('integridade: lista quem parou por não entrar no vídeo', pend.some((p) => p.id === 'rede:faltou_video' && p.quantidade === 1) && /por não entrar no vídeo/.test(pend.find((p) => p.id === 'rede:sem_medico:video')?.detalhe ?? ''))
  r = await chamar('PUT', '/api/rede/recebimento', A.token, { ligado: true })
  rec = r.body.data?.medico?.recebimento
  ck('ligar limpa o motivo', rec?.ligado === true && rec?.desligadoMotivo === null && rec?.desligadoEm === null && rec?.recebendoAgora === true, JSON.stringify(rec))

  console.log('\n[6] Em análise: deixa pronto, não recebe')
  const B = await medico(ADM, 'Bruno Análise Prado', false)
  r = await chamar('PUT', '/api/rede/recebimento', B.token, { modo: 'horarios', horarios: [{ dia: 1, de: 480, ate: 1080 }] })
  ck('em análise grava os horários', r.status === 200 && r.body.data.medico.status === 'em_analise' && r.body.data.medico.recebimento.motivo === 'nao_ativo', msg(r))
  r = await chamar('GET', '/api/admin/rede', ADM)
  ck('e não conta no admin', r.body.data?.disponiveisAgora === 1, msg(r))

  console.log('\n[7] Modelo da oferta no WhatsApp')
  const oferta = (botoes) => ({ name: 'medbula_oferta_pedido', status: 'APPROVED', language: 'pt_BR', components: [{ type: 'BODY', text: 'x' }, { type: 'BUTTONS', buttons: botoes }] })
  const base = [
    { name: 'medbula_documento_paciente', status: 'APPROVED', language: 'pt_BR' },
    { name: 'codigo_verificacao', status: 'APPROVED', language: 'pt_BR' },
    { name: 'medbula_link_teleconsulta', status: 'APPROVED', language: 'pt_BR' },
  ]
  const VER = { type: 'URL', text: 'Ver o pedido', url: 'https://med.bula.com.br/rede/oferta/{{1}}' }
  const HOR = { type: 'URL', text: 'Definir meus horários', url: 'https://med.bula.com.br/rede/horarios' }
  const rodar = async () => {
    await dorme(5300)
    const x = await chamar('POST', '/api/admin/integridade/verificar', ADM)
    return (x.body.data?.resultado ?? []).find((v) => v.id === 'whatsapp')
  }
  await fake(5598, '/_templates', { lista: [...base, oferta([VER, HOR])] })
  let w = await rodar()
  ck('oferta com os dois botões: ok', w?.estado === 'ok' && w.detalhes.some((d) => /medbula_oferta_pedido.*aprovado\.$/.test(d)), JSON.stringify(w))
  await fake(5598, '/_templates', { lista: [...base, oferta([VER])] })
  w = await rodar()
  ck('sem o botão dos horários: aviso com o motivo', w?.estado === 'aviso' && w.detalhes.some((d) => /medbula_oferta_pedido.*sem o botão "Definir meus horários"/.test(d)), JSON.stringify(w))
  await fake(5598, '/_templates', { lista: [...base, oferta([HOR])] })
  w = await rodar()
  ck('primeiro botão sem o link do pedido: erro', w?.estado === 'erro' && w.detalhes.some((d) => /primeiro botão não é o link do pedido/.test(d)), JSON.stringify(w))
  await fake(5598, '/_templates', { lista: [...base, { ...oferta([VER, HOR]), status: 'PENDING' }] })
  w = await rodar()
  ck('em análise na Meta: aviso', w?.estado === 'aviso' && w.detalhes.some((d) => /medbula_oferta_pedido.*em análise na Meta/.test(d)), JSON.stringify(w))

  console.log(`\n${total - falhas} de ${total} verificações passaram.`)
  await pool.end()
  process.exit(falhas ? 1 : 0)
}

main().catch(async (e) => {
  console.error(e)
  await pool.end().catch(() => {})
  process.exit(1)
})
