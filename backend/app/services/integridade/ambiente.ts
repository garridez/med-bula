import tls from 'node:tls'
import { X509Certificate } from 'node:crypto'
import { DateTime } from 'luxon'

/**
 * Configuração do servidor para a tela de integridade.
 *
 * Nenhum valor de segredo sai daqui: de segredo só se diz se está preenchido e
 * de onde veio (painel do Coolify ou Secrets Manager). Valor comum (nome de
 * modelo, URL, ambiente) aparece, porque é o que se confere a olho.
 *
 * O catálogo cobre TODAS as variáveis de start/env.ts (o teste confere): quem
 * criar variável nova sem pôr aqui quebra o teste.
 */

/**
 * Último dia em que RCE e RET saem sem número. Igual a FIM_TRANSICAO de
 * services/sncr/emissao.ts (que puxa banco e PDF e não pode vir para cá); o
 * teste da integridade confere que os dois batem.
 */
export const FIM_TRANSICAO = '2027-03-03'

export type Grupo =
  | 'aplicacao'
  | 'banco'
  | 'armazenamento'
  | 'whatsapp'
  | 'ia'
  | 'efi'
  | 'vidaas'
  | 'sncr'
  | 'cfm'
  | 'sala'
  | 'cep'
  | 'catalogo'
  | 'rede'
  | 'acesso'
  | 'interna'

export const GRUPOS: Record<Grupo, string> = {
  aplicacao: 'Aplicação',
  banco: 'Banco de dados',
  armazenamento: 'Arquivos',
  whatsapp: 'WhatsApp',
  ia: 'IA',
  efi: 'Efí (Pix)',
  vidaas: 'Assinatura digital (VIDaaS)',
  sncr: 'Receita controlada (SNCR)',
  cfm: 'Consulta de CRM (CFM)',
  sala: 'Vídeo',
  cep: 'Busca de CEP',
  catalogo: 'Catálogo de medicamentos',
  rede: 'Rede bula',
  acesso: 'Primeiro acesso',
  interna: 'Só para teste',
}

type Tipo = 'segredo' | 'texto' | 'chave_pix'

interface Variavel {
  nome: string
  grupo: Grupo
  tipo: Tipo
  /** Valor que o código usa quando a variável está vazia. */
  padrao?: string
  descricao: string
}

const V = (nome: string, grupo: Grupo, tipo: Tipo, descricao: string, padrao?: string): Variavel => ({
  nome,
  grupo,
  tipo,
  descricao,
  padrao,
})

