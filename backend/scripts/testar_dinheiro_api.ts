/**
 * Etapa 3 (dinheiro) de ponta a ponta: backend no ar + Efí falsa + varredor.
 * O pedido chega a 'aceito' pelo banco (o fluxo do paciente é a etapa 4); daí
 * em diante tudo passa pelo backend: cob criada pelo varredor, Pix pago na Efí
 * falsa, webhook, pedido pago, crédito, envio ao médico, devolução, conferência.
 *
 *   API=http://127.0.0.1:3399 EFI=http://127.0.0.1:5599 SEGREDO=... \
 *   ADMIN_EMAIL=... ADMIN_SENHA=... DB_DATABASE=medbula_teste npx tsx scripts/testar_dinheiro_api.ts
 *
 * Backend com DINHEIRO_VARREDOR_MS=1000, EFI_WEBHOOK_URL_BASE=$API,
 * EFI_WEBHOOK_SEGREDO=$SEGREDO, EFI_WEBHOOK_IPS=127.0.0.1,
 * EFI_CHAVE_RECEBEDORA=recebe@medbula.teste. SÓ EM BANCO DESCARTÁVEL.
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

async function main() {
  await efi('/_reiniciar', {})
  console.log('\n[1] Admin, preço e webhook')
  const login = await chamar('POST', '/api/auth/login', null, { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_SENHA })
  const ADM = login.body?.token
  ck('admin entra', !!ADM, msg(login))
  await chamar('POST', '/api/admin/rede/precos', ADM, { modalidade: 'video', honorarioCentavos: 3200, taxaCentavos: 790 })
  await chamar('POST', '/api/admin/rede/precos', ADM, { modalidade: 'escrita', honorarioCentavos: 2500, taxaCentavos: 490 })
  let r = await chamar('GET', '/api/admin/rede/dinheiro', ADM)
  ck('resumo do dinheiro', r.status === 200 && r.body.data.config.envioAutomatico === false && r.body.data.efi.webhookConfigurado === true, msg(r))
  r = await chamar('POST', '/api/admin/rede/dinheiro/webhook', ADM, {})
  ck('webhook cadastrado nas duas chaves (com skip-mTLS)', r.status === 200 && r.body.data.resultado.length === 2 && r.body.data.resultado.every((x: any) => x.ok), msg(r))
  ck('e a Efí devolve a nossa URL', r.body.data?.chaves?.every((c: any) => c.nossa) && !JSON.stringify(r.body.data).includes(SEGREDO))
  r = await chamar('GET', '/api/admin/rede/efi?testar=1', ADM)
  ck('diagnóstico: todos os escopos do dinheiro', r.body.data?.teste?.ok === true, JSON.stringify(r.body.data?.teste))

  console.log('\n[2] Webhook: segredo, IP, repetição')
  r = await chamar('POST', `/api/webhooks/efi/${'x'.repeat(32)}/pix`, null, { pix: [] })
  ck('segredo errado: 404', r.status === 404, msg(r))
  r = await chamar('POST', `/api/webhooks/efi/${SEGREDO}/pix`, null, { pix: [] }, { 'cf-connecting-ip': '200.200.200.200' })
  ck('IP fora da lista: 403', r.status === 403, msg(r))
  r = await chamar('POST', `/api/webhooks/efi/${SEGREDO}/pix`, null, { evento: 'teste_webhook' })
  ck('teste de cadastro da Efí: 200', r.status === 200, msg(r))
  r = await chamar('POST', `/api/webhooks/efi/${SEGREDO}`, null, { evento: 'teste_webhook' })
  ck('o mesmo evento de novo: 200, repetido', r.status === 200 && r.body.repetido === true, msg(r))
  r = await chamar('POST', `/api/webhooks/efi/${SEGREDO}/pix`, null, { pix: [{ endToEndId: 'E00000000000000000000000000FALSO', txid: 'naoexiste00000000000000000000x', valor: '39.90' }] })
  ck('aviso de Pix que não é nosso não marca nada', r.status === 200)

  console.log('\n[3] Pedido aceito → cob → Pix → pedido pago')
  const A = await medicoComLogin(ADM, 'Clara Mendes Prado')
  const p1 = await pedidoAceito(A.medico)
  const c1 = await esperar(() => cobDe(p1), (c) => c?.status === 'ativa')
  ck('o varredor cria a cob do pedido aceito', c1?.status === 'ativa' && !!c1.copia_cola && c1.valor_centavos === 2990, JSON.stringify(c1 && { s: c1.status, e: c1.erro }))
  let est = await efi('/_estado')
  const cobEfi = est.cobs[c1.txid]
  ck('cob na Efí: valor, chave recebedora e CPF de quem paga', cobEfi?.valor?.original === '29.90' && cobEfi.chave === 'recebe@medbula.teste' && /^\d{11}$/.test(cobEfi.devedor?.cpf))
  ck('cob leva as duas linhas do recibo', JSON.stringify(cobEfi?.infoAdicionais) === JSON.stringify([{ nome: 'Honorário do médico', valor: 'R$ 25,00' }, { nome: 'Taxa de serviço', valor: 'R$ 4,90' }]), JSON.stringify(cobEfi?.infoAdicionais))
  r = await chamar('GET', `/api/admin/rede/dinheiro/cobrancas/${c1.id}`, ADM)
  ck('admin vê a cob com o QR', r.body.data?.qr?.startsWith('data:image/png') && r.body.data.copiaCola === c1.copia_cola, msg(r))
  await efi('/_pagar', { txid: c1.txid })
  ck('Pix pago: webhook → consulta → pedido pago', (await esperar(() => statusPedido(p1), (s) => s === 'pago', 8000)) === 'pago')
  const c1b = await cobDe(p1)
  ck('cob paga com e2e e valor', c1b.status === 'paga' && !!c1b.e2e && c1b.pago_valor_centavos === 2990 && c1b.pagador_doc_mascarado === '***.456.789-**', JSON.stringify(c1b))
  const ped1 = await um(`SELECT p.*, a.origin, a.modality, a.payment_status, a.price, a.pix_txid, pa.full_name AS paciente, pa.plat_pessoa_id
                          FROM tele_pedidos p JOIN appointments a ON a.id = p.appointment_id JOIN patients pa ON pa.id = p.patient_id WHERE p.id = $1`, [p1])
  ck('consulta do bula na agenda do médico, paga por Pix', ped1.origin === 'bula' && ped1.modality === 'tele_assincrona' && ped1.payment_status === 'paid' && Number(ped1.price) === 25 && ped1.pix_txid === c1.txid)
  ck('paciente criado na clínica, ligado à pessoa', !!ped1.plat_pessoa_id && ped1.paciente.startsWith('Paciente Teste'))
  ck('crédito previsto do médico', (await repasseDe(p1))?.status === 'previsto')
  const evs = await um(`SELECT count(*) FILTER (WHERE processado_em IS NOT NULL) AS ok, count(*) AS n FROM efi_eventos WHERE payload::text LIKE $1`, [`%${c1.txid}%`])
  ck('o aviso da Efí ficou gravado e processado', Number(evs.n) >= 1 && Number(evs.ok) === Number(evs.n), JSON.stringify(evs))

  console.log('\n[4] Concluído → crédito liberado → envio ao médico')
  await concluir(p1, A.medico)
  ck('crédito liberado', (await repasseDe(p1)).status === 'liberado')
  await dorme(2500)
  ck('envio automático desligado: o crédito espera', (await repasseDe(p1)).status === 'liberado')
  r = await chamar('POST', '/api/admin/rede/dinheiro/pagamentos', ADM, { medicoId: A.medico, motivo: '' })
  ck('envio do admin sem motivo', r.status === 422, msg(r))
  r = await chamar('POST', '/api/admin/rede/dinheiro/pagamentos', ADM, { medicoId: A.medico, motivo: 'Primeiro repasse do piloto' })
  ck('admin manda o honorário agora', r.status === 201 && r.body.data.valorCentavos === 2500 && ['em_processamento', 'realizado'].includes(r.body.data.status), msg(r))
  const pg1 = r.body.data?.id
  const pg1b = await esperar(() => um(`SELECT * FROM tele_pagamentos WHERE id = $1`, [pg1]), (p) => p.status === 'realizado')
  ck('consulta confirma: realizado, nome do recebedor confere', pg1b.status === 'realizado' && pg1b.nome_confere === true && !!pg1b.e2e, JSON.stringify(pg1b && { s: pg1b.status, n: pg1b.nome_confere }))
  ck('crédito pago', (await repasseDe(p1)).status === 'pago')
  est = await efi('/_estado')
  const env1 = est.envios[pg1b.id_envio]
  ck('na Efí: R$ 25,00 para a chave CPF do médico', env1?.valor === '25.00' && env1.chave === A.cpf)
  r = await chamar('GET', '/api/rede/recebimentos', A.token)
  ck('o médico vê o crédito pago e o envio', r.status === 200 && r.body.data.pagoMesCentavos === 2500 && r.body.data.envios[0]?.status === 'realizado' && r.body.data.creditos[0]?.status === 'pago', msg(r))

  console.log('\n[5] Conferência e envio automático')
  r = await chamar('POST', '/api/admin/rede/dinheiro/conciliacoes', ADM, {})
  ck('conferência fecha (saldo cobre o que é de terceiros)', r.status === 201 && r.body.data.ok === true && r.body.data.saldoCentavos != null, msg(r))
  r = await chamar('PATCH', '/api/admin/rede/dinheiro/config', ADM, { envioAutomatico: true, tetoEnvioCentavos: 10 })
  ck('teto fora do limite', r.status === 422, msg(r))
  r = await chamar('PATCH', '/api/admin/rede/dinheiro/config', ADM, { envioAutomatico: true })
  ck('liga o envio automático', r.status === 200 && r.body.data.config.envioAutomatico === true, msg(r))
  const p2 = await pedidoAceito(A.medico, 'video')
  const c2 = await esperar(() => cobDe(p2), (c) => c?.status === 'ativa')
  await efi('/_pagar', { txid: c2.txid, semWebhook: true })
  ck('sem webhook, o varredor acha o Pix pela consulta (a cada 15 s)', (await esperar(() => statusPedido(p2), (s) => s === 'pago', 25000)) === 'pago')
  await concluir(p2, A.medico)
  const r2 = await esperar(() => repasseDe(p2), (x) => x.status === 'pago', 10000)
  ck('imediato: concluiu, o varredor envia e paga sozinho', r2.status === 'pago', r2.status)
  ck('envio automático registrado como automático', (await um(`SELECT origem FROM tele_pagamentos WHERE id = $1`, [r2.pagamento_id])).origem === 'automatico')

  console.log('\n[6] Tetos e modo semanal')
  await chamar('PATCH', '/api/admin/rede/dinheiro/config', ADM, { envioAutomatico: false, tetoEnvioCentavos: 1000 })
  const p3 = await pedidoAceito(A.medico)
  await efi('/_pagar', { txid: (await esperar(() => cobDe(p3), (c) => c?.status === 'ativa')).txid })
  await esperar(() => statusPedido(p3), (s) => s === 'pago')
  await concluir(p3, A.medico)
  r = await chamar('POST', '/api/admin/rede/dinheiro/pagamentos', ADM, { medicoId: A.medico, motivo: 'Tentativa acima do teto' })
  ck('crédito acima do teto por envio não sai', r.status === 409 && r.body.code === 'TETO_ENVIO', msg(r))
  await chamar('PATCH', '/api/admin/rede/dinheiro/config', ADM, { tetoEnvioCentavos: 50000, tetoMedicoDiaCentavos: 5000 })
  r = await chamar('POST', '/api/admin/rede/dinheiro/pagamentos', ADM, { medicoId: A.medico, motivo: 'Tentativa acima do teto do dia' })
  ck('passa do teto por médico por dia (25 + 32 já enviados + 25)', r.status === 409 && r.body.code === 'TETO_MEDICO_DIA', msg(r))
  await chamar('PATCH', '/api/admin/rede/dinheiro/config', ADM, { tetoMedicoDiaCentavos: 100000 })
  r = await chamar('PATCH', `/api/admin/rede/dinheiro/medicos/${A.medico}/modo`, ADM, { modo: 'semanal' })
  ck('modo do médico: semanal', r.status === 200 && r.body.data.find((m: any) => m.medicoId === A.medico)?.modoEfetivo === 'semanal', msg(r))
  await chamar('PATCH', '/api/admin/rede/dinheiro/config', ADM, { envioAutomatico: true, diaSemana: (new Date().getUTCDay() + 3) % 7 })
  await dorme(2500)
  ck('semanal fora do dia: o automático não envia', (await repasseDe(p3)).status === 'liberado')
  await chamar('PATCH', `/api/admin/rede/dinheiro/medicos/${A.medico}/modo`, ADM, { modo: null })
  ck('de volta ao padrão (imediato): envia', (await esperar(() => repasseDe(p3), (x) => x.status === 'pago', 10000)).status === 'pago')
  await chamar('PATCH', '/api/admin/rede/dinheiro/config', ADM, { envioAutomatico: false })

  console.log('\n[7] Envio incerto, não encontrado e repetido com o mesmo id')
  const p4 = await pedidoAceito(A.medico)
  await efi('/_pagar', { txid: (await esperar(() => cobDe(p4), (c) => c?.status === 'ativa')).txid })
  await esperar(() => statusPedido(p4), (s) => s === 'pago')
  await concluir(p4, A.medico)
  await efi('/_falhar', { rota: 'envio', vezes: 1 })
  r = await chamar('POST', '/api/admin/rede/dinheiro/pagamentos', ADM, { medicoId: A.medico, motivo: 'Envio com a Efí instável' })
  ck('Efí com 500: incerto', r.status === 201 && r.body.data.status === 'incerto', msg(r))
  const pg4 = r.body.data.id
  const id4 = r.body.data.idEnvio
  await dorme(1500)
  ck('consulta 404 antes de 2 min: continua incerto', (await um(`SELECT status FROM tele_pagamentos WHERE id = $1`, [pg4])).status === 'incerto')
  await q(`UPDATE tele_pagamentos SET enviado_em = now() - interval '3 minutes', ultima_consulta_em = NULL WHERE id = $1`, [pg4])
  const pg4b = await esperar(() => um(`SELECT * FROM tele_pagamentos WHERE id = $1`, [pg4]), (p) => p.status === 'realizado', 10000)
  ck('404 depois de 2 min → não encontrado → reenvio com o MESMO id → realizado', pg4b.status === 'realizado' && pg4b.id_envio === id4 && pg4b.tentativas === 2, JSON.stringify({ s: pg4b.status, t: pg4b.tentativas }))
  ck('um envio só na Efí', Object.keys((await efi('/_estado')).envios).filter((k) => k === id4).length === 1)

  console.log('\n[8] Não atendido → devolução')
  const p5 = await pedidoAceito(A.medico)
  const c5 = await esperar(() => cobDe(p5), (c) => c?.status === 'ativa')
  await efi('/_pagar', { txid: c5.txid })
  await esperar(() => statusPedido(p5), (s) => s === 'pago')
  const saldoAntes = (await efi('/_estado')).saldo
  await como('admin', 1, 'Médico não iniciou o atendimento', `UPDATE tele_pedidos SET status = 'nao_atendido' WHERE id = $1`, [p5])
  const d5 = await esperar(() => um(`SELECT * FROM tele_devolucoes WHERE pedido_id = $1`, [p5]), (d) => d?.status === 'devolvido', 10000)
  ck('o varredor devolve o Pix inteiro', d5?.status === 'devolvido' && d5.valor_centavos === 2990 && !!d5.rtr_id, JSON.stringify(d5 && { s: d5.status, e: d5.erro }))
  ck('e o dinheiro saiu da conta', (await efi('/_estado')).saldo === saldoAntes - 2990)
  ck('crédito do médico cancelado', (await repasseDe(p5)).status === 'cancelado')

  console.log('\n[9] Prazo do Pix')
  const p6 = await pedidoAceito(A.medico, 'escrita', 4)
  await esperar(() => cobDe(p6), (c) => c?.status === 'ativa', 3000).catch(() => null)
  // Sem cob (o varredor só cria com mais de 60 s de prazo): passa do prazo e encerra.
  ck('prazo curto vencido sem cob: sem pagamento', (await esperar(() => statusPedido(p6), (s) => s === 'sem_pagamento', 10000)) === 'sem_pagamento')
  const p7 = await pedidoAceito(A.medico, 'escrita', 600)
  const c7 = await esperar(() => cobDe(p7), (c) => c?.status === 'ativa')
  await efi('/_pagar', { txid: c7.txid, semWebhook: true })
  await q(`UPDATE tele_cobrancas SET ultima_consulta_em = now() + interval '1 hour' WHERE id = $1`, [c7.id])
  // Força o vencimento: prazo do pedido e da cob no passado (só no teste).
  await q(`ALTER TABLE tele_cobrancas DISABLE TRIGGER tele_cobrancas_guarda`)
  await q(`UPDATE tele_cobrancas SET expira_em = now() - interval '1 second' WHERE id = $1`, [c7.id])
  await q(`ALTER TABLE tele_cobrancas ENABLE TRIGGER tele_cobrancas_guarda`)
  ck('Pix do último segundo: a remoção falha, a consulta acha o pagamento e o pedido vira pago', (await esperar(() => statusPedido(p7), (s) => s !== 'aceito', 10000)) === 'pago')
  const p8 = await pedidoAceito(A.medico, 'escrita', 600)
  const c8 = await esperar(() => cobDe(p8), (c) => c?.status === 'ativa')
  await q(`ALTER TABLE tele_cobrancas DISABLE TRIGGER tele_cobrancas_guarda`)
  await q(`UPDATE tele_cobrancas SET expira_em = now() - interval '1 second' WHERE id = $1`, [c8.id])
  await q(`ALTER TABLE tele_cobrancas ENABLE TRIGGER tele_cobrancas_guarda`)
  await q(`ALTER TABLE tele_pedidos DISABLE TRIGGER tele_pedidos_guarda`)
  await q(`UPDATE tele_pedidos SET pagamento_expira_em = now() - interval '1 second' WHERE id = $1`, [p8])
  await q(`ALTER TABLE tele_pedidos ENABLE TRIGGER tele_pedidos_guarda`)
  ck('cob vencida sem Pix: removida na Efí e pedido sem pagamento', (await esperar(() => statusPedido(p8), (s) => s === 'sem_pagamento', 10000)) === 'sem_pagamento')
  ck('na Efí a cob ficou removida', (await efi('/_estado')).cobs[c8.txid]?.status === 'REMOVIDA_PELO_USUARIO_RECEBEDOR')

  console.log('\n[10] Teste com centavos (o portão de produção)')
  r = await chamar('POST', '/api/admin/rede/dinheiro/teste/cobranca', ADM, {})
  ck('cob de teste de R$ 0,01 com QR', r.status === 201 && r.body.data.valorCentavos === 1 && r.body.data.teste && r.body.data.qr?.startsWith('data:image'), msg(r))
  const ct = r.body.data
  await efi('/_pagar', { txid: ct.txid })
  const ct2 = await esperar(() => um(`SELECT * FROM tele_cobrancas WHERE id = $1`, [ct.id]), (c) => c.status === 'paga', 8000)
  ck('o admin pagou: paga', ct2.status === 'paga')
  r = await chamar('POST', `/api/admin/rede/dinheiro/cobrancas/${ct.id}/devolver`, ADM, { detalhe: 'Teste do portão da etapa 3' })
  ck('devolução de teste', r.status === 201, msg(r))
  const dt = await esperar(() => um(`SELECT * FROM tele_devolucoes WHERE cobranca_id = $1`, [ct.id]), (d) => d.status === 'devolvido', 8000)
  ck('devolvido', dt.status === 'devolvido' && dt.motivo === 'teste')
  r = await chamar('POST', '/api/admin/rede/dinheiro/teste/credito', ADM, { medicoId: A.medico })
  ck('crédito de teste de R$ 0,01 enviado ao médico', r.status === 201 && r.body.data.valorCentavos === 1, msg(r))
  const pt = await esperar(() => um(`SELECT * FROM tele_pagamentos WHERE id = $1`, [r.body.data.id]), (p) => p.status === 'realizado', 8000)
  ck('realizado', pt.status === 'realizado')

  console.log('\n[11] Ajustes, conferência que não fecha e cob que a Efí não recebeu')
  r = await chamar('POST', '/api/admin/rede/dinheiro/ajustes', ADM, { medicoId: A.medico, valorCentavos: 1500, motivo: 'Bônus do piloto' })
  ck('ajuste criado', r.status === 201 && r.body.data[0].valorCentavos === 1500, msg(r))
  r = await chamar('POST', `/api/admin/rede/dinheiro/ajustes/${r.body.data[0].id}/cancelar`, ADM, {})
  ck('e cancelado', r.status === 200 && r.body.data[0].status === 'cancelado', msg(r))
  await efi('/_saldo', { centavos: 0 })
  const p9 = await pedidoAceito(A.medico)
  await efi('/_pagar', { txid: (await esperar(() => cobDe(p9), (c) => c?.status === 'ativa')).txid })
  await esperar(() => statusPedido(p9), (s) => s === 'pago')
  await efi('/_saldo', { centavos: 100 })
  r = await chamar('POST', '/api/admin/rede/dinheiro/conciliacoes', ADM, {})
  ck('saldo menor que o retido: não fecha', r.body.data?.ok === false && r.body.data.retidoCentavos >= 2500, msg(r))
  r = await chamar('GET', '/api/admin/rede/dinheiro', ADM)
  ck('alerta no resumo', r.body.data.alertas.some((a: any) => a.tipo === 'conferencia'), JSON.stringify(r.body.data.alertas))
  await chamar('PATCH', '/api/admin/rede/dinheiro/config', ADM, { envioAutomatico: true })
  await concluir(p9, A.medico)
  await dorme(2500)
  ck('com a conferência aberta, o automático não envia', (await repasseDe(p9)).status === 'liberado')
  await chamar('PATCH', '/api/admin/rede/dinheiro/config', ADM, { envioAutomatico: false })
  await efi('/_saldo', { centavos: 100_000 })
  await efi('/_falhar', { rota: 'cob', vezes: 1 })
  const p10 = await pedidoAceito(A.medico)
  const c10 = await esperar(() => cobDe(p10), (c) => !!c)
  ck('Efí com 500 na criação: cob fica criando', c10.status === 'criando', c10.status)
  await q(`ALTER TABLE tele_cobrancas DISABLE TRIGGER tele_cobrancas_guarda`)
  await q(`UPDATE tele_cobrancas SET criada_em = criada_em - interval '1 minute' WHERE id = $1`, [c10.id])
  await q(`ALTER TABLE tele_cobrancas ENABLE TRIGGER tele_cobrancas_guarda`)
  ck('a consulta não acha: falhou, e não é refeita sozinha', (await esperar(() => cobDe(p10), (c) => c.status === 'falhou', 8000)).status === 'falhou')
  await dorme(2000)
  ck('uma cob só', Number((await um(`SELECT count(*) AS n FROM tele_cobrancas WHERE pedido_id = $1`, [p10])).n) === 1)

  console.log('\n[12] Telas de listagem')
  for (const rota of ['cobrancas', 'devolucoes', 'creditos', 'pagamentos', 'ajustes', 'conciliacoes', 'webhook']) {
    r = await chamar('GET', `/api/admin/rede/dinheiro/${rota}`, ADM)
    ck(`GET ${rota}`, r.status === 200 && r.body.data != null, msg(r))
  }
  r = await chamar('GET', '/api/admin/rede/dinheiro/cobrancas', A.token)
  ck('médico não abre o dinheiro do admin', r.status === 403, msg(r))

  console.log(`\n${total - falhas} de ${total} verificações passaram.`)
  await pool.end()
  process.exit(falhas ? 1 : 0)
}

main().catch(async (e) => {
  console.error('\nERRO fora de verificação:', e)
  await pool.end().catch(() => {})
  process.exit(3)
})
