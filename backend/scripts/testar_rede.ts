/**
 * Etapa 2 da consulta avulsa: entrada do médico na rede, de ponta a ponta
 * pela API, com a Efí falsa (scripts/efi_falsa.ts) no lugar da Efí.
 *
 *   API=http://127.0.0.1:3399 EFI=http://127.0.0.1:5599 \
 *   ADMIN_EMAIL=... ADMIN_SENHA=... DB_DATABASE=medbula_teste \
 *   npx tsx scripts/testar_rede.ts
 *
 * O backend tem de estar no ar com EFI_PIX_BASE apontando para a Efí falsa,
 * EFI_CLIENT_ID/SECRET e EFI_CHAVE_PAGADORA preenchidos. SÓ EM BANCO
 * DESCARTÁVEL (nome terminado em _teste, _test ou _eN).
 */
import pg from 'pg'

const API = process.env.API || 'http://127.0.0.1:3399'
const EFI = process.env.EFI || 'http://127.0.0.1:5599'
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

type Resp = { status: number; body: any }
async function chamar(metodo: string, caminho: string, token?: string | null, corpo?: unknown): Promise<Resp> {
  const r = await fetch(`${API}${caminho}`, {
    method: metodo,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
  })
  const texto = await r.text()
  let body: any = texto
  try {
    body = texto ? JSON.parse(texto) : null
  } catch {}
  return { status: r.status, body }
}
const msg = (r: Resp) => r.body?.error || r.body?.errors?.[0]?.message || JSON.stringify(r.body).slice(0, 160)
const titular = (chave: string, cpf: string, nome: string) =>
  fetch(`${EFI}/_titular`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chave, cpf, nome }) })

/** CPF válido a partir de 9 dígitos. */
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
const CPF_A = cpfCom(`3${S}12`.slice(0, 9))
const CPF_OUTRO = cpfCom(`4${S}34`.slice(0, 9))
const CPF_B = cpfCom(`5${S}56`.slice(0, 9))

async function esperarValidacao(token: string, id: number, limiteMs = 15000) {
  const ate = Date.now() + limiteMs
  let r: Resp
  do {
    r = await chamar('GET', `/api/rede/validacoes/${id}`, token)
    if (!['enviando', 'em_processamento', 'incerto'].includes(r.body?.data?.validacao?.status)) return r
    await dorme(400)
  } while (Date.now() < ate)
  return r
}

