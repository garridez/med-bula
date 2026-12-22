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
  return { medico: Number(m.id), user: Number(u.id), nome, token: login.body.token as string }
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

async function main() {
  await efi('/_reiniciar', {})
  await meta('/_reiniciar', {})

  console.log('\n[1] Admin, preços, médicos')
  const login = await chamar('POST', '/api/auth/login', null, { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_SENHA })
  const ADM = login.body?.token
  ck('admin entra', !!ADM, msg(login))
  // O CTA lança só com vídeo; este portão cobre também o escrito.
  await chamar('PATCH', '/api/admin/rede/config', ADM, { escritaAberta: true })
  await chamar('POST', '/api/admin/rede/precos', ADM, { modalidade: 'video', honorarioCentavos: 3200, taxaCentavos: 790 })
  await chamar('POST', '/api/admin/rede/precos', ADM, { modalidade: 'escrita', honorarioCentavos: 2500, taxaCentavos: 490 })
  const w = await chamar('POST', '/api/admin/rede/dinheiro/webhook', ADM, {})
  ck('webhook da Efí cadastrado', w.status === 200, msg(w))
  const A = await medicoComLogin(ADM, 'Clara Mendes Prado')
  const B = await medicoComLogin(ADM, 'Rafael Antunes Lima')
  const C = await medicoComLogin(ADM, 'Sofia Ribeiro Castro')
  const D = await medicoComLogin(ADM, 'Paulo Henrique Sales', false, true)
  for (const m of [A, B, D]) {
    const r = await chamar('PUT', '/api/rede/recebimento', m.token, { ligado: true })
    ck(`${m.nome.split(' ')[0]} recebe pedidos`, r.status === 200 && r.body.data.medico.recebimento.recebendoAgora === true, msg(r))
  }
  // Aprovado já nasce recebendo: a Sofia desliga para o cenário ter quem não recebe.
  const rc = await chamar('PUT', '/api/rede/recebimento', C.token, { ligado: false })
  ck('Sofia desliga o recebimento', rc.status === 200 && rc.body.data.medico.recebimento.ligado === false, msg(rc))

  console.log('\n[2] Entrada do paciente pelo WhatsApp')
  let r = await chamar('POST', '/api/paciente/codigo', null, { celular: '3133334444' })
  ck('telefone fixo não serve: 422', r.status === 422 && r.body.code === 'CELULAR_INVALIDO', msg(r))
  const cel1 = celular()
  r = await chamar('POST', '/api/paciente/codigo', null, { celular: `(${cel1.slice(0, 2)}) ${cel1.slice(2, 7)}-${cel1.slice(7)}` })
  ck('código pedido (máscara aceita)', r.status === 200 && r.body.data.enviado === true && !('codigoDev' in r.body.data), msg(r))
  ck('a tela recebe o celular mascarado', r.body.data?.celular === `(${cel1.slice(0, 2)}) •••••-${cel1.slice(-4)}`, r.body.data?.celular)
  const msgs = (await meta('/_mensagens')) as any[]
  const mc = msgs.find((m) => m.template === 'codigo_verificacao')
  ck('template de autenticação: código no corpo e no botão', !!mc && /^\d{6}$/.test(mc.corpo[0]) && mc.botao === mc.corpo[0] && mc.to === `55${cel1}`, JSON.stringify(mc))
  ck('callback do código vai com o prefixo do med.bula', /^medbula:codigo:\d+$/.test(mc?.callback ?? ''), mc?.callback)
  const cod = await um(`SELECT * FROM plat_codigos WHERE celular = $1 ORDER BY id DESC LIMIT 1`, [`55${cel1}`])
  ck('o banco guarda o código em hash', !!cod && cod.codigo_hash.length === 64 && !cod.codigo_hash.includes(mc.corpo[0]))
  const errado = mc.corpo[0] === '000000' ? '111111' : '000000'
  r = await chamar('POST', '/api/paciente/entrar', null, { celular: cel1, codigo: errado })
  ck('código errado: 422 com tentativas restantes', r.status === 422 && /Restam 4/.test(msg(r)), msg(r))
  r = await chamar('POST', '/api/paciente/entrar', null, { celular: cel1, codigo: mc.corpo[0], origem: 'bula:amoxicilina' })
  const P1 = r.body?.data?.token
  ck('código certo: sessão pc_', r.status === 200 && /^pc_/.test(P1 ?? ''), msg(r))
  ck('a conta nasce verificada e com a origem', !!(await um(`SELECT 1 FROM plat_contas WHERE celular = $1 AND verificado_em IS NOT NULL AND origem_primeira = 'bula:amoxicilina'`, [`55${cel1}`])))
  r = await chamar('POST', '/api/paciente/entrar', null, { celular: cel1, codigo: mc.corpo[0] })
  ck('o mesmo código não entra de novo', r.status === 410, msg(r))
  const cel2 = celular()
  for (let i = 0; i < 3; i++) await chamar('POST', '/api/paciente/codigo', null, { celular: cel2 })
  r = await chamar('POST', '/api/paciente/codigo', null, { celular: cel2 })
  ck('quarto código em 15 min: 429', r.status === 429, msg(r))
  r = await chamar('GET', '/api/paciente/eu', null)
  ck('sem sessão: 401', r.status === 401)
  r = await chamar('GET', '/api/paciente/eu', A.token)
  ck('token de médico não abre a área do paciente', r.status === 401)
  r = await chamar('GET', '/api/rede/eu', P1)
  ck('token de paciente não abre a área do médico', r.status === 401)
  r = await chamar('GET', '/api/paciente/eu', P1)
  ck('eu: preços, disponibilidade e textos', r.status === 200 && r.body.data.precos.video.totalCentavos === 3990 && r.body.data.disponibilidade.video === 2 && r.body.data.disponibilidade.escrita === 3 && r.body.data.alarmes.itens.length >= 10 && r.body.data.consentimentos.itens.length === 3, JSON.stringify(r.body.data?.disponibilidade))
  ck('resposta do paciente não fica em cache', (r.headers?.get('cache-control') ?? '').includes('no-store'), r.headers?.get('cache-control') ?? '')

  console.log('\n[3] Titular e dependente')
  r = await chamar('POST', '/api/paciente/pessoas', P1, { nome: 'Joana Lopes', nascimento: '2016-03-01', sexo: 'F', cpf: cpfCom('123456789') })
  ck('a conta é de adulto: menor como titular, 422', r.status === 422 && r.body.code === 'MENOR', msg(r))
  r = await chamar('POST', '/api/paciente/pessoas', P1, { nome: 'Marina Duarte Lopes', nascimento: '1990-05-12', sexo: 'F' })
  ck('titular sem CPF: 422', r.status === 422 && r.body.code === 'CPF', msg(r))
  r = await chamar('POST', '/api/paciente/pessoas', P1, { nome: 'Marina Duarte Lopes', nascimento: '1990-05-12', sexo: 'F', cpf: '111.111.111-11' })
  ck('CPF inválido: 422', r.status === 422, msg(r))
  const tit1 = await titular(P1)
  ck('titular cadastrado', tit1 > 0)
  r = await chamar('POST', '/api/paciente/pessoas', P1, { nome: 'Joana Duarte Lopes', nascimento: '2016-03-01', sexo: 'F' })
  ck('dependente sem parentesco: 422', r.status === 422 && r.body.code === 'PARENTESCO', msg(r))
  r = await chamar('POST', '/api/paciente/pessoas', P1, { nome: 'Joana Duarte Lopes', nascimento: '2016-03-01', sexo: 'F', parentesco: 'filho' })
  const dep1 = r.body?.data?.id
  ck('dependente menor cadastrado', r.status === 200 && r.body.data.titular === false && r.body.data.idade >= 9, msg(r))

  console.log('\n[4] Sinal de alarme')
  r = await chamar('POST', '/api/paciente/pedidos', P1, { pessoaId: tit1, modalidade: 'video', alarmes: ['peito', 'invalido'] })
  const alarme = r.body?.data
  ck('alarme marcado: pedido fecha na hora, com orientação', r.status === 200 && alarme.status === 'alarme' && /192/.test(alarme.alarme?.texto ?? '') && alarme.alarme.itens.length === 1, msg(r))
  const pa = await pedidoDb(alarme.codigo)
  ck('sem queixa, sem preço, sem oferta, sem cobrança', pa.queixa === null && pa.preco_id === null && (await ofertasDb(alarme.codigo)).length === 0 && pa.alarme_motivo === 'peito')
  r = await chamar('POST', '/api/paciente/pedidos', P1, { pessoaId: tit1, modalidade: 'escrita', alarmes: ['autolesao'] })
  ck('pensamento de se machucar: orientação com CVV 188', r.body?.data?.alarme?.autolesao?.includes('188') === true, JSON.stringify(r.body?.data?.alarme))

  console.log('\n[5] Pedido por vídeo para o dependente')
  r = await chamar('POST', '/api/paciente/pedidos', P1, { pessoaId: dep1, modalidade: 'video', alarmes: [], origem: { tipo: 'bula', ref: 'amoxicilina', url: 'https://bula.com.br/amoxicilina' } })
  const cod1 = r.body?.data?.codigo
  ck('rascunho criado', r.status === 200 && r.body.data.status === 'rascunho' && /^[A-Z2-9]{8}$/.test(cod1 ?? ''), msg(r))
  r = await chamar('POST', '/api/paciente/pedidos', P1, { pessoaId: dep1, modalidade: 'video', alarmes: [] })
  ck('voltar ao começo retoma o mesmo rascunho', r.body?.data?.codigo === cod1, r.body?.data?.codigo)
  const QUEIXA = 'Febre de 38,5 desde ontem e dor de ouvido do lado direito. TEXTO-CLINICO-SIGILOSO'
  r = await chamar('PUT', `/api/paciente/pedidos/${cod1}/queixa`, P1, { queixa: QUEIXA })
  ck('queixa gravada', r.status === 200, msg(r))
  r = await enviarFoto(P1, cod1, jpegComExif(), 'IMG_0001.JPG', 'image/jpeg')
  const foto1 = r.body?.data
  ck('foto JPEG aceita, com largura e altura', r.status === 200 && foto1.mime === 'image/jpeg' && foto1.largura === 64 && foto1.altura === 48, msg(r))
  const guardada = await um(`SELECT chave_s3 FROM tele_pedido_anexos WHERE id = $1`, [foto1?.id])
  const arquivo = guardada && STORAGE ? readFileSync(join(STORAGE, guardada.chave_s3)) : Buffer.alloc(0)
  ck('o arquivo guardado não tem EXIF nem comentário', arquivo.length > 0 && !arquivo.includes('SEGREDO') && !arquivo.includes('Exif') && arquivo.includes(Buffer.from('JFIF')), String(arquivo.length))
  ck('a chave do arquivo fica em plataforma/pedidos', /^plataforma\/pedidos\/\d+\/anexos\/[0-9a-f-]{36}\.jpg$/.test(guardada?.chave_s3 ?? ''), guardada?.chave_s3)
  r = await enviarFoto(P1, cod1, pngComTexto(), 'print.png', 'image/png')
  const foto2 = r.body?.data
  ck('foto PNG aceita, texto removido', r.status === 200 && foto2.largura === 10 && foto2.altura === 5, msg(r))
  const baix = await baixar(`/api/paciente/fotos/${foto2?.id}`, P1)
  ck('o paciente baixa a própria foto, sem o metadado', baix.status === 200 && baix.headers?.get('content-type') === 'image/png' && !baix.bytes!.includes('SEGREDO-PNG'), String(baix.status))
  r = await enviarFoto(P1, cod1, Buffer.from('%PDF-1.4 não é foto'), 'exame.jpg', 'image/jpeg')
  ck('arquivo que não é foto: 422 (o tipo vem dos bytes)', r.status === 422 && r.body.code === 'FOTO_INVALIDA', msg(r))
  r = await chamar('DELETE', `/api/paciente/pedidos/${cod1}/fotos/${foto2?.id}`, P1)
  ck('no rascunho a foto pode sair', r.status === 200, msg(r))
  r = await chamar('POST', `/api/paciente/pedidos/${cod1}/enviar`, P1, { consentimentos: ['telemedicina'], versao: '2026-12-21' })
  ck('sem os três consentimentos: 422', r.status === 422 && r.body.code === 'CONSENTIMENTOS', msg(r))
  r = await chamar('POST', `/api/paciente/pedidos/${cod1}/enviar`, P1, { ...CONSENT, versao: '2020-01-01' })
  ck('termos de outra versão: 409', r.status === 409 && r.body.code === 'TERMOS_NOVOS', msg(r))
  const antesOferta = ((await meta('/_mensagens')) as any[]).length
  r = await chamar('POST', `/api/paciente/pedidos/${cod1}/enviar`, P1, CONSENT)
  ck('enviado: procurando médico, preço congelado', r.status === 200 && r.body.data.status === 'aberto' && r.body.data.valores.totalCentavos === 3990 && r.body.data.ofertas === 2, msg(r))
  const p1 = await pedidoDb(cod1)
  ck('prazo de oferta de 10 min', Math.abs(new Date(p1.oferta_expira_em).getTime() - Date.now() - 10 * 60_000) < 15_000)
  ck('consentimentos gravados com a versão', Number((await um(`SELECT count(*) AS n FROM tele_consentimentos WHERE pedido_id = $1 AND versao = '2026-12-21' AND ip_hash IS NOT NULL`, [p1.id])).n) === 3)
  const of1 = await ofertasDb(cod1)
  ck('oferta para quem atende vídeo e está disponível (A e B; não C nem D)', of1.length === 2 && of1.every((o: any) => [A.medico, B.medico].includes(o.medico_id)), JSON.stringify(of1.map((o: any) => o.medico_id)))
  const ofertasMeta = await esperar(
    async () => ((await meta('/_mensagens')) as any[]).slice(antesOferta).filter((m) => m.template === 'medbula_oferta_pedido'),
    (l) => l.length === 2
  )
  ck('WhatsApp da oferta para os dois', ofertasMeta.length === 2, String(ofertasMeta.length))
  ck('a oferta diz modalidade, idade, honorário e prazo', ofertasMeta[0]?.corpo?.[0] === 'Vídeo agora' && /^\d+ anos$/.test(ofertasMeta[0]?.corpo?.[1]) && ofertasMeta[0]?.corpo?.[2]?.includes('32,00') && ofertasMeta[0]?.corpo?.[3] === '10', JSON.stringify(ofertasMeta[0]?.corpo))
  ck('a queixa NÃO vai no WhatsApp', !JSON.stringify(ofertasMeta).includes('SIGILOSO') && !JSON.stringify(ofertasMeta).includes('Febre'))
  const of1b = await esperar(() => ofertasDb(cod1), (l) => l.every((o: any) => o.envio_status === 'aceito' && o.wamid))
  ck('a oferta grava o wamid e o aceite da Meta', of1b.every((o: any) => o.envio_status === 'aceito'), JSON.stringify(of1b.map((o: any) => o.envio_status)))
  const ofB = of1b.find((o: any) => o.medico_id === B.medico)
  const corpoStatus = JSON.stringify({ statuses: [{ envio: `oferta:${ofB.id}`, wamid: ofB.wamid, status: 'delivered', timestamp: String(Math.floor(Date.now() / 1000)) }] })
  r = await chamar('POST', '/api/webhooks/whatsapp/status', null, corpoStatus, { 'X-MedBula-Assinatura': assinar(corpoStatus) })
  ck('status repassado pelo bula: oferta entregue', r.status === 200 && r.body.aplicado === 1 && (await um(`SELECT envio_status FROM tele_ofertas WHERE id = $1`, [ofB.id])).envio_status === 'entregue', JSON.stringify(r.body))
  r = await chamar('POST', '/api/paciente/pedidos', P1, { pessoaId: tit1, modalidade: 'escrita', alarmes: [] })
  ck('segundo pedido com um em andamento: 409', r.status === 409 && r.body.code === 'PEDIDO_EM_ANDAMENTO' && r.body.codigo === cod1, msg(r))

  console.log('\n[6] O médico vê a oferta e o primeiro aceite ganha')
  r = await chamar('GET', '/api/rede/ofertas', A.token)
  ck('painel de A: uma oferta, sem queixa', r.status === 200 && r.body.data.length === 1 && r.body.data[0].pedidoCodigo === cod1 && !JSON.stringify(r.body).includes('SIGILOSO'), msg(r))
  ck('a oferta conta como entregue no painel', !!(await um(`SELECT painel_entregue_em FROM tele_ofertas WHERE id = $1`, [of1.find((o: any) => o.medico_id === A.medico).id])).painel_entregue_em)
  r = await chamar('GET', '/api/rede/ofertas', C.token)
  ck('C, indisponível, não vê nada', r.status === 200 && r.body.data.length === 0)
  const foneB = (await um(`SELECT phone FROM users WHERE id = $1`, [B.user])).phone
  const tokB = ofertasMeta.find((m) => m.to === `55${foneB}`)?.botao
  r = await chamar('GET', `/api/public/rede/ofertas/${tokB}`, null)
  ck('link do WhatsApp de B abre a oferta (sem queixa)', r.status === 200 && r.body.data.medicoNome === B.nome && r.body.data.oferta.modalidade === 'video' && !JSON.stringify(r.body).includes('SIGILOSO'), msg(r))
  ck('a oferta de B fica como vista', !!(await um(`SELECT vista_em FROM tele_ofertas WHERE id = $1`, [ofB.id])).vista_em)
  r = await chamar('GET', `/api/public/rede/ofertas/${'x'.repeat(32)}`, null)
  ck('link inventado: 404', r.status === 404)
  const ofA = of1.find((o: any) => o.medico_id === A.medico)
  const [ra, rb] = await Promise.all([
    chamar('POST', `/api/rede/ofertas/${ofA.id}/aceitar`, A.token, {}),
    chamar('POST', `/api/public/rede/ofertas/${tokB}/aceitar`, null, {}),
  ])
  const ganhou = ra.status === 200 ? 'A' : rb.status === 200 ? 'B' : '?'
  ck('aceites ao mesmo tempo: só um ganha', [ra.status, rb.status].filter((s) => s === 200).length === 1 && [ra.status, rb.status].includes(409), `${ra.status}/${rb.status} ${msg(ra)} ${msg(rb)}`)
  const vencedor = ganhou === 'A' ? A : B
  const perdedor = ganhou === 'A' ? B : A
  const ofs = await ofertasDb(cod1)
  ck('quem ganhou: aceitou; o outro: perdeu', ofs.find((o: any) => o.medico_id === vencedor.medico)?.resposta === 'aceitou' && ofs.find((o: any) => o.medico_id === perdedor.medico)?.resposta === 'perdeu', JSON.stringify(ofs.map((o: any) => o.resposta)))
  r = await chamar('GET', `/api/paciente/pedidos/${cod1}`, P1)
  const tela = await esperar(() => chamar('GET', `/api/paciente/pedidos/${cod1}`, P1), (x) => !!x.body?.data?.pix?.copiaCola)
  ck('paciente vê o médico e o Pix copia e cola', tela.body.data.status === 'aceito' && tela.body.data.medico?.nome === vencedor.nome && !!tela.body.data.pix.copiaCola, JSON.stringify(tela.body.data?.pix))
  ck('prazo do Pix de 15 min', Math.abs(new Date(tela.body.data.pagamentoExpiraEm).getTime() - Date.now() - 15 * 60_000) < 20_000)
  r = await chamar('GET', `/api/paciente/pedidos/${cod1}/qrcode`, P1)
  ck('QR Code do Pix', r.status === 200 && String(r.body.data?.imagem ?? '').startsWith('data:image/'), msg(r))
  r = await chamar('GET', `/api/rede/pedidos`, vencedor.token)
  ck('o médico vê o pedido aceito aguardando Pix, sem queixa', r.status === 200 && r.body.data[0]?.pedidoCodigo === cod1 && r.body.data[0].status === 'aceito' && !JSON.stringify(r.body).includes('SIGILOSO'), msg(r))
  r = await chamar('GET', `/api/paciente/pedidos/${cod1}`, (await pacienteEntra(celular())))
  ck('outra conta não vê o pedido: 404', r.status === 404)

  console.log('\n[7] Pix pago: pedido pago, consulta criada')
  const cob1 = await um(`SELECT * FROM tele_cobrancas WHERE pedido_id = $1 AND status = 'ativa'`, [p1.id])
  await efi('/_pagar', { txid: cob1.txid })
  const pago = await esperar(() => chamar('GET', `/api/paciente/pedidos/${cod1}`, P1), (x) => x.body?.data?.status === 'pago')
  ck('pedido pago, com recibo', pago.body.data.status === 'pago' && pago.body.data.recibo?.valorCentavos === 3990 && pago.body.data.pix === null, JSON.stringify(pago.body.data?.recibo))
  const p1b = await pedidoDb(cod1)
  const ap = await um(`SELECT * FROM appointments WHERE id = $1`, [p1b.appointment_id])
  const pat = await um(`SELECT * FROM patients WHERE id = $1`, [p1b.patient_id])
  ck('consulta de vídeo na agenda do médico, origem bula', ap?.modality === 'tele_on_demand' && ap.origin === 'bula' && ap.external_ref === `pedido:${cod1}`, JSON.stringify(ap && { m: ap.modality, o: ap.origin }))
  ck('paciente criado na clínica do médico: a criança, não o titular', pat?.plat_pessoa_id === dep1 && pat.full_name === 'Joana Duarte Lopes', pat?.full_name)
  r = await chamar('PUT', `/api/paciente/pessoas/${dep1}`, P1, { nome: 'Joana D. Lopes', nascimento: '2016-03-01', sexo: 'F', parentesco: 'filho' })
  ck('com consulta em andamento os dados da pessoa não mudam', r.status === 409 && r.body.code === 'EM_USO', msg(r))
  r = await chamar('POST', `/api/paciente/pedidos/${cod1}/cancelar`, P1)
  ck('pago não cancela pelo paciente', r.status === 409, msg(r))
  r = await chamar('GET', '/api/paciente/pedidos', P1)
  ck('histórico do paciente', r.status === 200 && r.body.data.some((x: any) => x.codigo === cod1 && x.status === 'pago' && x.medico === vencedor.nome), msg(r))

  console.log('\n[8] Vídeo ocupado, escrita, recusa e oferta que vence')
  const P2 = await pacienteEntra(celular())
  const tit2 = await titular(P2, 'Carlos Eduardo Nunes')
  const v2 = await pedidoEnviado(P2, tit2, 'video')
  ck('outro vídeo: só o médico livre recebe', v2.r.status === 200 && (await ofertasDb(v2.codigo)).map((o: any) => o.medico_id).join() === String(perdedor.medico), JSON.stringify((await ofertasDb(v2.codigo)).map((o: any) => o.medico_id)))
  const ofp = (await ofertasDb(v2.codigo))[0]
  r = await chamar('POST', `/api/rede/ofertas/${ofp.id}/recusar`, perdedor.token, {})
  ck('o médico recusa', r.status === 200 && (await um(`SELECT resposta FROM tele_ofertas WHERE id = $1`, [ofp.id])).resposta === 'recusou', msg(r))
  r = await chamar('POST', `/api/rede/ofertas/${ofp.id}/aceitar`, perdedor.token, {})
  ck('quem recusou não aceita depois', r.status === 409, msg(r))
  await semGuarda(`UPDATE tele_pedidos SET oferta_expira_em = now() - interval '1 second' WHERE codigo = $1`, [v2.codigo])
  const semMedico = await esperar(() => chamar('GET', `/api/paciente/pedidos/${v2.codigo}`, P2), (x) => x.body?.data?.status === 'sem_medico')
  ck('oferta vencida: sem médico, nada cobrado', semMedico.body.data.status === 'sem_medico' && !(await um(`SELECT 1 FROM tele_cobrancas c JOIN tele_pedidos p ON p.id = c.pedido_id WHERE p.codigo = $1`, [v2.codigo])))
  const e2 = await pedidoEnviado(P2, tit2, 'escrita')
  const ofE = (await ofertasDb(e2.codigo)).map((o: any) => o.medico_id).sort()
  ck('escrita: os três que atendem escrita e estão disponíveis', e2.r.status === 200 && ofE.length === 3 && ofE.includes(D.medico) && !ofE.includes(C.medico), JSON.stringify(ofE))
  r = await chamar('POST', `/api/paciente/pedidos/${e2.codigo}/cancelar`, P2)
  ck('cancelar procurando médico', r.status === 200 && r.body.data.status === 'cancelado' && (await ofertasDb(e2.codigo)).every((o: any) => o.resposta === 'expirou'), msg(r))
  const ofD = (await ofertasDb(e2.codigo)).find((o: any) => o.medico_id === D.medico)
  r = await chamar('POST', `/api/rede/ofertas/${ofD.id}/aceitar`, D.token, {})
  ck('aceitar pedido cancelado: 409', r.status === 409, msg(r))

  console.log('\n[9] Cancelar com Pix gerado; pagar antes de cancelar')
  const e3 = await pedidoEnviado(P2, tit2, 'escrita')
  const ofD3 = (await ofertasDb(e3.codigo)).find((o: any) => o.medico_id === D.medico)
  r = await chamar('POST', `/api/rede/ofertas/${ofD3.id}/aceitar`, D.token, {})
  ck('D aceita a escrita', r.status === 200 && r.body.data.status === 'aceito', msg(r))
  const pe3 = await pedidoDb(e3.codigo)
  const cob3 = await esperar(() => um(`SELECT * FROM tele_cobrancas WHERE pedido_id = $1`, [pe3.id]), (c) => c?.status === 'ativa')
  r = await chamar('POST', `/api/paciente/pedidos/${e3.codigo}/cancelar`, P2)
  ck('cancelar com Pix ativo: Pix removido e pedido cancelado', r.status === 200 && r.body.data.status === 'cancelado' && (await um(`SELECT status FROM tele_cobrancas WHERE id = $1`, [cob3.id])).status === 'removida', msg(r))
  const e4 = await pedidoEnviado(P2, tit2, 'escrita')
  const ofD4 = (await ofertasDb(e4.codigo)).find((o: any) => o.medico_id === D.medico)
  await chamar('POST', `/api/rede/ofertas/${ofD4.id}/aceitar`, D.token, {})
  const pe4 = await pedidoDb(e4.codigo)
  const cob4 = await esperar(() => um(`SELECT * FROM tele_cobrancas WHERE pedido_id = $1`, [pe4.id]), (c) => c?.status === 'ativa')
  await efi('/_pagar', { txid: cob4.txid, semWebhook: true })
  r = await chamar('POST', `/api/paciente/pedidos/${e4.codigo}/cancelar`, P2)
  ck('pagou antes de cancelar: o pagamento vale', r.status === 409 && r.body.code === 'JA_PAGO', msg(r))
  const pe4b = await esperar(() => pedidoDb(e4.codigo), (p) => p.status === 'pago')
  ck('e o pedido fica pago', pe4b.status === 'pago', pe4b.status)

  console.log('\n[10] Sem médico disponível agora')
  await q(`UPDATE tele_medicos SET recebe_ofertas = false, recebe_desligado_em = now(), recebe_desligado_motivo = 'medico' WHERE recebe_ofertas`)
  const P3 = await pacienteEntra(celular())
  const tit3 = await titular(P3, 'Beatriz Souza Rocha')
  r = await chamar('GET', '/api/paciente/eu', P3)
  ck('a tela já sabe que não há médico', r.body.data.disponibilidade.video === 0 && r.body.data.disponibilidade.escrita === 0, JSON.stringify(r.body.data.disponibilidade))
  const s3 = await pedidoEnviado(P3, tit3, 'video')
  ck('enviar sem médico: 409, nada cobrado, pedido segue em rascunho', s3.r.status === 409 && s3.r.body.code === 'SEM_MEDICO_AGORA' && (await pedidoDb(s3.codigo)).status === 'rascunho', msg(s3.r))
  ck('e sem consentimento gravado', Number((await um(`SELECT count(*) AS n FROM tele_consentimentos c JOIN tele_pedidos p ON p.id = c.pedido_id WHERE p.codigo = $1`, [s3.codigo])).n) === 0)

  console.log('\n[11] Admin: pedidos sem dado clínico')
  r = await chamar('GET', '/api/admin/rede/pedidos', ADM)
  ck('lista do admin', r.status === 200 && r.body.data.some((x: any) => x.codigo === cod1 && x.status === 'pago' && x.ofertas === 2 && x.fotos === 1), msg(r))
  const txt = JSON.stringify(r.body)
  ck('sem queixa, sem nome e sem celular do paciente', !txt.includes('SIGILOSO') && !txt.includes('Joana') && !txt.includes(cel1), '')
  r = await chamar('GET', `/api/admin/rede/pedidos/${cod1}`, ADM)
  ck('trilha: rascunho → aberto → aceito → pago', r.status === 200 && r.body.data.eventos.map((e: any) => e.para).join('>') === 'rascunho>aberto>aceito>pago', JSON.stringify(r.body.data?.eventos?.map((e: any) => e.para)))
  ck('ofertas com entrega e resposta', r.body.data?.ofertas?.length === 2 && r.body.data.ofertas.some((o: any) => o.resposta === 'aceitou'), '')
  r = await chamar('GET', '/api/admin/rede/pedidos', A.token)
  ck('médico não abre a lista do admin', r.status === 403 || r.status === 401, String(r.status))

  console.log('\n[12] Limpeza de 30 dias e rascunho abandonado')
  await semGuarda(`UPDATE tele_pedidos SET encerrado_em = now() - interval '31 days' WHERE codigo = $1`, [v2.codigo])
  const fotoVelha = await enviarFoto(P2, e2.codigo, jpegComExif(), 'x.jpg', 'image/jpeg')
  ck('pedido cancelado não recebe foto', fotoVelha.status === 409, msg(fotoVelha))
  const limpo = await esperar(() => pedidoDb(v2.codigo), (p) => p.queixa === null)
  ck('queixa do pedido sem médico apagada depois de 30 dias', limpo.queixa === null && !!limpo.queixa_apagada_em)
  await semGuarda(`UPDATE tele_pedidos SET criado_em = now() - interval '2 days' WHERE codigo = $1`, [s3.codigo])
  const abandonado = await esperar(() => pedidoDb(s3.codigo), (p) => p.status === 'cancelado')
  ck('rascunho parado há mais de 1 dia é cancelado', abandonado.status === 'cancelado')
  const sobra = (await q(`SELECT chave_s3 FROM tele_pedido_anexos WHERE apagado_em IS NOT NULL`)).rows
  ck('foto apagada some do armazenamento', sobra.every((a: any) => !existsSync(join(STORAGE, a.chave_s3))), String(sobra.length))

  console.log('\n[13] Sair')
  r = await chamar('POST', '/api/paciente/sair', P1, {})
  r = await chamar('GET', '/api/paciente/eu', P1)
  ck('depois de sair a sessão não vale', r.status === 401)
  const hashes = (await q(`SELECT token_hash FROM plat_sessoes`)).rows
  ck('o banco guarda só o hash da sessão', hashes.every((h: any) => !String(h.token_hash).startsWith('pc_')))
  void statSync
  void readdirSync

  console.log(`\n${total - falhas}/${total} conferências passaram`)
  await pool.end()
  process.exit(falhas ? 1 : 0)
}

main().catch(async (e) => {
  console.error(e)
  await pool.end()
  process.exit(1)
})