export const CATALOGO: Variavel[] = [
  V('NODE_ENV', 'aplicacao', 'texto', 'Ambiente do Node.'),
  V('PORT', 'aplicacao', 'texto', 'Porta do backend.'),
  V('HOST', 'aplicacao', 'texto', 'Endereço em que o backend escuta.'),
  V('APP_KEY', 'aplicacao', 'segredo', 'Chave de criptografia da aplicação (tokens e dados cifrados).'),
  V('LOG_LEVEL', 'aplicacao', 'texto', 'Nível do log.', 'info'),
  V('FRONTEND_URL', 'aplicacao', 'texto', 'Endereço público do frontend (CORS e links).'),
  V('AWS_REGION', 'aplicacao', 'texto', 'Região da AWS (Secrets Manager e S3).', 'us-east-1'),

  V('DB_HOST', 'banco', 'texto', 'Endpoint writer do Aurora.'),
  V('DB_PORT', 'banco', 'texto', 'Porta do Postgres.', '5432'),
  V('DB_USER', 'banco', 'segredo', 'Usuário do banco.'),
  V('DB_PASSWORD', 'banco', 'segredo', 'Senha do banco.'),
  V('DB_DATABASE', 'banco', 'texto', 'Nome do banco.', 'med_bula'),
  V('DB_SSL', 'banco', 'texto', 'Conexão com TLS verificado.'),
  V('DB_SSL_CA', 'banco', 'texto', 'Arquivo com as autoridades do certificado do banco.'),
  V('DB_POOL_MIN', 'banco', 'texto', 'Conexões mínimas no pool.', '0'),
  V('DB_POOL_MAX', 'banco', 'texto', 'Conexões máximas no pool.', '10'),

  V('STORAGE_DRIVER', 'armazenamento', 'texto', 'Onde ficam os arquivos: s3 ou local.', 'local'),
  V('STORAGE_LOCAL_DIR', 'armazenamento', 'texto', 'Pasta dos arquivos no modo local.'),
  V('S3_BUCKET', 'armazenamento', 'texto', 'Bucket dos arquivos.'),
  V('S3_REGION', 'armazenamento', 'texto', 'Região do bucket.'),
  V('MEDICATIONS_DATA_DIR', 'armazenamento', 'texto', 'Pasta do catálogo de medicamentos que vai na imagem.'),

  V('WHATSAPP_PROVIDER', 'whatsapp', 'texto', 'meta envia de verdade; mock só registra.', 'mock'),
  V('WHATSAPP_PHONE_NUMBER_ID', 'whatsapp', 'texto', 'Número que envia (o mesmo do bula).'),
  V('WHATSAPP_TOKEN', 'whatsapp', 'segredo', 'Token da Cloud API. O mesmo do bula: assina o repasse de status.'),
  V('WHATSAPP_WABA_ID', 'whatsapp', 'texto', 'Conta do WhatsApp Business, para conferir os modelos.', '947989881000710'),
  V('WHATSAPP_API_VERSION', 'whatsapp', 'texto', 'Versão da Graph API.', 'v22.0'),
  V('WHATSAPP_TEMPLATE_DOCUMENTO', 'whatsapp', 'texto', 'Modelo do documento ao paciente.', 'medbula_documento_paciente'),
  V('WHATSAPP_TEMPLATE_IDIOMA', 'whatsapp', 'texto', 'Idioma dos modelos.', 'pt_BR'),
  V('WHATSAPP_TEMPLATE_CODIGO', 'whatsapp', 'texto', 'Modelo do código de acesso do paciente.', 'codigo_verificacao'),
  V('WHATSAPP_TEMPLATE_OFERTA', 'whatsapp', 'texto', 'Modelo da oferta de consulta ao médico.'),
  V('WHATSAPP_TEMPLATE_SALA', 'whatsapp', 'texto', 'Modelo do link da sala de vídeo.'),
  V('WHATSAPP_TEMPLATE_CONVITE', 'whatsapp', 'texto', 'Modelo do convite em massa à rede.'),
  V('WHATSAPP_LIMITE_CLINICA_DIA', 'whatsapp', 'texto', 'Teto de envios por clínica por dia.', '200'),

  V('IA_API_KEY', 'ia', 'segredo', 'Chave da OpenAI.'),
  V('IA_MODEL', 'ia', 'texto', 'Modelo dos textos.', 'gpt-6.2-sol'),
  V('IA_REASONING_EFFORT', 'ia', 'texto', 'Esforço de raciocínio do modelo.'),
  V('IA_TIMEOUT_MS', 'ia', 'texto', 'Tempo máximo de cada pedido.'),
  V('IA_LIMITE_MEDICO_DIA', 'ia', 'texto', 'Teto de pedidos por médico por dia.', '150'),
  V('IA_TRANSCRICAO_MODEL', 'ia', 'texto', 'Modelo de fala para texto.', 'gpt-transcribe'),
  V('IA_ESCUTA_MIN_MEDICO_DIA', 'ia', 'texto', 'Minutos de escuta por médico por dia.', '240'),
  V('IA_ESCUTA_TRECHO_S', 'ia', 'texto', 'Tamanho máximo de cada trecho de áudio.', '40'),
  V('IA_VIVO_MODEL', 'ia', 'texto', 'Modelo da escuta ao vivo.', 'gpt-live-transcribe'),
  V('IA_VIVO_DELAY', 'ia', 'texto', 'Atraso da transcrição ao vivo.'),
  V('IA_ESCUTA_PARCIAL_S', 'ia', 'texto', 'Intervalo do resumo parcial da escuta.', '12'),

  V('EFI_CLIENT_ID', 'efi', 'segredo', 'Client ID da aplicação do med.bula na Efí.'),
  V('EFI_CLIENT_SECRET', 'efi', 'segredo', 'Client secret da aplicação.'),
  V('EFI_CERTIFICADO', 'efi', 'segredo', 'Certificado .p12 da aplicação, em base64.'),
  V('EFI_CERTIFICADO_SENHA', 'efi', 'segredo', 'Senha do .p12, se houver.'),
  V('EFI_CHAVE_PAGADORA', 'efi', 'chave_pix', 'Chave Pix de onde sai o honorário. Só do med.bula.'),
  V('EFI_CHAVE_RECEBEDORA', 'efi', 'chave_pix', 'Chave que recebe o Pix do paciente. Vazia: a pagadora.'),
  V('EFI_AMBIENTE', 'efi', 'texto', 'producao ou homologacao.', 'homologacao'),
  V('EFI_WEBHOOK_URL_BASE', 'efi', 'texto', 'Endereço público do backend para o webhook.'),
  V('EFI_WEBHOOK_SEGREDO', 'efi', 'segredo', 'Segredo no caminho do webhook (24+ caracteres).'),
  V('EFI_WEBHOOK_IPS', 'efi', 'texto', 'IPs de onde a Efí chama o webhook.'),

  V('VIDAAS_BASE_URL', 'vidaas', 'texto', 'Endereço do VIDaaS.', 'https://certificado.vidaas.com.br'),
  V('VIDAAS_CLIENT_ID', 'vidaas', 'segredo', 'Client ID do app "med.bula" no VIDaaS.'),
  V('VIDAAS_CLIENT_SECRET', 'vidaas', 'segredo', 'Client secret do app.'),
  V('VIDAAS_REDIRECT_URI', 'vidaas', 'texto', 'Endereço de retorno. Tem que estar cadastrado no app do VIDaaS.'),

  V('SNCR_AMBIENTE', 'sncr', 'texto', 'hmg (treinamento) ou prd.', 'hmg'),
  V('SNCR_API_URL', 'sncr', 'texto', 'Endereço da API, só se a Anvisa mudar.'),
  V('SNCR_CNPJ_PLATAFORMA', 'sncr', 'texto', 'CNPJ da empresa dona do med.bula (pedidos de RCE e RET).'),
  V('SNCR_EMISSAO', 'sncr', 'texto', 'desligada, treinamento ou ativa.', 'desligada'),

  V('CFM_WS_CHAVE', 'cfm', 'segredo', 'Chave do web service do CFM.'),
  V('CFM_WS_URL', 'cfm', 'texto', 'Endereço do web service, só para teste.'),

  V('TURN_WORKER_URL', 'sala', 'texto', 'Worker da Cloudflare que entrega o TURN. Vazio: só STUN.'),
  V('CEP_VIACEP_URL', 'cep', 'texto', 'Primeira fonte do endereço pelo CEP. Só muda em teste.', 'https://viacep.com.br'),
  V('CEP_BRASILAPI_URL', 'cep', 'texto', 'Segunda fonte, quando o ViaCEP cai ou demora. Só muda em teste.', 'https://brasilapi.com.br'),

  V('CATALOGO_CMED_AUTO', 'catalogo', 'texto', 'Rotina diária que completa o catálogo com a lista de preços da CMED. Vazio: ligada em produção; 0 desliga.'),
  V('CMED_PAGINA_URL', 'catalogo', 'texto', 'Página da lista de preços na Anvisa. Só muda em teste.', 'https://www.gov.br/anvisa/pt-br/assuntos/medicamentos/cmed/precos'),
  V('CONVITE_HORARIO', 'rede', 'texto', 'Janela do convite em massa, horas de Brasília.', '8-21'),

  V('SUPER_ADMIN_EMAIL', 'acesso', 'texto', 'E-mail do primeiro super admin.'),
  V('SUPER_ADMIN_PASSWORD', 'acesso', 'segredo', 'Senha inicial do super admin. Só vale no primeiro boot.'),
  V('SUPER_ADMIN_NAME', 'acesso', 'texto', 'Nome do primeiro super admin.'),

  V('IA_BASE_URL', 'interna', 'texto', 'Outro endereço da API de IA (servidor falso dos testes).'),
  V('EFI_PIX_BASE', 'interna', 'texto', 'Efí falsa dos testes. Ignorada em produção.'),
  V('WHATSAPP_GRAPH_URL', 'interna', 'texto', 'Meta falsa dos testes. Em produção desvia todo envio.'),
  V('ALLOW_DEMO_SEED', 'interna', 'texto', 'Usuários de demonstração com senha fixa.'),
  V('INTEGRIDADE_AUTO_MIN', 'interna', 'texto', 'Intervalo da verificação automática. Padrão: 30 em produção.'),
  V('DINHEIRO_VARREDOR_MS', 'interna', 'texto', 'Intervalo do varredor do dinheiro (teste).', '20000'),
  V('DINHEIRO_SEM_SALDO_ESPERA_MS', 'interna', 'texto', 'Espera do envio automático depois de faltar saldo (teste).', '600000'),
]

