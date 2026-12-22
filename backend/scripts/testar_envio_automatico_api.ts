// @ts-nocheck
/**
 * Envio automático do honorário com saldo e recusa (21/12/2026): backend no ar
 * + Efí falsa + varredor a cada 1 s, com DINHEIRO_SEM_SALDO_ESPERA_MS=4000.
 *
 *   rodar_dinheiro.sh <banco> testar_envio_automatico_api.ts
 *
 * SÓ EM BANCO DESCARTÁVEL.
 */
import pg from 'pg'

const API = process.env.API || 'http://127.0.0.1:3399'
const EFI = process.env.EFI || 'http://127.0.0.1:5599'
const SEGREDO = process.env.SEGREDO || ''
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
async function esperar<T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 15000): Promise<T> {
  const ate = Date.now() + ms
  let v = await fn()
  while (!ok(v) && Date.now() < ate) {
    await dorme(300)
    v = await fn()
  }
  return v
}

type Resp = { status: number; body: any }
async function chamar(metodo: string, caminho: string, token?: string | null, corpo?: unknown, headers: Record<string, string> = {}): Promise<Resp> {
  const r = await fetch(`${API}${caminho}`, {
    method: metodo,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
  })
  const t = await r.text()
  let body: any = t
  try {
    body = t ? JSON.parse(t) : null
  } catch {}
  return { status: r.status, body }
}
const msg = (r: Resp) => r.body?.error || r.body?.errors?.[0]?.message || JSON.stringify(r.body).slice(0, 200)
const efi = async (caminho: string, corpo?: unknown) =>
  fetch(`${EFI}${caminho}`, { method: corpo === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json' }, body: corpo === undefined ? undefined : JSON.stringify(corpo) }).then(async (r) => {
    const t = await r.text()
    return t ? JSON.parse(t) : null
  })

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

