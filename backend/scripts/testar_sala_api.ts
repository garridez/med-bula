/**
 * Sala de vídeo da teleconsulta (19/12/2026), pela API: abrir, link do
 * paciente, termo, recados da conexão, tíquete do TURN (conferido como o
 * Worker confere), escuta exigindo o aceite do paciente, novo link, conexão,
 * encerrar e as travas do banco.
 *
 *   rodar_sala.sh <banco>   (sobe o backend com TURN_WORKER_URL e IA_API_KEY de teste)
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
    body: corpo === undefined ? undefined : typeof corpo === 'string' ? corpo : JSON.stringify(corpo),
  })
  const t = await r.text()
  let body: any = t
  try {
    body = t ? JSON.parse(t) : null
  } catch {}
  return { status: r.status, body }
}
const msg = (r: Resp) => r.body?.error || r.body?.errors?.[0]?.message || JSON.stringify(r.body).slice(0, 200)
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
  const email = `sala${S}${n}@teste.local`
  const r = await chamar('POST', '/api/admin/clinics', ADM, {
    clinic: { name: `Consultório ${nome}`, plan: 'consultorio' },
    initialUser: { fullName: nome, email, password: 'senha-do-medico-1', cpf: cpfCom(`6${S}${n}000`.slice(0, 9)), crm: `8${S.slice(-3)}${n}`, crmUf: 'MG' },
  })
  if (r.status !== 201) throw new Error(`médico: ${msg(r)}`)
  const u = await um(`SELECT id FROM users WHERE email = $1`, [email])
  const login = await chamar('POST', '/api/auth/login', null, { email, password: 'senha-do-medico-1' })
  return { id: Number(u.id), token: login.body.token as string, nome }
}

async function main() {
  const login = await chamar('POST', '/api/auth/login', null, { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_SENHA })
  const ADM = login.body?.token
  ck('admin entra', !!ADM, msg(login))
  const A = await medico(ADM, 'Helena Prado Matos')
  const B = await medico(ADM, 'Otávio Reis Campos')

  console.log('\n[1] Abrir a sala da consulta')
  let r = await chamar('POST', '/api/patients', A.token, { fullName: 'Lúcia Ferreira Gomes', phone: '31988776655', birthDate: '1979-02-10' })
  const paciente = r.body?.data?.id ?? r.body?.id
  ck('paciente cadastrado', r.status === 201 || r.status === 200, msg(r))
  r = await chamar('POST', '/api/appointments', A.token, { doctorId: A.id, patientId: paciente, scheduledAt: new Date(Date.now() + 5 * 60_000).toISOString() })
  const consulta = r.body?.data?.id ?? r.body?.id
  ck('consulta marcada (presencial)', !!consulta && (await um(`SELECT modality FROM appointments WHERE id = $1`, [consulta])).modality === 'presencial', msg(r))
  r = await chamar('GET', `/api/consultas/${consulta}/sala`, A.token)
  ck('antes de abrir: sem sala', r.status === 200 && r.body.data === null, msg(r))
  r = await chamar('POST', `/api/consultas/${consulta}/sala`, A.token, {})
  const sala1 = r.body?.data
  const token1 = String(sala1?.link ?? '').split('/sala/')[1] ?? ''
  ck('sala aberta com link do paciente', r.status === 200 && /^http:\/\/localhost:3000\/sala\/[A-Za-z0-9_-]{32}$/.test(sala1?.link ?? ''), sala1?.link)
  ck('a consulta passa a constar como teleconsulta', (await um(`SELECT modality FROM appointments WHERE id = $1`, [consulta])).modality === 'tele_agendada')
  ck('o banco guarda o token em hash e cifrado, nunca em claro', !!(await um(`SELECT 1 FROM tele_salas WHERE id = $1 AND token_hash <> $2 AND position($2 in token_cifrado) = 0`, [sala1?.id, token1])))
  r = await chamar('POST', `/api/consultas/${consulta}/sala`, A.token, {})
  ck('abrir de novo devolve a mesma sala', r.body?.data?.id === sala1?.id && r.body?.data?.link === sala1?.link)
  r = await chamar('POST', `/api/consultas/${consulta}/sala`, B.token, {})
  ck('outro médico não abre a sala desta consulta', r.status === 403, msg(r))
  r = await chamar('GET', `/api/consultas/${consulta}/sala/sinais`, B.token)
  ck('nem lê os recados', r.status === 403, msg(r))

  console.log('\n[2] O paciente pelo link')
  r = await chamar('GET', `/api/public/salas/${token1}`)
  ck('mostra o médico e só o primeiro nome do paciente', r.status === 200 && r.body.data.medico.nome === A.nome && r.body.data.paciente === 'Lúcia' && !JSON.stringify(r.body).includes('Ferreira'), msg(r))
  ck('com o termo versionado', r.body?.data?.termo?.versao === '2026-12-21b' && r.body.data.consentiu === false)
  r = await chamar('GET', `/api/public/salas/${'x'.repeat(32)}`)
  ck('link inventado: 404', r.status === 404)
  r = await chamar('POST', `/api/public/salas/${token1}/sinais`, null, { tipo: 'oi' })
  ck('sem aceitar o termo, não manda recado', r.status === 409, msg(r))
  r = await chamar('POST', `/api/public/salas/${token1}/entrar`, null, { consentimento: false, escuta: false, versao: '2026-12-21b' })
  ck('entrar sem aceitar: 422', r.status === 422, msg(r))
  r = await chamar('POST', `/api/public/salas/${token1}/entrar`, null, { consentimento: true, escuta: false, versao: '2020-01-01' })
  ck('termo de outra versão: 409', r.status === 409, msg(r))
  r = await chamar('POST', `/api/public/salas/${token1}/entrar`, null, { consentimento: true, escuta: false, versao: '2026-12-21b' })
  const ice = r.body?.data
  ck('entra: STUN da Cloudflare e tíquete do TURN', r.status === 200 && JSON.stringify(ice?.iceServers).includes('stun.cloudflare.com') && ice?.turn?.url === 'https://turn.teste/ice' && /^[A-Za-z0-9_-]{32}$/.test(ice?.turn?.tiquete ?? ''), msg(r))
  const s1 = await um(`SELECT * FROM tele_salas WHERE id = $1`, [sala1?.id])
  ck('aceite gravado com hora e versão; o termo único já registra a escuta', !!s1.paciente_consentiu_em && s1.consentimento_versao === '2026-12-21b' && !!s1.escuta_consentida_em && !!s1.paciente_ip_hash)
  ck('o termo fala da transcrição por IA e não tem aceite à parte', /inteligência artificial/.test((await chamar('GET', `/api/public/salas/${token1}`)).body?.data?.termo?.telemedicina ?? '') && (await chamar('GET', `/api/public/salas/${token1}`)).body?.data?.termo?.escuta === undefined)

  console.log('\n[3] Tíquete do TURN (como o Worker confere)')
  r = await chamar('POST', '/api/public/turn/conferir', null, { tiquete: ice?.turn?.tiquete })
  ck('tíquete válido: sala e lado', r.status === 200 && r.body.ok === true && r.body.sala === sala1?.id && r.body.quem === 'paciente', msg(r))
  r = await chamar('POST', '/api/public/turn/conferir', null, { tiquete: ice?.turn?.tiquete })
  ck('o mesmo tíquete de novo: recusado (uso único)', r.status === 403)
  r = await chamar('POST', '/api/public/turn/conferir', null, { tiquete: 'y'.repeat(32) })
  ck('tíquete inventado: recusado', r.status === 403)
  r = await chamar('POST', `/api/consultas/${consulta}/sala/ice`, A.token, {})
  const tiqVelho = r.body?.data?.turn?.tiquete
  await q(`UPDATE tele_turn_tiquetes SET expira_em = now() - interval '1 second' WHERE tiquete_hash = encode(sha256($1::bytea), 'hex')`, [tiqVelho])
  r = await chamar('POST', '/api/public/turn/conferir', null, { tiquete: tiqVelho })
  ck('tíquete vencido (2 min): recusado', r.status === 403)

  console.log('\n[4] Recados da conexão')
  r = await chamar('POST', `/api/consultas/${consulta}/sala/entrar`, A.token, {})
  ck('médico entra: recebe tíquete do lado dele', r.status === 200 && !!r.body.data.turn?.tiquete, msg(r))
  r = await chamar('GET', `/api/consultas/${consulta}/sala/sinais?depois=0`, A.token)
  const base = r.body?.data?.ultimoId ?? 0
  r = await chamar('POST', `/api/public/salas/${token1}/sinais`, null, { tipo: 'oi' })
  ck('paciente diz oi', r.status === 200, msg(r))
  r = await chamar('GET', `/api/consultas/${consulta}/sala/sinais?depois=${base}`, A.token)
  ck('médico vê o oi e o paciente presente', r.status === 200 && r.body.data.sinais.length === 1 && r.body.data.sinais[0].tipo === 'oi' && r.body.data.outroOnline === true, JSON.stringify(r.body?.data))
  const oferta = { sessao: 'abc123', sdp: { type: 'offer', sdp: 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n' } }
  r = await chamar('POST', `/api/consultas/${consulta}/sala/sinais`, A.token, { tipo: 'offer', corpo: oferta })
  ck('médico manda a oferta', r.status === 200, msg(r))
  r = await chamar('GET', `/api/public/salas/${token1}/sinais?depois=0`)
  ck('paciente recebe só os recados do médico', r.status === 200 && r.body.data.sinais.every((x: any) => x.tipo !== 'oi') && r.body.data.sinais.some((x: any) => x.tipo === 'offer' && x.corpo.sessao === 'abc123'), JSON.stringify(r.body?.data?.sinais?.map((x: any) => x.tipo)))
  r = await chamar('POST', `/api/public/salas/${token1}/sinais`, null, { tipo: 'invasao' })
  ck('tipo de recado desconhecido: 422', r.status === 422)
  r = await chamar('POST', `/api/public/salas/${token1}/sinais`, null, { tipo: 'ice', corpo: { lixo: 'x'.repeat(25000) } })
  ck('recado grande demais: 413', r.status === 413, msg(r))

  // Reconexão: 'oi' de queda leva a sessão; o teto de recados é por janela de 10 minutos.
  r = await chamar('POST', `/api/public/salas/${token1}/sinais`, null, { tipo: 'oi', corpo: { queda: true, sessao: 'abc', n: 2 } })
  ck('oi de queda (com a sessão) é aceito', r.status === 200, msg(r))
  const salaTeto = (await um(`SELECT id FROM tele_salas WHERE appointment_id = $1 ORDER BY id DESC LIMIT 1`, [consulta])).id
  await q(`INSERT INTO tele_sala_sinais (sala_id, de, tipo, corpo) SELECT $1, 'medico', 'ice', '{"sessao":"velha"}'::jsonb FROM generate_series(1, 1500)`, [salaTeto])
  r = await chamar('POST', `/api/public/salas/${token1}/sinais`, null, { tipo: 'oi' })
  ck('1.500 recados em 10 minutos: 429', r.status === 429 && r.body.code === 'SINAIS_LIMITE', msg(r))
  await q(`UPDATE tele_sala_sinais SET criado_em = now() - interval '11 minutes' WHERE sala_id = $1 AND corpo->>'sessao' = 'velha'`, [salaTeto])
  r = await chamar('POST', `/api/public/salas/${token1}/sinais`, null, { tipo: 'oi' })
  ck('passada a janela, a sala volta a negociar (consulta longa reconecta quantas vezes precisar)', r.status === 200, msg(r))
  await q(`DELETE FROM tele_sala_sinais WHERE sala_id = $1 AND corpo->>'sessao' = 'velha'`, [salaTeto])

  console.log('\n[5] Escuta por IA exige o aceite do paciente na sala')
  await chamar('PATCH', `/api/appointments/${consulta}`, A.token, { status: 'in_progress' })
  r = await chamar('GET', `/api/consultas/${consulta}/sala/sinais?depois=0`, A.token)
  ck('o médico fica sabendo pelos recados', r.body?.data?.escutaConsentida === true)
  r = await chamar('POST', `/api/ia/consultas/${consulta}/escuta`, A.token, { consentimento: true })
  ck('agora a escuta abre', r.status === 200 && !!r.body.data?.id, msg(r))
  const consentAntes = (await um(`SELECT paciente_consentiu_em FROM tele_salas WHERE id = $1`, [sala1?.id])).paciente_consentiu_em
  await chamar('POST', `/api/public/salas/${token1}/entrar`, null, { consentimento: true, escuta: true, versao: '2026-12-21b' })
  ck('entrar de novo não muda a hora do aceite', String((await um(`SELECT paciente_consentiu_em FROM tele_salas WHERE id = $1`, [sala1?.id])).paciente_consentiu_em) === String(consentAntes))

  console.log('\n[6] Conexão, novo link, encerrar')
  r = await chamar('POST', `/api/consultas/${consulta}/sala/conexao`, A.token, { segundos: 45 })
  await chamar('POST', `/api/consultas/${consulta}/sala/conexao`, A.token, { segundos: 10 })
  const s2 = await um(`SELECT conectada_em, segundos_conectada FROM tele_salas WHERE id = $1`, [sala1?.id])
  ck('conexão registrada; o tempo só cresce', r.status === 200 && !!s2.conectada_em && s2.segundos_conectada === 45, JSON.stringify(s2))
  r = await chamar('POST', `/api/consultas/${consulta}/sala/novo-link`, A.token, {})
  const token2 = String(r.body?.data?.link ?? '').split('/sala/')[1] ?? ''
  ck('novo link gerado', r.status === 200 && token2.length === 32 && token2 !== token1, msg(r))
  r = await chamar('GET', `/api/public/salas/${token1}`)
  ck('o link antigo para de funcionar', r.status === 404)
  r = await chamar('GET', `/api/public/salas/${token2}`)
  ck('o novo abre e mantém o aceite', r.status === 200 && r.body.data.consentiu === true && r.body.data.escutaConsentida === true, msg(r))
  r = await chamar('POST', `/api/consultas/${consulta}/sala/encerrar`, A.token, {})
  ck('médico encerra a sala', r.status === 200)
  r = await chamar('GET', `/api/public/salas/${token2}`)
  ck('paciente vê sala encerrada', r.status === 200 && r.body.data.encerrada === true)
  r = await chamar('GET', `/api/public/salas/${token2}/sinais?depois=0`)
  ck('recados da sala encerrada: 410', r.status === 410, msg(r))
  r = await chamar('POST', `/api/public/salas/${token2}/entrar`, null, { consentimento: true, escuta: false, versao: '2026-12-21b' })
  ck('entrar na sala encerrada: 410', r.status === 410, msg(r))
  r = await chamar('POST', '/api/public/turn/conferir', null, { tiquete: ice?.turn?.tiquete })
  ck('tíquete de sala encerrada: recusado', r.status === 403)
  r = await chamar('POST', `/api/ia/consultas/${consulta}/escuta`, A.token, { consentimento: true })
  ck('sem sala aberta, a escuta volta à regra do consultório', r.status === 200, msg(r))
  r = await chamar('POST', `/api/consultas/${consulta}/sala`, A.token, {})
  ck('abrir de novo cria outra sala (a encerrada não reabre)', r.status === 200 && r.body.data.id !== sala1?.id && r.body.data.pacienteConsentiu === false, msg(r))
  const token3 = String(r.body?.data?.link ?? '').split('/sala/')[1] ?? ''
  r = await chamar('POST', `/api/ia/consultas/${consulta}/escuta`, A.token, { consentimento: true })
  ck('sala nova sem o paciente: escuta recusada (409)', r.status === 409 && r.body.code === 'ESCUTA_SEM_CONSENTIMENTO_PACIENTE', msg(r))
  const sala3 = await um(`SELECT id FROM tele_salas WHERE appointment_id = $1 AND encerrada_em IS NULL`, [consulta])
  // Paciente que aceitou o termo antigo (sem a transcrição): entrar de novo não vira aceite da escuta.
  await q(`UPDATE tele_salas SET paciente_consentiu_em = now(), consentimento_versao = '2026-12-19' WHERE id = $1`, [sala3.id])
  r = await chamar('POST', `/api/public/salas/${token3}/entrar`, null, { consentimento: true, versao: '2026-12-21b' })
  ck('termo antigo: entra, mas a escuta não fica autorizada', r.status === 200 && !(await um(`SELECT escuta_consentida_em FROM tele_salas WHERE id = $1`, [sala3.id])).escuta_consentida_em, msg(r))
  r = await chamar('POST', `/api/ia/consultas/${consulta}/escuta`, A.token, { consentimento: true })
  ck('e a escuta segue recusada', r.status === 409, msg(r))
  await chamar('POST', `/api/consultas/${consulta}/sala/encerrar`, A.token, {})
  r = await chamar('POST', `/api/consultas/${consulta}/sala`, A.token, {})
  const token4 = String(r.body?.data?.link ?? '').split('/sala/')[1] ?? ''
  r = await chamar('POST', `/api/public/salas/${token4}/entrar`, null, { consentimento: true, versao: '2026-12-21b' })
  ck('termo atual, sem o campo escuta: entra', r.status === 200, msg(r))
  r = await chamar('POST', `/api/ia/consultas/${consulta}/escuta`, A.token, { consentimento: true })
  ck('a escuta abre logo depois', r.status === 200 && !!r.body.data?.id, msg(r))

  console.log('\n[7] Travas do banco')
  let erro = ''
  try {
    await q(`UPDATE tele_salas SET encerrada_em = NULL WHERE id = $1`, [sala1?.id])
  } catch (e: any) {
    erro = e.message
  }
  ck('sala encerrada não reabre', /não reabre/.test(erro), erro)
  erro = ''
  try {
    await q(`DELETE FROM tele_salas WHERE id = $1`, [sala1?.id])
  } catch (e: any) {
    erro = e.message
  }
  ck('sala não é apagada', /não é apagada/.test(erro), erro)
  erro = ''
  try {
    await q(`UPDATE tele_salas SET paciente_consentiu_em = now() - interval '1 day' WHERE id = $1`, [sala1?.id])
  } catch (e: any) {
    erro = e.message
  }
  ck('hora do aceite não muda', /primeira hora|não reabre/.test(erro), erro)
  erro = ''
  try {
    const nova = await um(`SELECT id FROM tele_salas WHERE appointment_id = $1 AND encerrada_em IS NULL`, [consulta])
    await q(
      `INSERT INTO tele_salas (appointment_id, clinic_id, doctor_id, token_hash, token_cifrado, expira_em) SELECT appointment_id, clinic_id, doctor_id, 'zz', 'zz', now() + interval '1 hour' FROM tele_salas WHERE id = $1`,
      [nova.id]
    )
  } catch (e: any) {
    erro = e.message
  }
  ck('uma sala aberta por consulta', /tele_salas_uma_aberta/.test(erro), erro)

  console.log('\n[8] Consulta finalizada')
  await chamar('PATCH', `/api/appointments/${consulta}`, A.token, { status: 'completed' })
  await chamar('POST', `/api/consultas/${consulta}/sala/encerrar`, A.token, {})
  r = await chamar('POST', `/api/consultas/${consulta}/sala`, A.token, {})
  ck('consulta finalizada não abre sala', r.status === 409 && r.body.code === 'CONSULTA_ENCERRADA', msg(r))

  console.log(`\n${total - falhas}/${total} conferências passaram`)
  await pool.end()
  process.exit(falhas ? 1 : 0)
}

main().catch(async (e) => {
  console.error(e)
  await pool.end()
  process.exit(1)
})
