import axios from 'axios'
import { anotarFalha } from '#services/integridade/falhas'
import crypto from 'node:crypto'
import env from '#start/env'
import { makePkce } from '#utils/pkce'
import type {
  SignatureProvider,
  SignatureProviderInfo,
  AuthorizationParams,
  SignParams,
  SignResult,
} from '#services/signature/signature_provider'

/**
 * Vidaas (Valid), assinatura ICP-Brasil em nuvem.
 *
 * Documentação base usada:
 *   - Authorize: GET {VIDAAS_BASE_URL}/v0/oauth/authorize  (PKCE S256)
 *   - Token:     POST {VIDAAS_BASE_URL}/v0/oauth/token
 *   - Sign:      POST {VIDAAS_BASE_URL}/v0/oauth/signature
 *
 * Hash algorithm OID 2.16.840.1.101.3.4.2.1 = SHA-256
 * Signature format: PAdES_AD_RT (PDF com referência de tempo)
 */
export default class VidaasProvider implements SignatureProvider {
  readonly info: SignatureProviderInfo = {
    id: 'vidaas',
    name: 'VIDaaS (Valid)',
    type: 'cloud_a3',
    /**
     * "Disponível" = tem credenciais OAuth básicas. O REDIRECT_URI é
     * verificado em runtime, no momento de autorizar, pra dar erro
     * específico que aponta exatamente o que falta.
     */
    get available() {
      return Boolean(
        env.get('VIDAAS_CLIENT_ID') && env.get('VIDAAS_CLIENT_SECRET')
      )
    },
  } as any

  private get baseUrl() {
    return env.get('VIDAAS_BASE_URL', 'https://certificado.vidaas.com.br')
  }
  private get clientId() {
    return env.get('VIDAAS_CLIENT_ID')
  }
  private get clientSecret() {
    return env.get('VIDAAS_CLIENT_SECRET')
  }
  private get redirectUri() {
    return env.get('VIDAAS_REDIRECT_URI')
  }

  buildAuthorization(params: AuthorizationParams) {
    if (!this.clientId || !this.clientSecret) {
      throw new Error(
        'Vidaas: defina VIDAAS_CLIENT_ID e VIDAAS_CLIENT_SECRET no .env do backend.'
      )
    }
    if (!this.redirectUri) {
      throw new Error(
        'VIDAAS_REDIRECT_URI não definida. Defina no .env do backend a URL pública ' +
          'que o Vidaas vai chamar após autenticar (ex: ' +
          'https://abc123.ngrok-free.app/api/signature/callback em dev, ou ' +
          'https://api.med.bula.com.br/api/signature/callback em prod). ' +
          'IMPORTANTE: essa URL precisa estar cadastrada como redirect_uri permitida ' +
          'no cadastro do VIDaaS (Valid) para o seu CLIENT_ID.'
      )
    }
    const { codeVerifier, codeChallenge } = makePkce()
    const state = crypto.randomUUID()

    const qs = new URLSearchParams()
    qs.set('client_id', this.clientId)
    qs.set('response_type', 'code')
    qs.set('redirect_uri', this.redirectUri)
    qs.set('code_challenge', codeChallenge)
    qs.set('code_challenge_method', 'S256')
    // signature_session é o scope recomendado pra assinar várias hashes na mesma sessão
    qs.set('scope', params.scope ?? 'signature_session')
    qs.set('state', state)
    // Assinatura do dia: pede ao VIDaaS um token que dure até o fim do dia.
    // O prazo que vale é o que ele devolver em expires_in.
    if (params.lifetime && params.lifetime > 0) qs.set('lifetime', String(Math.floor(params.lifetime)))
    if (params.cpf) {
      // Vidaas espera CPF como só dígitos (sem máscara). Se vier com pontos/traço,
      // a comparação com o CPF do certificado falha em "documento vinculado".
      const cpfDigits = params.cpf.replace(/\D/g, '')
      if (cpfDigits) qs.set('login_hint', cpfDigits)
    }

    return {
      authorizeUrl: `${this.baseUrl}/v0/oauth/authorize?${qs.toString()}`,
      codeVerifier,
      state,
    }
  }