export type Origem = 'segredo' | 'painel' | 'ambiente' | 'padrao' | 'vazia'

export interface VariavelVista {
  nome: string
  grupo: Grupo
  descricao: string
  preenchida: boolean
  origem: Origem
  /** Nome do segredo do Secrets Manager que pode preencher a variável. */
  segredo: string | null
  /** Segredo existe no mapa, mas não carregou no boot (motivo curto). */
  segredoFalhou: string | null
  valor: string | null
  padrao: string | null
  sensivel: boolean
}

export type Nivel = 'erro' | 'aviso' | 'info'

export interface Achado {
  nivel: Nivel
  grupo: Grupo
  titulo: string
  detalhe?: string
  vars: string[]
}

type Leitor = (nome: string) => string

/** SECRETS_MANAGER_MAP: VAR -> nome do segredo (só nomes). */
export function mapaDeSegredos(raw: string | undefined): Map<string, string> {
  const m = new Map<string, string>()
  for (const parte of String(raw ?? '').split(/[,\n]/)) {
    const item = parte.trim().replace(/^\?/, '')
    const eq = item.indexOf('=')
    if (eq < 1) continue
    const ref = item.slice(eq + 1).trim()
    m.set(item.slice(0, eq).trim(), ref.split('#')[0])
  }
  return m
}