async function como(ator: string, atorId: number | null, motivo: string | null, sql: string, params: unknown[] = []) {
  const c = await pool.connect()
  try {
    await c.query('BEGIN')
    await c.query(`SELECT set_config('tele.ator_tipo', $1, true), set_config('tele.ator_id', $2, true), set_config('tele.motivo', $3, true)`, [
      ator,
      atorId == null ? '' : String(atorId),
      motivo ?? '',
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

/** Médico com login (pela API do admin), ativo na rede e com chave CPF conferida. */
async function medicoComLogin(ADM: string, nome: string) {
  const cpf = cpfCom(`7${S}${prox()}0000`.slice(0, 9))
  const email = `med${S}${prox()}@teste.local`
  const r = await chamar('POST', '/api/admin/clinics', ADM, {
    clinic: { name: `Consultório ${nome}`, plan: 'consultorio' },
    initialUser: { fullName: nome, email, password: 'senha-do-medico-1', cpf, crm: `9${S}${prox()}`, crmUf: 'MG' },
  })
  if (r.status !== 201) throw new Error(`médico não criado: ${msg(r)}`)
  const u = await um(`SELECT id, clinic_id FROM users WHERE email = $1`, [email])
  await q(`UPDATE users SET crm_verificado_em = now(), crm_verificacao_fonte = 'manual', crm_verificado_por = 1 WHERE id = $1`, [u.id])
  const m = await um(
    `INSERT INTO tele_medicos (user_id, clinic_id, aceita_video, aceita_escrita, termos_versao, termos_aceitos_em) VALUES ($1, $2, true, true, 'v1', now()) RETURNING id`,
    [u.id, u.clinic_id]
  )
  const ch = await um(`INSERT INTO tele_medico_chaves (medico_id, chave, tipo) VALUES ($1, $2, 'cpf') RETURNING id`, [m.id, cpf])
  const e2e = `E${S}v${prox()}`.padEnd(32, '0')
  const v = await um(`INSERT INTO tele_chave_validacoes (chave_id, medico_id, id_envio) VALUES ($1, $2, $3) RETURNING id`, [ch.id, m.id, `mbvteste${S}x${prox()}`])
  await q(`UPDATE tele_chave_validacoes SET status = 'realizado', e2e = $2, concluido_em = now() WHERE id = $1`, [v.id, e2e])
  await q(`UPDATE tele_medico_chaves SET validada_em = now(), validacao_e2e = $2, titular_doc_mascarado = '***' WHERE id = $1`, [ch.id, e2e])
  await como('medico', null, null, `UPDATE tele_medicos SET status = 'em_analise' WHERE id = $1`, [m.id])
  await como('admin', 1, null, `UPDATE tele_medicos SET status = 'ativo', aprovado_em = now(), aprovado_por = 1 WHERE id = $1`, [m.id])
  await efi('/_titular', { chave: cpf, cpf, nome: nome.toUpperCase() })
  const login = await chamar('POST', '/api/auth/login', null, { email, password: 'senha-do-medico-1' })
  return { medico: Number(m.id), user: Number(u.id), cpf, token: login.body.token as string }
}

/** Pedido do paciente (conta com CPF válido) aceito pelo médico, pelo banco. */
async function pedidoAceito(medico: number, modalidade: 'video' | 'escrita' = 'escrita', pagSeg = 600) {
  const cel = `55319${String(10000000 + ((Number(S) * 97 + prox()) % 89999999)).padStart(8, '0')}`
  const conta = (await um(`INSERT INTO plat_contas (celular, verificado_em) VALUES ($1, now()) RETURNING id`, [cel])).id
  const cpf = cpfCom(`3${S}${prox()}0000`.slice(0, 9))
  const pessoa = (
    await um(`INSERT INTO plat_pessoas (conta_id, titular, nome, nascimento, sexo, cpf) VALUES ($1, true, $2, '1988-04-02', 'F', $3) RETURNING id`, [
      conta,
      `Paciente Teste ${prox()}`,
      cpf,
    ])
  ).id
  const p = (
    await um(
      `INSERT INTO tele_pedidos (codigo, conta_id, pessoa_id, modalidade, queixa, preco_id, honorario_centavos, taxa_centavos, total_centavos)
       SELECT $1, $2, $3, $4::text, 'Dor de garganta há três dias, sem febre.', p.id, p.honorario_centavos, p.taxa_centavos, p.honorario_centavos + p.taxa_centavos
         FROM tele_precos p WHERE p.id = tele_preco_vigente($4::text) RETURNING id`,
      [`p${S}x${prox()}`, conta, pessoa, modalidade]
    )
  ).id
  for (const tipo of ['telemedicina', 'dados_saude', 'ausencia']) {
    await q(`INSERT INTO tele_consentimentos (pedido_id, tipo, versao) VALUES ($1, $2, 'v1')`, [p, tipo])
  }
  await como('paciente', null, null, `UPDATE tele_pedidos SET status = 'aberto', oferta_expira_em = now() + interval '5 minutes' WHERE id = $1`, [p])
  await q(`INSERT INTO tele_ofertas (pedido_id, medico_id) VALUES ($1, $2)`, [p, medico])
  await como(
    'medico',
    medico,
    null,
    `UPDATE tele_pedidos SET status = 'aceito', medico_id = $2, pagamento_expira_em = now() + make_interval(secs => $3) WHERE id = $1`,
    [p, medico, pagSeg]
  )
  return Number(p)
}
async function concluir(pedido: number, medico: number) {
  await como('medico', medico, null, `UPDATE tele_pedidos SET status = 'em_atendimento' WHERE id = $1`, [pedido])
  const p = await um(`SELECT clinic_id, patient_id, appointment_id, (SELECT user_id FROM tele_medicos WHERE id = medico_id) AS doc FROM tele_pedidos WHERE id = $1`, [pedido])
  await q(`INSERT INTO medical_records (clinic_id, patient_id, doctor_id, appointment_id, subjective, created_at) VALUES ($1, $2, $3, $4, 'Relato registrado.', now())`, [
    p.clinic_id,
    p.patient_id,
    p.doc,
    p.appointment_id,
  ])
  await q(`UPDATE appointments SET status = 'in_progress' WHERE id = $1`, [p.appointment_id])
  await q(`UPDATE appointments SET status = 'completed' WHERE id = $1`, [p.appointment_id])
  await como('medico', medico, null, `UPDATE tele_pedidos SET status = 'concluido', desfecho = 'resolvido' WHERE id = $1`, [pedido])
}
const cobDe = (pedido: number) => um(`SELECT * FROM tele_cobrancas WHERE pedido_id = $1 ORDER BY id DESC LIMIT 1`, [pedido])
const statusPedido = async (pedido: number) => (await um(`SELECT status FROM tele_pedidos WHERE id = $1`, [pedido])).status as string
const repasseDe = (pedido: number) => um(`SELECT * FROM tele_repasses WHERE pedido_id = $1`, [pedido])

const pagamentosDe = (medico: number) => q(`SELECT * FROM tele_pagamentos WHERE medico_id = $1 ORDER BY id`, [medico]).then((r) => r.rows)

async function creditoLiberado(medico: number) {
  const p = await pedidoAceito(medico, 'escrita')
  const c = await esperar(() => cobDe(p), (x) => x?.status === 'ativa')
  await efi('/_pagar', { txid: c.txid })
  await esperar(() => statusPedido(p), (s) => s === 'pago')
  return p
}

async function main() {
  await efi('/_reiniciar', {})
  const login = await chamar('POST', '/api/auth/login', null, { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_SENHA })
  const ADM = login.body?.token
  ck('admin entra', !!ADM, msg(login))
  await chamar('POST', '/api/admin/rede/precos', ADM, { modalidade: 'video', honorarioCentavos: 3200, taxaCentavos: 790 })
  await chamar('POST', '/api/admin/rede/precos', ADM, { modalidade: 'escrita', honorarioCentavos: 2500, taxaCentavos: 490 })
  await chamar('POST', '/api/admin/rede/dinheiro/webhook', ADM)
  const A = await medicoComLogin(ADM, 'Ana Automática Reis')
  const B = await medicoComLogin(ADM, 'Bruno Recusado Lima')
  let r = await chamar('POST', '/api/admin/rede/dinheiro/conciliacoes', ADM, {})
  ck('conferência fecha', r.body?.data?.ok === true, msg(r))
  r = await chamar('PATCH', '/api/admin/rede/dinheiro/config', ADM, { envioAutomatico: true })
  ck('envio automático ligado', r.body?.data?.config?.envioAutomatico === true, msg(r))

  console.log('\n[1] Com saldo: sai sozinho')
  const p1 = await creditoLiberado(A.medico)
  await concluir(p1, A.medico)
  const r1 = await esperar(() => repasseDe(p1), (x) => x.status === 'pago', 12000)
  ck('concluiu e o honorário saiu sozinho', r1.status === 'pago', r1.status)

  console.log('\n[2] Sem saldo: nenhum Pix tentado, espera e depois paga')
  const p2 = await creditoLiberado(A.medico)
  await efi('/_saldo', { centavos: 100 })
  const antes = (await pagamentosDe(A.medico)).length
  const enviosEfi = async () => Object.keys(await (await fetch(`${EFI}/_envios`)).json()).length
  const enviosEfiAntes = await enviosEfi()
  await concluir(p2, A.medico)
  await dorme(3000)
  ck('crédito continua liberado', (await repasseDe(p2)).status === 'liberado')
  ck('nenhum envio criado no banco', (await pagamentosDe(A.medico)).length === antes)
  ck('nenhum Pix pedido à Efí', (await enviosEfi()) === enviosEfiAntes)
  const fs = await um(`SELECT * FROM integracao_falhas WHERE servico = 'efi' AND codigo = 'sem_saldo' ORDER BY id DESC LIMIT 1`)
  ck('falta de saldo no registro de falhas', !!fs && /Sem saldo na Efí para 1 envio/.test(fs.mensagem), JSON.stringify(fs))
  const rep = Number((await um(`SELECT coalesce(sum(repeticoes), 0)::int AS n FROM integracao_falhas WHERE codigo = 'sem_saldo'`)).n)
  ck('dentro da espera não lê o saldo de novo (uma anotação só)', rep === 1, String(rep))
  await efi('/_saldo', { centavos: 100_000 })
  const r2 = await esperar(() => repasseDe(p2), (x) => x.status === 'pago', 15000)
  ck('com saldo de volta, depois da espera, paga sozinho', r2.status === 'pago', r2.status)

  console.log('\n[3] Recusado: sai do automático até um envio à mão dar certo')
  const p3 = await creditoLiberado(B.medico)
  await efi('/_titular', { chave: B.cpf, cpf: '00000000191', nome: 'OUTRA PESSOA' })
  await concluir(p3, B.medico)
  const pr = await esperar(() => pagamentosDe(B.medico), (l) => l.some((x: any) => x.status === 'recusado'), 12000)
  ck('a Efí recusa o envio (documento divergente)', pr.some((x: any) => x.status === 'recusado'), JSON.stringify(pr.map((x: any) => x.status)))
  await dorme(3500)
  const depois = await pagamentosDe(B.medico)
  ck('não tenta de novo sozinho', depois.length === pr.length, `${pr.length} -> ${depois.length}`)
  ck('crédito volta a esperar', (await repasseDe(p3)).status === 'liberado')
  const fr = await um(`SELECT * FROM integracao_falhas WHERE servico = 'efi' AND operacao = 'envio do honorário' ORDER BY id DESC LIMIT 1`)
  ck('recusa no registro de falhas, com o envio como ref', !!fr && /^pagamento:\d+$/.test(fr.ref ?? '') && fr.http_status === 400, JSON.stringify(fr))
  r = await chamar('GET', '/api/admin/integridade', ADM)
  const pend = r.body?.data?.pendencias ?? []
  ck('integridade mostra o médico fora do automático', pend.some((p: any) => p.id === 'efi:auto_parado' && p.quantidade === 1), JSON.stringify(pend.map((p: any) => p.id)))
  await efi('/_titular', { chave: B.cpf, cpf: B.cpf, nome: 'BRUNO RECUSADO LIMA' })
  r = await chamar('POST', '/api/admin/rede/dinheiro/pagamentos', ADM, { medicoId: B.medico, motivo: 'Chave corrigida' })
  ck('envio à mão', r.status === 201 || r.status === 200, msg(r))
  ck('envio à mão paga', (await esperar(() => repasseDe(p3), (x) => x.status === 'pago', 12000)).status === 'pago')
  const p4 = await creditoLiberado(B.medico)
  await concluir(p4, B.medico)
  ck('depois do envio que deu certo, volta ao automático', (await esperar(() => repasseDe(p4), (x) => x.status === 'pago', 12000)).status === 'pago')
  r = await chamar('GET', '/api/admin/integridade', ADM)
  ck('integridade sem médico fora do automático', !(r.body?.data?.pendencias ?? []).some((p: any) => p.id === 'efi:auto_parado'))

  console.log('\n[4] Integridade: honorário parado há mais de 2 h')
  await chamar('PATCH', '/api/admin/rede/dinheiro/config', ADM, { envioAutomatico: false })
  const p5 = await creditoLiberado(A.medico)
  await concluir(p5, A.medico)
  await q(`ALTER TABLE tele_repasses DISABLE TRIGGER USER`)
  await q(`UPDATE tele_repasses SET liberado_em = now() - interval '3 hours' WHERE pedido_id = $1`, [p5])
  await q(`ALTER TABLE tele_repasses ENABLE TRIGGER USER`)
  r = await chamar('GET', '/api/admin/integridade', ADM)
  const hp = (r.body?.data?.pendencias ?? []).find((p: any) => p.id === 'efi:honorario_parado')
  ck('aparece com valor e o motivo (automático desligado)', !!hp && hp.quantidade === 1 && /R\$\s?25,00/.test(hp.detalhe) && /desligado/.test(hp.detalhe), JSON.stringify(hp))

  console.log(`\n${total - falhas}/${total} conferências passaram`)
  await pool.end()
  process.exit(falhas ? 1 : 0)
}

main().catch(async (e) => {
  console.error(e)
  await pool.end()
  process.exit(1)
})