  async exchangeCode({
    code,
    codeVerifier,
  }: {
    code: string
    codeVerifier: string
  }) {
    const body = new URLSearchParams()
    body.set('grant_type', 'authorization_code')
    body.set('code', code)
    body.set('redirect_uri', this.redirectUri!)
    body.set('client_id', this.clientId!)
    body.set('client_secret', this.clientSecret!)
    body.set('code_verifier', codeVerifier)

    let res
    try {
      res = await axios.post(`${this.baseUrl}/v0/oauth/token`, body.toString(), {
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Accept': 'application/json',
        },
        timeout: 20000,
      })
    } catch (e: any) {
      anotarVidaas('troca do código', e, (st, cod) => !(st === 400 && cod === 'invalid_grant'))
      throw e
    }

    return {
      accessToken: res.data.access_token as string,
      expiresIn: (res.data.expires_in as number) ?? 300,
      raw: res.data,
    }
  }

  async sign(params: SignParams): Promise<SignResult> {
    const payload = {
      hashes: [
        {
          id: params.documentId,
          alias: params.alias,
          hash: params.pdfHashBase64,
          hash_algorithm: '2.16.840.1.101.3.4.2.1', // SHA-256
          signature_format: 'PAdES_AD_RT',
          // false = não adiciona página separada com info da assinatura.
          // A assinatura criptográfica continua embutida e validável em
          // Adobe Reader, validador.iti.gov.br, gov.br/assina, etc.
          // O texto visível "Assinado digitalmente por..." é desenhado pelo
          // próprio PdfService no rodapé.
          pdf_signature_page: 'false',
          base64_content: params.pdfBase64,
        },
      ],
    }

    let res
    try {
      res = await axios.post(`${this.baseUrl}/v0/oauth/signature`, payload, {
        headers: {
          'Content-Type': 'application/json;charset=UTF-8',
          'Accept': 'application/json',
          'Authorization': `Bearer ${params.accessToken}`,
        },
        timeout: 30000,
      })
    } catch (e: any) {
      // Token do médico vencido (401/403) é o fluxo normal de pedir de novo.
      anotarVidaas('assinatura', e, (st) => st !== 401 && st !== 403)
      throw e
    }

    const signed = res.data?.signatures?.[0]?.file_base64_signed
    if (!signed) {
      throw new Error(
        'Vidaas não retornou file_base64_signed: ' +
          JSON.stringify(res.data).slice(0, 500)
      )
    }

    return {
      signedPdfBase64: signed,
      metadata: semArquivos(res.data),
    }
  }

  /** O provedor não aceita mais o token (vencido ou revogado pelo titular). */
  tokenRecusado(erro: any): boolean {
    const status = erro?.response?.status
    if (status === 401 || status === 403) return true
    const codigo = String(erro?.response?.data?.error ?? '')
    return ['invalid_token', 'invalid_grant', 'access_denied'].includes(codigo)
  }
}

/**
 * Falha de comunicação com o VIDaaS vai para a tela de integridade. Só status,
 * código do erro e nome da operação: o corpo pode trazer dado do documento.
 */
function anotarVidaas(operacao: string, e: any, conta: (status: number | null, codigo: string | null) => boolean) {
  const status = Number(e?.response?.status) || null
  const codigo = e?.response?.data?.error ? String(e.response.data.error).slice(0, 60) : (e?.code ?? null)
  if (!conta(status, codigo)) return
  anotarFalha({
    servico: 'vidaas',
    operacao,
    httpStatus: status,
    codigo,
    mensagem: status ? `O VIDaaS respondeu ${status} na ${operacao}.` : `Sem resposta do VIDaaS na ${operacao}.`,
  })
}

/**
 * A resposta do VIDaaS traz o PDF assinado inteiro. Ele já fica em
 * pdf_signed_base64; nos metadados (que vão para a tela junto com o documento)
 * fica só o resto.
 */
function semArquivos(resposta: any): Record<string, unknown> {
  if (!resposta || typeof resposta !== 'object') return {}
  const copia: any = { ...resposta }
  if (Array.isArray(copia.signatures)) {
    copia.signatures = copia.signatures.map((a: any) => {
      if (!a || typeof a !== 'object') return a
      const { file_base64_signed: _arquivo, ...resto } = a
      return resto
    })
  }
  return copia
}
