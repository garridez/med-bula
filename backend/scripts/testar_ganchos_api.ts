// @ts-nocheck
/**
 * Ganchos de conversa e escuta automática (0050), pela API.
 *
 *
 *   rodar_exames.sh <banco> testar_ganchos_api.ts   (IA falsa em 5596)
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
  const email = `ganchos${S}${n}@teste.local`
  const r = await chamar('POST', '/api/admin/clinics', ADM, {
    clinic: { name: `Consultório ${nome}`, plan: 'consultorio' },
    initialUser: { fullName: nome, email, password: 'senha-do-medico-1', cpf: cpfCom(`6${S}${n}000`.slice(0, 9)), crm: `8${S.slice(-3)}${n}`, crmUf: 'MG' },
  })
  if (r.status !== 201) throw new Error(`médico: ${msg(r)}`)
  const login = await chamar('POST', '/api/auth/login', null, { email, password: 'senha-do-medico-1' })
  const u = await um(`SELECT id FROM users WHERE email = $1`, [email])
  return { id: Number(u.id), token: login.body.token as string }
}

const TEXTO = 'Doutor, estou com dor de cabeça forte há três dias. Aproveitei que o Cruzeiro ganhou e vim. Parece enxaqueca. Vou receitar dipirona.'

async function main() {
  const adm = (await chamar('POST', '/api/auth/login', null, { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_SENHA })).body.token
  const A = await medico(adm, 'Alice Ganchos Lima')
  const B = await medico(adm, 'Bruno Outro Prado')
  let r = await chamar('POST', '/api/patients', A.token, { fullName: 'Lúcia Ferreira Gomes', phone: '31988776655', birthDate: '1979-02-10' })
  const paciente = Number(r.body?.data?.id ?? r.body?.id)
  const consultaNova = async () => {
    const c = await chamar('POST', '/api/appointments', A.token, { doctorId: A.id, patientId: paciente, scheduledAt: new Date(Date.now() + 60_000 + Math.random() * 3_600_000).toISOString() })
    const id = Number(c.body?.data?.id ?? c.body?.id)
    await chamar('PATCH', `/api/appointments/${id}`, A.token, { status: 'in_progress' })
    return id
  }
  const linhas = async () => (await q(`SELECT * FROM patient_ganchos WHERE patient_id = $1 ORDER BY id`, [paciente])).rows

  console.log('\n[1] Preferências do médico')
  r = await chamar('GET', '/api/ia/status', A.token)
  ck('nunca perguntado: escuta automática nula, ganchos ligados', r.status === 200 && r.body.data.preferencias.escutaAutomatica === null && r.body.data.preferencias.ganchos === true && r.body.data.ganchosDisponiveis === true, JSON.stringify(r.body?.data))
  r = await chamar('PATCH', '/api/ia/preferencias', A.token, { escutaAutomatica: true })
  ck('resposta à pergunta fica gravada', r.status === 200 && r.body.data.escutaAutomatica === true && r.body.data.ganchos === true, msg(r))
  r = await chamar('GET', '/api/ia/status', B.token)
  ck('é por médico: o outro continua sem resposta', r.body.data.preferencias.escutaAutomatica === null)
  r = await chamar('PATCH', '/api/ia/preferencias', A.token, { escutaAutomatica: 'sim' })
  ck('valor inválido: 422', r.status === 422, String(r.status))
  r = await chamar('PATCH', '/api/ia/preferencias', adm, { escutaAutomatica: true })
  ck('quem não é médico não tem esta preferência', r.status === 403, String(r.status))

  console.log('\n[2] Escuta ligada pela preferência fica marcada na trilha')
  const c1 = await consultaNova()
  r = await chamar('POST', `/api/ia/consultas/${c1}/escuta`, A.token, { consentimento: true, automatica: true })
  ck('escuta automática abre', r.status === 200 && r.body.data.id > 0, msg(r))
  const e1 = r.body.data.id
  ck('trilha: automatica = true', (await um(`SELECT automatica FROM ia_escutas WHERE id = $1`, [e1])).automatica === true)
  r = await chamar('POST', `/api/ia/consultas/${c1}/escuta`, A.token, { automatica: true })
  ck('sem a declaração de que o paciente foi avisado não liga, nem no automático', r.status === 422, String(r.status))
  r = await chamar('POST', `/api/ia/consultas/${c1}/escuta`, A.token, { consentimento: true })
  ck('pelo botão: automatica = false', r.status === 200 && (await um(`SELECT automatica FROM ia_escutas WHERE id = $1`, [r.body.data.id])).automatica === false)

  console.log('\n[3] A IA sugere; o servidor barra assunto proibido')
  r = await chamar('POST', `/api/ia/consultas/${c1}/transcricao`, A.token, { texto: TEXTO, origem: 'microfone', parcial: true })
  ck('organização parcial (consulta em andamento) não gera gancho', r.status === 200 && !r.body.data.ganchos && (await linhas()).length === 0, JSON.stringify(r.body?.data?.ganchos))
  r = await chamar('POST', `/api/ia/consultas/${c1}/transcricao`, A.token, { texto: TEXTO, origem: 'microfone' })
  let l = await linhas()
  ck('organização final: 2 sugestões guardadas, 3 barradas (religião, dinheiro, separação)', r.status === 200 && r.body.data.ganchos === 2 && l.length === 2 && l.every((x) => x.status === 'sugerido' && x.origem === 'ia' && Number(x.appointment_id) === c1), JSON.stringify(l.map((x) => x.texto)))
  ck('o SOAP continua vindo junto', (r.body.data.sugestoes ?? []).length >= 1)
  ck('nada de religião, dinheiro ou separação foi gravado', !l.some((x) => /evang|culto|reais|separ/i.test(x.texto)))
  r = await chamar('GET', `/api/patients/${paciente}/ganchos`, A.token)
  ck('o médico vê as sugestões à espera e nenhum aceito', r.status === 200 && r.body.data.sugeridos.length === 2 && r.body.data.aceitos.length === 0, JSON.stringify(r.body?.data))
  const [gCruzeiro, gCripto] = r.body.data.sugeridos

  console.log('\n[4] Só o médico que anotou vê')
  r = await chamar('GET', `/api/patients/${paciente}/ganchos`, B.token)
  ck('médico de outra clínica: 404 do paciente', r.status === 404, String(r.status))
  r = await chamar('GET', `/api/patients/${paciente}/ganchos`, adm)
  ck('admin da plataforma: 403', r.status === 403, String(r.status))
  r = await chamar('POST', `/api/ganchos/${gCruzeiro.id}/aceitar`, B.token, {})
  ck('outro médico não aceita gancho alheio: 404', r.status === 404, String(r.status))
  r = await chamar('DELETE', `/api/ganchos/${gCruzeiro.id}`, B.token)
  ck('nem apaga: 404', r.status === 404 && (await linhas()).length === 2, String(r.status))
  const sec = await chamar('POST', '/api/users', A.token, { fullName: 'Sara Secretária Dias', email: `sec${S}@teste.local`, password: 'senha-da-secretaria-1', role: 'secretary' })
  if (sec.status === 201 || sec.status === 200) {
    const ts = (await chamar('POST', '/api/auth/login', null, { email: `sec${S}@teste.local`, password: 'senha-da-secretaria-1' })).body.token
    r = await chamar('GET', `/api/patients/${paciente}/ganchos`, ts)
    ck('secretária da mesma clínica: 403', r.status === 403, String(r.status))
  } else {
    console.log('  (secretária não criada neste teste: ' + msg(sec) + ')')
  }

  console.log('\n[5] Aceitar, escrever, editar e apagar')
  r = await chamar('POST', `/api/ganchos/${gCruzeiro.id}/aceitar`, A.token, {})
  ck('aceitar a sugestão', r.status === 200 && r.body.data.status === 'aceito', msg(r))
  r = await chamar('POST', `/api/ganchos/${gCripto.id}/aceitar`, A.token, { texto: 'Acompanha o mercado de criptomoedas' })
  ck('aceitar ajustando o texto', r.status === 200 && r.body.data.texto === 'Acompanha o mercado de criptomoedas', msg(r))
  r = await chamar('POST', `/api/patients/${paciente}/ganchos`, A.token, { texto: 'Tem um pastor alemão chamado Thor.', categoria: 'pet' })
  ck('o médico escreve um gancho (já nasce aceito, sem o ponto final)', r.status === 201 && r.body.data.status === 'aceito' && r.body.data.origem === 'medico' && r.body.data.texto === 'Tem um pastor alemão chamado Thor', msg(r))
  const gPet = r.body.data
  r = await chamar('POST', `/api/patients/${paciente}/ganchos`, A.token, { texto: 'tem um pastor alemão chamado thor', categoria: 'pet' })
  ck('repetido (mesmo texto): 409', r.status === 409 && r.body.code === 'REPETIDO', msg(r))
  for (const [texto, assunto] of [
    ['É evangélico', 'religião'],
    ['Vota no partido X', 'política'],
    ['Faz terapia toda semana', 'saúde'],
    ['Deve 30 mil no banco', 'dinheiro'],
    ['Está se separando', 'conflito'],
    ['Paciente ansioso e teimoso', 'saúde'],
    ['Perdeu o pai, que faleceu em março', 'saúde'],
  ] as const) {
    r = await chamar('POST', `/api/patients/${paciente}/ganchos`, A.token, { texto, categoria: 'interesse' })
    ck(`barrado para o médico também: "${texto}"`, r.status === 422 && r.body.code === 'ASSUNTO_PROIBIDO' && r.body.error.includes(assunto) && /prontuário/.test(r.body.error), msg(r))
  }
  for (const texto of ['Trabalha com transporte de cargas', 'É policial militar', 'Viajou para Porto Rico', 'Investe em renda fixa e bitcoin', 'É trainee numa empresa de software']) {
    r = await chamar('POST', `/api/patients/${paciente}/ganchos`, A.token, { texto, categoria: 'trabalho' })
    ck(`assunto comum não é barrado por engano: "${texto}"`, r.status === 201, msg(r))
    await chamar('DELETE', `/api/ganchos/${r.body?.data?.id}`, A.token)
  }
  r = await chamar('POST', `/api/patients/${paciente}/ganchos`, A.token, { texto: 'Joga tênis', categoria: 'categoria_inventada' })
  ck('categoria fora da lista: 422', r.status === 422, String(r.status))
  r = await chamar('PATCH', `/api/ganchos/${gPet.id}`, A.token, { texto: 'Tem dois cachorros' })
  ck('editar', r.status === 200 && r.body.data.texto === 'Tem dois cachorros', msg(r))
  r = await chamar('PATCH', `/api/ganchos/${gPet.id}`, A.token, { texto: 'O cachorro tem câncer' })
  ck('editar para assunto proibido: 422', r.status === 422, msg(r))
  r = await chamar('DELETE', `/api/ganchos/${gPet.id}`, A.token)
  ck('apagar some de verdade (sem histórico)', r.status === 200 && !(await um(`SELECT 1 FROM patient_ganchos WHERE id = $1`, [gPet.id])))

  console.log('\n[6] Próxima consulta: não repete; recusar apaga; teto')
  const c2 = await consultaNova()
  r = await chamar('POST', `/api/ia/consultas/${c2}/transcricao`, A.token, { texto: TEXTO, origem: 'microfone' })
  l = await linhas()
  ck('o que já está anotado não volta como sugestão (o ajustado pode voltar com outro texto)', l.filter((x) => x.texto === 'Torce para o Cruzeiro').length === 1, JSON.stringify(l.map((x) => `${x.status}:${x.texto}`)))
  const nova = l.find((x) => x.status === 'sugerido')
  if (nova) {
    r = await chamar('DELETE', `/api/ganchos/${nova.id}`, A.token)
    ck('recusar a sugestão apaga a linha', r.status === 200 && !(await um(`SELECT 1 FROM patient_ganchos WHERE id = $1`, [nova.id])))
  }
  for (let i = 0; (await linhas()).filter((x) => x.status === 'aceito').length < 12 && i < 20; i++) {
    await chamar('POST', `/api/patients/${paciente}/ganchos`, A.token, { texto: `Gosta de pescar no rio ${i}`, categoria: 'hobby' })
  }
  r = await chamar('POST', `/api/patients/${paciente}/ganchos`, A.token, { texto: 'Coleciona discos de vinil', categoria: 'hobby' })
  ck('teto de 12 por paciente: 409', r.status === 409 && r.body.code === 'LIMITE', msg(r))
  await q(`INSERT INTO patient_ganchos (clinic_id, patient_id, doctor_id, texto, categoria, origem, status, criado_em) SELECT clinic_id, $1, $2, 'Sugestão velha sem resposta', 'hobby', 'ia', 'sugerido', now() - interval '31 days' FROM patients WHERE id = $1`, [paciente, A.id])

  console.log('\n[7] Interruptores e consentimento')
  let erro = ''
  await chamar('PATCH', '/api/ia/preferencias', A.token, { ganchos: false })
  const c3 = await consultaNova()
  await q(`DELETE FROM patient_ganchos WHERE patient_id = $1 AND status = 'sugerido' AND criado_em > now() - interval '1 day'`, [paciente])
  const antes = (await linhas()).length
  r = await chamar('POST', `/api/ia/consultas/${c3}/transcricao`, A.token, { texto: TEXTO, origem: 'microfone' })
  ck('médico desligou os ganchos: a escuta não sugere', r.status === 200 && r.body.data.ganchos === 0 && (await linhas()).length === antes)
  await chamar('PATCH', '/api/ia/preferencias', A.token, { ganchos: true })
  r = await chamar('PATCH', '/api/admin/ia', adm, { ganchos: false })
  ck('o dono desliga para todos em /admin/ia', r.status === 200 && r.body.data.escuta.ganchos === false, msg(r))
  await new Promise((x) => setTimeout(x, 300))
  r = await chamar('GET', '/api/ia/status', A.token)
  ck('a tela do médico fica sabendo', r.body.data.ganchosDisponiveis === false)
  r = await chamar('POST', `/api/ia/consultas/${c3}/transcricao`, A.token, { texto: TEXTO, origem: 'microfone' })
  ck('desligado pelo dono: a escuta não sugere', r.body.data.ganchos === 0 && (await linhas()).length === antes)
  await chamar('PATCH', '/api/admin/ia', adm, { ganchos: true })
  // Teleconsulta com o termo antigo: o paciente não foi informado dos assuntos pessoais.
  const c4 = await consultaNova()
  await chamar('POST', `/api/consultas/${c4}/sala`, A.token, {})
  await q(`UPDATE tele_salas SET paciente_consentiu_em = now(), consentimento_versao = '2026-12-21', escuta_consentida_em = now(), paciente_entrou_em = now() WHERE appointment_id = $1`, [c4])
  r = await chamar('POST', `/api/ia/consultas/${c4}/transcricao`, A.token, { texto: TEXTO, origem: 'microfone' })
  ck('teleconsulta com o termo antigo: SOAP sim, gancho não', r.status === 200 && r.body.data.ganchos === 0 && (r.body.data.sugestoes ?? []).length >= 1, msg(r))
  erro = ''
  try { await q(`UPDATE tele_salas SET consentimento_versao = '2026-12-21b' WHERE appointment_id = $1`, [c4]) } catch (e: any) { erro = e.message }
  ck('banco: a versão do termo aceito não é trocada depois', /primeira hora/.test(erro), erro)
  const c5 = await consultaNova()
  await chamar('POST', `/api/consultas/${c5}/sala`, A.token, {})
  await q(`UPDATE tele_salas SET paciente_consentiu_em = now(), consentimento_versao = '2026-12-21b', escuta_consentida_em = now(), paciente_entrou_em = now() WHERE appointment_id = $1`, [c5])
  await q(`DELETE FROM patient_ganchos WHERE patient_id = $1 AND status = 'aceito' AND texto LIKE 'Gosta de pescar%'`, [paciente])
  r = await chamar('POST', `/api/ia/consultas/${c5}/transcricao`, A.token, { texto: TEXTO, origem: 'microfone' })
  ck('com o termo novo, a teleconsulta sugere', r.status === 200 && r.body.data.ganchos >= 1, JSON.stringify(r.body?.data?.ganchos))

  console.log('\n[8] Banco e fronteiras')
  erro = ''
  try { await q(`INSERT INTO patient_ganchos (clinic_id, patient_id, doctor_id, texto, categoria, origem, status) SELECT clinic_id, $1, $2, 'x', 'saude', 'medico', 'aceito' FROM patients WHERE id = $1`, [paciente, A.id]) } catch (e: any) { erro = e.message }
  ck('banco: categoria fora da lista não entra', /chk/.test(erro), erro)
  erro = ''
  try { await q(`INSERT INTO patient_ganchos (clinic_id, patient_id, doctor_id, texto, categoria, origem, status) SELECT clinic_id, $1, $2, 'Gancho do médico pendente', 'hobby', 'medico', 'sugerido' FROM patients WHERE id = $1`, [paciente, A.id]) } catch (e: any) { erro = e.message }
  ck('banco: "sugerido" só existe para o que veio da IA', /chk/.test(erro), erro)
  r = await chamar('GET', `/api/patients/${paciente}`, A.token)
  ck('a ficha do paciente não carrega os ganchos (nenhuma outra rota lê a tabela)', r.status === 200 && !/Cruzeiro|cripto/i.test(JSON.stringify(r.body)))
  r = await chamar('GET', `/api/patients/${paciente}/history`, A.token)
  ck('o histórico clínico também não', !/Cruzeiro|cripto/i.test(JSON.stringify(r.body)))
  r = await chamar('DELETE', `/api/patients/${paciente}/ganchos`, A.token)
  ck('apagar tudo do paciente (pedido dele)', r.status === 200 && r.body.data.apagados >= 2 && (await linhas()).length === 0, JSON.stringify(r.body))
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
