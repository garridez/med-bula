/**
 * Portão da etapa 1 da consulta avulsa: travas de banco das migrations 0039,
 * 0040 e 0041. Roda contra um Postgres de verdade, sem subir a aplicação:
 *
 *   createdb medbula_teste
 *   DB_DATABASE=medbula_teste node ace migration:run --force
 *   DB_DATABASE=medbula_teste npx tsx scripts/testar_plataforma.ts
 *
 * SÓ RODA EM BANCO DESCARTÁVEL (nome terminado em _teste, _test ou _eN). As
 * tabelas da plataforma não aceitam DELETE de propósito, então o que o teste
 * cria fica lá: apague o banco inteiro depois.
 *
 * Existe porque estas travas não aparecem em log quando faltam: aparecem como
 * dois médicos atendendo o mesmo paciente, paciente pagando um preço e sendo
 * cobrado por outro, ou repasse indo para a chave Pix de quem invadiu a conta.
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
const status = async (pedido: number) => (await um(`SELECT status FROM tele_pedidos WHERE id = $1`, [pedido])).status as string

// -------------------------------------------------------------------- testes
async function main() {
  ADMIN = (
    await um(`INSERT INTO users (full_name, email, password, role, created_at) VALUES ('Admin teste', $1, 'x', 'super_admin', now()) RETURNING id`, [`admin${SEMENTE}-${prox()}@teste.local`])
  ).id

  console.log('\n[1] Conta e pessoa do paciente')
  await recusa('celular fora do formato', /plat_contas_celular_chk/, () => q(`INSERT INTO plat_contas (celular) VALUES ('5531333344')`))
  const c1 = await conta()
  await recusa('titular menor de 18 anos', /18 anos/, async () => {
    const x = (await um(`INSERT INTO plat_contas (celular) VALUES ($1) RETURNING id`, [`55319${String(20000000 + SEMENTE).padStart(8, '0')}`])).id
    await q(`INSERT INTO plat_pessoas (conta_id, titular, nome, nascimento) VALUES ($1, true, 'Jovem Teste', current_date - interval '17 years')`, [x])
  })
  await recusa('segundo titular na mesma conta', /plat_pessoas_um_titular/, () =>
    q(`INSERT INTO plat_pessoas (conta_id, titular, nome, nascimento) VALUES ($1, true, 'Outro Titular', '1980-01-01')`, [c1.conta])
  )
  const filho = (await um(`INSERT INTO plat_pessoas (conta_id, titular, nome, nascimento, parentesco) VALUES ($1, false, 'Filho Teste', current_date - interval '6 years', 'filho') RETURNING id`, [c1.conta])).id
  ck('menor entra como dependente', !!filho)
  await recusa('dependente sem parentesco', /titular_parentesco_chk/, () =>
    q(`INSERT INTO plat_pessoas (conta_id, titular, nome, nascimento) VALUES ($1, false, 'Sem Parentesco', '2015-01-01')`, [c1.conta])
  )
  await recusa('nascimento no futuro', /futuro/, () =>
    q(`INSERT INTO plat_pessoas (conta_id, titular, nome, nascimento, parentesco) VALUES ($1, false, 'Do Futuro', current_date + 1, 'filho')`, [c1.conta])
  )
  await recusa('celular da conta não muda', /não muda/, () => q(`UPDATE plat_contas SET celular = '5531999990000' WHERE id = $1`, [c1.conta]))
  await recusa('conta não é apagada', /não é apagada/, () => q(`DELETE FROM plat_contas WHERE id = $1`, [c1.conta]))
  await recusa('pessoa não é apagada', /não é apagada/, () => q(`DELETE FROM plat_pessoas WHERE id = $1`, [filho]))

  console.log('\n[2] Plano portal: o avulso só atende demanda do bula')
  const cPortal = await clinica('portal')
  const uPortal = await usuarioMedico(cPortal)
  await recusa('paciente comum em clínica portal', /plano portal/, () => q(`INSERT INTO patients (clinic_id, full_name, created_at) VALUES ($1, 'Paciente Particular', now())`, [cPortal]))
  const pacPortal = (await um(`INSERT INTO patients (clinic_id, full_name, plat_pessoa_id, created_at) VALUES ($1, 'Vindo do bula', $2, now()) RETURNING id`, [cPortal, c1.titular])).id
  ck('paciente vindo do bula entra na clínica portal', !!pacPortal)
  await recusa('mesma pessoa duas vezes na clínica', /patients_plat_pessoa_unq/, () =>
    q(`INSERT INTO patients (clinic_id, full_name, plat_pessoa_id, created_at) VALUES ($1, 'Repetido', $2, now())`, [cPortal, c1.titular])
  )
  await recusa('consulta de consultório em clínica portal', /plano portal/, () =>
    q(`INSERT INTO appointments (clinic_id, doctor_id, patient_id, scheduled_at, created_at) VALUES ($1, $2, $3, now() + interval '1 day', now())`, [cPortal, uPortal.id, pacPortal])
  )
  await recusa('consulta presencial marcada como do bula', /plano portal/, () =>
    q(`INSERT INTO appointments (clinic_id, doctor_id, patient_id, scheduled_at, origin, external_ref, created_at) VALUES ($1, $2, $3, now() + interval '2 days', 'bula', 'x1', now())`, [cPortal, uPortal.id, pacPortal])
  )
  const consPortal = (
    await um(
      `INSERT INTO appointments (clinic_id, doctor_id, patient_id, scheduled_at, modality, origin, external_ref, created_at)
       VALUES ($1, $2, $3, now(), 'tele_on_demand', 'bula', $4, now()) RETURNING id`,
      [cPortal, uPortal.id, pacPortal, `ref-${SEMENTE}-${prox()}`]
    )
  ).id
  ck('consulta sob demanda do bula entra', !!consPortal)
  await recusa('trocar a origem da consulta depois', /plano portal/, () => q(`UPDATE appointments SET origin = 'consultorio' WHERE id = $1`, [consPortal]))
  await recusa('secretária em clínica portal', /plano portal/, () => usuarioMedico(cPortal, { role: 'secretary' }))
  await recusa('segundo médico em clínica portal', /um usuário só/, () => usuarioMedico(cPortal))
  const cComum = await clinica('consultorio')
  await q(`INSERT INTO patients (clinic_id, full_name, created_at) VALUES ($1, 'Do consultório', now())`, [cComum])
  await recusa('consultório com paciente próprio não vira portal', /plano portal/, () => q(`UPDATE clinics SET plan = 'portal' WHERE id = $1`, [cComum]))
  await q(`UPDATE clinics SET plan = 'consultorio' WHERE id = $1`, [cPortal])
  const pacNovo = await um(`INSERT INTO patients (clinic_id, full_name, created_at) VALUES ($1, 'Depois do upgrade', now()) RETURNING id`, [cPortal])
  ck('portal vira consultório e passa a aceitar paciente próprio', !!pacNovo)

  console.log('\n[3] Rede: ativação do médico, chave Pix e preço')
  const cA = await clinica()
  const uSemCrm = await usuarioMedico(cA, { verificado: false })
  const mSemCrm = await redeMedico(uSemCrm.id, cA)
  await recusa('chave CPF diferente do CPF do médico', /diferente do CPF/, () => novaChave(mSemCrm, 'cpf', '99999999999'))
  await recusa('chave nasce sem validação', /nasce sem validação/, () =>
    q(`INSERT INTO tele_medico_chaves (medico_id, chave, tipo, validada_em, vigente_desde, validacao_e2e) VALUES ($1, $2, 'cpf', now(), now(), 'E1')`, [mSemCrm, uSemCrm.cpf])
  )
  const ch1 = await novaChave(mSemCrm, 'cpf', uSemCrm.cpf)
  await recusa('segunda chave pendente', /uma_pendente/, () => novaChave(mSemCrm, 'email', 'a@b.com'))
  await recusa('ativar sem chave validada', /chave Pix/, async () => {
    await q(`UPDATE users SET crm_verificado_em = now(), crm_verificado_por = $2, crm_verificacao_fonte = 'manual' WHERE id = $1`, [uSemCrm.id, ADMIN])
    try {
      await ativa(mSemCrm)
    } finally {
      await q(`UPDATE users SET crm_verificado_em = NULL, crm_verificado_por = NULL, crm_verificacao_fonte = NULL WHERE id = $1`, [uSemCrm.id])
    }
  })
  const v1 = await validaChave(ch1)
  ck('primeira chave vale na hora', new Date(v1.vigente_desde).getTime() === new Date(v1.validada_em).getTime())
  await recusa('ativar sem CRM verificado', /CRM verificado/, () => ativa(mSemCrm))
  await q(`UPDATE users SET crm_verificado_em = now(), crm_verificado_por = $2, crm_verificacao_fonte = 'manual' WHERE id = $1`, [uSemCrm.id, ADMIN])
  await recusa('médico não se aprova sozinho', /só de admin/, () =>
    como('medico', uSemCrm.id, null, `UPDATE tele_medicos SET status = 'ativo', aprovado_em = now(), aprovado_por = $2 WHERE id = $1`, [mSemCrm, ADMIN])
  )
  await recusa('ativar sem aprovação', /tele_medicos_ativo_chk/, () => como('admin', ADMIN, null, `UPDATE tele_medicos SET status = 'ativo' WHERE id = $1`, [mSemCrm]))
  await ativa(mSemCrm)
  ck('médico com CRM, termos, aprovação e chave fica ativo', (await um(`SELECT status FROM tele_medicos WHERE id = $1`, [mSemCrm])).status === 'ativo')

  const ch2 = await novaChave(mSemCrm, 'email', `novo${SEMENTE}@banco.com`)
  await recusa('chave validada sem Pix de conferência', /Pix de teste realizado/, () =>
    q(`UPDATE tele_medico_chaves SET validada_em = now(), validacao_e2e = 'E000inventado' WHERE id = $1`, [ch2])
  )
  const e2eTroca = await pixDeConferencia(ch2)
  const v2 = await um(
    `UPDATE tele_medico_chaves SET validada_em = now() - interval '3 days', validacao_e2e = $2 WHERE id = $1 RETURNING validada_em, vigente_desde`,
    [ch2, e2eTroca]
  )
  const espera = (new Date(v2.vigente_desde).getTime() - Date.now()) / 3600000
  ck('troca de chave só vale 24 h depois, mesmo datada para trás', espera > 23.9 && espera <= 24.01, `${espera.toFixed(2)} h`)
  ck('até lá a chave vigente continua a antiga', (await um(`SELECT tele_chave_vigente($1) AS id`, [mSemCrm])).id === ch1)
  await recusa('chave não é editada', /não é editada/, () => q(`UPDATE tele_medico_chaves SET chave = 'outra@x.com' WHERE id = $1`, [ch2]))
  await recusa('validação não muda', /validação não muda/, () => q(`UPDATE tele_medico_chaves SET vigente_desde = now() WHERE id = $1`, [ch2]))
  await recusa('chave não é apagada', /não é apagada/, () => q(`DELETE FROM tele_medico_chaves WHERE id = $1`, [ch2]))
  await recusa('chave de formato errado', /formato_chk/, () => q(`INSERT INTO tele_medico_chaves (medico_id, chave, tipo) VALUES ($1, '31999998888', 'celular')`, [mSemCrm]))

  await q(`UPDATE users SET crm = crm || '9' WHERE id = $1`, [uSemCrm.id])
  ck('mudar o CRM pausa o médico sozinho', (await um(`SELECT status FROM tele_medicos WHERE id = $1`, [mSemCrm])).status === 'pausado')
  const pausaCrm = await um(`SELECT pausa_origem, pausa_motivo FROM tele_medicos WHERE id = $1`, [mSemCrm])
  ck('a pausa do CRM fica como sistema, com a causa', pausaCrm.pausa_origem === 'sistema' && /CRM alterado/.test(pausaCrm.pausa_motivo), JSON.stringify(pausaCrm))
  ck('e entra na trilha do médico', (await um(`SELECT ator_tipo, motivo FROM tele_medico_eventos WHERE medico_id = $1 ORDER BY id DESC LIMIT 1`, [mSemCrm])).ator_tipo === 'sistema')
  await recusa('médico não sai sozinho da pausa do sistema', /só de admin/, () =>
    como('medico', null, null, `UPDATE tele_medicos SET status = 'ativo' WHERE id = $1`, [mSemCrm])
  )
  {
    const mc = await medicoAtivo('portal')
    // O admin troca o CPF num pedido de outro assunto: a pausa sai como sistema
    // e a variável de ator do pedido não muda.
    const c = await pool.connect()
    try {
      await c.query('BEGIN')
      await c.query(`SELECT set_config('tele.ator_tipo', 'admin', true), set_config('tele.motivo', 'Correção cadastral', true)`)
      await c.query(`UPDATE users SET cpf = $2 WHERE id = $1`, [mc.user, cpfDe(prox())])
      const depois = (await c.query(`SELECT current_setting('tele.ator_tipo', true) AS a, current_setting('tele.motivo', true) AS m`)).rows[0]
      ck('a pausa automática devolve o ator e o motivo de quem estava agindo', depois.a === 'admin' && depois.m === 'Correção cadastral', JSON.stringify(depois))
      await c.query('COMMIT')
    } finally {
      c.release()
    }
    const pc = await um(`SELECT status, pausa_origem, pausa_motivo FROM tele_medicos WHERE id = $1`, [mc.medico])
    ck('mudar o CPF pausa o médico (a chave foi conferida no CPF antigo)', pc.status === 'pausado' && pc.pausa_origem === 'sistema' && /CPF alterado/.test(pc.pausa_motivo), JSON.stringify(pc))
  }
  await recusa('usuário que não é médico não entra na rede', /não é médico/, async () => {
    const sec = await usuarioMedico(cA, { role: 'secretary' })
    await redeMedico(sec.id, cA)
  })
  await recusa('médico não é apagado da rede', /não é apagada/, () => q(`DELETE FROM tele_medicos WHERE id = $1`, [mSemCrm]))

  const precoV = (await um(`INSERT INTO tele_precos (modalidade, honorario_centavos, taxa_centavos, criado_por) VALUES ('video', 3200, 790, $1) RETURNING id`, [ADMIN])).id
  await q(`INSERT INTO tele_precos (modalidade, honorario_centavos, taxa_centavos, criado_por) VALUES ('escrita', 2500, 490, $1)`, [ADMIN])
  ck('preço vigente é o cadastrado', (await um(`SELECT tele_preco_vigente('video') AS id`)).id === precoV)
  await recusa('preço não é editado', /só aceita linha nova/, () => q(`UPDATE tele_precos SET honorario_centavos = 1 WHERE id = $1`, [precoV]))
  await recusa('preço não é apagado', /só aceita linha nova/, () => q(`DELETE FROM tele_precos WHERE id = $1`, [precoV]))
  await recusa('preço não começa no passado', /passado/, () =>
    q(`INSERT INTO tele_precos (modalidade, honorario_centavos, taxa_centavos, vigente_desde, criado_por) VALUES ('video', 100, 0, now() - interval '1 day', $1)`, [ADMIN])
  )
  await recusa('honorário zero', /honorario_chk/, () => q(`INSERT INTO tele_precos (modalidade, honorario_centavos, taxa_centavos, criado_por) VALUES ('video', 0, 100, $1)`, [ADMIN]))

  // Médicos usados daqui em diante.
  const A = await medicoAtivo('consultorio')
  const B = await medicoAtivo('portal')
  const C = await medicoAtivo('consultorio')
  const soEscrita = await medicoAtivo('consultorio', { video: false, escrita: true })

  console.log('\n[4] Pedido: envio e preço congelado')
  const c2 = await conta()
  await recusa('pedido não nasce enviado', /nasce em rascunho/, () =>
    q(`INSERT INTO tele_pedidos (codigo, conta_id, pessoa_id, modalidade, status) VALUES ($1, $2, $3, 'video', 'aberto')`, [`z${SEMENTE}${prox()}`, c2.conta, c2.titular])
  )
  await recusa('pessoa de outra conta', /não é desta conta/, () =>
    q(`INSERT INTO tele_pedidos (codigo, conta_id, pessoa_id, modalidade) VALUES ($1, $2, $3, 'video')`, [`z${SEMENTE}${prox()}`, c2.conta, c1.titular])
  )
  await recusa('total diferente de honorário + taxa', /valores_chk/, () =>
    q(`INSERT INTO tele_pedidos (codigo, conta_id, pessoa_id, modalidade, preco_id, honorario_centavos, taxa_centavos, total_centavos) VALUES ($1, $2, $3, 'video', $4, 3200, 790, 3000)`, [
      `z${SEMENTE}${prox()}`,
      c2.conta,
      c2.titular,
      precoV,
    ])
  )
  const p1 = await rascunho(c2.conta, c2.titular, 'video')
  await recusa('enviar sem consentimentos', /consentimentos/, () => envia(p1))
  await consente(p1)
  await recusa('enviar com prazo de oferta no passado', /prazo de oferta/, () => envia(p1, -5))
  const semCpf = await conta(false)
  const pSemCpf = await rascunho(semCpf.conta, semCpf.titular, 'video')
  await consente(pSemCpf)
  await recusa('enviar sem CPF do titular', /CPF do titular/, () => envia(pSemCpf))
  await envia(p1)
  const ev1 = await q(`SELECT de, para, ator_tipo FROM tele_eventos WHERE pedido_id = $1 ORDER BY id`, [p1])
  ck('envio grava a trilha (criação + envio)', ev1.rowCount === 2 && ev1.rows[1].de === 'rascunho' && ev1.rows[1].para === 'aberto' && ev1.rows[1].ator_tipo === 'paciente')
  const p1b = await rascunho(c2.conta, c2.titular, 'escrita')
  await consente(p1b)
  await recusa('segundo pedido vivo na mesma conta', /um_vivo_por_conta/, () => envia(p1b))
  await recusa('mudar o valor de pedido enviado', /não muda de valor/, () => q(`UPDATE tele_pedidos SET honorario_centavos = 100, total_centavos = 890 WHERE id = $1`, [p1]))
  await recusa('mudar a queixa de pedido enviado', /não muda de valor/, () => q(`UPDATE tele_pedidos SET queixa = 'Outra queixa completamente diferente' WHERE id = $1`, [p1]))
  await recusa('esticar o prazo da oferta', /não muda de valor/, () => q(`UPDATE tele_pedidos SET oferta_expira_em = now() + interval '1 day' WHERE id = $1`, [p1]))
  await q(`INSERT INTO tele_precos (modalidade, honorario_centavos, taxa_centavos, criado_por) VALUES ('video', 4000, 990, $1)`, [ADMIN])
  const depois = await um(`SELECT total_centavos FROM tele_pedidos WHERE id = $1`, [p1])
  const novoRasc = await rascunho((await conta()).conta, (await um(`SELECT max(id) AS id FROM plat_pessoas WHERE titular`)).id, 'video')
  const novoTot = await um(`SELECT total_centavos FROM tele_pedidos WHERE id = $1`, [novoRasc])
  ck('preço novo no admin não mexe em pedido aberto', depois.total_centavos === 3990, String(depois.total_centavos))
  ck('pedido novo já nasce com o preço novo', novoTot.total_centavos === 4990, String(novoTot.total_centavos))
  await recusa('passagem proibida (aberto direto para pago)', /passagem proibida/, () => q(`UPDATE tele_pedidos SET status = 'pago' WHERE id = $1`, [p1]))
  await recusa('pedido não é apagado', /não é apagada/, () => q(`DELETE FROM tele_pedidos WHERE id = $1`, [p1]))

  console.log('\n[5] Aceite: um ganha, e só no prazo')
  await recusa('médico que não recebeu a oferta', /recebeu a oferta/, () => aceita(p1, A.medico))
  await oferta(p1, [A.medico, B.medico, soEscrita.medico])
  await recusa('médico que não atende vídeo', /não atende esta modalidade/, () => aceita(p1, soEscrita.medico))
  await recusa('oferta duplicada ao mesmo médico', /pedido_medico_unq/, () => oferta(p1, [A.medico]))
  ck('aceite de A', (await aceita(p1, A.medico)) === 1)
  ck('aceite de B depois: zero linhas', (await aceita(p1, B.medico)) === 0)
  const of1 = await q(`SELECT medico_id, resposta FROM tele_ofertas WHERE pedido_id = $1 ORDER BY medico_id`, [p1])
  ck(
    'ofertas fecham sozinhas: um aceitou, os outros perderam',
    of1.rows.filter((r) => r.resposta === 'aceitou').length === 1 && of1.rows.find((r) => r.medico_id === A.medico)?.resposta === 'aceitou' && of1.rows.filter((r) => r.resposta === 'perdeu').length === 2
  )
  await recusa('resposta da oferta não muda', /não muda/, () => q(`UPDATE tele_ofertas SET resposta = 'recusou' WHERE pedido_id = $1 AND medico_id = $2`, [p1, B.medico]))
  await recusa('trocar o médico depois do aceite', /só mudam numa passagem/, () => q(`UPDATE tele_pedidos SET medico_id = $2 WHERE id = $1`, [p1, B.medico]))

  // Corrida de verdade: três médicos disparam o aceite ao mesmo tempo, 25 vezes.
  let rodadasCertas = 0
  const RODADAS = 25
  for (let i = 0; i < RODADAS; i++) {
    const r = await pedidoAberto('escrita', [A.medico, B.medico, C.medico])
    const res = await Promise.all([A, B, C].map((m) => aceita(r.pedido, m.medico).catch(() => -1)))
    const ganhou = res.filter((x) => x === 1).length
    const aceitou = (await um(`SELECT count(*)::int AS n FROM tele_ofertas WHERE pedido_id = $1 AND resposta = 'aceitou'`, [r.pedido])).n
    if (ganhou === 1 && res.every((x) => x === 0 || x === 1) && aceitou === 1) rodadasCertas++
    // Libera a conta e os médicos para a próxima rodada.
    await como('paciente', null, null, `UPDATE tele_pedidos SET status = 'cancelado' WHERE id = $1`, [r.pedido])
  }
  ck(`aceite simultâneo de 3 médicos, ${RODADAS} rodadas: sempre um vencedor`, rodadasCertas === RODADAS, `${rodadasCertas}/${RODADAS}`)

  const curto = await pedidoAberto('escrita', [B.medico], 1)
  await recusa('encerrar por falta de médico antes do prazo', /ainda está no prazo/, () => q(`UPDATE tele_pedidos SET status = 'sem_medico' WHERE id = $1`, [curto.pedido]))
  await dorme(1300)
  ck('aceite depois do prazo: zero linhas', (await aceita(curto.pedido, B.medico)) === 0)
  await recusa('aceite depois do prazo sem o filtro: o gatilho barra', /oferta expirada/, () =>
    q(`UPDATE tele_pedidos SET status = 'aceito', medico_id = $2, pagamento_expira_em = now() + interval '15 minutes' WHERE id = $1`, [curto.pedido, B.medico])
  )
  await q(`UPDATE tele_pedidos SET status = 'sem_medico' WHERE id = $1 AND status = 'aberto' AND oferta_expira_em <= now()`, [curto.pedido])
  ck('prazo vencido: o relógio encerra como sem_medico', (await status(curto.pedido)) === 'sem_medico')
  ck('oferta sem resposta vira expirou', (await um(`SELECT resposta FROM tele_ofertas WHERE pedido_id = $1`, [curto.pedido])).resposta === 'expirou')

  // Um vídeo por vez: A já tem o p1 (vídeo) aceito.
  const v2p = await pedidoAberto('video', [A.medico, B.medico])
  await recusa('segundo vídeo para o mesmo médico', /um_video_por_medico/, () => aceita(v2p.pedido, A.medico))
  const e2p = await pedidoAberto('escrita', [A.medico])
  ck('escrita junto com um vídeo: pode', (await aceita(e2p.pedido, A.medico)) === 1)
  await q(`UPDATE tele_medicos SET status = 'pausado' WHERE id = $1`, [C.medico])
  const pPausado = await pedidoAberto('escrita', [B.medico])
  await recusa('médico pausado não recebe oferta', /só médico ativo recebe/, () => oferta(pPausado.pedido, [C.medico]))
  await ativa(C.medico)

  console.log('\n[6] Pagamento, atendimento e conclusão')
  await recusa('pago sem consulta criada', /com_consulta_chk|exige consulta/, () => q(`UPDATE tele_pedidos SET status = 'pago' WHERE id = $1`, [p1]))
  await recusa('pago com consulta de outro médico', /não é deste médico/, async () => {
    const pac = await um(`INSERT INTO patients (clinic_id, full_name, plat_pessoa_id, created_at) VALUES ($1, 'P', $2, now()) RETURNING id`, [A.clinic, c2.titular])
    const outro = await usuarioMedico(await clinica())
    const pacOutro = await um(`INSERT INTO patients (clinic_id, full_name, created_at) VALUES ((SELECT clinic_id FROM users WHERE id = $1), 'X', now()) RETURNING id, clinic_id`, [outro.id])
    const cons = await um(
      `INSERT INTO appointments (clinic_id, doctor_id, patient_id, scheduled_at, modality, origin, external_ref, created_at) VALUES ($1, $2, $3, now(), 'tele_on_demand', 'bula', $4, now()) RETURNING id`,
      [pacOutro.clinic_id, outro.id, pacOutro.id, `errada-${SEMENTE}-${prox()}`]
    )
    await q(`UPDATE tele_pedidos SET status = 'pago', patient_id = $2, appointment_id = $3 WHERE id = $1`, [p1, pac.id, cons.id])
  })
  await recusa('encerrar por falta de pagamento antes do prazo', /ainda está no prazo/, () => q(`UPDATE tele_pedidos SET status = 'sem_pagamento' WHERE id = $1`, [p1]))
  await paga(p1)
  ck('pago: consulta e paciente ligados, com a hora', (await um(`SELECT pago_em IS NOT NULL AS ok FROM tele_pedidos WHERE id = $1`, [p1])).ok)
  await recusa('pular o atendimento (pago direto para concluído)', /passagem proibida/, () => q(`UPDATE tele_pedidos SET status = 'concluido', desfecho = 'resolvido' WHERE id = $1`, [p1]))
  await inicia(p1, A.medico)
  const st1 = await um(`SELECT iniciado_em, medico_entrou_em FROM tele_pedidos WHERE id = $1`, [p1])
  ck('início do vídeo marca a entrada do médico', !!st1.iniciado_em && !!st1.medico_entrou_em)
  await q(`UPDATE tele_pedidos SET paciente_entrou_em = now() WHERE id = $1`, [p1])
  await recusa('hora de entrada na sala não muda', /não muda/, () => q(`UPDATE tele_pedidos SET paciente_entrou_em = now() - interval '1 hour' WHERE id = $1`, [p1]))
  await recusa('paciente que entrou não é ausência', /não é ausência/, () => q(`UPDATE tele_pedidos SET status = 'paciente_ausente' WHERE id = $1`, [p1]))
  await recusa('concluir sem prontuário finalizado', /prontuário finalizado/, () => q(`UPDATE tele_pedidos SET status = 'concluido', desfecho = 'resolvido' WHERE id = $1`, [p1]))
  await fechaProntuario(p1)
  await recusa('concluir sem desfecho', /desfecho/, () => q(`UPDATE tele_pedidos SET status = 'concluido' WHERE id = $1`, [p1]))
  await como('medico', A.medico, null, `UPDATE tele_pedidos SET status = 'concluido', desfecho = 'resolvido' WHERE id = $1`, [p1])
  const fim1 = await um(`SELECT status, encerrado_em FROM tele_pedidos WHERE id = $1`, [p1])
  ck('concluído com prontuário finalizado', fim1.status === 'concluido' && !!fim1.encerrado_em)
  await recusa('pedido concluído não muda', /encerrado \(concluido\) não muda/, () => q(`UPDATE tele_pedidos SET desfecho = 'presencial' WHERE id = $1`, [p1]))
  await recusa('queixa de pedido concluído não é apagada', /encerrado \(concluido\) não muda/, () => q(`UPDATE tele_pedidos SET queixa = NULL WHERE id = $1`, [p1]))
  const trilha1 = (await q(`SELECT para FROM tele_eventos WHERE pedido_id = $1 ORDER BY id`, [p1])).rows.map((r) => r.para).join('>')
  ck('trilha completa do pedido', trilha1 === 'rascunho>aberto>aceito>pago>em_atendimento>concluido', trilha1)
  await recusa('trilha não é editada', /só aceita linha nova/, () => q(`UPDATE tele_eventos SET para = 'x' WHERE pedido_id = $1`, [p1]))
  await recusa('trilha não é apagada', /só aceita linha nova/, () => q(`DELETE FROM tele_eventos WHERE pedido_id = $1`, [p1]))
  ck('médico liberado: aceita outro vídeo depois de concluir', (await aceita(v2p.pedido, A.medico)) === 1)

  const pgCurto = await pedidoAberto('escrita', [B.medico])
  await aceita(pgCurto.pedido, B.medico, 1)
  await dorme(1300)
  await q(`UPDATE tele_pedidos SET status = 'sem_pagamento' WHERE id = $1 AND status = 'aceito' AND pagamento_expira_em <= now()`, [pgCurto.pedido])
  ck('Pix vencido: encerra como sem_pagamento', (await status(pgCurto.pedido)) === 'sem_pagamento')

  // Avulso (clínica portal) atendendo de ponta a ponta.
  const pB = await pedidoAberto('escrita', [B.medico])
  await aceita(pB.pedido, B.medico)
  await paga(pB.pedido)
  await inicia(pB.pedido, B.medico)
  await recusa('ausência não existe na escrita', /só existe no vídeo/, () => q(`UPDATE tele_pedidos SET status = 'paciente_ausente' WHERE id = $1`, [pB.pedido]))
  await fechaProntuario(pB.pedido)
  await como('medico', B.medico, null, `UPDATE tele_pedidos SET status = 'concluido', desfecho = 'presencial' WHERE id = $1`, [pB.pedido])
  ck('médico avulso atende pedido do bula até o fim', (await status(pB.pedido)) === 'concluido')
  await recusa('e continua sem poder criar paciente próprio', /plano portal/, () => q(`INSERT INTO patients (clinic_id, full_name, created_at) VALUES ($1, 'Particular', now())`, [B.clinic]))

  console.log('\n[7] Paciente ausente: dinheiro retido, decisão de admin')
  await paga(v2p.pedido)
  await inicia(v2p.pedido, A.medico)
  await como('medico', A.medico, null, `UPDATE tele_pedidos SET status = 'paciente_ausente' WHERE id = $1`, [v2p.pedido])
  ck('ausência registrada', (await status(v2p.pedido)) === 'paciente_ausente')
  const outroDaConta = await rascunho(v2p.conta, v2p.titular, 'escrita')
  await consente(outroDaConta)
  await envia(outroDaConta)
  ck('conta em averiguação pode abrir outro pedido', (await status(outroDaConta)) === 'aberto')
  await recusa('médico não resolve a ausência', /só de admin/, () => como('medico', A.medico, 'quero receber', `UPDATE tele_pedidos SET status = 'concluido', desfecho = 'ausencia_paciente' WHERE id = $1`, [v2p.pedido]))
  await recusa('admin sem motivo', /exige motivo/, () => como('admin', ADMIN, '', `UPDATE tele_pedidos SET status = 'nao_atendido' WHERE id = $1`, [v2p.pedido]))
  await recusa('remarcar sem nova consulta', /nova consulta/, () =>
    como('admin', ADMIN, 'Paciente pediu novo horário', `UPDATE tele_pedidos SET status = 'pago', remarcado_para = now() + interval '1 day', remarcacoes = remarcacoes + 1 WHERE id = $1`, [v2p.pedido])
  )
  const antiga = (await um(`SELECT appointment_id FROM tele_pedidos WHERE id = $1`, [v2p.pedido])).appointment_id
  await q(`UPDATE appointments SET status = 'no_show' WHERE id = $1`, [antiga])
  const nova = await um(
    `INSERT INTO appointments (clinic_id, doctor_id, patient_id, scheduled_at, modality, origin, external_ref, created_at)
     SELECT clinic_id, doctor_id, patient_id, now() + interval '1 day', modality, 'bula', external_ref || ':r1', now() FROM appointments WHERE id = $1 RETURNING id`,
    [antiga]
  )
  await recusa('remarcar para o passado', /data no futuro/, () =>
    como('admin', ADMIN, 'Paciente pediu novo horário', `UPDATE tele_pedidos SET status = 'pago', appointment_id = $2, remarcado_para = now() - interval '1 hour', remarcacoes = remarcacoes + 1 WHERE id = $1`, [v2p.pedido, nova.id])
  )
  const SQL_REMARCA = `UPDATE tele_pedidos SET status = 'pago', appointment_id = $2, remarcado_para = now() + interval '1 day', remarcacoes = remarcacoes + 1 WHERE id = $1`
  await recusa('remarcar com outro pedido da conta em andamento', /outro pedido em andamento/, () => como('admin', ADMIN, 'Paciente sem internet; remarcado para amanhã', SQL_REMARCA, [v2p.pedido, nova.id]))
  await como('paciente', null, null, `UPDATE tele_pedidos SET status = 'cancelado' WHERE id = $1`, [outroDaConta])
  await como('admin', ADMIN, 'Paciente sem internet; remarcado para amanhã', SQL_REMARCA, [v2p.pedido, nova.id])
  const rem = await um(`SELECT status, remarcacoes, medico_entrou_em, iniciado_em FROM tele_pedidos WHERE id = $1`, [v2p.pedido])
  ck('remarcado: volta a pago, soma 1 e zera a sala', rem.status === 'pago' && rem.remarcacoes === 1 && rem.medico_entrou_em === null && rem.iniciado_em === null)
  const evAdm = await um(`SELECT ator_tipo, ator_id, motivo FROM tele_eventos WHERE pedido_id = $1 ORDER BY id DESC LIMIT 1`, [v2p.pedido])
  ck('decisão de admin fica na trilha com o motivo', evAdm.ator_tipo === 'admin' && evAdm.ator_id === ADMIN && /sem internet/.test(evAdm.motivo))
  await inicia(v2p.pedido, A.medico)
  await como('medico', A.medico, null, `UPDATE tele_pedidos SET status = 'paciente_ausente' WHERE id = $1`, [v2p.pedido])
  await recusa('liberar ao médico com desfecho errado', /ausencia_paciente/, () => como('admin', ADMIN, 'Segunda falta do paciente', `UPDATE tele_pedidos SET status = 'concluido', desfecho = 'resolvido' WHERE id = $1`, [v2p.pedido]))
  await como('admin', ADMIN, 'Segunda falta do paciente; honorário liberado', `UPDATE tele_pedidos SET status = 'concluido', desfecho = 'ausencia_paciente' WHERE id = $1`, [v2p.pedido])
  ck('admin libera o honorário por ausência', (await status(v2p.pedido)) === 'concluido')

  const aus2 = await pedidoAberto('video', [C.medico])
  await aceita(aus2.pedido, C.medico)
  await paga(aus2.pedido)
  await inicia(aus2.pedido, C.medico)
  await como('medico', C.medico, null, `UPDATE tele_pedidos SET status = 'paciente_ausente' WHERE id = $1`, [aus2.pedido])
  await como('admin', ADMIN, 'Falha da sala confirmada; devolver ao paciente', `UPDATE tele_pedidos SET status = 'nao_atendido' WHERE id = $1`, [aus2.pedido])
  ck('admin devolve: pedido encerra como nao_atendido', (await status(aus2.pedido)) === 'nao_atendido')

  const noShow = await pedidoAberto('video', [C.medico])
  await aceita(noShow.pedido, C.medico)
  await paga(noShow.pedido)
  await q(`UPDATE tele_pedidos SET status = 'nao_atendido' WHERE id = $1 AND status = 'pago'`, [noShow.pedido])
  ck('médico não iniciou: o relógio encerra sem admin', (await status(noShow.pedido)) === 'nao_atendido')

  console.log('\n[8] Queixa, anexos e consentimentos')
  const pq = await um(`UPDATE tele_pedidos SET queixa = NULL WHERE id = $1 RETURNING queixa, queixa_apagada_em`, [curto.pedido])
  ck('queixa de pedido sem médico pode ser apagada', pq.queixa === null && !!pq.queixa_apagada_em)
  const pq2 = await pedidoAberto('escrita', [B.medico], 1)
  await dorme(1200)
  await q(`UPDATE tele_pedidos SET status = 'sem_medico' WHERE id = $1`, [pq2.pedido])
  await recusa('apagar a queixa mexendo em outra coisa junto', /não muda/, () => q(`UPDATE tele_pedidos SET queixa = NULL, cidade = 'X' WHERE id = $1`, [pq2.pedido]))
  await recusa('pedido encerrado não recebe consentimento', /não recebe consentimento/, () => q(`INSERT INTO tele_consentimentos (pedido_id, tipo, versao) VALUES ($1, 'escuta_ia', 'v1')`, [pq2.pedido]))
  await recusa('consentimento não é apagado', /só aceita linha nova/, () => q(`DELETE FROM tele_consentimentos WHERE pedido_id = $1`, [p1]))
  await recusa('consentimento repetido', /tele_consentimentos_unq/, () => q(`INSERT INTO tele_consentimentos (pedido_id, tipo, versao) VALUES ($1, 'telemedicina', 'v2')`, [pPausado.pedido]))

  const pa = pPausado.pedido
  await recusa('anexo que não é imagem', /mime_chk/, () => q(`INSERT INTO tele_pedido_anexos (pedido_id, chave_s3, mime, bytes) VALUES ($1, 'x.pdf', 'app/pdf', 1000)`, [pa]))
  await recusa('anexo acima de 10 MB', /bytes_chk/, () => q(`INSERT INTO tele_pedido_anexos (pedido_id, chave_s3, mime, bytes) VALUES ($1, $2, 'image/png', 10485761)`, [pa, `tele/${SEMENTE}/grande.png`]))
  for (let i = 0; i < 8; i++) await q(`INSERT INTO tele_pedido_anexos (pedido_id, chave_s3, mime, bytes) VALUES ($1, $2, 'image/jpeg', 120000)`, [pa, `tele/${SEMENTE}/${pa}/${i}.jpg`])
  await recusa('nona foto no mesmo pedido', /limite de 8/, () => q(`INSERT INTO tele_pedido_anexos (pedido_id, chave_s3, mime, bytes) VALUES ($1, $2, 'image/jpeg', 1000)`, [pa, `tele/${SEMENTE}/${pa}/9.jpg`]))
  await recusa('anexo em pedido encerrado', /não aceita mais anexo/, () => q(`INSERT INTO tele_pedido_anexos (pedido_id, chave_s3, mime, bytes) VALUES ($1, $2, 'image/png', 1000)`, [pq2.pedido, `tele/${SEMENTE}/enc.png`]))
  await recusa('anexo não é apagado da tabela', /não é apagada/, () => q(`DELETE FROM tele_pedido_anexos WHERE pedido_id = $1`, [pa]))
  await recusa('anexo não troca de arquivo', /não muda/, () => q(`UPDATE tele_pedido_anexos SET chave_s3 = 'outro' WHERE pedido_id = $1`, [pa]))
  const marc = await q(`UPDATE tele_pedido_anexos SET apagado_em = now() WHERE pedido_id = $1 AND chave_s3 LIKE '%/0.jpg'`, [pa])
  ck('anexo pode ser marcado como apagado', marc.rowCount === 1)

  console.log('\n[9] Agenda: sob demanda não ocupa horário')
  const quando = `now() + interval '10 days'`
  const pacA = (await um(`SELECT id FROM patients WHERE clinic_id = $1 LIMIT 1`, [A.clinic])).id
  await q(
    `INSERT INTO appointments (clinic_id, doctor_id, patient_id, scheduled_at, modality, origin, external_ref, created_at)
     SELECT $1, $2, $3, date_trunc('minute', ${quando}), 'tele_assincrona', 'bula', $4 || g, now() FROM generate_series(1, 2) g`,
    [A.clinic, A.user, pacA, `agenda-${SEMENTE}-`]
  )
  ck('duas consultas sob demanda no mesmo minuto: entram', true)
  await q(`INSERT INTO appointments (clinic_id, doctor_id, patient_id, scheduled_at, created_at) VALUES ($1, $2, $3, date_trunc('minute', ${quando}), now())`, [A.clinic, A.user, pacA])
  await recusa('duas presenciais no mesmo horário continuam barradas', /appointments_slot_unico/, () =>
    q(`INSERT INTO appointments (clinic_id, doctor_id, patient_id, scheduled_at, created_at) VALUES ($1, $2, $3, date_trunc('minute', ${quando}), now())`, [A.clinic, A.user, pacA])
  )

  console.log(`\n${total - falhas} de ${total} verificações passaram.`)
  await pool.end()
  process.exit(falhas ? 1 : 0)
}

main().catch(async (e) => {
  console.error('\nERRO fora de verificação:', e)
  await pool.end().catch(() => {})
  process.exit(3)
})