/** SECRETS_ORIGEM (gravado pelo bin/load_secrets.ts): VAR:segredo|painel|ausente:motivo. */
export function origensDoBoot(raw: string | undefined): Map<string, { origem: string; motivo: string | null }> {
  const m = new Map<string, { origem: string; motivo: string | null }>()
  for (const parte of String(raw ?? '').split(',')) {
    const [nome, origem, ...resto] = parte.trim().split(':')
    if (!nome || !origem) continue
    m.set(nome, { origem, motivo: resto.length ? resto.join(':') : null })
  }
  return m
}

export function mascararChave(chave: string): string {
  if (chave.includes('@')) {
    const [u, d] = chave.split('@')
    return `${u.slice(0, 2)}•••@${d}`
  }
  if (chave.length > 8) return `${chave.slice(0, 4)}…${chave.slice(-4)}`
  return '•••'
}

export function cnpjValido(bruto: string): boolean {
  const c = bruto.replace(/\D/g, '')
  if (!/^\d{14}$/.test(c) || /^(\d)\1{13}$/.test(c)) return false
  const dv = (base: string) => {
    const pesos = base.length === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]
    const s = base.split('').reduce((acc, d, i) => acc + Number(d) * pesos[i], 0)
    const r = s % 11
    return r < 2 ? 0 : 11 - r
  }
  const d1 = dv(c.slice(0, 12))
  const d2 = dv(c.slice(0, 12) + d1)
  return c.endsWith(`${d1}${d2}`)
}

export interface CertificadoInfo {
  ok: boolean
  motivo: string | null
  venceEm: string | null
  titular: string | null
}

/** Abre o certificado da Efí localmente, sem rede. */
export function lerCertificadoEfi(base64: string, senha: string): CertificadoInfo {
  const bruto = String(base64 ?? '').trim()
  if (!bruto) return { ok: false, motivo: 'vazio', venceEm: null, titular: null }
  let buf: Buffer
  try {
    buf = Buffer.from(bruto, 'base64')
  } catch {
    return { ok: false, motivo: 'não é base64', venceEm: null, titular: null }
  }
  try {
    const pem = buf.toString('latin1').includes('-----BEGIN')
    const ctx = pem
      ? tls.createSecureContext({ cert: buf, key: buf })
      : tls.createSecureContext({ pfx: buf, passphrase: senha || undefined })
    let venceEm: string | null = null
    let titular: string | null = null
    try {
      const der = (ctx.context as any).getCertificate?.()
      if (der) {
        const x = new X509Certificate(der)
        venceEm = new Date(x.validTo).toISOString()
        titular = x.subject.replace(/\n/g, ', ')
      }
    } catch {
      /* sem data: segue */
    }
    return { ok: true, motivo: null, venceEm, titular }
  } catch (e: any) {
    const msg = String(e?.message ?? e)
    const motivo = /mac verify/i.test(msg)
      ? 'senha errada (ou o .p12 tem senha e EFI_CERTIFICADO_SENHA está vazia)'
      : /unsupported/i.test(msg)
        ? 'formato antigo do .p12, que o Node não abre: converter para PEM'
        : 'não abre como certificado'
    return { ok: false, motivo, venceEm: null, titular: null }
  }
}

