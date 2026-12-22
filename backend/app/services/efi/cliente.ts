import https from 'node:https'
import axios, { type AxiosInstance } from 'axios'
import env from '#start/env'
import { anotarFalha, limparOperacao } from '#services/integridade/falhas'

/**
 * Cliente da API Pix da Efí (envio e consulta de Pix), sem SDK.
 *
 * Mesmo desenho do cliente do bula (app/Services/Cobranca/Efi/Cliente.php):
 *  - OAuth client_credentials com o certificado da aplicação (mTLS);
 *  - token em memória até 60 s antes de vencer;
 *  - erro HTTP vira EfiErro com o status: quem chama decide (4xx = não saiu,
 *    409/429/5xx = incerto). Falha de rede NÃO é EfiErro: ninguém sabe se a
 *    Efí recebeu o pedido.
 *
 * Configuração (segredo med-bula/efi no Secrets Manager):
 *   EFI_CLIENT_ID, EFI_CLIENT_SECRET
 *   EFI_CERTIFICADO   o .p12 da aplicação (ou o .pem com certificado e chave) em base64, numa linha
 *   EFI_CERTIFICADO_SENHA  só se o .p12 tiver senha (o da Efí não tem)
 *   EFI_CHAVE_PAGADORA     chave Pix de onde o dinheiro sai (precisa de webhook na Efí)
 *   EFI_AMBIENTE      producao | homologacao (padrão homologacao)
 *
 * Escopos que a aplicação precisa ter marcados na Efí: pix.send (enviar) e
 * gn.pix.send.read (consultar o enviado) para a rede; para o dinheiro da
 * consulta (etapa 3) também cob.write e cob.read (cobrança), pix.read e
 * pix.write (consultar e devolver o recebido), webhook.write e webhook.read,
 * gn.balance.read (saldo, para a conferência).
 *
 * Nada de chave, CPF ou token no log.
 */

export class EfiErro extends Error {
  constructor(
    message: string,
    public status: number,
    public corpo: Record<string, any> = {}
  ) {
    super(message)
  }
}

const BASES = {
  producao: 'https://pix.api.efipay.com.br',
  homologacao: 'https://pix-h.api.efipay.com.br',
}
const TEMPO_LIMITE_MS = 20_000

interface Config {
  clientId: string
  clientSecret: string
  certificado: Buffer | null
  certificadoPem: boolean
  senha: string
  chavePagadora: string
  ambiente: 'producao' | 'homologacao'
  base: string
  /** Só em teste: servidor falso sem TLS. */
  semCertificado: boolean
}

function lerConfig(): Config {
  const ambiente = env.get('EFI_AMBIENTE') === 'producao' ? 'producao' : 'homologacao'
  const bruto = (env.get('EFI_CERTIFICADO') ?? '').trim()
  let certificado: Buffer | null = null
  let certificadoPem = false
  if (bruto) {
    try {
      certificado = Buffer.from(bruto, 'base64')
      certificadoPem = certificado.toString('latin1').includes('-----BEGIN')
    } catch {
      certificado = null
    }
  }
  // Endereço trocado só fora de produção (teste com servidor falso).
  const override = (env.get('EFI_PIX_BASE') ?? '').trim().replace(/\/+$/, '')
  const podeTrocar = env.get('NODE_ENV') !== 'production'
  const base = override && podeTrocar ? override : BASES[ambiente]
  return {
    clientId: (env.get('EFI_CLIENT_ID') ?? '').trim(),
    clientSecret: (env.get('EFI_CLIENT_SECRET') ?? '').trim(),
    certificado,
    certificadoPem,
    senha: env.get('EFI_CERTIFICADO_SENHA') ?? '',
    chavePagadora: (env.get('EFI_CHAVE_PAGADORA') ?? '').trim(),
    ambiente,
    base,
    semCertificado: podeTrocar && base.startsWith('http://'),
  }
}

/** Credencial, certificado e chave pagadora presentes. Não testa se valem. */
export function efiConfigurada(): boolean {
  const c = lerConfig()
  return !!(c.clientId && c.clientSecret && c.chavePagadora && (c.certificado || c.semCertificado))
}

export function efiResumo() {
  const c = lerConfig()
  return {
    configurada: efiConfigurada(),
    ambiente: c.ambiente,
    temCredencial: !!(c.clientId && c.clientSecret),
    temCertificado: !!c.certificado,
    chavePagadora: c.chavePagadora ? mascararChavePagadora(c.chavePagadora) : null,
  }
}

function mascararChavePagadora(chave: string): string {
  if (chave.includes('@')) {
    const [u, d] = chave.split('@')
    return `${u.slice(0, 2)}***@${d}`
  }
  if (chave.length > 8) return `${chave.slice(0, 4)}…${chave.slice(-4)}`
  return '***'
}

let http: { chave: string; instancia: AxiosInstance } | null = null
let token: { valor: string; ate: number; escopos: string | null } | null = null

function cliente(c: Config): AxiosInstance {
  const chave = `${c.base}|${c.clientId}|${c.certificado?.length ?? 0}`
  if (http?.chave === chave) return http.instancia
  let httpsAgent: https.Agent | undefined
  if (!c.semCertificado) {
    if (!c.certificado) throw new Error('Efí sem certificado (EFI_CERTIFICADO).')
    httpsAgent = c.certificadoPem
      ? new https.Agent({ cert: c.certificado, key: c.certificado, keepAlive: true })
      : new https.Agent({ pfx: c.certificado, passphrase: c.senha || undefined, keepAlive: true })
  }
  const instancia = axios.create({
    baseURL: c.base,
    timeout: TEMPO_LIMITE_MS,
    httpsAgent,
    // Erro HTTP vem como resposta: quem decide é chamar().
    validateStatus: () => true,
    headers: { Accept: 'application/json' },
  })
  http = { chave, instancia }
  token = null
  return instancia
}

