/**
 * Portão da etapa 3 (dinheiro) no banco: as travas da 0043.
 *   DB_DATABASE=medbula_teste npx tsx scripts/testar_dinheiro.ts
 * SÓ EM BANCO DESCARTÁVEL (nome terminado em _teste, _test ou _eN).
 */
import pg from 'pg'

const banco = process.env.DB_DATABASE || ''
if (!/(_teste|_test|_e\d+)$/.test(banco)) {
  console.error(`Banco "${banco}" não parece descartável. Use um nome terminado em _teste.`)
  process.exit(2)
}

const pool = new pg.Pool({
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 5432),
  user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD || undefined,
  database: banco,
  max: 8,
})

let falhas = 0
let total = 0
function ck(nome: string, ok: boolean, extra = '') {
  total++
  console.log((ok ? '  OK    ' : '  FALHA ') + nome + (extra ? ` -> ${extra}` : ''))
  if (!ok) falhas++
}
/** A operação tem de ser recusada pelo banco, com mensagem que case com `padrao`. */
async function recusa(nome: string, padrao: RegExp, fn: () => Promise<unknown>) {
  try {
    await fn()
    ck(nome, false, 'o banco aceitou')
  } catch (e: any) {
    const msg = String(e?.message || e) + ' ' + String(e?.constraint || '')
    ck(nome, padrao.test(msg), padrao.test(msg) ? '' : msg)
  }
}
const q = (sql: string, params: unknown[] = []) => pool.query(sql, params)
const um = async (sql: string, params: unknown[] = []) => (await q(sql, params)).rows[0]
const dorme = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Roda um comando dizendo ao banco quem está agindo (como a aplicação faz). */
async function como(ator: string, atorId: number | null, motivo: string | null, sql: string, params: unknown[] = []) {
  const c = await pool.connect()
  try {
    await c.query('BEGIN')
    await c.query(
      `SELECT set_config('tele.ator_tipo', $1, true), set_config('tele.ator_id', $2, true), set_config('tele.motivo', $3, true)`,
      [ator, atorId == null ? '' : String(atorId), motivo ?? '']
    )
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

// ------------------------------------------------------------------ fábrica
const SEMENTE = Date.now() % 100000
let n = 0
const prox = () => ++n
let ADMIN = 0

async function clinica(plan: 'consultorio' | 'clinica' | 'portal' = 'consultorio') {
  return (await um(`INSERT INTO clinics (name, plan, created_at) VALUES ($1, $2, now()) RETURNING id`, [`Clínica ${SEMENTE}-${prox()}`, plan])).id as number
}
function cpfDe(i: number) {
  return String(10000000000 + SEMENTE * 1000 + i).slice(0, 11)
}
async function usuarioMedico(clinicId: number, opts: { verificado?: boolean; role?: string } = {}) {
  const i = prox()
  const u = await um(
    `INSERT INTO users (clinic_id, full_name, email, password, role, cpf, crm, crm_uf, created_at)
     VALUES ($1, $2, $3, 'x', $4, $5, $6, 'MG', now()) RETURNING id, cpf`,
    [clinicId, `Médico ${i}`, `med${SEMENTE}-${i}@teste.local`, opts.role ?? 'doctor', cpfDe(i), String(100000 + i)]
  )
  if (opts.verificado !== false && (opts.role ?? 'doctor') === 'doctor') {
    await q(`UPDATE users SET crm_verificado_em = now(), crm_verificado_por = $2, crm_verificacao_fonte = 'manual' WHERE id = $1`, [u.id, ADMIN])
  }
  return { id: u.id as number, cpf: u.cpf as string }
}
async function redeMedico(userId: number, clinicId: number, mod: { video?: boolean; escrita?: boolean } = {}) {
  return (
    await um(
      `INSERT INTO tele_medicos (user_id, clinic_id, aceita_video, aceita_escrita, termos_versao, termos_aceitos_em)
       VALUES ($1, $2, $3, $4, 'v1', now()) RETURNING id`,
      [userId, clinicId, mod.video ?? true, mod.escrita ?? true]
    )
  ).id as number
}
async function novaChave(medicoId: number, tipo: string, chave: string) {
  return (await um(`INSERT INTO tele_medico_chaves (medico_id, chave, tipo) VALUES ($1, $2, $3) RETURNING id`, [medicoId, chave, tipo])).id as number
}
/** Pix de conferência realizado (0042): a chave só é validada com o e2e dele. */
async function pixDeConferencia(chaveId: number) {
  const e2e = `E${SEMENTE}${prox()}`.padEnd(32, '0')
  const v = await um(
    `INSERT INTO tele_chave_validacoes (chave_id, medico_id, id_envio)
     SELECT id, medico_id, $2 FROM tele_medico_chaves WHERE id = $1 RETURNING id`,
    [chaveId, `mbvteste${SEMENTE}x${prox()}`]
  )
  await q(`UPDATE tele_chave_validacoes SET status = 'realizado', e2e = $2, concluido_em = now() WHERE id = $1`, [v.id, e2e])
  return e2e
}
async function validaChave(chaveId: number) {
  const e2e = await pixDeConferencia(chaveId)
  return um(
    `UPDATE tele_medico_chaves SET validada_em = now(), validacao_e2e = $2, titular_doc_mascarado = '***.111.222-**'
      WHERE id = $1 RETURNING validada_em, vigente_desde`,
    [chaveId, e2e]
  )
}
/** Leva o médico até ativo pelas passagens da 0042: cadastro > análise > aprovado; pausado > reativado. */
async function ativa(medicoId: number) {
  const st = (await um(`SELECT status FROM tele_medicos WHERE id = $1`, [medicoId])).status
  if (st === 'cadastro') {
    await como('medico', null, null, `UPDATE tele_medicos SET status = 'em_analise' WHERE id = $1`, [medicoId])
  }
  if (st === 'pausado') {
    await como('admin', ADMIN, 'Reativado no teste', `UPDATE tele_medicos SET status = 'ativo' WHERE id = $1`, [medicoId])
    return
  }
  await como('admin', ADMIN, null, `UPDATE tele_medicos SET status = 'ativo', aprovado_em = now(), aprovado_por = $2 WHERE id = $1`, [medicoId, ADMIN])
}
/** Médico pronto para receber oferta. */
async function medicoAtivo(plan: 'consultorio' | 'portal' = 'consultorio', mod: { video?: boolean; escrita?: boolean } = {}) {
  const clinic = await clinica(plan)
  const user = await usuarioMedico(clinic)
  const medico = await redeMedico(user.id, clinic, mod)
  const chave = await novaChave(medico, 'cpf', user.cpf)
  await validaChave(chave)
  await ativa(medico)
  return { clinic, user: user.id, medico, chave, cpf: user.cpf }
}

async function conta(comCpf = true) {
  const i = prox()
  const celular = `55319${String(10000000 + ((SEMENTE * 97 + i) % 89999999)).padStart(8, '0')}`
  const c = (await um(`INSERT INTO plat_contas (celular, verificado_em) VALUES ($1, now()) RETURNING id`, [celular])).id as number
  const titular = (
    await um(
      `INSERT INTO plat_pessoas (conta_id, titular, nome, nascimento, sexo, cpf) VALUES ($1, true, $2, '1985-03-10', 'F', $3) RETURNING id`,
      [c, `Paciente ${i}`, comCpf ? cpfDe(i) : null]
    )
  ).id as number
  return { conta: c, titular }
}
async function rascunho(contaId: number, pessoaId: number, modalidade: 'video' | 'escrita') {
  return (
    await um(
      `INSERT INTO tele_pedidos (codigo, conta_id, pessoa_id, modalidade, queixa, preco_id, honorario_centavos, taxa_centavos, total_centavos)
       SELECT $1, $2, $3, $4::text, 'Dor de garganta há três dias, sem febre.', p.id, p.honorario_centavos, p.taxa_centavos,
              p.honorario_centavos + p.taxa_centavos
         FROM tele_precos p WHERE p.id = tele_preco_vigente($4::text)
       RETURNING id`,
      [`p${SEMENTE}x${prox()}`, contaId, pessoaId, modalidade]
    )
  ).id as number
}
async function consente(pedido: number) {
  for (const tipo of ['telemedicina', 'dados_saude', 'ausencia']) {
    await q(`INSERT INTO tele_consentimentos (pedido_id, tipo, versao) VALUES ($1, $2, 'v1')`, [pedido, tipo])
  }
}
const envia = (pedido: number, seg = 120) =>
  como('paciente', null, null, `UPDATE tele_pedidos SET status = 'aberto', oferta_expira_em = now() + make_interval(secs => $2) WHERE id = $1`, [pedido, seg])
async function oferta(pedido: number, medicos: number[]) {
  for (const m of medicos) await q(`INSERT INTO tele_ofertas (pedido_id, medico_id) VALUES ($1, $2)`, [pedido, m])
}
/** O UPDATE de aceite como a aplicação fará: condicional, com o prazo dentro do WHERE. */
const SQL_ACEITE = `UPDATE tele_pedidos
                       SET status = 'aceito', medico_id = $2, pagamento_expira_em = now() + make_interval(secs => $3)
                     WHERE id = $1 AND status = 'aberto' AND oferta_expira_em > now()
                    RETURNING id`
const aceita = async (pedido: number, medico: number, pagSeg = 900) =>
  (await como('medico', medico, null, SQL_ACEITE, [pedido, medico, pagSeg])).rowCount as number

/** Pedido aberto e ofertado, pronto para aceite. */
async function pedidoAberto(modalidade: 'video' | 'escrita', medicos: number[], seg = 120) {
  const c = await conta()
  const p = await rascunho(c.conta, c.titular, modalidade)
  await consente(p)
  await envia(p, seg)
  await oferta(p, medicos)
  return { pedido: p, ...c }
}
/** Cria paciente e consulta na clínica do médico e marca o pedido como pago. */
/** Cobrança do pedido aceito, criada, ativada e paga (como a Efí confirmaria). */
async function cobrancaPaga(pedido: number) {
  const txid = `tx${SEMENTE}${prox()}`.padEnd(30, '0')
  const c = await um(
    `INSERT INTO tele_cobrancas (pedido_id, txid, valor_centavos, honorario_centavos, taxa_centavos, expira_em)
     SELECT id, $2, total_centavos, honorario_centavos, taxa_centavos, pagamento_expira_em FROM tele_pedidos WHERE id = $1
     RETURNING id, valor_centavos`,
    [pedido, txid]
  )
  await q(`UPDATE tele_cobrancas SET status = 'ativa', copia_cola = '00020126pix' WHERE id = $1`, [c.id])
  await q(
    `UPDATE tele_cobrancas SET status = 'paga', e2e = $2, pago_valor_centavos = valor_centavos, paga_em = now() WHERE id = $1`,
    [c.id, `E${SEMENTE}c${prox()}`.padEnd(32, '0')]
  )
  return c.id as number
}
async function paga(pedido: number, sufixo = '') {
  const p = await um(
    `SELECT p.pessoa_id, p.clinic_id, p.modalidade, m.user_id, pe.nome
       FROM tele_pedidos p JOIN tele_medicos m ON m.id = p.medico_id JOIN plat_pessoas pe ON pe.id = p.pessoa_id
      WHERE p.id = $1`,
    [pedido]
  )
  let pac = await um(`SELECT id FROM patients WHERE clinic_id = $1 AND plat_pessoa_id = $2`, [p.clinic_id, p.pessoa_id])
  if (!pac) {
    pac = await um(`INSERT INTO patients (clinic_id, full_name, plat_pessoa_id, created_at) VALUES ($1, $2, $3, now()) RETURNING id`, [p.clinic_id, p.nome, p.pessoa_id])
  }
  const cons = await um(
    `INSERT INTO appointments (clinic_id, doctor_id, patient_id, scheduled_at, modality, origin, external_ref, created_at)
     VALUES ($1, $2, $3, now(), $4, 'bula', $5, now()) RETURNING id`,
    [p.clinic_id, p.user_id, pac.id, p.modalidade === 'video' ? 'tele_on_demand' : 'tele_assincrona', `pedido:${pedido}${sufixo}`]
  )
  // 0043: pedido só vira pago com a cobrança paga no valor dele.
  const cob = await um(`SELECT id, status FROM tele_cobrancas WHERE pedido_id = $1 AND status IN ('criando', 'ativa', 'paga')`, [pedido])
  if (!cob) await cobrancaPaga(pedido)
  await como('efi', null, null, `UPDATE tele_pedidos SET status = 'pago', patient_id = $2, appointment_id = $3 WHERE id = $1`, [pedido, pac.id, cons.id])
  return { paciente: pac.id as number, consulta: cons.id as number, clinic: p.clinic_id as number, medicoUser: p.user_id as number }
}
const inicia = (pedido: number, medico: number) => como('medico', medico, null, `UPDATE tele_pedidos SET status = 'em_atendimento' WHERE id = $1`, [pedido])
async function fechaProntuario(pedido: number) {
  const p = await um(`SELECT clinic_id, patient_id, appointment_id, (SELECT user_id FROM tele_medicos WHERE id = medico_id) AS doc FROM tele_pedidos WHERE id = $1`, [pedido])
  await q(
    `INSERT INTO medical_records (clinic_id, patient_id, doctor_id, appointment_id, subjective, created_at) VALUES ($1, $2, $3, $4, 'Relato registrado.', now())`,
    [p.clinic_id, p.patient_id, p.doc, p.appointment_id]
  )
  await q(`UPDATE appointments SET status = 'in_progress' WHERE id = $1`, [p.appointment_id])
  await q(`UPDATE appointments SET status = 'completed' WHERE id = $1`, [p.appointment_id])
}


// -------------------------------------------------------------------- testes
const txidNovo = () => `tx${SEMENTE}${prox()}`.padEnd(32, '0')
const e2eNovo = () => `E${SEMENTE}d${prox()}`.padEnd(32, '0')
async function cobrancaAtiva(pedido: number) {
  const c = await um(
    `INSERT INTO tele_cobrancas (pedido_id, txid, valor_centavos, honorario_centavos, taxa_centavos, expira_em)
     SELECT id, $2, total_centavos, honorario_centavos, taxa_centavos, pagamento_expira_em FROM tele_pedidos WHERE id = $1
     RETURNING id`,
    [pedido, txidNovo()]
  )
  await q(`UPDATE tele_cobrancas SET status = 'ativa', copia_cola = '00020126pix' WHERE id = $1`, [c.id])
  return c.id as number
}
const pagarCob = (id: number, valor?: number) =>
  q(
    `UPDATE tele_cobrancas SET status = 'paga', e2e = $2, pago_valor_centavos = coalesce($3, valor_centavos), paga_em = now() WHERE id = $1`,
    [id, e2eNovo(), valor ?? null]
  )
/** Pedido pago e concluído: crédito liberado do médico. */
async function pedidoConcluido(m: { medico: number }, modalidade: 'video' | 'escrita' = 'escrita') {
  const { pedido } = await pedidoAberto(modalidade, [m.medico])
  await aceita(pedido, m.medico)
  await paga(pedido)
  await inicia(pedido, m.medico)
  await fechaProntuario(pedido)
  await como('medico', m.medico, null, `UPDATE tele_pedidos SET status = 'concluido', desfecho = 'resolvido' WHERE id = $1`, [pedido])
  return pedido
}
const repasse = (pedido: number) => um(`SELECT * FROM tele_repasses WHERE pedido_id = $1`, [pedido])
/** Envio criado com os créditos dados, numa transação só (como a aplicação fará). */
async function envio(medico: number, repasses: number[], ajustes: number[] = [], valorForcado?: number) {
  const c = await pool.connect()
  try {
    await c.query('BEGIN')
    const soma =
      Number((await c.query(`SELECT coalesce(sum(valor_centavos), 0) AS s FROM tele_repasses WHERE id = ANY($1)`, [repasses])).rows[0].s) +
      Number((await c.query(`SELECT coalesce(sum(valor_centavos), 0) AS s FROM tele_ajustes WHERE id = ANY($1)`, [ajustes])).rows[0].s)
    const ch = (await c.query(`SELECT id, chave, tipo FROM tele_medico_chaves WHERE id = tele_chave_vigente($1)`, [medico])).rows[0]
    const pg1 = (
      await c.query(
        `INSERT INTO tele_pagamentos (medico_id, chave_id, chave, chave_tipo, valor_centavos, id_envio, origem)
         VALUES ($1, $2, $3, $4, $5, $6, 'automatico') RETURNING id`,
        [medico, ch?.id ?? null, ch?.chave ?? 'x', ch?.tipo ?? 'cpf', valorForcado ?? soma, `mbp${SEMENTE}x${prox()}`]
      )
    ).rows[0]
    if (repasses.length) await c.query(`UPDATE tele_repasses SET status = 'em_pagamento', pagamento_id = $2 WHERE id = ANY($1)`, [repasses, pg1.id])
    if (ajustes.length) await c.query(`UPDATE tele_ajustes SET status = 'em_pagamento', pagamento_id = $2 WHERE id = ANY($1)`, [ajustes, pg1.id])
    await c.query('COMMIT')
    return pg1.id as number
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {})
    throw e
  } finally {
    c.release()
  }
}

async function main() {
  ADMIN = (
    await um(`INSERT INTO users (full_name, email, password, role, created_at) VALUES ('Admin teste', $1, 'x', 'super_admin', now()) RETURNING id`, [`admin${SEMENTE}-${prox()}@teste.local`])
  ).id
  await q(`INSERT INTO tele_precos (modalidade, honorario_centavos, taxa_centavos, criado_por) VALUES ('video', 3200, 790, $1), ('escrita', 2500, 490, $1)`, [ADMIN])
  const A = await medicoAtivo('portal')
  const B = await medicoAtivo('consultorio')

  console.log('\n[1] Cobrança')
  const p1 = await pedidoAberto('escrita', [A.medico])
  await recusa('cobrar pedido que não foi aceito', /só se cobra pedido aceito/, () => cobrancaAtiva(p1.pedido))
  await aceita(p1.pedido, A.medico)
  await recusa('cobrança com valor diferente do congelado', /valor tem de ser o congelado/, () =>
    q(`INSERT INTO tele_cobrancas (pedido_id, txid, valor_centavos, honorario_centavos, taxa_centavos, expira_em)
       VALUES ($1, $2, 1000, 900, 100, now() + interval '15 minutes')`, [p1.pedido, `tx${SEMENTE}zz`.padEnd(30, '0')]))
  await recusa('txid fora do formato', /tele_cobrancas_txid_chk/, () =>
    q(`INSERT INTO tele_cobrancas (pedido_id, txid, valor_centavos, honorario_centavos, taxa_centavos, expira_em)
       SELECT id, 'curto', total_centavos, honorario_centavos, taxa_centavos, now() FROM tele_pedidos WHERE id = $1`, [p1.pedido]))
  const c1 = await um(
    `INSERT INTO tele_cobrancas (pedido_id, txid, valor_centavos, honorario_centavos, taxa_centavos, expira_em)
     SELECT id, $2, total_centavos, honorario_centavos, taxa_centavos, pagamento_expira_em FROM tele_pedidos WHERE id = $1 RETURNING id`,
    [p1.pedido, txidNovo()]
  )
  await recusa('segunda cobrança viva no mesmo pedido', /tele_cobrancas_uma_por_pedido/, () => cobrancaAtiva(p1.pedido))
  await recusa('ativa sem o copia-e-cola', /exige o copia-e-cola/, () => q(`UPDATE tele_cobrancas SET status = 'ativa' WHERE id = $1`, [c1.id]))
  await q(`UPDATE tele_cobrancas SET status = 'ativa', copia_cola = '00020126pix' WHERE id = $1`, [c1.id])
  await recusa('txid não muda', /não mudam/, () => q(`UPDATE tele_cobrancas SET txid = $2 WHERE id = $1`, [c1.id, `tx${SEMENTE}yy`.padEnd(30, '0')]))
  await recusa('paga sem e2e', /tele_cobrancas_paga_chk/, () => q(`UPDATE tele_cobrancas SET status = 'paga' WHERE id = $1`, [c1.id]))
  const pac1 = await um(`INSERT INTO patients (clinic_id, full_name, plat_pessoa_id, created_at) SELECT clinic_id, 'Paciente', pessoa_id, now() FROM tele_pedidos WHERE id = $1 RETURNING id`, [p1.pedido])
  const cons1 = await um(
    `INSERT INTO appointments (clinic_id, doctor_id, patient_id, scheduled_at, modality, origin, external_ref, created_at)
     SELECT p.clinic_id, m.user_id, $2, now(), 'tele_assincrona', 'bula', 'pedido:' || p.id, now() FROM tele_pedidos p JOIN tele_medicos m ON m.id = p.medico_id WHERE p.id = $1 RETURNING id`,
    [p1.pedido, pac1.id]
  )
  await recusa('pedido pago com a cobrança ainda ativa', /pago só com a cobrança paga/, () =>
    como('efi', null, null, `UPDATE tele_pedidos SET status = 'pago', patient_id = $2, appointment_id = $3 WHERE id = $1`, [p1.pedido, pac1.id, cons1.id]))
  await pagarCob(c1.id, 100)
  await recusa('cobrança paga com valor diferente não paga o pedido', /pago só com a cobrança paga/, () =>
    como('efi', null, null, `UPDATE tele_pedidos SET status = 'pago', patient_id = $2, appointment_id = $3 WHERE id = $1`, [p1.pedido, pac1.id, cons1.id]))
  await recusa('e2e não muda', /não muda/, () => q(`UPDATE tele_cobrancas SET e2e = $2 WHERE id = $1`, [c1.id, e2eNovo()]))
  await recusa('cobrança paga não volta', /passagem proibida/, () => q(`UPDATE tele_cobrancas SET status = 'ativa' WHERE id = $1`, [c1.id]))
  await recusa('cobrança não é apagada', /não é apagada/, () => q(`DELETE FROM tele_cobrancas WHERE id = $1`, [c1.id]))
  await recusa('cobrança de teste acima de R$ 1,00', /no máximo R\$ 1,00/, () =>
    q(`INSERT INTO tele_cobrancas (teste, txid, valor_centavos, honorario_centavos, taxa_centavos, expira_em) VALUES (true, $1, 500, 0, 500, now() + interval '1 hour')`, [txidNovo()]))
  await recusa('cobrança sem pedido que não é de teste', /tele_cobrancas_teste_chk/, () =>
    q(`INSERT INTO tele_cobrancas (teste, txid, valor_centavos, honorario_centavos, taxa_centavos, expira_em) VALUES (false, $1, 1, 0, 1, now() + interval '1 hour')`, [txidNovo()]))

  console.log('\n[2] O repasse segue o pedido')
  const p2 = await pedidoAberto('escrita', [A.medico])
  await aceita(p2.pedido, A.medico)
  await recusa('crédito criado à mão antes de pagar', /crédito só de pedido pago/, () =>
    q(`INSERT INTO tele_repasses (pedido_id, medico_id, valor_centavos) VALUES ($1, $2, 2500)`, [p2.pedido, A.medico]))
  await paga(p2.pedido)
  const r2 = await repasse(p2.pedido)
  ck('pedido pago cria o crédito previsto, no honorário, do médico que aceitou', r2?.status === 'previsto' && r2.valor_centavos === 2500 && r2.medico_id === A.medico, JSON.stringify(r2))
  await recusa('segundo crédito do mesmo pedido', /tele_repasses_pedido_unq/, () =>
    q(`INSERT INTO tele_repasses (pedido_id, medico_id, valor_centavos) VALUES ($1, $2, 2500)`, [p2.pedido, A.medico]))
  await recusa('liberar o crédito antes de concluir', /só é liberado com o pedido concluído/, () =>
    q(`UPDATE tele_repasses SET status = 'liberado' WHERE id = $1`, [r2.id]))
  await recusa('crédito não muda de valor', /não mudam/, () => q(`UPDATE tele_repasses SET valor_centavos = 1 WHERE id = $1`, [r2.id]))
  await recusa('crédito não é apagado', /não é apagada/, () => q(`DELETE FROM tele_repasses WHERE id = $1`, [r2.id]))
  await inicia(p2.pedido, A.medico)
  await fechaProntuario(p2.pedido)
  await como('medico', A.medico, null, `UPDATE tele_pedidos SET status = 'concluido', desfecho = 'resolvido' WHERE id = $1`, [p2.pedido])
  ck('pedido concluído libera o crédito', (await repasse(p2.pedido)).status === 'liberado')

  const p3 = await pedidoAberto('escrita', [A.medico])
  await aceita(p3.pedido, A.medico)
  await paga(p3.pedido)
  await como('admin', ADMIN, 'Médico não iniciou no prazo', `UPDATE tele_pedidos SET status = 'nao_atendido' WHERE id = $1`, [p3.pedido])
  const r3 = await repasse(p3.pedido)
  ck('não atendido cancela o crédito, com o motivo', r3.status === 'cancelado' && r3.cancelado_motivo === 'Médico não iniciou no prazo', JSON.stringify(r3))
  const d3 = await um(`SELECT d.*, c.pago_valor_centavos FROM tele_devolucoes d JOIN tele_cobrancas c ON c.id = d.cobranca_id WHERE d.pedido_id = $1`, [p3.pedido])
  ck('e enfileira a devolução do valor pago inteiro', d3?.status === 'pendente' && d3.motivo === 'nao_atendido' && d3.valor_centavos === d3.pago_valor_centavos && d3.valor_centavos === 2990, JSON.stringify(d3))

  console.log('\n[3] Pagou depois do prazo')
  const p4 = await pedidoAberto('escrita', [A.medico])
  await aceita(p4.pedido, A.medico, 1)
  const c4 = await cobrancaAtiva(p4.pedido)
  await dorme(1300)
  await q(`UPDATE tele_cobrancas SET status = 'removida' WHERE id = $1`, [c4])
  await como('sistema', null, null, `UPDATE tele_pedidos SET status = 'sem_pagamento' WHERE id = $1`, [p4.pedido])
  await pagarCob(c4)
  const d4 = await um(`SELECT * FROM tele_devolucoes WHERE cobranca_id = $1`, [c4])
  ck('Pix que chega depois do prazo vira devolução sozinho', d4?.motivo === 'fora_do_prazo' && d4.status === 'pendente' && d4.valor_centavos === 2990, JSON.stringify(d4))
  const p5 = await pedidoAberto('escrita', [A.medico])
  await aceita(p5.pedido, A.medico, 1)
  const c5 = await cobrancaAtiva(p5.pedido)
  await pagarCob(c5)
  await dorme(1300)
  await recusa('não marca sem pagamento quem pagou', /já pagou/, () => como('sistema', null, null, `UPDATE tele_pedidos SET status = 'sem_pagamento' WHERE id = $1`, [p5.pedido]))
  await recusa('nem cancela', /já pagou/, () => como('paciente', null, null, `UPDATE tele_pedidos SET status = 'cancelado' WHERE id = $1`, [p5.pedido]))

  console.log('\n[4] Devolução')
  await recusa('segunda devolução viva da mesma cobrança', /tele_devolucoes_uma_por_cobranca/, () =>
    q(`INSERT INTO tele_devolucoes (cobranca_id, pedido_id, id_devolucao, valor_centavos, motivo) VALUES ($1, $2, $3, 2990, 'nao_atendido')`, [d3.cobranca_id, p3.pedido, `dv${SEMENTE}x${prox()}`]))
  const cobP5 = (await um(`SELECT id FROM tele_cobrancas WHERE pedido_id = $1`, [p5.pedido])).id
  await recusa('devolver pedido que está pago', /não permite devolução/, () =>
    q(`INSERT INTO tele_devolucoes (cobranca_id, pedido_id, id_devolucao, valor_centavos, motivo, criada_por, detalhe) VALUES ($1, $2, $3, 2990, 'admin', $4, 'Pedido do paciente')`, [cobP5, p5.pedido, `dv${SEMENTE}x${prox()}`, ADMIN]))
  await recusa('devolver parte do valor', /valor pago inteiro/, () =>
    q(`INSERT INTO tele_devolucoes (cobranca_id, pedido_id, id_devolucao, valor_centavos, motivo, criada_por, detalhe) VALUES ($1, $2, $3, 100, 'admin', $4, 'Parcial teste')`, [c4, p4.pedido, `dv${SEMENTE}x${prox()}`, ADMIN]))
  await recusa('devolvido sem passar pelo envio', /passagem proibida/, () => q(`UPDATE tele_devolucoes SET status = 'devolvido', rtr_id = 'D1' WHERE id = $1`, [d3.id]))
  await q(`UPDATE tele_devolucoes SET status = 'enviando' WHERE id = $1`, [d3.id])
  await q(`UPDATE tele_devolucoes SET status = 'incerto' WHERE id = $1`, [d3.id])
  await q(`UPDATE tele_devolucoes SET status = 'enviando' WHERE id = $1`, [d3.id])
  ck('reenvio do incerto conta a tentativa (mesmo id)', (await um(`SELECT tentativas, id_devolucao FROM tele_devolucoes WHERE id = $1`, [d3.id])).tentativas === 2)
  await recusa('devolvido sem o identificador do banco', /tele_devolucoes_devolvido_chk/, () => q(`UPDATE tele_devolucoes SET status = 'devolvido' WHERE id = $1`, [d3.id]))
  await q(`UPDATE tele_devolucoes SET status = 'devolvido', rtr_id = $2 WHERE id = $1`, [d3.id, `D${SEMENTE}${prox()}`])
  await recusa('devolução feita não muda', /passagem proibida/, () => q(`UPDATE tele_devolucoes SET status = 'nao_realizado' WHERE id = $1`, [d3.id]))
  await q(`UPDATE tele_devolucoes SET status = 'enviando' WHERE id = $1`, [d4.id])
  await q(`UPDATE tele_devolucoes SET status = 'recusado', erro = 'chave do pagador' WHERE id = $1`, [d4.id])
  await recusa('nova tentativa de admin sem motivo', /tele_devolucoes_admin_chk/, () =>
    q(`INSERT INTO tele_devolucoes (cobranca_id, pedido_id, id_devolucao, valor_centavos, motivo) VALUES ($1, $2, $3, 2990, 'admin')`, [c4, p4.pedido, `dv${SEMENTE}x${prox()}`]))
  await q(`INSERT INTO tele_devolucoes (cobranca_id, pedido_id, id_devolucao, valor_centavos, motivo, criada_por, detalhe) VALUES ($1, $2, $3, 2990, 'admin', $4, 'Tentar de novo depois do recusado')`, [c4, p4.pedido, `dv${SEMENTE}x${prox()}`, ADMIN])
  ck('depois de recusada, o admin abre outra', Number((await um(`SELECT count(*) AS n FROM tele_devolucoes WHERE cobranca_id = $1`, [c4])).n) === 2)
  await recusa('devolução não é apagada', /não é apagada/, () => q(`DELETE FROM tele_devolucoes WHERE id = $1`, [d3.id]))

  console.log('\n[5] Envio ao médico')
  const pA1 = await pedidoConcluido(A)
  const pA2 = await pedidoConcluido(A, 'video')
  const rA1 = (await repasse(pA1)).id
  const rA2 = (await repasse(pA2)).id
  const p6 = await pedidoAberto('escrita', [A.medico])
  await aceita(p6.pedido, A.medico)
  await paga(p6.pedido)
  const r6 = (await repasse(p6.pedido)).id
  await recusa('crédito previsto (não concluído) não entra em envio', /passagem proibida/, () => envio(A.medico, [r6]))
  await recusa('soma dos créditos diferente do valor do envio', /a soma dos créditos/, () => envio(A.medico, [rA1], [], 9999))
  ck('a transação que falhou não deixou nada', (await repasse(pA1)).status === 'liberado' && Number((await um(`SELECT count(*) AS n FROM tele_pagamentos WHERE medico_id = $1`, [A.medico])).n) === 0)
  await recusa('envio para chave que não é a vigente', /chave vigente/, () =>
    q(`INSERT INTO tele_pagamentos (medico_id, chave_id, chave, chave_tipo, valor_centavos, id_envio, origem) VALUES ($1, $2, 'x', 'cpf', 100, $3, 'automatico')`, [A.medico, B.chave, `mbp${SEMENTE}x${prox()}`]))
  await recusa('envio de admin sem motivo', /tele_pagamentos_admin_chk/, async () => {
    const ch = await um(`SELECT id, chave, tipo FROM tele_medico_chaves WHERE id = tele_chave_vigente($1)`, [A.medico])
    await q(`INSERT INTO tele_pagamentos (medico_id, chave_id, chave, chave_tipo, valor_centavos, id_envio, origem, criado_por) VALUES ($1, $2, $3, $4, 100, $5, 'admin', $6)`, [A.medico, ch.id, ch.chave, ch.tipo, `mbp${SEMENTE}x${prox()}`, ADMIN])
  })
  const env1 = await envio(A.medico, [rA1, rA2])
  const e1 = await um(`SELECT * FROM tele_pagamentos WHERE id = $1`, [env1])
  ck('envio com os dois créditos liberados (2500 + 3200)', e1.valor_centavos === 5700 && (await repasse(pA1)).status === 'em_pagamento', JSON.stringify(e1))
  await recusa('segundo envio vivo para o mesmo médico', /tele_pagamentos_um_vivo_por_medico/, () => envio(A.medico, [], [], 100).then(() => null))
  await recusa('crédito pago sem o envio realizado', /pago só com o envio realizado/, () => q(`UPDATE tele_repasses SET status = 'pago' WHERE id = $1`, [rA1]))
  await recusa('crédito sai de envio que ainda está vivo', /envio que falhou de vez/, () => q(`UPDATE tele_repasses SET status = 'liberado', pagamento_id = NULL WHERE id = $1`, [rA1]))
  await recusa('valor do envio não muda', /não mudam/, () => q(`UPDATE tele_pagamentos SET valor_centavos = 1 WHERE id = $1`, [env1]))
  await recusa('envio realizado sem passar pelo banco', /passagem proibida/, () => q(`UPDATE tele_pagamentos SET status = 'realizado', e2e = $2 WHERE id = $1`, [env1, e2eNovo()]))
  await q(`UPDATE tele_pagamentos SET status = 'enviando' WHERE id = $1`, [env1])
  await q(`UPDATE tele_pagamentos SET status = 'em_processamento' WHERE id = $1`, [env1])
  await recusa('realizado sem e2e', /tele_pagamentos_realizado_chk/, () => q(`UPDATE tele_pagamentos SET status = 'realizado' WHERE id = $1`, [env1]))
  await q(`UPDATE tele_pagamentos SET status = 'realizado', e2e = $2 WHERE id = $1`, [env1, e2eNovo()])
  ck('envio realizado paga os créditos', (await repasse(pA1)).status === 'pago' && (await repasse(pA2)).status === 'pago' && !!(await repasse(pA1)).pago_em)
  await recusa('envio realizado não muda', /passagem proibida/, () => q(`UPDATE tele_pagamentos SET status = 'nao_realizado' WHERE id = $1`, [env1]))
  await recusa('envio não é apagado', /não é apagada/, () => q(`DELETE FROM tele_pagamentos WHERE id = $1`, [env1]))

  // Envio que falha de vez: os créditos voltam a esperar.
  const pA3 = await pedidoConcluido(A)
  const rA3 = (await repasse(pA3)).id
  const env2 = await envio(A.medico, [rA3])
  await q(`UPDATE tele_pagamentos SET status = 'enviando' WHERE id = $1`, [env2])
  await q(`UPDATE tele_pagamentos SET status = 'incerto' WHERE id = $1`, [env2])
  await q(`UPDATE tele_pagamentos SET status = 'nao_encontrado' WHERE id = $1`, [env2])
  ck('não encontrado segura o crédito (o reenvio repete o id)', (await repasse(pA3)).status === 'em_pagamento')
  await q(`UPDATE tele_pagamentos SET status = 'enviando' WHERE id = $1`, [env2])
  await q(`UPDATE tele_pagamentos SET status = 'recusado', erro = 'chave inexistente' WHERE id = $1`, [env2])
  const rA3b = await repasse(pA3)
  ck('recusado devolve o crédito a liberado, sem envio', rA3b.status === 'liberado' && rA3b.pagamento_id === null, JSON.stringify(rA3b))
  const env3 = await envio(A.medico, [rA3])
  ck('e ele entra num envio novo', (await um(`SELECT valor_centavos FROM tele_pagamentos WHERE id = $1`, [env3])).valor_centavos === 2500)

  console.log('\n[6] Ajustes')
  const sec = await um(`INSERT INTO users (full_name, email, password, role, created_at) VALUES ('Sem poder', $1, 'x', 'admin', now()) RETURNING id`, [`adm${SEMENTE}-${prox()}@teste.local`])
  await recusa('ajuste de quem não é admin da plataforma', /só de admin da plataforma/, () =>
    q(`INSERT INTO tele_ajustes (medico_id, valor_centavos, motivo, criado_por) VALUES ($1, 500, 'Bônus de teste', $2)`, [B.medico, sec.id]))
  await recusa('ajuste de teste acima de R$ 1,00', /tele_ajustes_teste_chk/, () =>
    q(`INSERT INTO tele_ajustes (medico_id, valor_centavos, motivo, criado_por, teste) VALUES ($1, 500, 'Teste de envio', $2, true)`, [B.medico, ADMIN]))
  await recusa('ajuste sem motivo', /tele_ajustes_motivo_chk/, () =>
    q(`INSERT INTO tele_ajustes (medico_id, valor_centavos, motivo, criado_por) VALUES ($1, 500, ' ', $2)`, [B.medico, ADMIN]))
  const aj1 = (await um(`INSERT INTO tele_ajustes (medico_id, valor_centavos, motivo, criado_por, teste) VALUES ($1, 1, 'Teste de envio com centavo', $2, true) RETURNING id`, [B.medico, ADMIN])).id
  const aj2 = (await um(`INSERT INTO tele_ajustes (medico_id, valor_centavos, motivo, criado_por) VALUES ($1, 1000, 'Crédito combinado', $2) RETURNING id`, [B.medico, ADMIN])).id
  const aj3 = (await um(`INSERT INTO tele_ajustes (medico_id, valor_centavos, motivo, criado_por) VALUES ($1, -300, 'Débito de ajuste', $2) RETURNING id`, [B.medico, ADMIN])).id
  const env4 = await envio(B.medico, [], [aj1, aj2, aj3])
  ck('envio soma crédito e débito (1 + 1000 - 300)', (await um(`SELECT valor_centavos FROM tele_pagamentos WHERE id = $1`, [env4])).valor_centavos === 701)
  await q(`UPDATE tele_pagamentos SET status = 'enviando' WHERE id = $1`, [env4])
  await q(`UPDATE tele_pagamentos SET status = 'realizado', e2e = $2 WHERE id = $1`, [env4, e2eNovo()])
  ck('realizado paga os ajustes', Number((await um(`SELECT count(*) AS n FROM tele_ajustes WHERE pagamento_id = $1 AND status = 'pago'`, [env4])).n) === 3)
  await recusa('ajuste pago não é cancelado', /passagem proibida/, () => q(`UPDATE tele_ajustes SET status = 'cancelado', cancelado_por = $2 WHERE id = $1`, [aj2, ADMIN]))
  const aj4 = (await um(`INSERT INTO tele_ajustes (medico_id, valor_centavos, motivo, criado_por) VALUES ($1, 50, 'Outro crédito', $2) RETURNING id`, [B.medico, ADMIN])).id
  await recusa('cancelar sem dizer quem', /exige quem cancelou/, () => q(`UPDATE tele_ajustes SET status = 'cancelado' WHERE id = $1`, [aj4]))
  await q(`UPDATE tele_ajustes SET status = 'cancelado', cancelado_por = $2 WHERE id = $1`, [aj4, ADMIN])
  ck('ajuste pendente é cancelado pelo admin', (await um(`SELECT status FROM tele_ajustes WHERE id = $1`, [aj4])).status === 'cancelado')

  console.log('\n[7] Eventos da Efí e conciliação')
  const ev = (await um(`INSERT INTO efi_eventos (chave_evento, tipo, payload) VALUES ($1, 'pix', '{"pix":[]}') RETURNING id`, [`pix:${SEMENTE}`])).id
  await recusa('evento repetido', /efi_eventos_chave_unq/, () => q(`INSERT INTO efi_eventos (chave_evento, tipo, payload) VALUES ($1, 'pix', '{}')`, [`pix:${SEMENTE}`]))
  await recusa('payload do evento não muda', /não muda/, () => q(`UPDATE efi_eventos SET payload = '{"x":1}' WHERE id = $1`, [ev]))
  await q(`UPDATE efi_eventos SET processado_em = now(), tentativas = 1 WHERE id = $1`, [ev])
  ck('o processamento do evento é anotado', !!(await um(`SELECT processado_em FROM efi_eventos WHERE id = $1`, [ev])).processado_em)
  await recusa('evento não é apagado', /não é apagada/, () => q(`DELETE FROM efi_eventos WHERE id = $1`, [ev]))
  const co = (await um(`INSERT INTO tele_conciliacoes (saldo_efi_centavos, a_repassar_centavos, retido_centavos, devolucoes_pendentes_centavos, ok) VALUES (10000, 2500, 2990, 0, true) RETURNING id`)).id
  await recusa('conciliação não é editada', /só aceita linha nova/, () => q(`UPDATE tele_conciliacoes SET ok = false WHERE id = $1`, [co]))

  console.log(`\n${total - falhas} de ${total} verificações passaram.`)
  await pool.end()
  process.exit(falhas ? 1 : 0)
}

main().catch(async (e) => {
  console.error('\nERRO fora de verificação:', e)
  await pool.end().catch(() => {})
  process.exit(3)
})