/**
 * Lê o ambiente e devolve as variáveis (sem valor de segredo) e os achados.
 * `ler` e `agora` existem para o teste.
 */
export function avaliarAmbiente(
  ler: Leitor = (n) => String(process.env[n] ?? ''),
  agora: DateTime = DateTime.now().setZone('America/Sao_Paulo')
) {
  const producao = ler('NODE_ENV') === 'production'
  const segredos = mapaDeSegredos(ler('SECRETS_MANAGER_MAP'))
  const boot = origensDoBoot(ler('SECRETS_ORIGEM'))
  const val = (n: string) => ler(n).trim()
  const tem = (n: string) => val(n) !== ''

  const variaveis: VariavelVista[] = CATALOGO.filter((v) => v.grupo !== 'interna' || tem(v.nome)).map((v) => {
    const valor = val(v.nome)
    const b = boot.get(v.nome)
    let origem: Origem = 'vazia'
    if (valor) origem = b?.origem === 'segredo' ? 'segredo' : b?.origem === 'painel' ? 'painel' : 'ambiente'
    else if (v.padrao !== undefined) origem = 'padrao'
    const mostrado =
      !valor ? null : v.tipo === 'segredo' ? null : v.tipo === 'chave_pix' ? mascararChave(valor) : valor.slice(0, 160)
    return {
      nome: v.nome,
      grupo: v.grupo,
      descricao: v.descricao,
      preenchida: !!valor,
      origem,
      segredo: segredos.get(v.nome) ?? null,
      segredoFalhou: !valor && b?.origem === 'ausente' ? (b.motivo ?? 'não carregado') : null,
      valor: mostrado,
      padrao: v.padrao ?? null,
      sensivel: v.tipo === 'segredo',
    }
  })

  const achados: Achado[] = []
  const add = (nivel: Nivel, grupo: Grupo, titulo: string, vars: string[], detalhe?: string) =>
    achados.push({ nivel, grupo, titulo, vars, ...(detalhe ? { detalhe } : {}) })
  const emProd = (nivel: Nivel): Nivel => (producao ? nivel : 'info')

  // ---- Aplicação
  if (!producao) add('info', 'aplicacao', `Servidor fora de produção (NODE_ENV=${val('NODE_ENV') || 'vazio'}).`, ['NODE_ENV'])
  if (val('APP_KEY').length < 32) add('erro', 'aplicacao', 'APP_KEY curta: precisa de 32 caracteres ou mais.', ['APP_KEY'])
  if (producao && !/^https:\/\//.test(val('FRONTEND_URL'))) {
    add('aviso', 'aplicacao', 'FRONTEND_URL não começa com https://.', ['FRONTEND_URL'])
  }
  if (!segredos.size && producao) {
    add('aviso', 'aplicacao', 'SECRETS_MANAGER_MAP vazio: nenhum segredo vem do Secrets Manager.', ['SECRETS_MANAGER_MAP'])
  }
  for (const [nome, b] of boot) {
    if (b.origem === 'ausente' && !tem(nome)) {
      const v = CATALOGO.find((c) => c.nome === nome)
      if (!v) continue
      add('info', v.grupo, `${nome}: o segredo ${segredos.get(nome) ?? ''} não carregou (${b.motivo ?? 'sem motivo'}).`, [nome])
    }
  }

  // ---- Banco
  if (producao && val('DB_SSL') !== 'true') add('aviso', 'banco', 'Banco sem TLS (DB_SSL diferente de true).', ['DB_SSL'])

  // ---- Arquivos
  const driver = val('STORAGE_DRIVER') || 'local'
  if (driver === 's3' && (!tem('S3_BUCKET') || !tem('S3_REGION'))) {
    add('erro', 'armazenamento', 'STORAGE_DRIVER=s3 sem S3_BUCKET ou S3_REGION: nenhum arquivo é gravado.', ['S3_BUCKET', 'S3_REGION'])
  }
  if (producao && driver !== 's3') {
    add('aviso', 'armazenamento', 'Arquivos no disco do container: somem no próximo deploy.', ['STORAGE_DRIVER'])
  }

  // ---- WhatsApp
  const provider = val('WHATSAPP_PROVIDER') || 'mock'
  if (provider !== 'meta') {
    add(emProd('erro'), 'whatsapp', 'WhatsApp em modo de teste: nenhuma mensagem sai.', ['WHATSAPP_PROVIDER'],
      'Com mock, o médico envia pelo WhatsApp dele e o paciente não recebe código de acesso.')
  } else {
    if (!tem('WHATSAPP_TOKEN')) add('erro', 'whatsapp', 'WHATSAPP_PROVIDER=meta sem WHATSAPP_TOKEN: nada sai.', ['WHATSAPP_TOKEN'])
    if (!/^\d{5,30}$/.test(val('WHATSAPP_PHONE_NUMBER_ID'))) {
      add('erro', 'whatsapp', 'WHATSAPP_PHONE_NUMBER_ID vazio ou inválido: nada sai.', ['WHATSAPP_PHONE_NUMBER_ID'])
    }
    if (!tem('WHATSAPP_TEMPLATE_OFERTA')) {
      add('aviso', 'whatsapp', 'Oferta de consulta só aparece no painel /rede: o médico não recebe aviso no WhatsApp.', ['WHATSAPP_TEMPLATE_OFERTA'])
    }
    if (!tem('WHATSAPP_TEMPLATE_SALA')) {
      add('aviso', 'whatsapp', 'O botão de mandar o link da sala de vídeo fica escondido.', ['WHATSAPP_TEMPLATE_SALA'])
    }
    if (!tem('WHATSAPP_TEMPLATE_CONVITE')) {
      add('info', 'whatsapp', 'Convite em massa à rede desligado.', ['WHATSAPP_TEMPLATE_CONVITE'])
    }
  }
  if (producao && val('CATALOGO_CMED_AUTO') === '0') {
    add('aviso', 'catalogo', 'Rotina da lista da CMED desligada em produção: marca nova de medicamento não entra no catálogo.', ['CATALOGO_CMED_AUTO'])
  }
  if (producao && tem('CMED_PAGINA_URL')) {
    add('aviso', 'catalogo', 'CMED_PAGINA_URL preenchida em produção: a lista de preços vem desse endereço, não da Anvisa.', ['CMED_PAGINA_URL'])
  }
  if (producao && tem('WHATSAPP_GRAPH_URL')) {
    add('erro', 'interna', 'WHATSAPP_GRAPH_URL preenchida em produção: todo envio vai para esse endereço, não para a Meta.', ['WHATSAPP_GRAPH_URL'])
  }

  // ---- IA
  if (!tem('IA_API_KEY')) add('aviso', 'ia', 'IA desligada: sem SOAP, sem escuta e sem ganchos.', ['IA_API_KEY'])
  if (producao && tem('IA_BASE_URL')) add('aviso', 'interna', 'IA_BASE_URL preenchida em produção: a IA não vai para a OpenAI.', ['IA_BASE_URL'])

  // ---- Efí
  const credEfi = ['EFI_CLIENT_ID', 'EFI_CLIENT_SECRET', 'EFI_CERTIFICADO']
  const comCred = credEfi.filter(tem)
  if (comCred.length === 0) {
    add(emProd('aviso'), 'efi', 'Efí não configurada: sem cobrança do paciente, sem conferência de chave e sem repasse.', credEfi)
  } else {
    if (comCred.length < credEfi.length) {
      add('erro', 'efi', 'Credencial da Efí incompleta.', credEfi.filter((n) => !tem(n)),
        'Os três vêm juntos do segredo med-bula/efi. Confira se o painel não tem um deles preenchido por cima.')
    }
    if (tem('EFI_CERTIFICADO')) {
      const cert = lerCertificadoEfi(val('EFI_CERTIFICADO'), ler('EFI_CERTIFICADO_SENHA'))
      if (!cert.ok) add('erro', 'efi', `O certificado da Efí não abre: ${cert.motivo}.`, ['EFI_CERTIFICADO', 'EFI_CERTIFICADO_SENHA'])
      else if (cert.venceEm) {
        const dias = Math.floor((new Date(cert.venceEm).getTime() - agora.toMillis()) / 86_400_000)
        const quando = DateTime.fromISO(cert.venceEm).setZone('America/Sao_Paulo').toFormat('dd/MM/yyyy')
        if (dias < 0) add('erro', 'efi', `O certificado da Efí venceu em ${quando}.`, ['EFI_CERTIFICADO'])
        else if (dias <= 30) add('aviso', 'efi', `O certificado da Efí vence em ${dias} dias (${quando}).`, ['EFI_CERTIFICADO'])
        else add('info', 'efi', `Certificado da Efí válido até ${quando}.`, ['EFI_CERTIFICADO'])
      }
    }
    if (!tem('EFI_CHAVE_PAGADORA')) {
      add('erro', 'efi', 'Sem EFI_CHAVE_PAGADORA: nenhum Pix sai e a cobrança não tem chave.', ['EFI_CHAVE_PAGADORA'])
    }
    if (val('EFI_WEBHOOK_SEGREDO').length < 24) {
      add('erro', 'efi', 'Segredo do webhook ausente ou curto: o webhook não pode ser cadastrado.', ['EFI_WEBHOOK_SEGREDO'])
    }
    if (!/^https?:\/\//.test(val('EFI_WEBHOOK_URL_BASE'))) {
      add('erro', 'efi', 'EFI_WEBHOOK_URL_BASE vazia: a Efí não tem para onde avisar o Pix pago.', ['EFI_WEBHOOK_URL_BASE'])
    }
    if (producao && val('EFI_AMBIENTE') !== 'producao') {
      add('aviso', 'efi', `Efí em ${val('EFI_AMBIENTE') || 'homologacao'}: nenhum dinheiro de verdade passa.`, ['EFI_AMBIENTE'])
    }
    if (!tem('EFI_WEBHOOK_IPS')) add('aviso', 'efi', 'Webhook aceita chamada de qualquer IP (só o segredo protege).', ['EFI_WEBHOOK_IPS'])
  }
  if (producao && tem('EFI_PIX_BASE')) add('info', 'interna', 'EFI_PIX_BASE preenchida: ignorada em produção.', ['EFI_PIX_BASE'])

  // ---- VIDaaS
  if (!tem('VIDAAS_CLIENT_ID') || !tem('VIDAAS_CLIENT_SECRET')) {
    add(emProd('erro'), 'vidaas', 'Sem credencial do VIDaaS: nenhum documento é assinado.', ['VIDAAS_CLIENT_ID', 'VIDAAS_CLIENT_SECRET'])
  }
  const retorno = val('VIDAAS_REDIRECT_URI')
  if (!retorno) add(emProd('erro'), 'vidaas', 'VIDAAS_REDIRECT_URI vazia: a assinatura não volta para o med.bula.', ['VIDAAS_REDIRECT_URI'])
  else {
    if (producao && !retorno.startsWith('https://')) add('aviso', 'vidaas', 'VIDAAS_REDIRECT_URI sem https://.', ['VIDAAS_REDIRECT_URI'])
    const hostDe = (u: string) => {
      try {
        return new URL(u).host
      } catch {
        return ''
      }
    }
    if (tem('EFI_WEBHOOK_URL_BASE') && hostDe(retorno) !== hostDe(val('EFI_WEBHOOK_URL_BASE'))) {
      add('aviso', 'vidaas', 'O retorno do VIDaaS e o webhook da Efí apontam para servidores diferentes.', ['VIDAAS_REDIRECT_URI', 'EFI_WEBHOOK_URL_BASE'])
    }
  }

  // ---- SNCR
  const amb = val('SNCR_AMBIENTE') || 'hmg'
  const pedido = val('SNCR_EMISSAO') || 'desligada'
  // Mesma regra de services/sncr/emissao.ts (modoEmissao), sobre o ambiente lido aqui.
  const modo = pedido === 'ativa' && amb === 'prd' ? 'ativa' : pedido === 'treinamento' && amb === 'hmg' ? 'treinamento' : 'desligada'
  if (pedido === 'ativa' && amb !== 'prd') add('aviso', 'sncr', 'SNCR_EMISSAO=ativa só vale com SNCR_AMBIENTE=prd: a emissão está desligada.', ['SNCR_EMISSAO', 'SNCR_AMBIENTE'])
  if (pedido === 'treinamento' && amb !== 'hmg') add('aviso', 'sncr', 'SNCR_EMISSAO=treinamento só vale com SNCR_AMBIENTE=hmg: a emissão está desligada.', ['SNCR_EMISSAO', 'SNCR_AMBIENTE'])
  if (modo === 'treinamento' && producao) add('aviso', 'sncr', 'Receita controlada em treinamento: sai com marca "sem validade".', ['SNCR_EMISSAO'])
  if (modo === 'ativa') add('info', 'sncr', 'Receita controlada com número real da Anvisa.', ['SNCR_EMISSAO', 'SNCR_AMBIENTE'])
  if (modo === 'desligada') {
    const hoje = agora.toISODate()!
    if (hoje > FIM_TRANSICAO) {
      add('erro', 'sncr', 'Emissão desligada e a transição acabou: RCE e RET não saem mais.', ['SNCR_EMISSAO'])
    } else {
      const fim = DateTime.fromISO(FIM_TRANSICAO, { zone: 'America/Sao_Paulo' })
      const dias = Math.ceil(fim.diff(agora.startOf('day'), 'days').days)
      add(dias <= 30 ? 'aviso' : 'info', 'sncr', `Emissão desligada: RCE e RET saem sem número por mais ${dias} dias (até 03/03/2027). Notificação de Receita não sai.`, ['SNCR_EMISSAO'])
    }
  }
  if (!tem('SNCR_CNPJ_PLATAFORMA')) add('aviso', 'sncr', 'Sem CNPJ da plataforma: pedido de número de RCE e RET fica indisponível.', ['SNCR_CNPJ_PLATAFORMA'])
  else if (!cnpjValido(val('SNCR_CNPJ_PLATAFORMA'))) add('erro', 'sncr', 'SNCR_CNPJ_PLATAFORMA não é um CNPJ válido.', ['SNCR_CNPJ_PLATAFORMA'])

  // ---- CFM
  if (!tem('CFM_WS_CHAVE')) add('info', 'cfm', 'Consulta automática de CRM desligada: a verificação é só a manual.', ['CFM_WS_CHAVE'])

  // ---- Vídeo
  if (!tem('TURN_WORKER_URL')) add('aviso', 'sala', 'Vídeo só com STUN: em rede de celular e empresa a chamada pode não conectar.', ['TURN_WORKER_URL'])

  // ---- Primeiro acesso
  if (tem('SUPER_ADMIN_PASSWORD') && boot.get('SUPER_ADMIN_PASSWORD')?.origem === 'painel') {
    add('aviso', 'acesso', 'SUPER_ADMIN_PASSWORD está no painel do Coolify, em texto aberto. Só vale no primeiro boot: apague do painel.', ['SUPER_ADMIN_PASSWORD'])
  }
  if (tem('ALLOW_DEMO_SEED') && val('ALLOW_DEMO_SEED') === 'true' && producao) {
    add('erro', 'interna', 'ALLOW_DEMO_SEED=true em produção: usuários de demonstração com senha fixa.', ['ALLOW_DEMO_SEED'])
  }

  const ordem: Record<Nivel, number> = { erro: 0, aviso: 1, info: 2 }
  achados.sort((a, b) => ordem[a.nivel] - ordem[b.nivel])
  const grupos = (Object.keys(GRUPOS) as Grupo[])
    .map((g) => {
      const doGrupo = achados.filter((a) => a.grupo === g)
      const estado = doGrupo.some((a) => a.nivel === 'erro') ? 'erro' : doGrupo.some((a) => a.nivel === 'aviso') ? 'aviso' : 'ok'
      return { id: g, titulo: GRUPOS[g], estado, achados: doGrupo, variaveis: variaveis.filter((v) => v.grupo === g) }
    })
    .filter((g) => g.variaveis.length || g.achados.length)

  return {
    producao,
    erros: achados.filter((a) => a.nivel === 'erro').length,
    avisos: achados.filter((a) => a.nivel === 'aviso').length,
    segredosLidos: boot.size > 0,
    grupos,
  }
}