async function obterToken(c: Config, novo = false): Promise<string> {
  if (!novo && token && token.ate > Date.now()) return token.valor
  if (!c.clientId || !c.clientSecret) throw new Error('Efí sem credencial (EFI_CLIENT_ID / EFI_CLIENT_SECRET).')
  const r = await cliente(c).post(
    '/oauth/token',
    { grant_type: 'client_credentials' },
    { auth: { username: c.clientId, password: c.clientSecret } }
  )
  if (r.status < 200 || r.status >= 300 || !r.data?.access_token) {
    anotarFalha({
      servico: 'efi',
      operacao: 'POST /oauth/token',
      httpStatus: r.status,
      codigo: typeof r.data === 'object' ? (r.data?.error ?? r.data?.nome ?? null) : null,
      mensagem: `A Efí não autenticou a aplicação (${r.status}). Credencial, certificado ou ambiente errados.`,
    })
    throw new EfiErro(`Não foi possível autenticar na Efí (${r.status}).`, r.status, typeof r.data === 'object' ? r.data : {})
  }
  const validade = Math.max(60, Number(r.data.expires_in ?? 3600) - 60)
  token = {
    valor: String(r.data.access_token),
    ate: Date.now() + validade * 1000,
    escopos: typeof r.data.scope === 'string' ? r.data.scope : null,
  }
  return token.valor
}

/** Escopos concedidos ao token (diagnóstico do admin). `novo` pede token novo. */
export async function efiEscopos(novo = false): Promise<string[] | null> {
  const c = lerConfig()
  await obterToken(c, novo)
  return token?.escopos ? token.escopos.split(/\s+/).filter(Boolean) : null
}

/**
 * Chave Pix que RECEBE as cobranças do paciente (a cob leva esta chave).
 * Vazio = a mesma chave pagadora. Cada chave aceita UM webhook na Efí, e
 * cadastrar sobrescreve o anterior: use chaves exclusivas do med.bula.
 */
export function efiChaveRecebedora(): string {
  return (env.get('EFI_CHAVE_RECEBEDORA') ?? '').trim() || efiChavePagadora()
}

/** URL do webhook com o segredo no caminho; null sem EFI_WEBHOOK_URL_BASE ou segredo. */
export function efiUrlWebhook(): string | null {
  const base = (env.get('EFI_WEBHOOK_URL_BASE') ?? '').trim().replace(/\/+$/, '')
  const segredo = (env.get('EFI_WEBHOOK_SEGREDO') ?? '').trim()
  if (!base || segredo.length < 24) return null
  return `${base}/api/webhooks/efi/${segredo}`
}

export function efiChavePagadora(): string {
  return lerConfig().chavePagadora
}

function detalheErro(d: any): string | null {
  if (!d || typeof d !== 'object') return null
  return d.mensagem ?? d.error_description ?? d.detail ?? d.message ?? d.violacoes?.[0]?.razao ?? d.error?.message ?? null
}

/**
 * Chamada à API Pix. Devolve o JSON da resposta 2xx; lança EfiErro em 4xx/5xx
 * e Error comum em falha de rede.
 */
export async function efiPix(
  metodo: 'get' | 'put' | 'post' | 'patch',
  caminho: string,
  corpo?: Record<string, unknown>,
  opcoes: { headers?: Record<string, string>; query?: Record<string, string> } = {}
) {
  const c = lerConfig()
  const enviar = async (novo: boolean) => {
    const t = await obterToken(c, novo)
    return cliente(c).request({
      method: metodo,
      url: caminho,
      data: corpo,
      params: opcoes.query,
      headers: {
        Authorization: `Bearer ${t}`,
        ...(corpo ? { 'Content-Type': 'application/json' } : {}),
        ...(opcoes.headers ?? {}),
      },
    })
  }
  const operacao = limparOperacao(`${metodo.toUpperCase()} ${caminho}`)
  let r
  try {
    r = await enviar(false)
    // Token revogado ou vencido antes da hora: um novo, uma vez.
    if (r.status === 401) r = await enviar(true)
  } catch (e: any) {
    // Erro de autenticação já foi anotado em obterToken.
    if (!(e instanceof EfiErro)) {
      anotarFalha({ servico: 'efi', operacao, codigo: e?.code ?? null, mensagem: `Sem resposta da Efí: ${e?.message ?? e}` })
    }
    throw e
  }
  if (r.status >= 200 && r.status < 300) return (r.data ?? {}) as Record<string, any>
  const d = typeof r.data === 'object' && r.data ? r.data : {}
  const det = detalheErro(d)
  // 4xx de regra (cobrança inválida, envio não encontrado) é resposta do negócio
  // e quem chamou trata; vai para o registro o que é falha de comunicação.
  if (r.status >= 500 || r.status === 401 || r.status === 403 || r.status === 429) {
    anotarFalha({ servico: 'efi', operacao, httpStatus: r.status, codigo: d?.nome ?? null, mensagem: `Efí respondeu ${r.status}${det ? `: ${det}` : '.'}` })
  }
  throw new EfiErro(`Efí recusou (${r.status})${det ? `: ${det}` : '.'}`, r.status, d)
}
