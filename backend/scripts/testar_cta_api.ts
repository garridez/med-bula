// @ts-nocheck
/**
 * Etapa 4 (demanda) de ponta a ponta: backend no ar + Efí falsa + Meta falsa.
 * O paciente entra pelo celular, cadastra a si e um dependente, faz pedido,
 * anexa foto (metadados saem), aceita os termos e envia; os médicos
 * disponíveis recebem a oferta (WhatsApp e painel, sem queixa); o primeiro
 * aceita; o Pix sai; o paciente paga; o pedido fica pago.
 *
 *   rodar_demanda.sh <banco>   (sobe tudo e chama este script)
 *
 * SÓ EM BANCO DESCARTÁVEL.
 */
import { createHmac } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import pg from 'pg'

const API = process.env.API || 'http://127.0.0.1:3399'
const EFI = process.env.EFI || 'http://127.0.0.1:5599'
const META = process.env.META || 'http://127.0.0.1:5598'
const TOKEN_META = process.env.WHATSAPP_TOKEN || ''
const STORAGE = process.env.STORAGE_LOCAL_DIR || ''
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

type Resp = { status: number; body: any; headers?: Headers; bytes?: Buffer }
async function chamar(metodo: string, caminho: string, token?: string | null, corpo?: unknown, headers: Record<string, string> = {}): Promise<Resp> {
  const r = await fetch(`${API}${caminho}`, {
    method: metodo,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: corpo === undefined ? undefined : typeof corpo === 'string' ? corpo : JSON.stringify(corpo),
  })
  const t = await r.text()
  let body: any = t
  try {
    body = t ? JSON.parse(t) : null
  } catch {}
  return { status: r.status, body, headers: r.headers }
}
async function enviarFoto(token: string, codigo: string, dados: Buffer, nome: string, tipo: string): Promise<Resp> {
  const f = new FormData()
  f.append('foto', new Blob([dados], { type: tipo }), nome)
  const r = await fetch(`${API}/api/paciente/pedidos/${codigo}/fotos`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, body: f })
  const t = await r.text()
  let body: any = t
  try {
    body = t ? JSON.parse(t) : null
  } catch {}
  return { status: r.status, body }
}
async function baixar(caminho: string, token: string): Promise<Resp> {
  const r = await fetch(`${API}${caminho}`, { headers: { Authorization: `Bearer ${token}` } })
  return { status: r.status, body: null, headers: r.headers, bytes: Buffer.from(await r.arrayBuffer()) }
}
const msg = (r: Resp) => r.body?.error || r.body?.errors?.[0]?.message || JSON.stringify(r.body).slice(0, 200)
const json = async (base: string, caminho: string, corpo?: unknown) =>
  fetch(`${base}${caminho}`, { method: corpo === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json' }, body: corpo === undefined ? undefined : JSON.stringify(corpo) }).then(
    async (r) => {
      const t = await r.text()
      return t ? JSON.parse(t) : null
    }
  )
const efi = (c: string, b?: unknown) => json(EFI, c, b)
const meta = (c: string, b?: unknown) => json(META, c, b)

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
const celular = () => `319${String(10000000 + ((Number(S) * 31 + prox() * 7919) % 89999999)).padStart(8, '0')}`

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
/** Mexe em coluna que a guarda protege (só para simular o tempo passando). */
async function semGuarda(sql: string, params: unknown[] = []) {
  const c = await pool.connect()
  try {
    await c.query('BEGIN')
    await c.query('ALTER TABLE tele_pedidos DISABLE TRIGGER tele_pedidos_guarda')
    await c.query(sql, params)
    await c.query('ALTER TABLE tele_pedidos ENABLE TRIGGER tele_pedidos_guarda')
    await c.query('COMMIT')
  } catch (e) {
    await c.query('ROLLBACK')
    throw e
  } finally {
    c.release()
  }
}

async function medicoComLogin(ADM: string, nome: string, video = true, escrita = true) {
  const cpf = cpfCom(`7${S}${prox()}0000`.slice(0, 9))
  const email = `med${S}${prox()}@teste.local`
  const r = await chamar('POST', '/api/admin/clinics', ADM, {
    clinic: { name: `Consultório ${nome}`, plan: 'consultorio' },
    initialUser: { fullName: nome, email, password: 'senha-do-medico-1', cpf, crm: `9${S.slice(-4)}${prox()}`, crmUf: 'MG' },
  })
  if (r.status !== 201) throw new Error(`médico não criado: ${msg(r)}`)
  const u = await um(`SELECT id, clinic_id FROM users WHERE email = $1`, [email])
  await q(`UPDATE users SET crm_verificado_em = now(), crm_verificacao_fonte = 'manual', crm_verificado_por = 1, phone = $2 WHERE id = $1`, [u.id, celular()])
  const m = await um(
    `INSERT INTO tele_medicos (user_id, clinic_id, aceita_video, aceita_escrita, termos_versao, termos_aceitos_em) VALUES ($1, $2, $3, $4, '2026-12-19', now()) RETURNING id`,
    [u.id, u.clinic_id, video, escrita]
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
  return { medico: Number(m.id), user: Number(u.id), nome, email, token: login.body.token as string }
}

/** Entrada completa do paciente pelo código do WhatsApp (lido na Meta falsa). */
async function pacienteEntra(cel: string) {
  const antes = ((await meta('/_mensagens')) as any[]).length
  const r = await chamar('POST', '/api/paciente/codigo', null, { celular: cel })
  if (r.status !== 200) throw new Error(`código não pedido: ${msg(r)}`)
  const m = ((await meta('/_mensagens')) as any[]).slice(antes).find((x) => x.template === 'codigo_verificacao')
  const e = await chamar('POST', '/api/paciente/entrar', null, { celular: cel, codigo: m?.corpo?.[0] })
  if (e.status !== 200) throw new Error(`não entrou: ${msg(e)}`)
  return e.body.data.token as string
}
async function titular(tok: string, nome = 'Marina Duarte Lopes') {
  const r = await chamar('POST', '/api/paciente/pessoas', tok, { nome, nascimento: '1990-05-12', sexo: 'F', cpf: cpfCom(`4${S}${prox()}0000`.slice(0, 9)) })
  if (r.status !== 200) throw new Error(`titular: ${msg(r)}`)
  return r.body.data.id as number
}
const CONSENT = { consentimentos: ['telemedicina', 'dados_saude', 'ausencia'], versao: '2026-12-21' }
async function pedidoEnviado(tok: string, pessoaId: number, modalidade: 'video' | 'escrita', queixa = 'Tosse seca há quatro dias, piora à noite.') {
  const c = await chamar('POST', '/api/paciente/pedidos', tok, { pessoaId, modalidade, alarmes: [] })
  if (c.status !== 200) throw new Error(`pedido: ${msg(c)}`)
  const codigo = c.body.data.codigo
  await chamar('PUT', `/api/paciente/pedidos/${codigo}/queixa`, tok, { queixa })
  const e = await chamar('POST', `/api/paciente/pedidos/${codigo}/enviar`, tok, CONSENT)
  return { codigo, r: e }
}
const pedidoDb = (codigo: string) => um(`SELECT * FROM tele_pedidos WHERE codigo = $1`, [codigo])
const ofertasDb = async (codigo: string) =>
  (await q(`SELECT o.* FROM tele_ofertas o JOIN tele_pedidos p ON p.id = o.pedido_id WHERE p.codigo = $1 ORDER BY o.medico_id`, [codigo])).rows

function assinar(corpo: string) {
  const t = Math.floor(Date.now() / 1000)
  const chave = createHmac('sha256', TOKEN_META).update('medbula-status-v1').digest('hex')
  return `t=${t},v1=${createHmac('sha256', chave).update(`${t}.${corpo}`).digest('hex')}`
}

// Arquivos de teste: JPEG e PNG com metadado "secreto" que tem de sair.
function jpegComExif() {
  const seg = (marca: number, dados: Buffer) => {
    const b = Buffer.alloc(4)
    b[0] = 0xff
    b[1] = marca
    b.writeUInt16BE(dados.length + 2, 2)
    return Buffer.concat([b, dados])
  }
  const jfif = Buffer.from([0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00])
  const exif = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), Buffer.from('GPS-SEGREDO-LAT-19.66-LON-43.79 iPhone 15', 'latin1')])
  const sof = Buffer.from([0x08, 0x00, 0x30, 0x00, 0x40, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01])
  const sos = Buffer.from([0x03, 0x01, 0x00, 0x02, 0x11, 0x03, 0x11, 0x00, 0x3f, 0x00])
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    seg(0xe0, jfif),
    seg(0xe1, exif),
    seg(0xfe, Buffer.from('comentario SEGREDO', 'latin1')),
    seg(0xc0, sof),
    seg(0xda, sos),
    Buffer.from([0x12, 0x34, 0x56, 0x78, 0xff, 0x00, 0x9a]),
    Buffer.from([0xff, 0xd9]),
  ])
}
function pngComTexto() {
  const chunk = (tipo: string, dados: Buffer) => {
    const t = Buffer.alloc(8)
    t.writeUInt32BE(dados.length, 0)
    t.write(tipo, 4, 'latin1')
    return Buffer.concat([t, dados, Buffer.alloc(4)])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(10, 0)
  ihdr.writeUInt32BE(5, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('tEXt', Buffer.from('Comment\0SEGREDO-PNG', 'latin1')),
    chunk('IDAT', Buffer.from([1, 2, 3, 4])),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

const IA = 'http://127.0.0.1:5596'
async function pedidoPago(tok: string, pessoaId: number, medico: { medico: number; token: string }, queixa: string) {
  const e = await pedidoEnviado(tok, pessoaId, 'video', queixa)
  const p = await pedidoDb(e.codigo)
  const of = await esperar(() => um(`SELECT id FROM tele_ofertas WHERE pedido_id = $1 AND medico_id = $2`, [p.id, medico.medico]), (x) => !!x)
  const a = await chamar('POST', `/api/rede/ofertas/${of.id}/aceitar`, medico.token, {})
  if (a.status !== 200) throw new Error(`aceite: ${msg(a)}`)
  const cob = await esperar(() => um(`SELECT * FROM tele_cobrancas WHERE pedido_id = $1 AND status = 'ativa'`, [p.id]), (x) => !!x)
  await efi('/_pagar', { txid: cob.txid })
  await esperar(() => pedidoDb(e.codigo), (x) => x.status === 'pago')
  return pedidoDb(e.codigo)
}
const tokenDaSala = async (tok: string, codigo: string) =>
  String((await esperar(() => chamar('GET', `/api/paciente/pedidos/${codigo}`, tok), (x) => !!x.body?.data?.sala)).body.data.sala).split('/sala/')[1]

function assinarStatus(corpo: string) {
  const t = Math.floor(Date.now() / 1000)
  const chave = createHmac('sha256', TOKEN_META).update('medbula-status-v1').digest('hex')
  return `t=${t},v1=${createHmac('sha256', chave).update(`${t}.${corpo}`).digest('hex')}`
}
async function repassar(envio: string, wamid: string | null, status: string, erros?: unknown) {
  const corpo = JSON.stringify({ statuses: [{ envio, wamid, status, timestamp: String(Math.floor(Date.now() / 1000)), erros }] })
  return chamar('POST', '/api/webhooks/whatsapp/status', null, corpo, { 'X-MedBula-Assinatura': assinarStatus(corpo) })
}
const metaF = async (p: string, corpo?: unknown) =>
  (await fetch(`${META}${p}`, { method: corpo ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' }, body: corpo ? JSON.stringify(corpo) : undefined })).json()

async function main() {
  await efi('/_reiniciar', {})
  await meta('/_reiniciar', {})
  const login = await chamar('POST', '/api/auth/login', null, { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_SENHA })
  const ADM = login.body?.token
  await chamar('POST', '/api/admin/rede/precos', ADM, { modalidade: 'video', honorarioCentavos: 3200, taxaCentavos: 790 })
  await chamar('POST', '/api/admin/rede/precos', ADM, { modalidade: 'escrita', honorarioCentavos: 2500, taxaCentavos: 490 })
  await chamar('POST', '/api/admin/rede/dinheiro/webhook', ADM, {})
  const D = await medicoComLogin(ADM, 'Dora Dermato Silva')
  const G = await medicoComLogin(ADM, 'Gil Geral Souza')
  const X = await medicoComLogin(ADM, 'Xica Pediatra Lima')
  const disponivel = (m: any) => chamar('PUT', '/api/rede/recebimento', m.token, { ligado: true })
  const indisponivel = (m: any) => chamar('PUT', '/api/rede/recebimento', m.token, { ligado: false })

  // PREPARAR=1: só monta o cenário para o teste de navegador (telas/rede_cta.py) e sai.
  if (process.env.PREPARAR) {
    await chamar('PATCH', '/api/admin/rede/config', ADM, { toleranciaFaltaMin: 5 })
    for (const m of [D, G, X]) await disponivel(m)
    const cenario: any = { medicos: { D: { email: D.email, id: D.medico }, G: { email: G.email, id: G.medico }, X: { email: X.email, id: X.medico } }, pedidos: [] }
    for (const [m, queixa, nome] of [
      [G, 'Dor de garganta há três dias, com febre baixa à noite. Sem alergia a remédio.', 'Marina Duarte Lopes'],
      [D, 'Tosse seca há uma semana, piora quando deito.', 'Paulo Reis Nogueira'],
    ] as any[]) {
      const tok = await pacienteEntra(celular())
      const pes = await titular(tok, nome)
      const c = await chamar('POST', '/api/paciente/pedidos', tok, { pessoaId: pes, modalidade: 'video', alarmes: [] })
      const codigo = c.body.data.codigo
      await chamar('PUT', `/api/paciente/pedidos/${codigo}/queixa`, tok, { queixa })
      if (m === G) await enviarFoto(tok, codigo, readFileSync('/home/claude/medbula/telas/foto_pele.jpg'), 'garganta.jpg', 'image/jpeg')
      // Só o médico do cenário fica disponível enquanto o pedido sai.
      for (const o of [D, G, X]) if (o !== m) await indisponivel(o)
      await chamar('POST', `/api/paciente/pedidos/${codigo}/enviar`, tok, CONSENT)
      const p = await pedidoDb(codigo)
      const of = await esperar(() => um(`SELECT id FROM tele_ofertas WHERE pedido_id = $1 AND medico_id = $2`, [p.id, m.medico]), (x) => !!x)
      await chamar('POST', `/api/rede/ofertas/${of.id}/aceitar`, m.token, {})
      const cob = await esperar(() => um(`SELECT * FROM tele_cobrancas WHERE pedido_id = $1 AND status = 'ativa'`, [p.id]), (x) => !!x)
      await efi('/_pagar', { txid: cob.txid })
      const pago = await esperar(() => pedidoDb(codigo), (x) => x.status === 'pago')
      cenario.pedidos.push({ codigo, id: pago.id, consulta: pago.appointment_id, paciente: tok, sala: await tokenDaSala(tok, codigo), medico: m.email })
      for (const o of [D, G, X]) await disponivel(o)
    }
    console.log('CENARIO ' + JSON.stringify(cenario))
    return
  }

  console.log('\n[1] Só vídeo no lançamento')
  let r = await chamar('GET', '/api/public/medico-online')
  ck('a vitrine diz vídeo aberto e escrito fechado', r.status === 200 && r.body.data.modalidades?.video === true && r.body.data.modalidades?.escrita === false, JSON.stringify(r.body?.data?.modalidades))
  const P1 = await pacienteEntra(celular())
  const t1 = await titular(P1)
  r = await chamar('POST', '/api/paciente/pedidos', P1, { pessoaId: t1, modalidade: 'escrita', alarmes: [] })
  ck('pedido escrito: 409 MODALIDADE_FECHADA', r.status === 409 && r.body.code === 'MODALIDADE_FECHADA', msg(r))
  r = await chamar('PATCH', '/api/admin/rede/config', ADM, { minutosOfertaArea: 99 })
  ck('config fora do limite: 422', r.status === 422, msg(r))
  r = await chamar('PATCH', '/api/admin/rede/config', ADM, { minutosOfertaArea: 2, medicoEntraEmMin: 10 })
  ck('config da segunda onda gravada', r.status === 200 && r.body.data.config.minutosOfertaArea === 2 && r.body.data.config.escritaAberta === false, msg(r))

  console.log('\n[2] Áreas do médico')
  r = await chamar('PATCH', '/api/rede/areas', D.token, { areas: ['area_inventada'], atendeGeral: false })
  ck('área que não existe: 422', r.status === 422 && r.body.code === 'AREA_INVALIDA', msg(r))
  r = await chamar('PATCH', '/api/rede/areas', D.token, { areas: [], atendeGeral: false })
  ck('nenhuma área e sem clínica geral: 422', r.status === 422 && r.body.code === 'SEM_AREA', msg(r))
  r = await chamar('PATCH', '/api/rede/areas', D.token, { areas: ['dermatologia', 'dermatologia'], atendeGeral: false })
  ck('D: só dermatologia', r.status === 200 && JSON.stringify(r.body.data.medico.areas) === '["dermatologia"]' && r.body.data.medico.atendeGeral === false, msg(r))
  r = await chamar('PATCH', '/api/rede/areas', X.token, { areas: ['pediatria'], atendeGeral: true })
  ck('X: pediatria e clínica geral', r.status === 200 && r.body.data.medico.atendeGeral === true)
  r = await chamar('GET', '/api/rede/eu', G.token)
  ck('G não mexeu: clínica geral por padrão', r.body?.data?.medico?.atendeGeral === true && r.body.data.medico.areasEscolhidas === false, JSON.stringify(r.body?.data?.medico?.areas))
  for (const m of [D, G, X]) await disponivel(m)

  console.log('\n[3] Triagem pela IA: pele vai primeiro à dermatologia')
  const e1 = await pedidoEnviado(P1, t1, 'video', 'Marina aqui. Tenho manchas vermelhas na pele com coceira há uma semana. Meu telefone é 31 98888-7777.')
  let p1 = await pedidoDb(e1.codigo)
  ck('a IA escolheu dermatologia e ficou registrado', p1.especialidade === 'dermatologia' && p1.triagem_origem === 'ia' && !!p1.triagem_em && !!p1.triagem_modelo, JSON.stringify({ e: p1.especialidade, o: p1.triagem_origem, m: p1.triagem_modelo }))
  const enviado = (await (await fetch(`${IA}/_triagem`)).json() as any).usuario as string
  ck('a IA recebeu idade e sexo, sem o nome nem o telefone', /Idade: \d+/.test(enviado) && !enviado.includes('Marina') && !enviado.includes('98888') && enviado.includes('coceira'), enviado.slice(-160))
  ck('e só as áreas com médico na rede', enviado.includes('dermatologia:') && enviado.includes('pediatria:') && !enviado.includes('cardiologia:'))
  let of1 = await ofertasDb(e1.codigo)
  ck('primeira onda: só a dermatologista', of1.length === 1 && of1[0].medico_id === D.medico && of1[0].onda === 1 && !p1.oferta_geral_em, JSON.stringify(of1.map((o: any) => [o.medico_id, o.onda])))
  ck('a trilha não guarda o relato', !JSON.stringify((await q(`SELECT * FROM tele_eventos WHERE pedido_id = $1`, [p1.id])).rows).includes('coceira'))
  await dorme(2500)
  ck('antes do prazo a oferta continua só na área', (await ofertasDb(e1.codigo)).length === 1)
  const expiraAntes = String(p1.oferta_expira_em)
  await semGuarda(`UPDATE tele_pedidos SET enviado_em = now() - interval '3 minutes' WHERE id = $1`, [p1.id])
  of1 = await esperar(() => ofertasDb(e1.codigo), (l) => l.length === 3)
  p1 = await pedidoDb(e1.codigo)
  ck('passado o prazo: segunda onda para os outros dois', of1.length === 3 && of1.filter((o: any) => o.onda === 2).length === 2 && !!p1.oferta_geral_em, JSON.stringify(of1.map((o: any) => [o.medico_id, o.onda])))
  ck('o prazo total da oferta não mudou', String(p1.oferta_expira_em) === expiraAntes)
  await dorme(2500)
  ck('a segunda onda não se repete', (await ofertasDb(e1.codigo)).length === 3)
  const zap = await esperar(async () => ((await meta('/_mensagens')) as any[]).filter((m) => m.template === 'medbula_oferta_pedido'), (l) => l.length >= 3)
  ck('WhatsApp da oferta para as duas ondas', zap.length === 3, String(zap.length))
  let erro = ''
  try { await q(`UPDATE tele_pedidos SET triagem_origem = 'padrao' WHERE id = $1`, [p1.id]) } catch (e: any) { erro = e.message }
  ck('a triagem não muda depois do envio', /triagem só é gravada/.test(erro), erro)
  erro = ''
  try { await q(`UPDATE tele_pedidos SET oferta_geral_em = now() WHERE id = $1`, [p1.id]) } catch (e: any) { erro = e.message }
  ck('a abertura a todos não muda', /não muda/.test(erro), erro)
  erro = ''
  try { await q(`UPDATE tele_ofertas SET onda = 1 WHERE id = $1`, [of1.find((o: any) => o.onda === 2).id]) } catch (e: any) { erro = e.message }
  ck('a onda da oferta não muda', /onda da oferta/.test(erro), erro)

  console.log('\n[4] Pedido pelo vídeo, do Pix ao honorário liberado')
  const ofD = of1.find((o: any) => o.medico_id === D.medico)
  r = await chamar('POST', `/api/rede/ofertas/${ofD.id}/aceitar`, D.token, {})
  ck('a dermatologista aceita', r.status === 200, msg(r))
  const cob1 = await esperar(() => um(`SELECT * FROM tele_cobrancas WHERE pedido_id = $1 AND status = 'ativa'`, [p1.id]), (x) => !!x)
  await efi('/_pagar', { txid: cob1.txid })
  p1 = await esperar(() => pedidoDb(e1.codigo), (x) => x.status === 'pago')
  const tok1 = await tokenDaSala(P1, e1.codigo)
  ck('pago: a sala abre sozinha e o paciente recebe o link', tok1?.length === 32 && !!(await um(`SELECT 1 FROM tele_salas WHERE appointment_id = $1 AND encerrada_em IS NULL`, [p1.appointment_id])))
  r = await chamar('GET', `/api/paciente/pedidos/${e1.codigo}`, P1)
  ck('sem RQE, o paciente não vê "especialista"', r.body.data.medico?.especialidade === null, JSON.stringify(r.body.data.medico))
  r = await chamar('GET', `/api/rede/consultas/${p1.appointment_id}/pedido`, D.token)
  ck('a médica que aceitou lê o relato', r.status === 200 && r.body.data?.queixa?.includes('coceira') && r.body.data.status === 'pago', msg(r))
  r = await chamar('GET', `/api/rede/consultas/${p1.appointment_id}/pedido`, G.token)
  ck('outro médico não lê', r.status === 200 && r.body.data === null, msg(r))
  r = await chamar('POST', `/api/rede/consultas/${p1.appointment_id}/concluir`, D.token, { desfecho: 'resolvido' })
  ck('concluir sem o paciente ter entrado: 409', r.status === 409 && r.body.code === 'PACIENTE_NAO_ENTROU', msg(r))
  r = await chamar('PATCH', `/api/appointments/${p1.appointment_id}`, D.token, { status: 'completed' })
  ck('finalizar pelo caminho comum: 409 PEDIDO_BULA', r.status === 409 && r.body.code === 'PEDIDO_BULA', msg(r))
  r = await chamar('POST', `/api/consultas/${p1.appointment_id}/sala/entrar`, D.token, {})
  p1 = await pedidoDb(e1.codigo)
  ck('médica entra na chamada: pedido em atendimento', r.status === 200 && p1.status === 'em_atendimento' && !!p1.medico_entrou_em && !!p1.iniciado_em, `${r.status} ${p1.status}`)
  r = await chamar('POST', `/api/rede/consultas/${p1.appointment_id}/ausente`, D.token, {})
  ck('falta antes da tolerância: 409', r.status === 409 && r.body.code === 'TOLERANCIA', msg(r))
  r = await chamar('POST', `/api/public/salas/${tok1}/entrar`, null, { consentimento: true, versao: '2026-12-21b' })
  p1 = await pedidoDb(e1.codigo)
  ck('paciente entra na sala: marcado no pedido', r.status === 200 && !!p1.paciente_entrou_em, msg(r))
  r = await chamar('POST', `/api/rede/consultas/${p1.appointment_id}/ausente`, D.token, {})
  ck('com o paciente na sala não é falta: 409', r.status === 409 && r.body.code === 'PACIENTE_ENTROU', msg(r))
  r = await chamar('POST', `/api/rede/consultas/${p1.appointment_id}/concluir`, D.token, { desfecho: 'talvez' })
  ck('desfecho inválido: 422', r.status === 422)
  r = await chamar('POST', `/api/rede/consultas/${p1.appointment_id}/concluir`, G.token, { desfecho: 'resolvido' })
  ck('outro médico não conclui: 404', r.status === 404, msg(r))
  r = await chamar('POST', `/api/rede/consultas/${p1.appointment_id}/concluir`, D.token, { desfecho: 'resolvido' })
  p1 = await pedidoDb(e1.codigo)
  ck('concluir: pedido concluído com desfecho', r.status === 200 && p1.status === 'concluido' && p1.desfecho === 'resolvido', msg(r))
  ck('consulta realizada e prontuário fechado', (await um(`SELECT status FROM appointments WHERE id = $1`, [p1.appointment_id])).status === 'completed' && !!(await um(`SELECT finalizado_em FROM medical_records WHERE appointment_id = $1`, [p1.appointment_id]))?.finalizado_em)
  ck('honorário liberado', (await um(`SELECT status FROM tele_repasses WHERE pedido_id = $1`, [p1.id]))?.status === 'liberado')
  ck('sala encerrada', !(await um(`SELECT 1 FROM tele_salas WHERE appointment_id = $1 AND encerrada_em IS NULL`, [p1.appointment_id])))
  r = await chamar('POST', `/api/rede/consultas/${p1.appointment_id}/concluir`, D.token, { desfecho: 'presencial' })
  ck('concluir de novo: 409', r.status === 409, msg(r))
  r = await chamar('GET', `/api/paciente/pedidos/${e1.codigo}`, P1)
  ck('o paciente vê o pedido concluído', r.body.data.status === 'concluido' && !r.body.data.sala)

  console.log('\n[5] Clínica geral, área sem médico disponível, IA lenta e IA inventando')
  await disponivel(D)
  const e2 = await pedidoEnviado(P1, t1, 'video', 'Tosse seca há quatro dias, piora à noite.')
  const p2 = await pedidoDb(e2.codigo)
  const of2 = await ofertasDb(e2.codigo)
  ck('tosse: IA diz geral; vai a quem atende clínica geral (G e X), não à dermato', p2.especialidade === null && p2.triagem_origem === 'ia' && of2.length === 2 && !of2.some((o: any) => o.medico_id === D.medico) && !p2.oferta_geral_em, JSON.stringify(of2.map((o: any) => o.medico_id)))
  await chamar('POST', `/api/paciente/pedidos/${e2.codigo}/cancelar`, P1)
  await indisponivel(X)
  const e3 = await pedidoEnviado(P1, t1, 'video', 'CRIANCA com febre baixa desde ontem, comendo bem.')
  const p3 = await pedidoDb(e3.codigo)
  const of3 = await ofertasDb(e3.codigo)
  ck('pediatria sem pediatra disponível: abre para todos na hora', p3.especialidade === 'pediatria' && !!p3.oferta_geral_em && of3.length === 2 && of3.every((o: any) => o.onda === 2), JSON.stringify(of3.map((o: any) => [o.medico_id, o.onda])))
  await chamar('POST', `/api/paciente/pedidos/${e3.codigo}/cancelar`, P1)
  const t0 = Date.now()
  const e4 = await pedidoEnviado(P1, t1, 'video', 'DEMORA manchas na pele que coçam bastante.')
  const p4 = await pedidoDb(e4.codigo)
  ck('IA lenta: em 8 s o pedido segue como geral', p4.triagem_origem === 'padrao' && p4.especialidade === null && Date.now() - t0 < 10500, `${Date.now() - t0} ms`)
  await chamar('POST', `/api/paciente/pedidos/${e4.codigo}/cancelar`, P1)
  const e5 = await pedidoEnviado(P1, t1, 'video', 'INVENTA uma dor no joelho ao subir escada.')
  const p5 = await pedidoDb(e5.codigo)
  ck('IA devolve área fora da lista: geral', p5.triagem_origem === 'padrao' && p5.especialidade === null)
  await chamar('POST', `/api/paciente/pedidos/${e5.codigo}/cancelar`, P1)

  console.log('\n[6] Paciente não aparece: retido, remarca, libera')
  await disponivel(G)
  const p6 = await pedidoPago(P1, t1, G, 'Dor de garganta e febre baixa desde ontem.')
  r = await chamar('POST', `/api/rede/consultas/${p6.appointment_id}/ausente`, G.token, {})
  ck('falta sem o médico ter entrado: 409', r.status === 409 && r.body.code === 'FORA_DE_HORA', msg(r))
  await chamar('POST', `/api/consultas/${p6.appointment_id}/sala/entrar`, G.token, {})
  await semGuarda(`UPDATE tele_pedidos SET medico_entrou_em = now() - interval '11 minutes' WHERE id = $1`, [p6.id])
  r = await chamar('GET', `/api/rede/consultas/${p6.appointment_id}/pedido`, G.token)
  ck('a tela sabe que a falta já pode ser marcada', !!r.body.data.ausenciaAPartirDe && new Date(r.body.data.ausenciaAPartirDe).getTime() < Date.now())
  r = await chamar('POST', `/api/rede/consultas/${p6.appointment_id}/ausente`, G.token, {})
  let p6b = await pedidoDb(p6.codigo)
  ck('paciente ausente: em averiguação, honorário retido', r.status === 200 && p6b.status === 'paciente_ausente' && (await um(`SELECT status FROM tele_repasses WHERE pedido_id = $1`, [p6.id])).status === 'previsto', msg(r))
  ck('consulta marcada como falta e sala encerrada', (await um(`SELECT status FROM appointments WHERE id = $1`, [p6.appointment_id])).status === 'no_show' && !(await um(`SELECT 1 FROM tele_salas WHERE appointment_id = $1 AND encerrada_em IS NULL`, [p6.appointment_id])))
  r = await chamar('POST', `/api/admin/rede/pedidos/${p6.codigo}/decidir`, G.token, { decisao: 'liberar', motivo: 'Tentativa do médico' })
  ck('médico não decide averiguação: 403', r.status === 403)
  r = await chamar('POST', `/api/admin/rede/pedidos/${p6.codigo}/decidir`, ADM, { decisao: 'liberar', motivo: 'x' })
  ck('decisão sem motivo de verdade: 422', r.status === 422)
  r = await chamar('POST', `/api/admin/rede/pedidos/${p6.codigo}/decidir`, ADM, { decisao: 'remarcar', motivo: 'Paciente ficou sem internet' })
  ck('remarcar sem data: 422', r.status === 422, msg(r))
  const quando = new Date(Date.now() + 3600_000).toISOString()
  r = await chamar('POST', `/api/admin/rede/pedidos/${p6.codigo}/decidir`, ADM, { decisao: 'remarcar', motivo: 'Paciente ficou sem internet', quando })
  p6b = await pedidoDb(p6.codigo)
  ck('remarcado: pago de novo, consulta nova, sala nova', r.status === 200 && p6b.status === 'pago' && p6b.remarcacoes === 1 && p6b.appointment_id !== p6.appointment_id && !!(await um(`SELECT 1 FROM tele_salas WHERE appointment_id = $1 AND encerrada_em IS NULL`, [p6b.appointment_id])), msg(r))
  await dorme(2500)
  ck('consulta remarcada para depois não conta como médico ausente', (await pedidoDb(p6.codigo)).status === 'pago')
  await chamar('POST', `/api/consultas/${p6b.appointment_id}/sala/entrar`, G.token, {})
  await semGuarda(`UPDATE tele_pedidos SET medico_entrou_em = now() - interval '11 minutes' WHERE id = $1`, [p6.id])
  await chamar('POST', `/api/rede/consultas/${p6b.appointment_id}/ausente`, G.token, {})
  r = await chamar('POST', `/api/admin/rede/pedidos/${p6.codigo}/decidir`, ADM, { decisao: 'remarcar', motivo: 'Segunda tentativa', quando })
  ck('segunda remarcação: 409 (limite)', r.status === 409 && r.body.code === 'LIMITE_REMARCACAO', msg(r))
  r = await chamar('POST', `/api/admin/rede/pedidos/${p6.codigo}/decidir`, ADM, { decisao: 'liberar', motivo: 'Paciente faltou duas vezes' })
  p6b = await pedidoDb(p6.codigo)
  ck('liberar: concluído por ausência, honorário liberado', r.status === 200 && p6b.status === 'concluido' && p6b.desfecho === 'ausencia_paciente' && (await um(`SELECT status FROM tele_repasses WHERE pedido_id = $1`, [p6.id])).status === 'liberado', msg(r))
  r = await chamar('POST', `/api/admin/rede/pedidos/${p6.codigo}/decidir`, ADM, { decisao: 'devolver', motivo: 'Mudei de ideia' })
  ck('decidir de novo: 409', r.status === 409, msg(r))

  console.log('\n[7] Paciente ausente com devolução; médico que não aparece')
  await disponivel(G)
  const p7 = await pedidoPago(P1, t1, G, 'Dor nas costas depois de carregar peso ontem.')
  await chamar('POST', `/api/consultas/${p7.appointment_id}/sala/entrar`, G.token, {})
  await semGuarda(`UPDATE tele_pedidos SET medico_entrou_em = now() - interval '11 minutes' WHERE id = $1`, [p7.id])
  await chamar('POST', `/api/rede/consultas/${p7.appointment_id}/ausente`, G.token, {})
  r = await chamar('POST', `/api/admin/rede/pedidos/${p7.codigo}/decidir`, ADM, { decisao: 'devolver', motivo: 'Link não chegou ao paciente' })
  ck('devolver: não atendido, crédito cancelado e devolução na fila', r.status === 200 && (await pedidoDb(p7.codigo)).status === 'nao_atendido' && (await um(`SELECT status FROM tele_repasses WHERE pedido_id = $1`, [p7.id])).status === 'cancelado' && !!(await um(`SELECT 1 FROM tele_devolucoes WHERE pedido_id = $1`, [p7.id])), msg(r))

  await disponivel(G)
  const p8 = await pedidoPago(P1, t1, G, 'Azia forte depois das refeições há três dias.')
  await dorme(2500)
  ck('dentro do prazo, o varredor não mexe', (await pedidoDb(p8.codigo)).status === 'pago')
  await semGuarda(`UPDATE tele_pedidos SET pago_em = now() - interval '11 minutes' WHERE id = $1`, [p8.id])
  const p8b = await esperar(() => pedidoDb(p8.codigo), (x) => x.status === 'nao_atendido')
  ck('médico não entrou no prazo: não atendido pelo sistema', p8b.status === 'nao_atendido' && (await um(`SELECT ator_tipo, motivo FROM tele_eventos WHERE pedido_id = $1 AND para = 'nao_atendido'`, [p8.id])).ator_tipo === 'sistema')
  ck('devolução automática na fila e crédito cancelado', !!(await um(`SELECT 1 FROM tele_devolucoes WHERE pedido_id = $1`, [p8.id])) && (await um(`SELECT status FROM tele_repasses WHERE pedido_id = $1`, [p8.id])).status === 'cancelado')
  ck('o médico parou de receber (não entrou no vídeo) e a sala fechou', !!(await um(`SELECT 1 FROM tele_medicos WHERE id = $1 AND NOT recebe_ofertas AND recebe_desligado_motivo = 'faltou_video'`, [G.medico])) && !(await um(`SELECT 1 FROM tele_salas WHERE appointment_id = $1 AND encerrada_em IS NULL`, [p8.appointment_id])))
  r = await chamar('GET', `/api/paciente/pedidos/${p8.codigo}`, P1)
  ck('o paciente vê não atendido, com a devolução', r.body.data.status === 'nao_atendido' && !!r.body.data.devolucao, JSON.stringify(r.body.data.devolucao))

  // ------------------------------------------------------------------ convite em massa
  console.log('\nConvite em massa')
  await metaF('/_reiniciar', {})
  const gCrm = await um(`SELECT crm, crm_uf FROM users WHERE id = (SELECT user_id FROM tele_medicos WHERE id = $1)`, [G.medico])
  const csv = [
    'id;nome;crm;uf;celular;email',
    '901;Dra. ANA paula Souza;90001;MG;(31) 99111-0001;ana@teste.med',
    '902;Bruno Lima;90002;SP;11991110002;',
    '903;Carla Dias;90003;RJ;21 3333-4444;',
    '904;Ana Repetida;90001;MG;31991110009;',
    `905;Quem ja tem conta;${gCrm.crm};${gCrm.crm_uf};31991110010;`,
    '906;"Dias; Eva";90006;BA;5571991110006;eva@teste.med',
    '907;X;;MG;31991110011;',
  ].join('\n')
  r = await chamar('POST', '/api/admin/rede/convites/importar', ADM, { csv })
  const imp = r.body?.data ?? {}
  ck('importa a lista: 3 convites, o resto de fora com motivo', r.status === 200 && imp.criados === 3 && imp.fora.celular_invalido === 1 && imp.fora.repetido_no_arquivo === 1 && imp.fora.ja_tem_conta === 1 && imp.fora.dados_incompletos === 1, JSON.stringify(imp))
  const lote = imp.lote
  ck('convite nasce sem envio, com a origem do bula', (await um(`SELECT count(*)::int n FROM tele_convites WHERE onda = $1 AND canal = 'whatsapp' AND origem LIKE 'bula:medico:%' AND enviado_em IS NULL`, [lote])).n === 3)
  r = await chamar('POST', '/api/admin/rede/convites/importar', ADM, { csv })
  ck('importar de novo não duplica', r.status === 200 && r.body.data.criados === 0 && r.body.data.fora.ja_convidado === 3, JSON.stringify(r.body.data))
  r = await chamar('POST', '/api/admin/rede/convites/importar', G.token, { csv })
  ck('médico não importa lista', r.status === 403 || r.status === 401, String(r.status))
  r = await chamar('POST', '/api/admin/rede/convites/importar', ADM, { csv: 'nome;crm\nFulano de Tal;1' })
  ck('arquivo sem as colunas é recusado', r.status === 422 && r.body.code === 'CSV_COLUNAS', JSON.stringify(r.body))

  await metaF('/_falhar', { vezes: 1, codigo: 131026 })
  r = await chamar('POST', `/api/admin/rede/convites/lotes/${lote}/disparar`, ADM, {})
  ck('dispara o lote', r.status === 200 && r.body.data.naFila === 3, JSON.stringify(r.body))
  const envs = await esperar(async () => (await q(`SELECT e.*, c.nome FROM tele_convite_envios e JOIN tele_convites c ON c.id = e.convite_id WHERE c.onda = $1 ORDER BY e.id`, [lote])).rows, (v) => v.length === 3 && v.every((x) => x.status !== 'criado'))
  ck('grava antes de enviar: 2 aceitos e 1 erro de envio', envs.filter((x) => x.status === 'aceito' && x.wamid).length === 2 && envs.filter((x) => x.status === 'erro_envio' && x.erro_codigo === 131026).length === 1, JSON.stringify(envs.map((x) => x.status)))
  const msgs = (await metaF('/_mensagens')).filter((m: any) => m.template === 'medbula_convite_rede' && m.wamid)
  // Os envios saem em paralelo: a falha simulada pode cair em qualquer um dos três.
  const mAna = msgs.find((m: any) => m.to === '5531991110001') ?? msgs.find((m: any) => m.to === '5511991110002') ?? msgs[0]
  const mEva = msgs.find((m: any) => m.to === '5571991110006')
  if (mEva) ck('pontuação colada ao nome não vai para a mensagem', mEva.corpo[0] === 'Dias', mEva.corpo[0])
  ck('mensagem: primeiro nome, link do convite (um botão de URL só) e callback', msgs.length === 2 && /^[A-Za-z0-9_-]{20,64}$/.test(mAna.botao) && mAna.botao2 === null && /^medbula:convite:\d+$/.test(mAna.callback) && !/souza|lima|dias/i.test(mAna.corpo.join(' ')), JSON.stringify(mAna))
  if (mAna.to === '5531991110001') ck('nome com Dra. e maiúsculas vira "Ana"', mAna.corpo[0] === 'Ana', mAna.corpo[0])
  const eAna = envs.find((x) => x.telefone === mAna.to)
  r = await repassar(`convite:${eAna.id}`, eAna.wamid, 'delivered')
  ck('entrega chega pelo repasse do bula', r.status === 200 && (await um(`SELECT status FROM tele_convite_envios WHERE id = $1`, [eAna.id])).status === 'entregue', JSON.stringify(r.body))
  await repassar(`convite:${eAna.id}`, eAna.wamid, 'read')
  r = await chamar('GET', '/api/admin/rede/convites/lotes', ADM)
  const lt = (r.body?.data?.lotes ?? []).find((x: any) => x.lote === lote) ?? {}
  ck('números do lote', r.body.data.disponivel === true && lt.convites === 3 && lt.enviados === 2 && lt.entregues === 1 && lt.lidos === 1 && lt.falhas === 1 && lt.aEnviar === 1 && lt.erros?.[0]?.codigo === 131026, JSON.stringify(lt))
  ck('os números do lote não trazem nome nem telefone', !/Ana|Bruno|5531|5511/.test(JSON.stringify(r.body.data)))

  r = await chamar('GET', `/api/public/rede/convites/${mAna.botao}`)
  ck('o link da mensagem abre o convite', r.status === 200 && r.body.data.situacao === 'pendente', JSON.stringify(r.body).slice(0, 200))
  r = await chamar('POST', `/api/admin/rede/convites/lotes/${lote}/disparar`, ADM, {})
  ck('redisparo só leva quem teve erro de envio', r.status === 200 && r.body.data.naFila === 1, JSON.stringify(r.body))
  await esperar(async () => (await um(`SELECT count(*)::int n FROM tele_convite_envios e JOIN tele_convites c ON c.id = e.convite_id WHERE c.onda = $1 AND e.status = 'aceito'`, [lote])).n, (n) => n === 3)
  r = await chamar('POST', `/api/admin/rede/convites/lotes/${lote}/disparar`, ADM, {})
  ck('lote todo enviado: nada a enviar', r.status === 409 && r.body.code === 'NADA_A_ENVIAR', JSON.stringify(r.body))

  const outro = (await metaF('/_mensagens')).filter((m: any) => m.template === 'medbula_convite_rede' && m.wamid && m.to !== mAna.to)[0]
  r = await chamar('GET', `/api/public/rede/convites/${outro.botao}/recusar`)
  ck('abrir o link de sair (GET) não recusa nada', r.status === 404 && !(await um(`SELECT 1 FROM tele_convites WHERE celular = $1 AND recusado_em IS NOT NULL`, [outro.to])), String(r.status))
  r = await chamar('POST', `/api/public/rede/convites/${outro.botao}/recusar`, null, {})
  ck('"Não quero receber convites" (página do convite) marca a recusa', r.status === 200 && !!(await um(`SELECT 1 FROM tele_convites WHERE celular = $1 AND recusado_em IS NOT NULL`, [outro.to])), JSON.stringify(r.body))
  let erroB = ''
  try { await q(`UPDATE tele_convites SET recusado_em = NULL WHERE celular = $1`, [outro.to]) } catch (e: any) { erroB = e.message }
  ck('banco: a recusa não é desfeita', /recus/i.test(erroB), erroB)
  erroB = ''
  try { await q(`INSERT INTO tele_convite_envios (convite_id, enviado_por, telefone, template, idioma) SELECT id, criado_por, celular, 't', 'pt_BR' FROM tele_convites WHERE celular = $1`, [outro.to]) } catch (e: any) { erroB = e.message }
  ck('banco: quem recusou não recebe outra mensagem', erroB !== '', erroB)
  const csv2 = ['nome,crm,uf,celular', `Outro Nome,77777,PR,${outro.to}`, 'Fabio Reis,90010,MG,31991110020'].join('\n')
  r = await chamar('POST', '/api/admin/rede/convites/importar', ADM, { csv: csv2 })
  ck('lista nova: quem recusou fica de fora, o resto entra em outro lote', r.body.data.criados === 1 && r.body.data.fora.recusou_antes === 1 && r.body.data.lote === lote + 1, JSON.stringify(r.body.data))
  r = await chamar('GET', '/api/admin/rede/convites/lotes', ADM)
  ck('recusa aparece nos números', (r.body.data.lotes.find((x: any) => x.lote === lote) ?? {}).recusaram === 1)
  r = await chamar('POST', `/api/admin/rede/convites/lotes/${lote + 1}/parar`, ADM, {})
  ck('parar um lote que não está rodando não quebra', r.status === 200 && r.body.data.parado === false)

  // Erros seguidos (limite da Meta, modelo pausado): o lote para sozinho e poupa as tentativas.
  const csv3 = ['nome,crm,uf,celular', ...Array.from({ length: 30 }, (_, i) => `Medico Lote ${i},9${5000 + i},GO,629911${String(20000 + i)}`)].join('\n')
  r = await chamar('POST', '/api/admin/rede/convites/importar', ADM, { csv: csv3 })
  const lote3 = r.body.data.lote
  ck('lote de 30 importado', r.body.data.criados === 30, JSON.stringify(r.body.data))
  await metaF('/_falhar', { vezes: 100, codigo: 131048 })
  await chamar('POST', `/api/admin/rede/convites/lotes/${lote3}/disparar`, ADM, {})
  const l3 = await esperar(
    async () => ((await chamar('GET', '/api/admin/rede/convites/lotes', ADM)).body.data.lotes ?? []).find((x: any) => x.lote === lote3) ?? {},
    (x: any) => x.rodando === false && x.falhas >= 8
  )
  ck('8 erros seguidos param o lote sozinho, com o motivo na tela', l3.falhas >= 8 && l3.falhas <= 13 && /Parado sozinho/.test(l3.parouPor ?? '') && /131048/.test(l3.parouPor ?? ''), JSON.stringify({ falhas: l3.falhas, aEnviar: l3.aEnviar, parouPor: l3.parouPor }))
  ck('o resto do lote ficou sem gastar tentativa', (await um(`SELECT count(*)::int n FROM tele_convites c WHERE c.onda = $1 AND NOT EXISTS (SELECT 1 FROM tele_convite_envios e WHERE e.convite_id = c.id)`, [lote3])).n >= 17)
  await metaF('/_reiniciar', {})
}

main()
  .catch((e) => {
    console.error(e)
    falhas++
  })
  .finally(async () => {
    await pool.end()
    console.log(`\n${total - falhas}/${total} conferências passaram`)
    process.exit(falhas ? 1 : 0)
  })