async function main() {
  await fetch(`${EFI}/_reiniciar`, { method: 'POST' })

  console.log('\n[1] Admin, preço e convite')
  const login = await chamar('POST', '/api/auth/login', null, { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_SENHA })
  const ADM = login.body?.token
  ck('admin entra', login.status === 200 && !!ADM, msg(login))
  let r = await chamar('POST', '/api/admin/rede/precos', ADM, { modalidade: 'video', honorarioCentavos: 3200, taxaCentavos: 790 })
  ck('preço do vídeo', r.status === 201, msg(r))
  r = await chamar('POST', '/api/admin/rede/precos', ADM, { modalidade: 'escrita', honorarioCentavos: 2500, taxaCentavos: 490 })
  ck('preço da escrita', r.status === 201 && r.body.data.vigentes.escrita.totalCentavos === 2990, msg(r))
  r = await chamar('POST', '/api/admin/rede/precos', ADM, { modalidade: 'video', honorarioCentavos: 3000, taxaCentavos: 500, vigenteDesde: '2020-01-01T00:00:00Z' })
  ck('preço não vale para trás', r.status === 422, msg(r))
  r = await chamar('PATCH', '/api/admin/rede/config', ADM, { disponibilidadeMaxHoras: 99 })
  ck('regra fora do limite é recusada', r.status === 422, msg(r))

  r = await chamar('POST', '/api/admin/rede/convites', ADM, { nome: 'Ana Paula Rocha', crm: `7${S}`, crmUf: 'MG', celular: '31991234567', email: `ana${S}@teste.local` })
  ck('convite criado com link e WhatsApp', r.status === 201 && /\/rede\/convite\/[A-Za-z0-9_-]+$/.test(r.body.data.link) && /^https:\/\/wa\.me\/5531991234567\?text=/.test(r.body.data.whatsapp), msg(r))
  const conviteId = r.body.data?.id
  let tokenConvite = String(r.body.data?.link ?? '').split('/').pop()!
  r = await chamar('POST', '/api/admin/rede/convites', ADM, { nome: 'Ana Paula Rocha', crm: `7${S}`, crmUf: 'MG' })
  ck('segundo convite aberto para o mesmo CRM', r.status === 409, msg(r))
  const hashAntigo = (await um(`SELECT token_hash FROM tele_convites WHERE id = $1`, [conviteId])).token_hash
  r = await chamar('POST', `/api/admin/rede/convites/${conviteId}/link`, ADM, {})
  const tokenNovo = String(r.body.data?.link ?? '').split('/').pop()!
  ck('novo link troca o token', r.status === 200 && (await um(`SELECT token_hash FROM tele_convites WHERE id = $1`, [conviteId])).token_hash !== hashAntigo, msg(r))
  r = await chamar('GET', `/api/public/rede/convites/${tokenConvite}`)
  ck('link antigo para de valer', r.status === 404, msg(r))
  tokenConvite = tokenNovo
  r = await chamar('GET', `/api/public/rede/convites/${tokenConvite}`)
  ck('convite aberto pelo médico', r.status === 200 && r.body.data.situacao === 'pendente' && r.body.data.celular === '(31) 99123-4567' && !r.body.data.jaTemConta, msg(r))
  // Modalidade fechada ao paciente (escrito, no lançamento) não entra na promessa do convite.
  ck('o convite mostra o honorário do vídeo e esconde o do escrito, que está fechado', r.body.data?.honorarios?.video === 3200 && r.body.data?.honorarios?.escrita === null, JSON.stringify(r.body.data?.honorarios))
  ck('abertura registrada', !!(await um(`SELECT aberto_em FROM tele_convites WHERE id = $1`, [conviteId])).aberto_em)

  // Assinante do Consultório, criado pelo admin.
  r = await chamar('POST', '/api/admin/clinics', ADM, {
    clinic: { name: `Consultório ${S}`, plan: 'consultorio' },
    initialUser: { fullName: 'Bruno Lima Teixeira', email: `bruno${S}@teste.local`, password: 'senha-bruno-1', cpf: CPF_B, crm: `8${S}`, crmUf: 'SP' },
  })
  ck('assinante criado', r.status === 201, msg(r))

  console.log('\n[2] Cadastro pelo convite (médico avulso)')
  const base = {
    nome: 'Ana Paula Rocha',
    cpf: CPF_A,
    crm: `7${S}`,
    crmUf: 'MG',
    celular: '(31) 99123-4567',
    email: `ana${S}@teste.local`,
    senha: 'senha-da-ana-1',
    especialidades: [{ codigo: 'clinica_medica', rqe: null, principal: true }],
  }
  r = await chamar('POST', `/api/public/rede/convites/${tokenConvite}/cadastro`, null, { ...base, cpf: '' })
  ck('sem CPF é recusado', r.status === 422 && /CPF/.test(msg(r)), msg(r))
  r = await chamar('POST', `/api/public/rede/convites/${tokenConvite}/cadastro`, null, { ...base, especialidades: [] })
  ck('sem especialidade é recusado', r.status === 422, msg(r))
  r = await chamar('POST', `/api/public/rede/convites/${tokenConvite}/cadastro`, null, { ...base, email: `bruno${S}@teste.local` })
  ck('e-mail de quem já tem conta', r.status === 409 && r.body.code === 'EMAIL_EM_USO', msg(r))
  r = await chamar('POST', `/api/public/rede/convites/${tokenConvite}/cadastro`, null, { ...base, crm: `8${S}`, crmUf: 'SP' })
  ck('CRM diferente do convite', r.status === 422 && r.body.code === 'CRM_DO_CONVITE', msg(r))
  r = await chamar('GET', '/api/public/especialidades')
  ck('lista de especialidades sem login', r.status === 200 && r.body.data.some((e: any) => e.codigo === 'clinica_medica'), msg(r))
  r = await chamar('POST', `/api/public/rede/convites/${tokenConvite}/cadastro`, null, base)
  const ANA = r.body?.token
  ck('cadastro cria a conta e já entra', r.status === 201 && !!ANA && r.body.user.clinic.plan === 'portal', msg(r))
  r = await chamar('POST', `/api/public/rede/convites/${tokenConvite}/cadastro`, null, { ...base, email: `ana2${S}@teste.local` })
  ck('convite não é usado duas vezes', r.status === 409 && r.body.code === 'CONVITE_USADO', msg(r))
  r = await chamar('POST', '/api/auth/login', null, { email: base.email, password: base.senha })
  ck('a senha criada no convite funciona no login', r.status === 200, msg(r))

  console.log('\n[3] Escopo do plano portal')
  r = await chamar('POST', '/api/patients', ANA, { fullName: 'Paciente Particular' })
  ck('não cadastra paciente próprio', r.status === 403 && r.body.code === 'PLANO_PORTAL', msg(r))
  r = await chamar('GET', '/api/users', ANA)
  ck('não gerencia equipe', r.status === 403, msg(r))
  r = await chamar('POST', '/api/appointments', ANA, {})
  ck('não marca consulta à mão', r.status === 403, msg(r))
  r = await chamar('PATCH', '/api/clinic/me', ANA, { name: 'X' })
  ck('não edita a clínica', r.status === 403, msg(r))
  r = await chamar('GET', '/api/patients', ANA)
  ck('vê a lista de pacientes (vazia)', r.status === 200, msg(r))

  console.log('\n[4] Termos, modalidades e chave Pix')
  r = await chamar('GET', '/api/rede/eu', ANA)
  const e0 = r.body.data
  ck('situação: cadastro', r.status === 200 && e0.medico.status === 'cadastro', msg(r))
  ck('pendências: termos, modalidade e chave', JSON.stringify(e0.pendencias.map((p: any) => p.codigo)) === '["termos","modalidade","chave"]', JSON.stringify(e0.pendencias))
  ck('preço do vídeo aparece para o médico', e0.precos.video?.honorarioCentavos === 3200)
  ck('termos vêm com versão e seções', !!e0.termos.versao && e0.termos.secoes.length >= 5)
  r = await chamar('POST', '/api/rede/analise', ANA, {})
  ck('não envia para análise com pendências', r.status === 422 && r.body.code === 'PENDENCIAS', msg(r))
  r = await chamar('POST', '/api/rede/termos', ANA, { versao: '2000-01-01' })
  ck('aceite de versão velha dos termos', r.status === 409, msg(r))
  r = await chamar('POST', '/api/rede/termos', ANA, { versao: e0.termos.versao })
  ck('termos aceitos', r.status === 200 && r.body.data.medico.termosAtuais, msg(r))
  r = await chamar('PATCH', '/api/rede/modalidades', ANA, { aceitaVideo: true, aceitaEscrita: true })
  ck('modalidades', r.status === 200 && r.body.data.medico.aceitaVideo && r.body.data.medico.aceitaEscrita, msg(r))

  r = await chamar('POST', '/api/rede/chaves', ANA, { tipo: 'cpf', chave: CPF_OUTRO })
  ck('chave CPF de outra pessoa', r.status === 422, msg(r))
  r = await chamar('POST', '/api/rede/chaves', ANA, { tipo: 'cnpj', chave: '11.222.333/0001-81' })
  ck('chave CNPJ ainda não', r.status === 422 && r.body.code === 'CHAVE_CNPJ', msg(r))
  r = await chamar('POST', '/api/rede/chaves', ANA, { tipo: 'email', chave: 'sem-arroba' })
  ck('e-mail inválido', r.status === 422, msg(r))
  r = await chamar('POST', '/api/rede/chaves', ANA, { tipo: 'email', chave: `Pix.Outro${S}@Banco.com` })
  ck('chave cadastrada (normalizada)', r.status === 200 && r.body.data.chaves.pendente?.chave === `pix.outro${S}@banco.com`, msg(r))
  const chaveOutro = r.body.data.chaves.pendente.id
  r = await chamar('POST', `/api/rede/chaves/${chaveOutro}/validar`, ANA, {})
  ck('conferência desligada no admin', r.status === 409 && r.body.code === 'VALIDACAO_DESLIGADA', msg(r))
  r = await chamar('PATCH', '/api/admin/rede/config', ADM, { pixValidacaoAtiva: true })
  ck('admin liga a conferência', r.status === 200 && r.body.data.config.pixValidacaoAtiva, msg(r))

  await titular(`pix.outro${S}@banco.com`, CPF_OUTRO, 'Outra Pessoa')
  r = await chamar('POST', `/api/rede/chaves/${chaveOutro}/validar`, ANA, {})
  ck('chave de outro titular: banco recusa', r.status === 200 && r.body.data.validacao.status === 'recusado' && /não está no seu CPF/.test(r.body.data.validacao.erro), msg(r))
  const envioOutro = (await (await fetch(`${EFI}/_envios`)).json()) as Record<string, any>
  ck('Pix recusado não fica como envio na Efí', Object.keys(envioOutro).length === 0)

  r = await chamar('POST', '/api/rede/chaves', ANA, { tipo: 'aleatoria', chave: 'A1B2C3D4E5F6A7B8C9D0E1F2A3B4C5D6' })
  ck('chave aleatória sem hífen vira formato do Pix', r.status === 200 && r.body.data.chaves.pendente?.chave === 'a1b2c3d4-e5f6-a7b8-c9d0-e1f2a3b4c5d6', msg(r))
  const chaveSemDono = r.body.data.chaves.pendente.id
  ck('a chave anterior pendente foi descartada', !!(await um(`SELECT substituida_em FROM tele_medico_chaves WHERE id = $1`, [chaveOutro])).substituida_em)
  r = await chamar('POST', `/api/rede/chaves/${chaveSemDono}/validar`, ANA, {})
  ck('chave que não existe no Pix', r.body.data?.validacao?.status === 'recusado' && /não existe/.test(r.body.data.validacao.erro), msg(r))

  const chaveAna = `ana.rocha${S}@banco.com`
  await titular(chaveAna, CPF_A, 'ANA PAULA ROCHA')
  r = await chamar('POST', '/api/rede/chaves', ANA, { tipo: 'email', chave: chaveAna })
  const idChaveAna = r.body.data.chaves.pendente.id
  r = await chamar('POST', `/api/rede/chaves/${idChaveAna}/validar`, ANA, {})
  ck('Pix de conferência enviado', r.status === 200 && r.body.data.validacao.status === 'em_processamento', msg(r))
  const vAna = r.body.data.validacao.id
  r = await chamar('POST', `/api/rede/chaves/${idChaveAna}/validar`, ANA, {})
  ck('não manda outro Pix com um em andamento', r.status === 409 && r.body.code === 'VALIDACAO_EM_ANDAMENTO', msg(r))
  const envios = (await (await fetch(`${EFI}/_envios`)).json()) as Record<string, any>
  const corpoEnviado = Object.values(envios)[0]?.corpo
  ck('envio com R$ 0,01, chave e CPF da médica', corpoEnviado?.valor === '0.01' && corpoEnviado?.favorecido?.chave === chaveAna && corpoEnviado?.favorecido?.cpf === CPF_A && corpoEnviado?.pagador?.chave === 'pagadora@medbula.teste')
  r = await esperarValidacao(ANA, vAna)
  ck('conferência realizada', r.body.data?.validacao?.status === 'realizado' && r.body.data.validacao.nomeConfere === true, msg(r))
  ck('primeira chave vale na hora', r.body.data?.estado?.chaves?.vigente?.id === idChaveAna)
  ck('titular devolvido mascarado', r.body.data?.estado?.chaves?.vigente?.titularDoc === `***.${CPF_A.slice(3, 6)}.${CPF_A.slice(6, 9)}-**`)
  ck('sem pendências', r.body.data?.estado?.pendencias?.length === 0, JSON.stringify(r.body.data?.estado?.pendencias))

  console.log('\n[5] Análise e aprovação')
  r = await chamar('POST', '/api/rede/analise', ANA, {})
  ck('enviado para análise', r.status === 200 && r.body.data.medico.status === 'em_analise', msg(r))
  r = await chamar('PATCH', '/api/rede/modalidades', ANA, { aceitaVideo: false, aceitaEscrita: false })
  ck('em análise não fica sem modalidade', r.status === 422, msg(r))
  r = await chamar('GET', '/api/rede/eu', ANA)
  ck('em análise: já nasce ligado o dia todo, mas não recebe', r.body.data.medico.recebimento.ligado === true && r.body.data.medico.recebimento.modo === 'sempre' && r.body.data.medico.recebimento.recebendoAgora === false && r.body.data.medico.recebimento.motivo === 'nao_ativo', msg(r))
  r = await chamar('PUT', '/api/rede/recebimento', ANA, { modo: 'horarios' })
  ck('nos meus horários sem nenhum horário: recusado', r.status === 422 && r.body.code === 'SEM_HORARIOS', msg(r))
  r = await chamar('GET', '/api/admin/rede/medicos?status=em_analise', ADM)
  const naFila = (r.body.data ?? []).find((m: any) => m.nome === 'Ana Paula Rocha')
  ck('na fila de análise do admin', !!naFila && naFila.chaveVigente === 'E-mail' && naFila.crmVerificado === false, msg(r))
  r = await chamar('POST', `/api/admin/rede/medicos/${naFila.id}/decisao`, ADM, { acao: 'aprovar' })
  ck('aprovar sem CRM verificado', r.status === 409 && r.body.code === 'CRM_NAO_VERIFICADO', msg(r))
  r = await chamar('POST', `/api/admin/rede/medicos/${naFila.id}/decisao`, ADM, { acao: 'devolver', motivo: '' })
  ck('devolver sem motivo', r.status === 422, msg(r))
  r = await chamar('POST', `/api/admin/rede/medicos/${naFila.id}/decisao`, ADM, { acao: 'devolver', motivo: 'Confirme o RQE de clínica médica' })
  ck('devolvido com motivo', r.status === 200 && r.body.data.status === 'cadastro', msg(r))
  r = await chamar('GET', '/api/rede/eu', ANA)
  ck('a médica vê o motivo da devolução', r.body.data?.medico?.devolucao?.motivo === 'Confirme o RQE de clínica médica', msg(r))
  await chamar('POST', '/api/rede/analise', ANA, {})
  r = await chamar('POST', `/api/admin/users/${naFila.userId}/crm/verificacao`, ADM, { fonte: 'manual', observacao: 'Portal do CFM: situação Regular' })
  ck('admin verifica o CRM', r.status === 200, msg(r))
  r = await chamar('POST', `/api/admin/rede/medicos/${naFila.id}/decisao`, ADM, { acao: 'aprovar' })
  ck('aprovada', r.status === 200 && r.body.data.status === 'ativo' && !!r.body.data.aprovadoEm, msg(r))
  const trilha = r.body.data.eventos.map((e: any) => `${e.para}:${e.atorTipo}`).reverse().join('>')
  ck('trilha do médico', trilha === 'cadastro:medico>em_analise:medico>cadastro:admin>em_analise:medico>ativo:admin', trilha)

  console.log('\n[6] Recebimento e pausa')
  r = await chamar('GET', '/api/rede/eu', ANA)
  ck('aprovada já recebe, o dia todo', r.body.data.medico.recebimento.recebendoAgora === true && r.body.data.medico.recebimento.modo === 'sempre', msg(r))
  r = await chamar('GET', '/api/admin/rede', ADM)
  ck('o admin vê 1 recebendo agora', r.body.data?.disponiveisAgora === 1, msg(r))
  r = await chamar('PUT', '/api/rede/recebimento', ANA, { ligado: false })
  ck('desligou', r.status === 200 && r.body.data.medico.recebimento.ligado === false && r.body.data.medico.recebimento.motivo === 'desligado' && r.body.data.medico.recebimento.desligadoMotivo === 'medico', msg(r))
  r = await chamar('GET', '/api/admin/rede', ADM)
  ck('o admin vê 0 recebendo agora', r.body.data?.disponiveisAgora === 0, msg(r))
  r = await chamar('PUT', '/api/rede/recebimento', ANA, { ligado: true })
  ck('ligou de novo', r.status === 200 && r.body.data.medico.recebimento.recebendoAgora === true && r.body.data.medico.recebimento.desligadoMotivo === null, msg(r))
  r = await chamar('POST', '/api/rede/pausa', ANA, {})
  ck('pausa da própria médica', r.status === 200 && r.body.data.medico.status === 'pausado' && r.body.data.medico.pausaOrigem === 'medico' && r.body.data.medico.recebimento.recebendoAgora === false, msg(r))
  r = await chamar('DELETE', '/api/rede/pausa', ANA)
  ck('ela mesma volta', r.status === 200 && r.body.data.medico.status === 'ativo', msg(r))
  r = await chamar('POST', `/api/admin/rede/medicos/${naFila.id}/decisao`, ADM, { acao: 'pausar', motivo: 'Faltou a duas consultas aceitas' })
  ck('admin pausa com motivo', r.status === 200 && r.body.data.pausaOrigem === 'admin', msg(r))
  r = await chamar('DELETE', '/api/rede/pausa', ANA)
  ck('pausa do admin a médica não desfaz', r.status === 409 && r.body.code === 'PAUSA_DA_PLATAFORMA', msg(r))
  r = await chamar('POST', `/api/admin/rede/medicos/${naFila.id}/decisao`, ADM, { acao: 'reativar' })
  ck('admin reativa', r.status === 200 && r.body.data.status === 'ativo', msg(r))

  console.log('\n[7] Troca de chave (24 h) e titular com outro nome')
  const chaveNova = '+5531988887777'
  await titular(chaveNova, CPF_A, 'ANA P ROCHA')
  r = await chamar('POST', '/api/rede/chaves', ANA, { tipo: 'celular', chave: '(31) 98888-7777' })
  const idNova = r.body.data.chaves.pendente.id
  r = await chamar('POST', `/api/rede/chaves/${idNova}/validar`, ANA, {})
  r = await esperarValidacao(ANA, r.body.data.validacao.id)
  const est = r.body.data?.estado
  const espera = (new Date(est?.chaves?.proxima?.vigenteDesde ?? 0).getTime() - Date.now()) / 3600e3
  ck('troca conferida espera 24 h', r.body.data?.validacao?.status === 'realizado' && espera > 23.9 && espera <= 24.01, `${espera.toFixed(2)} h`)
  ck('até lá recebe na chave antiga', est?.chaves?.vigente?.id === idChaveAna)
  r = await chamar('DELETE', `/api/rede/chaves/${idChaveAna}`, ANA)
  ck('a chave que recebe não é descartada', r.status === 409 && r.body.code === 'CHAVE_VIGENTE', msg(r))
  r = await chamar('DELETE', `/api/rede/chaves/${idNova}`, ANA)
  ck('troca cancelada pela médica', r.status === 200 && r.body.data.chaves.proxima === null && r.body.data.chaves.vigente.id === idChaveAna, msg(r))

  const chaveNomeOutro = `ana.joint${S}@banco.com`
  await titular(chaveNomeOutro, CPF_A, 'MARIA SOUZA LIMA')
  r = await chamar('POST', '/api/rede/chaves', ANA, { tipo: 'email', chave: chaveNomeOutro })
  r = await chamar('POST', `/api/rede/chaves/${r.body.data.chaves.pendente.id}/validar`, ANA, {})
  r = await esperarValidacao(ANA, r.body.data.validacao.id)
  ck('CPF certo e nome diferente: valida, mas marca', r.body.data?.validacao?.status === 'realizado' && r.body.data.validacao.nomeConfere === false, msg(r))
  r = await chamar('GET', '/api/admin/rede/medicos', ADM)
  ck('admin vê o alerta de nome', (r.body.data ?? []).find((m: any) => m.id === naFila.id)?.nomeDivergente === true)

  console.log('\n[8] Pix incerto, não encontrado e repetido com o mesmo id')
  const chave500 = `erro500.${S}@banco.com`
  await titular(chave500, CPF_A, 'ANA PAULA ROCHA')
  r = await chamar('POST', '/api/rede/chaves', ANA, { tipo: 'email', chave: chave500 })
  const id500 = r.body.data.chaves.pendente?.id
  // A troca anterior (nome divergente) também espera 24 h; esta é outra.
  r = await chamar('POST', `/api/rede/chaves/${id500}/validar`, ANA, {})
  ck('Efí com erro 500: incerto', r.body.data?.validacao?.status === 'incerto', msg(r))
  const v500 = r.body.data.validacao.id
  const idEnvio1 = (await um(`SELECT id_envio FROM tele_chave_validacoes WHERE id = $1`, [v500])).id_envio
  r = await chamar('GET', `/api/rede/validacoes/${v500}`, ANA)
  ck('consulta 404 logo depois: continua incerto', r.body.data?.validacao?.status === 'incerto', msg(r))
  await q(`UPDATE tele_chave_validacoes SET enviado_em = now() - interval '3 minutes', ultima_consulta_em = NULL WHERE id = $1`, [v500])
  r = await chamar('GET', `/api/rede/validacoes/${v500}`, ANA)
  ck('404 depois de 2 min: não saiu', r.body.data?.validacao?.status === 'nao_encontrado', msg(r))
  r = await chamar('POST', `/api/rede/chaves/${id500}/validar`, ANA, {})
  const linha500 = await um(`SELECT id_envio, tentativas FROM tele_chave_validacoes WHERE id = $1`, [v500])
  ck('tenta de novo com o MESMO idEnvio', linha500.id_envio === idEnvio1 && linha500.tentativas === 2 && r.body.data?.validacao?.id === v500, msg(r))
  r = await esperarValidacao(ANA, v500)
  ck('e conclui', r.body.data?.validacao?.status === 'realizado', msg(r))

  const chaveNR = `naorealiza.${S}@banco.com`
  await titular(chaveNR, CPF_A, 'ANA PAULA ROCHA')
  r = await chamar('POST', '/api/rede/chaves', ANA, { tipo: 'email', chave: chaveNR })
  r = await chamar('POST', `/api/rede/chaves/${r.body.data.chaves.pendente.id}/validar`, ANA, {})
  r = await esperarValidacao(ANA, r.body.data.validacao.id)
  ck('banco não completou: nao_realizado com motivo', r.body.data?.validacao?.status === 'nao_realizado' && /encerrada/.test(r.body.data.validacao.erro), msg(r))

  console.log('\n[9] Assinante do Consultório entra pela opção do painel')
  const lb = await chamar('POST', '/api/auth/login', null, { email: `bruno${S}@teste.local`, password: 'senha-bruno-1' })
  const BRUNO = lb.body?.token
  r = await chamar('GET', '/api/rede/eu', BRUNO)
  ck('assinante pode entrar', r.status === 200 && r.body.data.podeEntrar && r.body.data.medico === null, msg(r))
  r = await chamar('POST', '/api/admin/rede/convites', ADM, { nome: 'Bruno Lima Teixeira', crm: `8${S}`, crmUf: 'SP', celular: '11988776655' })
  const tokenBruno = String(r.body.data?.link ?? '').split('/').pop()!
  const idConviteBruno = r.body.data?.id
  r = await chamar('GET', `/api/public/rede/convites/${tokenBruno}`)
  ck('convite de quem já assina: avisa que já tem conta', r.status === 200 && r.body.data.jaTemConta === true, msg(r))
  r = await chamar('POST', `/api/public/rede/convites/${tokenBruno}/cadastro`, null, { ...base, nome: 'Bruno Lima Teixeira', cpf: CPF_B, crm: `8${S}`, crmUf: 'SP', email: `bruno.novo${S}@teste.local` })
  ck('e não cria segunda conta com o mesmo CRM', r.status === 409 && r.body.code === 'CRM_EM_USO', msg(r))
  r = await chamar('POST', '/api/rede/entrar', BRUNO, { convite: tokenBruno })
  ck('entrou na rede em cadastro', r.status === 200 && r.body.data.medico.status === 'cadastro', msg(r))
  ck('com o convite dele ligado à conta', (await um(`SELECT convite_id FROM tele_medicos WHERE id = $1`, [r.body.data.medico.id])).convite_id === idConviteBruno)
  ck('e o convite marcado como usado', !!(await um(`SELECT user_id FROM tele_convites WHERE id = $1`, [idConviteBruno])).user_id)
  r = await chamar('POST', '/api/rede/entrar', BRUNO, {})
  ck('não entra duas vezes', r.status === 409, msg(r))
  ck('pendência de especialidade para quem não informou', r.body && (await chamar('GET', '/api/rede/eu', BRUNO)).body.data.pendencias.some((p: any) => p.codigo === 'especialidade'))
  r = await chamar('POST', '/api/patients', BRUNO, { fullName: 'Paciente do Consultório' })
  ck('assinante segue cadastrando paciente próprio', r.status === 201 || r.status === 200, msg(r))
  r = await chamar('GET', '/api/rede/eu', ADM)
  ck('rota do médico recusa o admin', r.status === 403, msg(r))

  console.log('\n[10] Varredor e diagnóstico da Efí')
  const chaveParada = `parada.${S}@banco.com`
  await titular(chaveParada, CPF_B, 'BRUNO LIMA TEIXEIRA')
  await chamar('POST', '/api/rede/termos', BRUNO, { versao: e0.termos.versao })
  r = await chamar('POST', '/api/rede/chaves', BRUNO, { tipo: 'email', chave: chaveParada })
  r = await chamar('POST', `/api/rede/chaves/${r.body.data.chaves.pendente.id}/validar`, BRUNO, {})
  const vParada = r.body.data?.validacao?.id
  ck('Pix enviado e a tela fechada (ninguém consulta)', r.body.data?.validacao?.status === 'em_processamento', msg(r))
  let concluido = false
  for (let i = 0; i < 16 && !concluido; i++) {
    await dorme(5000)
    concluido = (await um(`SELECT status FROM tele_chave_validacoes WHERE id = $1`, [vParada])).status === 'realizado'
  }
  ck('o varredor do servidor conclui sozinho (até 80 s)', concluido)
  ck('e a chave do assinante fica valendo', !!(await um(`SELECT tele_chave_vigente(m.id) AS id FROM tele_medicos m JOIN users u ON u.id = m.user_id WHERE u.email = $1`, [`bruno${S}@teste.local`])).id)
  r = await chamar('GET', '/api/admin/rede/efi?testar=1', ADM)
  ck('diagnóstico da Efí: autentica e tem os escopos', r.body.data?.teste?.ok === true, msg(r))

  console.log('\n[11] Remoção')
  r = await chamar('POST', `/api/admin/rede/medicos/${naFila.id}/decisao`, ADM, { acao: 'remover', motivo: 'Pediu para sair da rede' })
  ck('removida com motivo', r.status === 200 && r.body.data.status === 'removido' && r.body.data.removidoMotivo === 'Pediu para sair da rede', msg(r))
  r = await chamar('PUT', '/api/rede/recebimento', ANA, { ligado: true })
  ck('removida não mexe no recebimento', r.status === 409 && r.body.code === 'REMOVIDO', msg(r))
  r = await chamar('GET', '/api/patients', ANA)
  ck('e continua lendo o que já atendeu', r.status === 200, msg(r))

  console.log(`\n${total - falhas} de ${total} verificações passaram.`)
  await pool.end()
  process.exit(falhas ? 1 : 0)
}

main().catch(async (e) => {
  console.error('\nERRO fora de verificação:', e)
  await pool.end().catch(() => {})
  process.exit(3)
})
