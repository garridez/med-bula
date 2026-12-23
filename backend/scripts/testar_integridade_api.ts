// @ts-nocheck
/**
 * Tela de integridade (0051), pela API e pelas funções puras.
 *
 *   rodar_integridade.sh <banco>
 *
 * SÓ EM BANCO DESCARTÁVEL.
 */
import { readFileSync } from 'node:fs'
import { createHmac } from 'node:crypto'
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
type Resp = { status: number; body: any; texto: string }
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
  return { status: r.status, body, texto: t }
}
const msg = (r: Resp) => r.body?.error || r.body?.message || JSON.stringify(r.body).slice(0, 200)
const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms))
const fake = (porta: number, caminho: string, corpo: unknown) =>
  fetch(`http://127.0.0.1:${porta}${caminho}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) })
const S = String(Date.now() % 100000).padStart(5, '0')
function cpfCom(base9: string) {
  const d = base9.split('').map(Number)
  for (const t of [9, 10]) {
    let s = 0
    for (let i = 0; i < t; i++) s += d[i] * (t + 1 - i)
    d.push(((s * 10) % 11) % 10)
  }
  return d.join('')
}
const verif = (rodada: any, id: string) => rodada?.resultado?.find((v: any) => v.id === id)

async function main() {
  // ------------------------------------------------------------ funções puras
  console.log('\n[1] Funções puras (filtro de dados, catálogo, regras)')
  const F = await import('../app/services/integridade/texto.ts')
  const A = await import('../app/services/integridade/ambiente.ts')
  const sujo = 'Falhou para +55 (31) 98877-6655, CPF 123.456.789-09, joao.silva@gmail.com, Bearer abc.def, token sk-proj-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA e https://x.com/a?cpf=12345678909\nlinha 2'
  const limpo = F.limparMensagem(sujo)
  ck('telefone some', !/98877|6655/.test(limpo), limpo)
  ck('CPF some', !/123\.456|78909/.test(limpo))
  ck('e-mail some', !/joao|gmail/.test(limpo))
  ck('token e Bearer somem', !/sk-proj|abc\.def/.test(limpo))
  ck('query string some e sem quebra de linha', !/cpf=/.test(limpo) && !/\n/.test(limpo) && limpo.includes('https://x.com/a'))
  ck('código da Meta (6 dígitos) fica', F.limparMensagem('erro 131026 da Meta').includes('131026'))
  ck('mensagem cortada em 300', F.limparMensagem('x '.repeat(400)).length <= 300)
  ck('operação: id no caminho vira :id, versão fica', F.limparOperacao('GET /v2/gn/pix/enviados/id-envio/MB1234567890') === 'GET /v2/gn/pix/enviados/id-envio/:id', F.limparOperacao('GET /v2/gn/pix/enviados/id-envio/MB1234567890'))
  ck('operação: chave com @ vira :id', F.limparOperacao('GET /v2/webhook/pagadora@medbula.teste') === 'GET /v2/webhook/:id')
  ck('CNPJ da 7 MOBILE é válido', A.cnpjValido('23.681.861/0001-88'))
  ck('CNPJ com dígito errado é recusado', !A.cnpjValido('23.681.861/0001-89') && !A.cnpjValido('11111111111111'))
  ck('máscara da chave Pix e-mail', A.mascararChave('pagadora@medbula.teste') === 'pa•••@medbula.teste')
  ck('máscara da chave aleatória', A.mascararChave('3f0a1c2e-aaaa-bbbb-cccc-1234567890ab') === '3f0a…90ab')

  const emissao = readFileSync(new URL('../app/services/sncr/emissao.ts', import.meta.url), 'utf8')
  ck('fim da transição igual ao do SNCR', emissao.includes(`export const FIM_TRANSICAO = '${A.FIM_TRANSICAO}'`), A.FIM_TRANSICAO)
  // Catálogo cobre toda variável de start/env.ts.
  const envTs = readFileSync(new URL('../start/env.ts', import.meta.url), 'utf8')
  const chavesEnv = [...envTs.matchAll(/^\s{2}([A-Z][A-Z0-9_]+):\s*Env\.schema/gm)].map((m) => m[1])
  const noCatalogo = new Set(A.CATALOGO.map((v) => v.nome))
  const faltam = chavesEnv.filter((k) => !noCatalogo.has(k))
  ck(`catálogo cobre as ${chavesEnv.length} variáveis de start/env.ts`, chavesEnv.length > 50 && faltam.length === 0, faltam.join(', '))
  const dup = A.CATALOGO.map((v) => v.nome).filter((n, i, a) => a.indexOf(n) !== i)
  ck('catálogo sem nome repetido', dup.length === 0, dup.join(','))

  // Regras num servidor de produção simulado.
  const prod = (extra: Record<string, string>) => {
    const base: Record<string, string> = {
      NODE_ENV: 'production', APP_KEY: 'x'.repeat(40), FRONTEND_URL: 'https://med.bula.com.br', DB_SSL: 'true', STORAGE_DRIVER: 's3', S3_BUCKET: 'b', S3_REGION: 'us-east-1',
      WHATSAPP_PROVIDER: 'meta', WHATSAPP_TOKEN: 't', WHATSAPP_PHONE_NUMBER_ID: '999550986573240', WHATSAPP_TEMPLATE_OFERTA: 'medbula_oferta_pedido', WHATSAPP_TEMPLATE_SALA: 's', WHATSAPP_TEMPLATE_CONVITE: 'c',
      IA_API_KEY: 'k', VIDAAS_CLIENT_ID: 'a', VIDAAS_CLIENT_SECRET: 'b', VIDAAS_REDIRECT_URI: 'https://api-med.bula.com.br/api/signature/callback',
      EFI_WEBHOOK_URL_BASE: 'https://api-med.bula.com.br', SNCR_CNPJ_PLATAFORMA: '23681861000188', TURN_WORKER_URL: 'https://t', SECRETS_MANAGER_MAP: 'APP_KEY=med-bula/app-key#value',
    }
    const env = { ...base, ...extra }
    return A.avaliarAmbiente((n) => env[n] ?? '')
  }
  const titulos = (r: any) => r.grupos.flatMap((g: any) => g.achados.map((a: any) => `${a.nivel}:${a.titulo}`))
  let r0 = prod({})
  ck('produção bem configurada (sem Efí): nenhum erro', r0.erros === 0, titulos(r0).filter((t) => t.startsWith('erro')).join(' | '))
  ck('sem Efí em produção: aviso de cobrança desligada', titulos(r0).some((t) => t.startsWith('aviso:Efí não configurada')))
  r0 = prod({ WHATSAPP_PROVIDER: 'mock' })
  ck('WhatsApp mock em produção é erro', titulos(r0).some((t) => t.startsWith('erro:WhatsApp em modo de teste')))
  r0 = prod({ WHATSAPP_TEMPLATE_OFERTA: '', WHATSAPP_TEMPLATE_SALA: '' })
  ck('modelos de oferta e sala vazios: dois avisos', titulos(r0).filter((t) => t.startsWith('aviso:') && /painel \/rede|sala de vídeo/.test(t)).length === 2)
  r0 = prod({ EFI_CLIENT_ID: 'id', EFI_CLIENT_SECRET: 's' })
  ck('Efí sem certificado: credencial incompleta', titulos(r0).some((t) => t === 'erro:Credencial da Efí incompleta.'))
  ck('Efí sem chave pagadora: erro', titulos(r0).some((t) => t.startsWith('erro:Sem EFI_CHAVE_PAGADORA')))
  ck('Efí sem segredo do webhook: erro', titulos(r0).some((t) => t.startsWith('erro:Segredo do webhook')))
  r0 = prod({ EFI_CLIENT_ID: 'id', EFI_CLIENT_SECRET: 's', EFI_CERTIFICADO: Buffer.from('lixo').toString('base64'), EFI_CHAVE_PAGADORA: 'k', EFI_WEBHOOK_SEGREDO: 'z'.repeat(30), EFI_AMBIENTE: 'producao', EFI_WEBHOOK_IPS: '1.2.3.4' })
  ck('certificado que não abre: erro', titulos(r0).some((t) => t.startsWith('erro:O certificado da Efí não abre')))
  r0 = prod({ SNCR_EMISSAO: 'ativa', SNCR_AMBIENTE: 'hmg' })
  ck('ativa com hmg: aviso de emissão desligada', titulos(r0).some((t) => t.startsWith('aviso:SNCR_EMISSAO=ativa só vale')))
  r0 = prod({ SNCR_EMISSAO: 'ativa', SNCR_AMBIENTE: 'prd' })
  ck('ativa com prd: informa número real', titulos(r0).some((t) => t === 'info:Receita controlada com número real da Anvisa.'))
  r0 = prod({ SNCR_CNPJ_PLATAFORMA: '23.681.861/0001-00' })
  ck('CNPJ inválido: erro', titulos(r0).some((t) => t === 'erro:SNCR_CNPJ_PLATAFORMA não é um CNPJ válido.'))
  r0 = prod({ WHATSAPP_GRAPH_URL: 'http://127.0.0.1:5598', ALLOW_DEMO_SEED: 'true' })
  ck('Meta falsa e seed de demonstração em produção: erros', titulos(r0).filter((t) => /WHATSAPP_GRAPH_URL preenchida|ALLOW_DEMO_SEED=true/.test(t) && t.startsWith('erro')).length === 2)
  r0 = prod({ SUPER_ADMIN_PASSWORD: 'qualquer', SECRETS_ORIGEM: 'SUPER_ADMIN_PASSWORD:painel' })
  ck('senha do admin no painel: aviso', titulos(r0).some((t) => t.startsWith('aviso:SUPER_ADMIN_PASSWORD está no painel')))
  const vt = r0.grupos.flatMap((g) => g.variaveis).find((v) => v.nome === 'WHATSAPP_TOKEN')
  ck('variável de segredo nunca traz valor', vt.preenchida === true && vt.valor === null && vt.sensivel === true)
  ck('sem SECRETS_ORIGEM a origem é "ambiente", não inventada', vt.origem === 'ambiente')
  ck('variável só de teste não aparece quando vazia', !r0.grupos.some((g) => g.id === 'interna'))
  const fimTrans = A.avaliarAmbiente((n) => ({ NODE_ENV: 'production', APP_KEY: 'x'.repeat(40) })[n] ?? '', (await import('luxon')).DateTime.fromISO('2027-03-10', { zone: 'America/Sao_Paulo' }))
  ck('depois de 03/03/2027 com emissão desligada: erro', fimTrans.grupos.some((g) => g.achados.some((a) => a.nivel === 'erro' && /transição acabou/.test(a.titulo))))

  // -------------------------------------------------------------- acesso
  console.log('\n[2] Acesso')
  const adm = (await chamar('POST', '/api/auth/login', null, { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_SENHA })).body.token
  let r = await chamar('GET', '/api/admin/integridade')
  ck('sem login: 401', r.status === 401, String(r.status))
  const email = `integ${S}@teste.local`
  r = await chamar('POST', '/api/admin/clinics', adm, {
    clinic: { name: `Consultório Integridade ${S}`, plan: 'consultorio' },
    initialUser: { fullName: 'Marta Integridade Souza', email, password: 'senha-do-medico-1', cpf: cpfCom(`7${S}000`.slice(0, 9)), crm: `7${S.slice(-4)}`, crmUf: 'MG' },
  })
  const medico = (await chamar('POST', '/api/auth/login', null, { email, password: 'senha-do-medico-1' })).body.token
  r = await chamar('GET', '/api/admin/integridade', medico)
  ck('médico: 403', r.status === 403, String(r.status))
  r = await chamar('POST', '/api/admin/integridade/verificar', medico)
  ck('médico não roda verificação: 403', r.status === 403, String(r.status))

  // ---------------------------------------------------------- configuração
  console.log('\n[3] Configuração vista pelo admin')
  r = await chamar('GET', '/api/admin/integridade', adm)
  ck('admin: 200', r.status === 200, msg(r))
  const amb = r.body.data.ambiente
  const vars = amb.grupos.flatMap((g: any) => g.variaveis)
  const v = (n: string) => vars.find((x: any) => x.nome === n)
  const SEGREDOS = [process.env.APP_KEY, 'token-meta-de-teste', 'chave-falsa-de-teste', 'vidaas-segredo', 'chave-cfm-boa', process.env.EFI_CLIENT_SECRET, process.env.EFI_WEBHOOK_SEGREDO, process.env.DB_PASSWORD, process.env.SUPER_ADMIN_PASSWORD, (process.env.EFI_CERTIFICADO || '').slice(0, 40)].filter((x) => x && x.length >= 6)
  const vazou = SEGREDOS.filter((s) => r.texto.includes(s))
  ck(`nenhum dos ${SEGREDOS.length} segredos aparece na resposta`, vazou.length === 0, vazou.map((s) => s.slice(0, 6) + '…').join(', '))
  ck('WHATSAPP_TOKEN: preenchido, origem painel, segredo med-bula/whatsapp', v('WHATSAPP_TOKEN')?.preenchida && v('WHATSAPP_TOKEN')?.origem === 'painel' && v('WHATSAPP_TOKEN')?.segredo === 'med-bula/whatsapp', JSON.stringify(v('WHATSAPP_TOKEN')))
  ck('APP_KEY: origem segredo', v('APP_KEY')?.origem === 'segredo')
  ck('EFI_CERTIFICADO_SENHA: segredo existe e a chave não carregou', v('EFI_CERTIFICADO_SENHA')?.segredoFalhou === 'chave', JSON.stringify(v('EFI_CERTIFICADO_SENHA')))
  ck('chave pagadora mascarada', v('EFI_CHAVE_PAGADORA')?.valor === 'pa•••@medbula.teste', v('EFI_CHAVE_PAGADORA')?.valor)
  ck('valor comum aparece (modelo da oferta)', v('WHATSAPP_TEMPLATE_OFERTA')?.valor === 'medbula_oferta_pedido')
  ck('vazia com padrão: origem padrão (WHATSAPP_API_VERSION v22.0)', v('WHATSAPP_API_VERSION')?.origem === 'padrao' && v('WHATSAPP_API_VERSION')?.padrao === 'v22.0')
  const achados = amb.grupos.flatMap((g: any) => g.achados)
  ck('certificado de teste vence em 20 dias: aviso', achados.some((a: any) => a.nivel === 'aviso' && /vence em (19|20) dias/.test(a.titulo)), achados.filter((a: any) => a.grupo === 'efi').map((a: any) => a.titulo).join(' | '))
  ck('senha do admin no painel: aviso', achados.some((a: any) => a.nivel === 'aviso' && /SUPER_ADMIN_PASSWORD/.test(a.titulo)))
  ck('convite vazio: informativo', achados.some((a: any) => a.nivel === 'info' && /Convite em massa/.test(a.titulo)))
  ck('servidor: verificação automática ligada no teste', r.body.data.servidor.verificacaoAutomaticaMin > 0)

  // ------------------------------------------------------- verificação ao vivo
  console.log('\n[4] Verificação das conexões')
  r = await chamar('POST', '/api/admin/integridade/verificar', adm)
  ck('rodou: 200', r.status === 200, msg(r))
  let rod = r.body.data
  const estados = Object.fromEntries((rod.resultado ?? []).map((x: any) => [x.id, x.estado]))
  ck('dez verificações na manual (CEP entrou em 23/12)', rod.resultado?.length === 10, JSON.stringify(estados))
  ck('busca de CEP ok', estados.cep === 'ok', JSON.stringify(estados))
  ck('banco ok, sem migration pendente', verif(rod, 'banco')?.estado === 'ok', verif(rod, 'banco')?.mensagem)
  ck('arquivos ok', verif(rod, 'arquivos')?.estado === 'ok', verif(rod, 'arquivos')?.mensagem)
  ck('WhatsApp ok, modelos aprovados', verif(rod, 'whatsapp')?.estado === 'ok', JSON.stringify(verif(rod, 'whatsapp')))
  ck('WhatsApp: diz que o convite está sem modelo', verif(rod, 'whatsapp')?.detalhes.some((d: string) => /convite à rede \(WHATSAPP_TEMPLATE_CONVITE vazia\)/.test(d)))
  ck('Efí responde; webhook ainda não cadastrado: aviso', verif(rod, 'efi')?.estado === 'aviso', JSON.stringify(verif(rod, 'efi')))
  ck('Efí: chave aparece mascarada', verif(rod, 'efi')?.detalhes.some((d: string) => d.includes('pa•••@medbula.teste')) && !JSON.stringify(rod).includes('pagadora@medbula.teste'))
  ck('VIDaaS ok com o endereço de retorno', verif(rod, 'vidaas')?.estado === 'ok', JSON.stringify(verif(rod, 'vidaas')))
  ck('IA ok', verif(rod, 'ia')?.estado === 'ok', JSON.stringify(verif(rod, 'ia')))
  ck('SNCR responde', verif(rod, 'sncr')?.estado === 'ok', verif(rod, 'sncr')?.mensagem)
  ck('CFM: chave aceita', verif(rod, 'cfm')?.estado === 'ok', verif(rod, 'cfm')?.mensagem)
  ck('TURN ok', verif(rod, 'turn')?.estado === 'ok', verif(rod, 'turn')?.mensagem)
  ck('nenhum segredo na rodada', !SEGREDOS.some((s) => JSON.stringify(rod).includes(s)))
  const gravada = await um(`SELECT * FROM integridade_verificacoes WHERE id = $1`, [rod.id])
  ck('rodada manual gravada com quem rodou', gravada?.origem === 'manual' && Number(gravada.rodada_por) > 0 && Array.isArray(gravada.resultado))
  r = await chamar('POST', '/api/admin/integridade/verificar', adm)
  ck('botão de novo em seguida: mesma rodada', r.body.data.id === rod.id, `${r.body.data.id} x ${rod.id}`)

  // Webhook cadastrado: Efí fica ok.
  await chamar('POST', '/api/admin/rede/dinheiro/webhook', adm)
  await fake(5598, '/_templates', { lista: [
    { name: 'medbula_documento_paciente', status: 'APPROVED', language: 'pt_BR' },
    { name: 'codigo_verificacao', status: 'APPROVED', language: 'pt_BR' },
    { name: 'medbula_link_teleconsulta', status: 'APPROVED', language: 'pt_BR' },
    { name: 'medbula_oferta_pedido', status: 'PENDING', language: 'pt_BR', components: [{ type: 'BUTTONS', buttons: [
      { type: 'URL', text: 'Ver o pedido', url: 'https://med.bula.com.br/rede/oferta/{{1}}' },
      { type: 'URL', text: 'Definir meus horários', url: 'https://med.bula.com.br/rede/horarios' },
    ] }] },
  ] })
  await fake(5597, '/_vidaas', { redirects: ['http://localhost:3333/api/signature/callback'] })
  await fake(5597, '/_turn', { turn: false })
  await esperar(5200)
  r = await chamar('POST', '/api/admin/integridade/verificar', adm)
  rod = r.body.data
  ck('nova rodada depois de 5 s', rod.id !== gravada.id)
  ck('Efí com webhook neste servidor: ok', verif(rod, 'efi')?.estado === 'ok', JSON.stringify(verif(rod, 'efi')))
  ck('modelo da oferta em análise: aviso', verif(rod, 'whatsapp')?.estado === 'aviso' && verif(rod, 'whatsapp')?.detalhes.some((d: string) => /medbula_oferta_pedido.*em análise/.test(d)), JSON.stringify(verif(rod, 'whatsapp')))
  ck('retorno do VIDaaS fora do app: erro', verif(rod, 'vidaas')?.estado === 'erro' && /endereço de retorno/.test(verif(rod, 'vidaas')?.mensagem), JSON.stringify(verif(rod, 'vidaas')))
  ck('Worker sem chave do TURN: erro', verif(rod, 'turn')?.estado === 'erro')
  ck('contagem de erros e avisos da rodada', rod.erros >= 2 && rod.avisos >= 1, `${rod.erros}/${rod.avisos}`)

  await fake(5598, '/_templates', { lista: [{ name: 'medbula_documento_paciente', status: 'REJECTED', language: 'pt_BR' }] })
  await fake(5598, '/_token_invalido', { sim: true })
  await esperar(5200)
  rod = (await chamar('POST', '/api/admin/integridade/verificar', adm)).body.data
  ck('token da Meta inválido: erro com o motivo legível', verif(rod, 'whatsapp')?.estado === 'erro' && /Credencial do WhatsApp inválida/.test(verif(rod, 'whatsapp')?.mensagem), JSON.stringify(verif(rod, 'whatsapp')))
  await fake(5598, '/_token_invalido', { sim: false })
  await esperar(5200)
  rod = (await chamar('POST', '/api/admin/integridade/verificar', adm)).body.data
  ck('modelo recusado e modelos que não existem: erro', verif(rod, 'whatsapp')?.estado === 'erro' && verif(rod, 'whatsapp')?.detalhes.some((d: string) => /rejected/.test(d)) && verif(rod, 'whatsapp')?.detalhes.some((d: string) => /codigo_verificacao.*não existe/.test(d)), JSON.stringify(verif(rod, 'whatsapp')))

  // ------------------------------------------------- verificação automática
  console.log('\n[5] Verificação automática (a cada 3 s no teste)')
  let auto = null
  for (let i = 0; i < 20 && !auto; i++) {
    auto = await um(`SELECT * FROM integridade_verificacoes WHERE origem = 'automatica' AND terminada_em > now() - interval '10 seconds' ORDER BY id DESC LIMIT 1`)
    if (!auto) await esperar(1000)
  }
  ck('automática roda sozinha e grava', !!auto && auto.rodada_por === null)
  ck('automática não chama o CFM', auto && !auto.resultado.some((x: any) => x.id === 'cfm'))
  await esperar(4000)
  const fTurn = await um(`SELECT * FROM integracao_falhas WHERE servico = 'turn' AND operacao = 'verificação automática' ORDER BY id DESC LIMIT 1`)
  ck('o que a automática achou com erro vai para o registro de falhas', !!fTurn, JSON.stringify(fTurn))
  const porMinuto = await um(`SELECT count(*)::int AS linhas, max(repeticoes)::int AS rep FROM integracao_falhas WHERE servico = 'turn' AND minuto = date_trunc('minute', now())`)
  ck('o mesmo erro no mesmo minuto vira uma linha com repetições', porMinuto.linhas <= 1 && (porMinuto.rep >= 1), JSON.stringify(porMinuto))
  r = await chamar('GET', '/api/admin/integridade', adm)
  ck('tela mostra a última rodada e quando foi a automática', !!r.body.data.conexoes.ultima && !!r.body.data.conexoes.ultimaAutomatica)
  await fake(5597, '/_turn', { turn: true })

  // ------------------------------------------------------ registro de falhas
  console.log('\n[6] Registro de comunicações que falharam')
  await fake(5598, '/_reiniciar', {})
  await fake(5598, '/_falhar', { vezes: 2, codigo: 131026 })
  const cel = `319${S}1234`.slice(0, 11)
  r = await chamar('POST', '/api/paciente/codigo', null, { celular: cel }, { 'x-forwarded-for': `10.9.${Number(S) % 250}.1` })
  ck('código pedido (o envio falha na Meta falsa)', r.status === 200 && r.body?.data?.enviado === false, `${r.status} ${JSON.stringify(r.body).slice(0, 160)}`)
  r = await chamar('POST', '/api/paciente/codigo', null, { celular: cel }, { 'x-forwarded-for': `10.9.${Number(S) % 250}.1` })
  await esperar(600)
  const fW = await um(`SELECT * FROM integracao_falhas WHERE servico = 'whatsapp' AND operacao = 'envio codigo_verificacao' ORDER BY id DESC LIMIT 1`)
  ck('envio que falhou registrado com o código da Meta', fW?.codigo === '131026' && fW?.http_status === 400, JSON.stringify(fW))
  ck('dois na mesma minuto: uma linha, 2 repetições', Number(fW?.repeticoes) === 2, String(fW?.repeticoes))
  ck('ref é tipo e id interno', /^codigo:\d+$/.test(fW?.ref ?? ''), fW?.ref)
  const tudo = (await q(`SELECT * FROM integracao_falhas`)).rows
  ck('nenhuma linha do registro tem o celular', !JSON.stringify(tudo).includes(cel) && !JSON.stringify(tudo).includes(cel.slice(-8)))

  // Falha de entrega repassada pelo bula.
  const corpo = JSON.stringify({ statuses: [{ envio: `medbula:${fW.ref}`, status: 'failed', erros: [{ code: 131049, title: 'Mensagem não entregue para 5531987654321' }] }] })
  const t = Math.floor(Date.now() / 1000)
  const chave = createHmac('sha256', 'token-meta-de-teste').update('medbula-status-v1').digest('hex')
  const v1 = createHmac('sha256', chave).update(`${t}.${corpo}`).digest('hex')
  r = await chamar('POST', '/api/webhooks/whatsapp/status', null, corpo, { 'x-medbula-assinatura': `t=${t},v1=${v1}` })
  ck('repasse com assinatura certa: 200', r.status === 200, msg(r))
  await esperar(400)
  const fE = await um(`SELECT * FROM integracao_falhas WHERE operacao = 'entrega codigo' ORDER BY id DESC LIMIT 1`)
  ck('falha de entrega do código registrada', fE?.codigo === '131049' && fE?.servico === 'whatsapp', JSON.stringify(fE))
  ck('número dentro da mensagem da Meta foi tirado', fE && !fE.mensagem.includes('987654321'), fE?.mensagem)
  r = await chamar('POST', '/api/webhooks/whatsapp/status', null, corpo, { 'x-medbula-assinatura': `t=${t},v1=${'0'.repeat(64)}` })
  ck('repasse com assinatura errada: 401', r.status === 401)
  r = await chamar('POST', '/api/webhooks/whatsapp/status', null, corpo)
  await esperar(400)
  const fB = await um(`SELECT * FROM integracao_falhas WHERE servico = 'bula' ORDER BY id DESC LIMIT 1`)
  ck('assinatura errada (com cabeçalho) registrada como falha do repasse do bula', fB?.http_status === 401 && Number(fB.repeticoes) === 1, JSON.stringify(fB))

  // Webhook da Efí: segredo certo, IP errado.
  r = await chamar('POST', `/api/webhooks/efi/${process.env.SEGREDO}/pix`, null, { pix: [] }, { 'cf-connecting-ip': '203.0.113.9' })
  ck('webhook da Efí de IP de fora: 403', r.status === 403, String(r.status))
  await esperar(400)
  const fIp = await um(`SELECT * FROM integracao_falhas WHERE servico = 'efi' AND operacao = 'webhook recebido' ORDER BY id DESC LIMIT 1`)
  ck('registrado com o IP no código', fIp?.codigo === '203.0.113.9', JSON.stringify(fIp))
  r = await chamar('POST', `/api/webhooks/efi/segredo-errado-${S}/pix`, null, { pix: [] }, { 'cf-connecting-ip': '203.0.113.9' })
  ck('segredo errado: 404 e nada registrado (robô não vira alarme)', r.status === 404 && Number((await um(`SELECT count(*)::int AS n FROM integracao_falhas WHERE servico = 'efi' AND operacao = 'webhook recebido'`)).n) === 1)

  // Efí fora: falha de rede registrada pelo cliente.
  await fake(5599, '/_falhar', { rota: 'cob', vezes: 1 })
  r = await chamar('POST', '/api/admin/rede/dinheiro/teste/cobranca', adm, {})
  await esperar(400)
  const fEfi = await um(`SELECT * FROM integracao_falhas WHERE servico = 'efi' AND http_status = 500 ORDER BY id DESC LIMIT 1`)
  ck('Efí respondendo 500 fica no registro, sem o txid no caminho', !!fEfi && /^PUT \/v2\/cob\/:id$/.test(fEfi.operacao), JSON.stringify(fEfi))

  r = await chamar('GET', '/api/admin/integridade/falhas?servico=whatsapp&dias=7', adm)
  ck('filtro por serviço', r.status === 200 && r.body.data.falhas.length >= 2 && r.body.data.falhas.every((f: any) => f.servico === 'whatsapp'), msg(r))
  ck('totais por serviço', r.body.data.totais.some((x: any) => x.servico === 'whatsapp' && x.vezes >= 3))
  r = await chamar('GET', '/api/admin/integridade/falhas?servico=nao-existe', adm)
  ck('serviço inválido no filtro: todos', r.status === 200 && r.body.data.servico === null)

  // Banco recusa ref fora do formato e mensagem com quebra de linha.
  let recusou = false
  try {
    await q(`INSERT INTO integracao_falhas (servico, operacao, mensagem, ref, assinatura, minuto) VALUES ('ia','x','y','tel:5531987654321x','a', date_trunc('minute', now()))`)
  } catch {
    recusou = true
  }
  ck('banco recusa ref que não é "tipo:id"', recusou)
  recusou = false
  try {
    await q(`INSERT INTO integracao_falhas (servico, operacao, mensagem, assinatura, minuto) VALUES ('outro','x','y','b', date_trunc('minute', now()))`)
  } catch {
    recusou = true
  }
  ck('banco recusa serviço fora da lista', recusou)
  const def = await um(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'integracao_falhas_texto_chk'`)
  ck('regra do ref gravada inteira (sem parâmetro do Knex no meio)', /\{0,1\}\$/.test(def.d) && !/\$1/.test(def.d), def.d)
  await q(`INSERT INTO integracao_falhas (servico, operacao, mensagem, ref, assinatura, minuto) VALUES ('ia','x','y','oferta:12','c', date_trunc('minute', now()))`)
  ck('banco aceita ref no formato', true)

  // ---------------------------------------------------------- pendências
  console.log('\n[7] Pendências')
  await q(`INSERT INTO efi_eventos (chave_evento, tipo, payload, recebido_em, erro, tentativas) VALUES ($1, 'pix', '{}'::jsonb, now() - interval '20 minutes', 'cobrança 12345678901 não achada', 5)`, [`teste-${S}`])
  await q(`INSERT INTO tele_conciliacoes (rodada_em, saldo_efi_centavos, a_repassar_centavos, retido_centavos, devolucoes_pendentes_centavos, ok) VALUES (now(), 100, 500, 0, 0, false)`)
  r = await chamar('GET', '/api/admin/integridade', adm)
  const pend = r.body.data.pendencias
  const pe = (id: string) => pend.find((x: any) => x.id === id)
  ck('aviso da Efí não processado vira pendência com o erro limpo', pe('efi:webhook')?.nivel === 'erro' && pe('efi:webhook')?.quantidade >= 1 && !/12345678901/.test(pe('efi:webhook')?.detalhe ?? ''), JSON.stringify(pe('efi:webhook')))
  ck('conferência que não fechou vira pendência', pe('efi:conferencia')?.nivel === 'erro')
  ck('pendência com link para o Dinheiro', pe('efi:conferencia')?.link === '/admin/rede?aba=dinheiro')
  ck('falhas do WhatsApp dos últimos 7 dias resumidas no topo da tela', r.body.data.falhas.ultimas24h >= 3, String(r.body.data.falhas.ultimas24h))

  console.log(`\n${total - falhas}/${total} conferências ok`)
  await pool.end()
  process.exit(falhas ? 1 : 0)
}

main().catch(async (e) => {
  console.error(e)
  await pool.end()
  process.exit(1)
})
