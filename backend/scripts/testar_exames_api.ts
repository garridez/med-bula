/**
 * Exames com TUSS e baterias do médico (0047) e a decisão automática da
 * escuta (0046), pela API.
 *
 *   rodar_exames.sh <banco>   (carrega a TUSS antes; IA falsa em 5596)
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
  const email = `exames${S}${n}@teste.local`
  const r = await chamar('POST', '/api/admin/clinics', ADM, {
    clinic: { name: `Consultório ${nome}`, plan: 'consultorio' },
    initialUser: { fullName: nome, email, password: 'senha-do-medico-1', cpf: cpfCom(`6${S}${n}000`.slice(0, 9)), crm: `8${S.slice(-3)}${n}`, crmUf: 'MG' },
  })
  if (r.status !== 201) throw new Error(`médico: ${msg(r)}`)
  const login = await chamar('POST', '/api/auth/login', null, { email, password: 'senha-do-medico-1' })
  const u = await um(`SELECT id FROM users WHERE email = $1`, [email])
  return { id: Number(u.id), token: login.body.token as string }
}
const codigos = (r: Resp) => (r.body?.data ?? []).map((x: any) => x.codigo)

async function main() {
  console.log('\n[1] Carga da TUSS 22')
  const t = await um(`SELECT count(*)::int AS n, count(*) FILTER (WHERE ativo)::int AS ativos, min(versao) AS v FROM tuss_procedimentos`)
  ck('tabela carregada (perto de 6.000 códigos, versão 202611)', t.n > 5900 && t.ativos === t.n && t.v === '202611', JSON.stringify(t))
  const imp = await um(`SELECT * FROM tuss_importacoes ORDER BY id DESC LIMIT 1`)
  ck('a carga ficou registrada com o hash do arquivo', !!imp && imp.arquivo_hash.length === 64 && imp.linhas === t.n)
  ck('hemograma com o código oficial', (await um(`SELECT termo FROM tuss_procedimentos WHERE codigo = '40304361'`))?.termo?.startsWith('Hemograma'))

  const login = await chamar('POST', '/api/auth/login', null, { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_SENHA })
  const ADM = login.body?.token
  const A = await medico(ADM, 'Helena Prado Matos')
  const B = await medico(ADM, 'Otávio Reis Campos')

  console.log('\n[2] Busca')
  let r = await chamar('GET', '/api/exames/tuss?q=hemograma', A.token)
  ck('"hemograma": o hemograma completo primeiro', r.status === 200 && codigos(r)[0] === '40304361', JSON.stringify(codigos(r).slice(0, 3)))
  r = await chamar('GET', '/api/exames/tuss?q=TSH', A.token)
  ck('"TSH" acha o hormônio tireoestimulante', codigos(r)[0] === '40316521', JSON.stringify(r.body?.data?.[0]))
  r = await chamar('GET', '/api/exames/tuss?q=tgo', A.token)
  ck('apelido "TGO" leva à transaminase oxalacética', codigos(r)[0] === '40302504', JSON.stringify(r.body?.data?.[0]))
  r = await chamar('GET', '/api/exames/tuss?q=glicemia de jejum', A.token)
  ck('"glicemia de jejum" leva à glicose', codigos(r)[0] === '40302040', JSON.stringify(r.body?.data?.[0]))
  r = await chamar('GET', '/api/exames/tuss?q=EAS', A.token)
  ck('"EAS" leva à rotina de urina', codigos(r)[0] === '40311210', JSON.stringify(r.body?.data?.[0]))
  r = await chamar('GET', '/api/exames/tuss?q=lipidograma', A.token)
  ck('"lipidograma" traz o perfil e as frações', ['40302750', '40301605', '40301583'].every((c) => codigos(r).includes(c)), JSON.stringify(codigos(r).slice(0, 6)))
  r = await chamar('GET', '/api/exames/tuss?q=ressonancia cranio', A.token)
  ck('sem acento e fora de ordem: "ressonancia cranio"', codigos(r).includes('41101014'), JSON.stringify(r.body?.data?.slice(0, 3)))
  r = await chamar('GET', '/api/exames/tuss?q=ferritna', A.token)
  ck('erro de digitação: "ferritna" acha ferritina', codigos(r).includes('40316270'), JSON.stringify(codigos(r).slice(0, 4)))
  r = await chamar('GET', '/api/exames/tuss?q=4030436', A.token)
  ck('pelo código (prefixo)', codigos(r).includes('40304361') && codigos(r).every((c: string) => c.startsWith('4030436')), JSON.stringify(codigos(r)))
  r = await chamar('GET', '/api/exames/tuss?q=4.03.04.36-1', A.token)
  ck('código com pontos e traço', codigos(r)[0] === '40304361', JSON.stringify(codigos(r)))
  r = await chamar('GET', '/api/exames/tuss?q=holter', A.token)
  ck('Holter (grupo 2) também aparece', codigos(r)[0] === '20102020', JSON.stringify(codigos(r).slice(0, 3)))
  r = await chamar('GET', '/api/exames/tuss?q=hemograma', null)
  ck('sem login: 401', r.status === 401)
  r = await chamar('GET', '/api/exames/tuss?q=' + 'x'.repeat(200), A.token)
  ck('busca longa demais: 422', r.status === 422, String(r.status))
  r = await chamar('GET', "/api/exames/tuss?q=a' OR 1=1 --", A.token)
  ck('texto com aspas não quebra a busca', r.status === 200, msg(r))

  console.log('\n[3] Baterias do médico')
  const rotina = [
    { name: 'Hemograma completo', tuss: '40304361' },
    { name: 'Glicose', tuss: '40302040', notes: 'Jejum de 8 horas' },
    { name: 'Hemoglobina glicada', tuss: '40302733' },
    { name: 'Glicose', tuss: '40302040' },
    { name: 'Avaliação nutricional', tuss: null },
  ]
  r = await chamar('POST', '/api/exames/modelos', A.token, { nome: 'Rotina do diabético', itens: rotina })
  const m1 = r.body?.data
  ck('salva a bateria (repetido sai, item sem TUSS fica)', r.status === 201 && m1?.itens?.length === 4 && m1.itens[3].tuss === null && m1.itens[1].notes === 'Jejum de 8 horas', msg(r))
  r = await chamar('POST', '/api/exames/modelos', A.token, { nome: ' rotina do DIABÉTICO ', itens: rotina.slice(0, 1) })
  ck('mesmo nome (sem diferenciar maiúscula e espaço): 409', r.status === 409 && r.body.code === 'NOME_REPETIDO', msg(r))
  r = await chamar('POST', '/api/exames/modelos', A.token, { nome: 'Inventado', itens: [{ name: 'Exame', tuss: '99999999' }] })
  ck('código que não existe na TUSS: 422', r.status === 422 && /99999999/.test(r.body.error), msg(r))
  r = await chamar('POST', '/api/exames/modelos', A.token, { nome: 'Formato', itens: [{ name: 'Exame', tuss: '123' }] })
  ck('código fora do formato: 422', r.status === 422, msg(r))
  r = await chamar('POST', '/api/exames/modelos', A.token, { nome: 'Vazio', itens: [] })
  ck('bateria vazia: 422', r.status === 422, msg(r))
  r = await chamar('GET', '/api/exames/modelos', A.token)
  ck('a médica vê a dela', r.status === 200 && r.body.data.length === 1 && r.body.data[0].nome === 'Rotina do diabético')
  r = await chamar('GET', '/api/exames/modelos', B.token)
  ck('outro médico não vê', r.status === 200 && r.body.data.length === 0)
  r = await chamar('PUT', `/api/exames/modelos/${m1.id}`, B.token, { nome: 'Roubado', itens: rotina })
  ck('outro médico não altera: 404', r.status === 404)
  r = await chamar('DELETE', `/api/exames/modelos/${m1.id}`, B.token)
  ck('outro médico não apaga: 404', r.status === 404)
  r = await chamar('PUT', `/api/exames/modelos/${m1.id}`, A.token, { nome: 'Rotina DM2', itens: [...rotina, { name: 'Microalbuminúria', tuss: '40311171' }] })
  ck('a dona renomeia e acrescenta', r.status === 200 && r.body.data.nome === 'Rotina DM2' && r.body.data.itens.length === 5, msg(r))
  await q(`INSERT INTO exame_modelos (clinic_id, doctor_id, nome, itens)
           SELECT (SELECT clinic_id FROM users WHERE id = $1), $1, 'Lote ' || g, '[{"name":"x"}]'::jsonb FROM generate_series(1, 49) g`, [A.id])
  r = await chamar('POST', '/api/exames/modelos', A.token, { nome: 'O 51º', itens: rotina.slice(0, 1) })
  ck('limite de 50 baterias por médico', r.status === 422 && /50/.test(r.body.error), msg(r))
  r = await chamar('DELETE', `/api/exames/modelos/${m1.id}`, A.token)
  ck('a dona apaga', r.status === 204 && !(await um(`SELECT 1 FROM exame_modelos WHERE id = $1`, [m1.id])))
  let erro = ''
  try {
    await q(`INSERT INTO exame_modelos (clinic_id, doctor_id, nome, itens) VALUES (1, $1, 'Ruim', '{}'::jsonb)`, [A.id])
  } catch (e: any) {
    erro = e.message
  }
  ck('o banco recusa itens que não são lista', /itens_chk/.test(erro), erro)

  console.log('\n[4] Pedido de exames com TUSS')
  let p = await chamar('POST', '/api/patients', A.token, { fullName: 'Lúcia Ferreira Gomes', phone: '31988776655', birthDate: '1979-02-10' })
  const paciente = p.body?.data?.id ?? p.body?.id
  r = await chamar('POST', '/api/documents', A.token, { type: 'exam_request', patientId: paciente, payload: { items: [{ name: 'Hemograma completo', tuss: '40304361' }, { name: 'Avaliação', tuss: null }] } })
  ck('o pedido aceita item com e sem TUSS', r.status === 201 || r.status === 200, msg(r))
  r = await chamar('POST', '/api/documents', A.token, { type: 'exam_request', patientId: paciente, payload: { items: [{ name: 'Hemograma', tuss: 'abc' }] } })
  ck('TUSS fora do formato no pedido: 422', r.status === 422, msg(r))

  console.log('\n[5] Decisão automática da escuta')
  r = await chamar('POST', '/api/appointments', A.token, { doctorId: A.id, patientId: paciente, scheduledAt: new Date(Date.now() + 60_000).toISOString() })
  const consulta = Number(r.body?.data?.id ?? r.body?.id)
  await chamar('PATCH', `/api/appointments/${consulta}`, A.token, { status: 'in_progress' })
  r = await chamar('POST', `/api/ia/consultas/${consulta}/transcricao`, A.token, { texto: 'Doutor, estou com dor de cabeça forte há três dias. Parece enxaqueca. Vou receitar dipirona.', origem: 'microfone' })
  const sug = r.body?.data?.sugestoes ?? []
  ck('a IA falsa devolve S, A e P', r.status === 200 && sug.length === 3, msg(r))
  r = await chamar('POST', `/api/ia/sugestoes/${sug[0]?.id}/decidir`, A.token, { decisao: 'aceita', automatica: true })
  ck('aceita automática', r.status === 200)
  r = await chamar('POST', `/api/ia/sugestoes/${sug[1]?.id}/decidir`, A.token, { decisao: 'aceita' })
  ck('aceita com clique', r.status === 200)
  r = await chamar('POST', `/api/ia/sugestoes/${sug[2]?.id}/decidir`, A.token, { decisao: 'ignorada', automatica: true })
  ck('ignorada com "automatica" não vira automática', r.status === 200)
  const trilha = (await q(`SELECT id, status, aceita_automaticamente AS auto FROM ia_sugestoes WHERE id = ANY($1::int[]) ORDER BY id`, [sug.map((s: any) => s.id)])).rows
  ck('a trilha separa o automático do clique', trilha[0]?.auto === true && trilha[1]?.auto === false && trilha[2]?.auto === false && trilha[2]?.status === 'ignorada', JSON.stringify(trilha))
  erro = ''
  try {
    await q(`UPDATE ia_sugestoes SET aceita_automaticamente = true WHERE id = $1`, [sug[2].id])
  } catch (e: any) {
    erro = e.message
  }
  ck('o banco não marca como automática o que não foi aceito', /automatica_chk/.test(erro), erro)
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
