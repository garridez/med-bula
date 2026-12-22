// @ts-nocheck
/**
 * Central de ajuda (0054, 22/12/2026): carga dos artigos do repositório,
 * busca, chat com a IA (só artigos e conta, nunca paciente), registro das
 * perguntas sem resposta, limpeza do texto, vídeos e painel do admin.
 *
 *   rodar_exames.sh <banco> testar_ajuda_api.ts   (IA falsa em 5596)
 *
 * Carrega os artigos com --sem-videos: os vídeos que vêm com o deploy têm teste
 * próprio (testar_ajuda_videos_pasta.ts); aqui o vídeo entra pelo admin.
 *
 * SÓ EM BANCO DESCARTÁVEL.
 */
import pg from 'pg'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, copyFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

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
type Resp = { status: number; body: any; headers?: Headers; bytes?: Buffer }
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
async function enviar(caminho: string, token: string, campos: Record<string, { nome: string; dados: Buffer; tipo: string }>): Promise<Resp> {
  const f = new FormData()
  for (const [k, v] of Object.entries(campos)) f.append(k, new Blob([v.dados], { type: v.tipo }), v.nome)
  const r = await fetch(`${API}${caminho}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, body: f })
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
async function conta(ADM: string, nome: string, plano = 'consultorio') {
  n++
  const email = `ajuda${S}${n}@teste.local`
  const r = await chamar('POST', '/api/admin/clinics', ADM, {
    clinic: { name: `Consultório ${nome}`, plan: plano },
    initialUser: { fullName: nome, email, password: 'senha-do-medico-1', cpf: cpfCom(`7${S}${n}000`.slice(0, 9)), crm: `7${S.slice(-3)}${n}`, crmUf: 'MG' },
  })
  if (r.status !== 201) throw new Error(`conta: ${msg(r)}`)
  const login = await chamar('POST', '/api/auth/login', null, { email, password: 'senha-do-medico-1' })
  const u = await um(`SELECT id, role FROM users WHERE email = $1`, [email])
  return { id: Number(u.id), role: u.role, token: login.body.token as string }
}

const BUILD = '/home/claude/medbula/backend/build'
const PASTA = join(BUILD, 'database/dados/ajuda')
const ace = (...args: string[]) => {
  try {
    return { ok: true, saida: execFileSync('node', ['ace', 'ajuda:importar', '--sem-videos', ...args], { cwd: BUILD, env: process.env, encoding: 'utf8' }) }
  } catch (e: any) {
    return { ok: false, saida: String(e.stdout ?? '') + String(e.stderr ?? '') }
  }
}
const ia = (c: string) => fetch(`http://127.0.0.1:5596${c}`).then((r) => r.json())
function pastaCom(extra: Record<string, string>, tirar: string[] = []) {
  const d = mkdtempSync(join(tmpdir(), 'ajuda-'))
  // Só os artigos: a pasta videos/ (vídeos do deploy) tem teste próprio, testar_ajuda_videos_pasta.ts.
  for (const nome of readdirSync(PASTA).filter((n) => n.endsWith('.md'))) if (!tirar.includes(nome)) copyFileSync(join(PASTA, nome), join(d, nome))
  for (const [nome, conteudo] of Object.entries(extra)) writeFileSync(join(d, nome), conteudo)
  return d
}
const ARTIGO_ADMIN = `---
slug: teste-admin
titulo: Artigo para administrador
resumo: Artigo de teste que o administrador da clínica enxerga.
categoria: clinica
ordem: 10
papeis: admin, doctor
palavras: equipe, secretaria
---
Corpo com <script>alert(1)</script> e **negrito** e [link](/ajuda/atestado).
`

async function main() {
  const adm = await chamar('POST', '/api/auth/login', null, { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_SENHA })
  const ADM = adm.body.token
  ck('login do super admin', !!ADM, msg(adm))

  console.log('\n== carga dos artigos ==')
  const N = readdirSync(PASTA).filter((n) => n.endsWith('.md')).length
  let r1 = ace()
  ck(`primeira carga entra (${N} artigos)`, r1.ok && new RegExp(`${N} novos`).test(r1.saida), r1.saida.trim())
  r1 = ace()
  ck('segunda carga não muda nada', r1.ok && /nada mudou/.test(r1.saida), r1.saida.trim())
  const linkQuebrado = pastaCom({}, ['atestado.md'])
  r1 = ace(`--pasta=${linkQuebrado}`)
  ck('tirar um artigo que outro cita: carga para', !r1.ok && /aponta para \/ajuda\/atestado/.test(r1.saida))
  const quebrado = pastaCom({ 'quebrado.md': ARTIGO_ADMIN.replace('teste-admin', 'quebrado').replace('/ajuda/atestado', '/ajuda/nao-existe') })
  r1 = ace(`--pasta=${quebrado}`)
  ck('link para artigo inexistente: carga para', !r1.ok && /nao-existe/.test(r1.saida), r1.saida.trim().slice(-120))
  ck('...e nada mudou', Number((await um(`SELECT count(*) FROM ajuda_artigos`)).count) === N)
  const travessao = pastaCom({ 'teste-admin.md': ARTIGO_ADMIN.replace('Corpo com', 'Corpo \u2014 com') })
  r1 = ace(`--pasta=${travessao}`)
  ck('travessão: carga para', !r1.ok && /travessão/.test(r1.saida))
  const nomeErrado = pastaCom({ 'outro-nome.md': ARTIGO_ADMIN })
  r1 = ace(`--pasta=${nomeErrado}`)
  ck('arquivo com nome diferente do slug: carga para', !r1.ok && /nome do arquivo/.test(r1.saida))
  const comAdmin = pastaCom({ 'teste-admin.md': ARTIGO_ADMIN })
  r1 = ace(`--pasta=${comAdmin}`)
  ck('artigo novo entra', r1.ok && /1 novos/.test(r1.saida), r1.saida.trim())
  const html = (await um(`SELECT corpo_html FROM ajuda_artigos WHERE slug = 'teste-admin'`)).corpo_html
  ck('HTML do artigo escapa <script>', html.includes('&lt;script&gt;') && !html.includes('<script>'), html.slice(0, 120))
  ck('negrito e link interno viram tag', html.includes('<strong>negrito</strong>') && html.includes('<a href="/ajuda/atestado" data-interno>link</a>'))
  const semDois = pastaCom({ 'teste-admin.md': ARTIGO_ADMIN }, ['financeiro.md', 'convenios.md'])
  r1 = ace(`--pasta=${semDois}`)
  ck('arquivo que sumiu: artigo fica inativo', r1.ok && /2 retirados/.test(r1.saida), r1.saida.trim())
  ck('...sem apagar', Number((await um(`SELECT count(*) FROM ajuda_artigos WHERE NOT ativo`)).count) === 2)
  r1 = ace(`--pasta=${comAdmin}`)
  ck("voltou o arquivo: artigo volta ativo", r1.ok && /2 alterados/.test(r1.saida), r1.saida.trim())
  const cid = await um(`SELECT narracao, categoria, papeis FROM ajuda_artigos WHERE slug = 'cid10-na-avaliacao'`)
  ck('roteiro do vídeo separado do corpo', !!cid.narracao && cid.narracao.startsWith('Neste tutorial'))
  ck('roteiro não aparece no artigo', !(await um(`SELECT corpo_html FROM ajuda_artigos WHERE slug = 'cid10-na-avaliacao'`)).corpo_html.includes('Neste tutorial'))

  console.log('\n== travas do banco ==')
  const falhaSql = async (nome: string, sql: string, p: unknown[] = []) => {
    try {
      await q(sql, p)
      ck(nome, false, 'aceitou')
    } catch (e: any) {
      ck(nome, e.code === '23514' || e.code === '23505' || e.code === '23503', e.code)
    }
  }
  await falhaSql('dúvida clínica não guarda texto', `INSERT INTO ajuda_perguntas (papel, origem, pergunta, situacao) VALUES ('doctor', 'chat', 'dose?', 'fora_do_escopo')`)
  await falhaSql('busca não guarda resposta', `INSERT INTO ajuda_perguntas (papel, origem, pergunta, resposta, situacao) VALUES ('doctor', 'busca', 'x', 'y', 'sem_resposta')`)
  await falhaSql('situação desconhecida', `INSERT INTO ajuda_perguntas (papel, origem, situacao) VALUES ('doctor', 'chat', 'talvez')`)
  await falhaSql('tela com número', `INSERT INTO ajuda_perguntas (papel, origem, situacao, tela) VALUES ('doctor', 'chat', 'respondida', '/consulta/12?x=1')`)
  await falhaSql('categoria desconhecida', `UPDATE ajuda_artigos SET categoria = 'outra' WHERE slug = 'atestado'`)
  await falhaSql('papel desconhecido no artigo', `UPDATE ajuda_artigos SET papeis = ARRAY['paciente'] WHERE slug = 'atestado'`)
  await falhaSql('vídeo com chave fora de ajuda/videos', `INSERT INTO ajuda_videos (artigo_slug, chave, bytes, sha256) VALUES ('atestado', 'clinics/1/x.mp4', 10, repeat('a', 64))`)
  await falhaSql('vídeo de artigo que não existe', `INSERT INTO ajuda_videos (artigo_slug, chave, bytes, sha256) VALUES ('nao-existe', 'ajuda/videos/nao-existe/00000000-0000-0000-0000-000000000000.mp4', 10, repeat('a', 64))`)
  await q(`INSERT INTO ajuda_videos (artigo_slug, chave, bytes, sha256) VALUES ('atestado', 'ajuda/videos/atestado/00000000-0000-0000-0000-000000000001.mp4', 10, repeat('a', 64))`)
  await falhaSql('dois vídeos ativos no mesmo artigo', `INSERT INTO ajuda_videos (artigo_slug, chave, bytes, sha256) VALUES ('atestado', 'ajuda/videos/atestado/00000000-0000-0000-0000-000000000002.mp4', 10, repeat('a', 64))`)
  await falhaSql('ativo sem bater com substituido_em', `UPDATE ajuda_videos SET ativo = false WHERE artigo_slug = 'atestado'`)
  await q(`DELETE FROM ajuda_videos WHERE artigo_slug = 'atestado'`)

  console.log('\n== índice e busca ==')
  const med = await conta(ADM, 'Dra. Ajuda Teste')
  const outro = await conta(ADM, 'Dr. Outro Ajuda')
  const admin = await conta(ADM, 'Clínica Ajuda Adm', 'clinica')
  ck('conta da clínica é admin', admin.role === 'admin', admin.role)
  let r = await chamar('GET', '/api/ajuda/artigos', med.token)
  const doMedico = Number((await um(`SELECT count(*) FROM ajuda_artigos WHERE ativo AND 'doctor' = ANY(papeis)`)).count)
  ck('médico vê os artigos do papel dele', r.status === 200 && r.body.data.artigos.length === doMedico && doMedico > 10, `${r.body.data?.artigos?.length} de ${doMedico}`)
  ck('categorias vêm na resposta', r.body.data.categorias?.length === 8)
  r = await chamar('GET', '/api/ajuda/artigos', admin.token)
  const doAdmin = Number((await um(`SELECT count(*) FROM ajuda_artigos WHERE ativo AND 'admin' = ANY(papeis)`)).count)
  ck('admin vê só os artigos do papel dele', r.status === 200 && r.body.data.artigos.length === doAdmin && r.body.data.artigos.some((a) => a.slug === 'teste-admin') && !r.body.data.artigos.some((a) => a.slug === 'cid10-na-avaliacao'), JSON.stringify(r.body.data?.artigos?.map((a) => a.slug)))
  r = await chamar('GET', '/api/ajuda/artigos/cid10-na-avaliacao', admin.token)
  ck('admin não abre artigo de médico', r.status === 404)
  r = await chamar('GET', '/api/ajuda/artigos', null)
  ck('sem login: 401', r.status === 401)
  r = await chamar('GET', `/api/ajuda/artigos?q=${encodeURIComponent('como troco o cid errado')}`, med.token)
  ck('busca por pergunta acha o artigo do CID primeiro', r.body.data.artigos[0]?.slug === 'cid10-na-avaliacao', JSON.stringify(r.body.data.artigos.map((a) => a.slug)))
  r = await chamar('GET', `/api/ajuda/artigos?q=${encodeURIComponent('atestdo')}`, med.token)
  ck('erro de digitação acha o atestado', r.body.data.artigos.some((a) => a.slug === 'atestado'), JSON.stringify(r.body.data.artigos.map((a) => a.slug)))
  r = await chamar('GET', `/api/ajuda/artigos?q=${encodeURIComponent('afastamento')}`, med.token)
  ck('palavra do corpo acha o artigo', r.body.data.artigos[0]?.slug === 'atestado')
  r = await chamar('GET', `/api/ajuda/artigos?q=${encodeURIComponent('exportar planilha excel')}&registrar=true&tela=/agenda`, med.token)
  ck('busca sem resultado', r.status === 200 && r.body.data.artigos.length === 0)
  await chamar('GET', `/api/ajuda/artigos?q=${encodeURIComponent('exportar planilha excel')}&registrar=true`, med.token)
  let b = await q(`SELECT * FROM ajuda_perguntas WHERE origem = 'busca' AND user_id = $1`, [med.id])
  ck('busca sem resultado vira lacuna, uma vez só', b.rows.length === 1 && b.rows[0].situacao === 'sem_resposta' && b.rows[0].tela === '/agenda', String(b.rows.length))
  await chamar('GET', `/api/ajuda/artigos?q=${encodeURIComponent('outra coisa qualquer zzz')}`, med.token)
  ck('busca sem "registrar" não grava', Number((await um(`SELECT count(*) FROM ajuda_perguntas WHERE origem = 'busca'`)).count) === 1)

  console.log('\n== artigo ==')
  r = await chamar('GET', '/api/ajuda/artigos/cid10-na-avaliacao', med.token)
  ck('artigo abre com HTML', r.status === 200 && r.body.data.html.includes('<h2>Colocar um CID</h2>'), msg(r))
  ck('sem vídeo ainda', r.body.data.video === null && r.body.data.temVideo === false)
  ck('relacionados da mesma categoria', Array.isArray(r.body.data.relacionados))
  ck('conta a visita', Number((await um(`SELECT vistas FROM ajuda_artigos WHERE slug = 'cid10-na-avaliacao'`)).vistas) === 1)
  r = await chamar('GET', '/api/ajuda/artigos/nao-existe', med.token)
  ck('artigo inexistente: 404', r.status === 404)
  r = await chamar('GET', '/api/ajuda/artigos/cid10-na-avaliacao/video', med.token)
  ck('vídeo que não existe: 404 SEM_VIDEO', r.status === 404 && r.body.code === 'SEM_VIDEO')

  console.log('\n== chat ==')
  // Paciente com nome marcante: nunca pode chegar à IA da ajuda.
  await chamar('POST', '/api/patients', med.token, { fullName: 'Paciente Zebedeu Quintanilha', birthDate: '1980-01-01', phone: '31999990000' })
  r = await chamar('POST', '/api/ajuda/perguntar', med.token, { pergunta: 'Como troco o CID errado na avaliação? Meu CPF é 123.456.789-09', tela: '/consulta/4567' })
  ck('pergunta respondida', r.status === 200 && r.body.data.situacao === 'respondida', msg(r))
  ck('resposta sem travessão', !/[\u2014\u2013]/.test(r.body.data.resposta) && r.body.data.resposta.includes('código, e'), r.body.data.resposta)
  ck('artigo citado vem com título', r.body.data.artigos[0]?.slug === 'cid10-na-avaliacao' && !!r.body.data.artigos[0]?.titulo)
  ck('pode avaliar', r.body.data.podeAvaliar === true)
  const p1 = r.body.data.id
  let enviado = (await ia('/_ajuda')).usuario
  ck('IA recebeu o contexto da conta', enviado.includes('Papel: médico') && enviado.includes('Plano da clínica'))
  ck('IA recebeu o artigo do CID inteiro', enviado.includes('(slug: cid10-na-avaliacao)') && enviado.includes('Trocar um CID errado'))
  ck('IA recebeu a tela sem número', enviado.includes('Tela aberta agora: /consulta/:id'))
  ck('IA não recebeu o CPF', !enviado.includes('123.456.789-09') && enviado.includes('•••'))
  ck('IA não recebeu paciente nenhum', !/Zebedeu|Quintanilha/.test(enviado))
  ck('IA não recebeu o roteiro do vídeo', !enviado.includes('Neste tutorial'))
  let linha = await um(`SELECT * FROM ajuda_perguntas WHERE id = $1`, [p1])
  ck('pergunta guardada limpa', linha.pergunta.includes('•••') && !linha.pergunta.includes('123.456'), linha.pergunta)
  ck('guardou tela, artigos e modelo', linha.tela === '/consulta/:id' && linha.artigos[0] === 'cid10-na-avaliacao' && !!linha.modelo)

  r = await chamar('POST', '/api/ajuda/perguntar', med.token, { pergunta: 'Qual a dose de amoxicilina para criança de 20 kg?' })
  ck('dúvida clínica: fora do escopo', r.body.data.situacao === 'fora_do_escopo', JSON.stringify(r.body.data))
  linha = await um(`SELECT * FROM ajuda_perguntas WHERE id = $1`, [r.body.data.id])
  ck('dúvida clínica não guarda o texto', linha.pergunta === null && linha.resposta === null)
  ck('dúvida clínica não pede avaliação', r.body.data.podeAvaliar === false)

  r = await chamar('POST', '/api/ajuda/perguntar', med.token, { pergunta: 'SEMRESPOSTA como mudo a cor do sistema para azul?' })
  ck('sem artigo: sem_resposta e sugere suporte', r.body.data.situacao === 'sem_resposta' && r.body.data.sugerirSuporte === true, JSON.stringify(r.body.data))
  const pSem = r.body.data.id
  ck('sem_resposta guarda o texto', (await um(`SELECT pergunta FROM ajuda_perguntas WHERE id = $1`, [pSem])).pergunta.includes('cor do sistema'))

  r = await chamar('POST', '/api/ajuda/perguntar', med.token, { pergunta: 'INVENTA como trocar o cid?' })
  ck('slug inventado pela IA cai fora', r.body.data.artigos.every((a) => a.slug !== 'slug-que-nao-existe') && r.body.data.artigos.length >= 1)

  r = await chamar('POST', '/api/ajuda/perguntar', med.token, {
    pergunta: 'e no atestado?',
    historico: [{ pergunta: 'como troco o cid?', resposta: 'Toque no código.' }],
  })
  enviado = (await ia('/_ajuda')).usuario
  ck('histórico da conversa vai junto', enviado.includes('## CONVERSA ATÉ AQUI') && enviado.includes('como troco o cid?'))

  r = await chamar('POST', '/api/ajuda/perguntar', med.token, { pergunta: 'FALHA como trocar o cid no atestado?' })
  ck('IA fora: responde com a busca', r.status === 200 && r.body.data.situacao === 'respondida' && r.body.data.artigos.length >= 1, JSON.stringify(r.body.data))
  linha = await um(`SELECT * FROM ajuda_perguntas WHERE id = $1`, [r.body.data.id])
  ck('IA fora: registrada como falhou, sem texto', linha.situacao === 'falhou' && linha.pergunta === null)

  r = await chamar('POST', '/api/ajuda/perguntar', med.token, { pergunta: 'x' })
  ck('pergunta curta demais: 422', r.status === 422)

  console.log('\n== avaliação e suporte ==')
  r = await chamar('POST', `/api/ajuda/perguntas/${p1}/avaliar`, outro.token, { util: false })
  ck('outro médico não avalia a pergunta', r.status === 404)
  r = await chamar('POST', `/api/ajuda/perguntas/${p1}/avaliar`, med.token, { util: false })
  ck('"não resolveu" gravado', r.status === 200 && (await um(`SELECT util FROM ajuda_perguntas WHERE id = $1`, [p1])).util === false)
  r = await chamar('POST', `/api/ajuda/perguntas/${p1}/suporte`, outro.token)
  ck('outro médico não manda ao suporte', r.status === 404)
  r = await chamar('POST', `/api/ajuda/perguntas/${pSem}/suporte`, med.token)
  ck('suporte: e-mail pronto para contato@bula.com.br', r.status === 200 && r.body.data.email === 'contato@bula.com.br' && r.body.data.corpo.includes('cor do sistema') && r.body.data.corpo.includes('Dra. Ajuda Teste'), msg(r))
  ck('suporte: marca a pergunta', !!(await um(`SELECT escalada_em FROM ajuda_perguntas WHERE id = $1`, [pSem])).escalada_em)
  r = await chamar('POST', `/api/ajuda/perguntas/${pSem}/suporte`, med.token, { relato: 'Marquei e pediu de novo. CPF 123.456.789-09' })
  ck('suporte leva o relato limpo', r.status === 200 && r.body.data.corpo.includes('O que aconteceu: Marquei e pediu de novo.') && !r.body.data.corpo.includes('123.456'), r.body.data?.corpo)
  ck('suporte leva a situação da conta', r.body.data.corpo.includes('Situação da conta:') && r.body.data.corpo.includes('- Documentos para assinar: nenhum pendente'), r.body.data?.corpo)
  r = await chamar('POST', `/api/ajuda/perguntas/${pSem}/suporte`, med.token, { relato: 'x'.repeat(1300) })
  ck('relato grande demais: 422', r.status === 422)
  ck('relato não fica guardado', !(await um(`SELECT pergunta, resposta FROM ajuda_perguntas WHERE id = $1`, [pSem])).pergunta.includes('Marquei'))

  console.log('\n== situação da conta ==')
  r = await chamar('GET', '/api/ajuda/conta', med.token)
  let itens = r.body.data?.itens ?? []
  const it = (c: string) => itens.find((i) => i.chave === c)
  ck('conta do médico: documentos, CRM, rede e plano', r.status === 200 && !!it('documentos') && !!it('crm') && !!it('rede') && !!it('plano'), JSON.stringify(itens))
  ck('nada pendente para assinar', it('documentos')?.valor === 'nenhum pendente' && it('documentos')?.tom === 'ok')
  ck('fora da rede', it('rede')?.valor === 'não entrou na rede')
  ck('itens não carregam a lista de artigos nem dado sensível', itens.every((i) => !('artigos' in i)) && !/Pix|•/.test(JSON.stringify(itens)))
  const pac = await um(`SELECT id, clinic_id FROM patients WHERE full_name = 'Paciente Zebedeu Quintanilha'`)
  await q(
    `INSERT INTO documents (clinic_id, patient_id, doctor_id, type, payload, status, created_at, updated_at)
     VALUES ($1, $2, $3, 'medical_certificate', '{}', 'awaiting_signature', now(), now()), ($1, $2, $3, 'prescription', '{}', 'awaiting_signature', now(), now()),
            ($1, $2, $3, 'prescription', '{}', 'signed', now(), now())`,
    [pac.clinic_id, pac.id, med.id]
  )
  r = await chamar('GET', '/api/ajuda/conta', med.token)
  itens = r.body.data.itens
  ck('dois aguardando assinatura (o assinado não conta)', it('documentos')?.valor === '2 aguardando' && it('documentos')?.tom === 'atencao', JSON.stringify(it('documentos')))
  r = await chamar('GET', '/api/ajuda/conta', outro.token)
  ck('o do outro médico não conta', r.body.data.itens.find((i) => i.chave === 'documentos')?.valor === 'nenhum pendente')
  r = await chamar('POST', '/api/ajuda/perguntar', med.token, { pergunta: 'onde vejo os documentos que emiti?' })
  enviado = (await ia('/_ajuda')).usuario
  ck('IA recebe a contagem de pendentes', enviado.includes('Documentos aguardando assinatura: 2.'))
  ck('IA não recebe o paciente do documento', !/Zebedeu|Quintanilha/.test(enviado))
  ck('resposta sobre documentos traz a linha da conta', r.body.data.situacao === 'respondida' && r.body.data.conta?.chave === 'documentos' && r.body.data.conta?.valor === '2 aguardando', JSON.stringify(r.body.data.conta))
  r = await chamar('GET', '/api/ajuda/conta', admin.token)
  ck('administrador não tem CRM nem documentos', r.status === 200 && !r.body.data.itens.some((i) => i.chave === 'crm' || i.chave === 'documentos') && r.body.data.itens.some((i) => i.chave === 'plano'), JSON.stringify(r.body.data.itens))
  r = await chamar('GET', '/api/ajuda/conta', null)
  ck('conta sem login: 401', r.status === 401)

  r = await chamar('POST', '/api/ajuda/artigos/atestado/avaliar', med.token, { util: true })
  r = await chamar('POST', '/api/ajuda/artigos/atestado/avaliar', med.token, { util: true })
  ck('voto no artigo conta uma vez por dia', Number((await um(`SELECT util FROM ajuda_artigos WHERE slug = 'atestado'`)).util) === 1)
  r = await chamar('POST', '/api/ajuda/artigos/cid10-na-avaliacao/avaliar', outro.token, { util: false, comentario: 'Não achei o botão. Meu telefone 31 99999-8888' })
  ck('"não ajudou" no artigo', r.status === 200 && Number((await um(`SELECT nao_util FROM ajuda_artigos WHERE slug = 'cid10-na-avaliacao'`)).nao_util) === 1)
  linha = await um(`SELECT * FROM ajuda_perguntas WHERE user_id = $1 AND origem = 'artigo'`, [outro.id])
  ck('comentário guardado limpo', linha.pergunta.includes('•••') && !linha.pergunta.includes('99999'), linha.pergunta)

  console.log('\n== limite e limpeza ==')
  await q(
    `INSERT INTO ajuda_perguntas (user_id, papel, origem, situacao, criado_em) SELECT $1, 'doctor', 'chat', 'respondida', now() - interval '5 minutes' FROM generate_series(1, 30)`,
    [outro.id]
  )
  r = await chamar('POST', '/api/ajuda/perguntar', outro.token, { pergunta: 'como trocar o cid?' })
  ck('30 perguntas na hora: 429', r.status === 429 && r.body.code === 'AJUDA_LIMITE', msg(r))
  await q(
    `INSERT INTO ajuda_perguntas (user_id, papel, origem, pergunta, resposta, situacao, criado_em) VALUES
       ($1, 'doctor', 'chat', 'velha respondida', 'ok', 'respondida', now() - interval '8 days'),
       ($1, 'doctor', 'chat', 'velha sem resposta', 'x', 'sem_resposta', now() - interval '8 days'),
       ($1, 'doctor', 'chat', 'velha que não ajudou', 'x', 'respondida', now() - interval '8 days'),
       ($1, 'doctor', 'chat', 'muito velha', 'x', 'sem_resposta', now() - interval '400 days')`,
    [med.id]
  )
  await q(`UPDATE ajuda_perguntas SET util = false WHERE pergunta = 'velha que não ajudou'`)
  await chamar('POST', '/api/ajuda/perguntar', med.token, { pergunta: 'como emito atestado?' })
  await new Promise((s) => setTimeout(s, 300))
  ck('respondida de 8 dias perde o texto', (await um(`SELECT pergunta, resposta FROM ajuda_perguntas WHERE resposta = 'ok' OR (pergunta IS NULL AND user_id = $1 AND criado_em < now() - interval '7 days' AND situacao = 'respondida' AND util IS NULL)`, [med.id]))?.pergunta === null)
  ck('sem resposta de 8 dias mantém o texto', !!(await um(`SELECT 1 FROM ajuda_perguntas WHERE pergunta = 'velha sem resposta'`)))
  ck('"não ajudou" de 8 dias mantém o texto', !!(await um(`SELECT 1 FROM ajuda_perguntas WHERE pergunta = 'velha que não ajudou'`)))
  ck('mais de 1 ano: apagada', !(await um(`SELECT 1 FROM ajuda_perguntas WHERE pergunta = 'muito velha'`)))

  console.log('\n== admin ==')
  r = await chamar('GET', '/api/admin/ajuda', med.token)
  ck('médico não entra no admin da ajuda', r.status === 403)
  r = await chamar('GET', '/api/admin/ajuda', ADM)
  ck('resumo do admin', r.status === 200 && r.body.data.artigos.length === N + 1, msg(r))
  const aCid = r.body.data.artigos.find((a) => a.slug === 'cid10-na-avaliacao')
  ck('contagens do artigo', aCid.vistas === 1 && aCid.naoUtil === 1 && aCid.temRoteiro === true && aCid.video === null)
  ck('lacunas por artigo', aCid.lacunas >= 2, String(aCid.lacunas))
  ck('totais', r.body.data.totais.lacunasAbertas >= 4 && r.body.data.totais.foraDoEscopo30d === 1, JSON.stringify(r.body.data.totais))
  r = await chamar('GET', '/api/admin/ajuda/lacunas', ADM)
  const ids = r.body.data.linhas.map((l) => l.id)
  ck('lista tem sem resposta, não ajudou, suporte e busca', ids.includes(p1) && ids.includes(pSem) && r.body.data.linhas.some((l) => l.origem === 'busca') && r.body.data.linhas.some((l) => l.origem === 'artigo'))
  ck('lista não tem dúvida clínica nem respondida sem reclamação', r.body.data.linhas.every((l) => l.situacao !== 'fora_do_escopo' && (l.situacao !== 'respondida' || l.util === false)))
  ck('lista mostra quem perguntou', r.body.data.linhas.find((l) => l.id === pSem)?.usuario?.nome === 'Dra. Ajuda Teste')
  r = await chamar('POST', `/api/admin/ajuda/lacunas/${pSem}/tratar`, ADM, { nota: 'Virou o artigo da aparência' })
  ck('tratar lacuna', r.status === 200)
  r = await chamar('GET', '/api/admin/ajuda/lacunas', ADM)
  ck('tratada sai das abertas', !r.body.data.linhas.some((l) => l.id === pSem))
  r = await chamar('GET', '/api/admin/ajuda/lacunas?tratadas=true', ADM)
  ck('...e aparece nas tratadas com a nota', r.body.data.linhas.find((l) => l.id === pSem)?.tratadaNota === 'Virou o artigo da aparência')
  r = await chamar('DELETE', `/api/admin/ajuda/lacunas/${pSem}/tratar`, ADM)
  ck('reabrir', r.status === 200 && !(await um(`SELECT tratada_em FROM ajuda_perguntas WHERE id = $1`, [pSem])).tratada_em)
  const fora = await um(`SELECT id FROM ajuda_perguntas WHERE situacao = 'fora_do_escopo'`)
  r = await chamar('POST', `/api/admin/ajuda/lacunas/${fora.id}/tratar`, ADM, {})
  ck('não trata o que não é lacuna', r.status === 404)

  console.log('\n== vídeo ==')
  const mp4 = readFileSync('/home/claude/tutoriais/saida/cid10-na-avaliacao.mp4')
  const vtt = readFileSync('/home/claude/tutoriais/saida/cid10-na-avaliacao.vtt')
  r = await enviar('/api/admin/ajuda/videos/cid10-na-avaliacao', med.token, { video: { nome: 'v.mp4', dados: mp4, tipo: 'video/mp4' } })
  ck('médico não envia vídeo', r.status === 403)
  r = await enviar('/api/admin/ajuda/videos/cid10-na-avaliacao', ADM, { video: { nome: 'v.mp4', dados: Buffer.from('isto nao e video nenhum'), tipo: 'video/mp4' } })
  ck('arquivo que não é MP4: 422', r.status === 422 && ['VIDEO', 'VIDEO_FORMATO'].includes(r.body.code), msg(r))
  r = await enviar('/api/admin/ajuda/videos/cid10-na-avaliacao', ADM, {
    video: { nome: 'v.mp4', dados: mp4, tipo: 'video/mp4' },
    legenda: { nome: 'l.vtt', dados: Buffer.from('nao e vtt'), tipo: 'text/vtt' },
  })
  ck('legenda que não é WebVTT: 422', r.status === 422 && r.body.code === 'LEGENDA', msg(r))
  r = await enviar('/api/admin/ajuda/videos/nao-existe', ADM, { video: { nome: 'v.mp4', dados: mp4, tipo: 'video/mp4' } })
  ck('artigo inexistente: 404', r.status === 404)
  r = await enviar('/api/admin/ajuda/videos/cid10-na-avaliacao', ADM, {
    video: { nome: 'cid10-na-avaliacao.mp4', dados: mp4, tipo: 'video/mp4' },
    legenda: { nome: 'cid10-na-avaliacao.vtt', dados: vtt, tipo: 'text/vtt' },
  })
  ck('vídeo enviado, duração lida do MP4', r.status === 200 && Math.abs(r.body.data.duracao - 51.4) < 1 && r.body.data.legenda === true, JSON.stringify(r.body))
  r = await chamar('GET', '/api/ajuda/artigos/cid10-na-avaliacao/video', med.token)
  ck('URL do vídeo e legenda', r.status === 200 && r.body.data.url.startsWith('/api/public/ajuda/videos/') && r.body.data.legenda.startsWith('WEBVTT'), msg(r))
  const url = r.body.data.url
  let f = await fetch(`${API}${url}`, { headers: { Range: 'bytes=0-99' } })
  let corpo = Buffer.from(await f.arrayBuffer())
  ck('Range devolve 206 com o pedaço', f.status === 206 && corpo.length === 100 && f.headers.get('content-range') === `bytes 0-99/${mp4.length}`, `${f.status} ${f.headers.get('content-range')}`)
  f = await fetch(`${API}${url}`)
  corpo = Buffer.from(await f.arrayBuffer())
  ck('arquivo inteiro igual ao enviado', f.status === 200 && corpo.equals(mp4) && f.headers.get('content-type') === 'video/mp4')
  f = await fetch(`${API}${url.replace(/ass=[0-9a-f]+/, 'ass=' + '0'.repeat(32))}`)
  ck('assinatura errada: 403', f.status === 403)
  f = await fetch(`${API}${url.replace(/ate=\d+/, 'ate=1000')}`)
  ck('link vencido: 403', f.status === 403)
  r = await chamar('GET', '/api/ajuda/artigos/cid10-na-avaliacao', med.token)
  ck('artigo mostra que tem vídeo com legenda', r.body.data.temVideo === true && r.body.data.video?.legenda === true)

  console.log('\n== vídeo e momento certo na resposta ==')
  r = await chamar('GET', '/api/ajuda/artigos/cid10-na-avaliacao/video', med.token)
  const tr = r.body.data.trechos ?? []
  ck('vídeo vem com os trechos da legenda', tr.length >= 5 && tr[0].inicio === 2.2 && tr[0].texto.startsWith('Neste tutorial'), JSON.stringify(tr.slice(0, 2)))
  ck('trecho fecha a frase (junta "Por exemplo:" com a fala seguinte)', tr.every((t) => /[.!?…]["'”)»]*$/.test(t.texto) || t === tr[tr.length - 1]) && tr.some((t) => t.texto.startsWith('Por exemplo:') && t.texto.length > 14))
  r = await chamar('GET', '/api/ajuda/artigos', med.token)
  ck('índice traz a duração do vídeo', Math.abs((r.body.data.artigos.find((a) => a.slug === 'cid10-na-avaliacao')?.videoDuracao ?? 0) - 51.4) < 1)

  r = await chamar('POST', '/api/ajuda/perguntar', med.token, { pergunta: 'como troco o cid errado na avaliação?' })
  enviado = (await ia('/_ajuda')).usuario
  ck('IA recebeu a transcrição com os tempos', enviado.includes('### Vídeo de cid10-na-avaliacao') && enviado.includes('[9.6s, 0:09] No bloco Avaliação'), enviado.split('## VÍDEOS')[1]?.slice(0, 300))
  let vd = r.body.data.video
  ck('resposta traz o vídeo do passo', vd?.slug === 'cid10-na-avaliacao' && !!vd?.titulo && Math.abs(vd.duracao - 51.4) < 1, JSON.stringify(vd))
  ck('...no começo da frase que a IA apontou (9,9 s encosta em 9,6 s)', vd?.inicio === 9.6, String(vd?.inicio))
  ck('...com o texto que está tocando ali', vd?.trecho?.startsWith('No bloco Avaliação'), vd?.trecho)
  ck('CID não tem fato da conta ligado: sem linha da conta', r.body.data.conta === null, JSON.stringify(r.body.data.conta))

  r = await chamar('POST', '/api/ajuda/perguntar', med.token, { pergunta: 'SEMVIDEO como troco o cid errado?' })
  ck('IA sem vídeo: vem o vídeo do primeiro artigo citado, do começo', r.body.data.video?.slug === 'cid10-na-avaliacao' && r.body.data.video.inicio === 0, JSON.stringify(r.body.data.video))
  r = await chamar('POST', '/api/ajuda/perguntar', med.token, { pergunta: 'VIDEOINVENTA como troco o cid errado?' })
  ck('vídeo inventado pela IA cai fora (fica o do artigo, do começo)', r.body.data.video?.slug === 'cid10-na-avaliacao' && r.body.data.video.inicio === 0, JSON.stringify(r.body.data.video))
  r = await chamar('POST', '/api/ajuda/perguntar', med.token, { pergunta: 'INICIOFORA como troco o cid errado?' })
  ck('segundo depois do fim do vídeo vira o começo', r.body.data.video?.inicio === 0, JSON.stringify(r.body.data.video))
  r = await chamar('POST', '/api/ajuda/perguntar', med.token, { pergunta: 'Qual a dose de amoxicilina?' })
  ck('fora do escopo não mostra vídeo nem conta', r.body.data.video === null && r.body.data.conta === null)
  r = await chamar('POST', '/api/ajuda/perguntar', med.token, { pergunta: 'SEMRESPOSTA cor do sistema' })
  ck('sem resposta não mostra vídeo', r.body.data.video === null)
  r = await chamar('POST', '/api/ajuda/perguntar', admin.token, { pergunta: 'como troco o cid errado?' })
  ck('quem não enxerga o artigo não recebe o vídeo dele', r.body.data.video?.slug !== 'cid10-na-avaliacao', JSON.stringify(r.body.data.video))
  enviado = (await ia('/_ajuda')).usuario
  ck('...nem a transcrição', !enviado.includes('Vídeo de cid10-na-avaliacao'))
  r = await enviar('/api/admin/ajuda/videos/cid10-na-avaliacao', ADM, { video: { nome: 'v.mp4', dados: mp4, tipo: 'video/mp4' } })
  ck('trocar o vídeo', r.status === 200)
  const vids = await q(`SELECT ativo, substituido_em FROM ajuda_videos WHERE artigo_slug = 'cid10-na-avaliacao' ORDER BY id`)
  ck('o anterior fica guardado e inativo, um ativo só', vids.rows.length === 2 && !vids.rows[0].ativo && !!vids.rows[0].substituido_em && vids.rows[1].ativo)
  r = await chamar('GET', '/api/admin/integridade', ADM)
  ck('vídeo sem legenda aparece na integridade', r.body.data.pendencias.find((p) => p.id === 'ajuda:sem_legenda')?.quantidade === 1, JSON.stringify(r.body.data.pendencias.find((p) => p.id === 'ajuda:sem_legenda')))
  r = await chamar('POST', '/api/ajuda/perguntar', med.token, { pergunta: 'como troco o cid errado?' })
  ck('sem legenda: o vídeo vem do começo, sem frase', r.body.data.video?.slug === 'cid10-na-avaliacao' && r.body.data.video.inicio === 0 && r.body.data.video.trecho === null, JSON.stringify(r.body.data.video))
  f = await fetch(`${API}${url}`)
  ck('link antigo continua valendo até vencer (mesmo arquivo)', f.status === 200)
  r = await chamar('DELETE', '/api/admin/ajuda/videos/cid10-na-avaliacao', ADM)
  ck('retirar o vídeo', r.status === 200)
  r = await chamar('GET', '/api/ajuda/artigos/cid10-na-avaliacao/video', med.token)
  ck('sem vídeo depois de retirar', r.status === 404)
  r = await chamar('DELETE', '/api/admin/ajuda/videos/cid10-na-avaliacao', ADM)
  ck('retirar de novo: 404', r.status === 404)

  console.log('\n== integridade ==')
  r = await chamar('GET', '/api/admin/integridade', ADM)
  const pend = (id: string) => r.body.data.pendencias.find((p) => p.id === id)
  const comRoteiro = Number((await um(`SELECT count(*) FROM ajuda_artigos WHERE ativo AND narracao IS NOT NULL`)).count)
  ck('artigos com roteiro sem vídeo aparecem', pend('ajuda:sem_video')?.quantidade === comRoteiro && comRoteiro > 5, JSON.stringify(pend('ajuda:sem_video')))
  ck('lacunas abertas aparecem', pend('ajuda:lacunas')?.quantidade >= 4 && pend('ajuda:lacunas')?.nivel === 'aviso', JSON.stringify(pend('ajuda:lacunas')))
  ck('falha da IA aparece', pend('ajuda:falhas')?.quantidade === 1)
  ck('com artigos não acusa central vazia', !pend('ajuda:sem_artigos'))
  await q(`UPDATE ajuda_artigos SET ativo = false`)
  r = await chamar('GET', '/api/admin/integridade', ADM)
  ck('sem artigo ativo: erro na integridade', pend('ajuda:sem_artigos')?.nivel === 'erro')
  r = await chamar('POST', '/api/ajuda/perguntar', med.token, { pergunta: 'como troco o cid?' })
  ck('sem artigo nenhum o chat ainda responde (sem_resposta)', r.status === 200 && r.body.data.situacao === 'sem_resposta', JSON.stringify(r.body.data))
  r1 = ace()
  ck('carga do repositório reativa os artigos', r1.ok && Number((await um(`SELECT count(*) FROM ajuda_artigos WHERE ativo`)).count) === N, r1.saida.trim())

  console.log(`\n${total - falhas}/${total} conferências passaram`)
  await pool.end()
  process.exit(falhas ? 1 : 0)
}

main().catch(async (e) => {
  console.error(e)
  await pool.end()
  process.exit(1)
})
