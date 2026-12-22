import axios from 'axios'
import { anotarFalha, limparOperacao } from '#services/integridade/falhas'
import env from '#start/env'
import type { AmbienteSncr, TipoBranca, TipoNr } from '#services/sncr/tipos'

/**
 * Cliente HTTP da API do SNCR.
 *
 * Autenticação (Manual da API, item 2.2): não existe credencial da
 * plataforma. O médico entra no gov.br pelo navegador; o frontend troca o
 * session_id pelo access_token (GET /api/v1/auth/token, a partir do mesmo
 * Origin que iniciou o login) e passa o token para o backend, que faz a
 * chamada de numeração. O token vale 30 segundos e não tem refresh.
 *
 * O token nunca é gravado nem logado. Não logar o erro do axios inteiro: ele
 * carrega os headers da requisição, com o Bearer.
 */

const URL_PADRAO: Record<AmbienteSncr, string> = {
  hmg: 'https://api-gateway.hmg.apps.anvisa.gov.br/api-sncr',
  prd: 'https://api-gateway.prd.apps.anvisa.gov.br/api-sncr',
}

export function ambienteSncr(): AmbienteSncr {
  return env.get('SNCR_AMBIENTE', 'hmg') === 'prd' ? 'prd' : 'hmg'
}

/** Base da API sem o /api/v1 (o frontend também usa, para o login). */
export function urlApiSncr(): string {
  const configurada = (env.get('SNCR_API_URL', '') || '').trim().replace(/\/+$/, '')
  return configurada || URL_PADRAO[ambienteSncr()]
}

export function origemFrontend(): string {
  const primeira = env.get('FRONTEND_URL', 'http://localhost:3000').split(',')[0].trim()
  try {
    return new URL(primeira).origin
  } catch {
    return primeira
  }
}

export interface RespostaSncr {
  status: number
  corpo: unknown
}

export class FalhaDeRede extends Error {
  constructor(
    message: string,
    readonly codigo: string | null
  ) {
    super(message)
  }
}

async function post(caminho: string, token: string, corpo: Record<string, unknown>): Promise<RespostaSncr> {
  try {
    const r = await axios.post(`${urlApiSncr()}${caminho}`, corpo, {
      timeout: 25_000,
      maxRedirects: 0,
      validateStatus: () => true,
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        // O SNCR amarra a sessão ao Origin que iniciou o login. Mandamos o
        // mesmo Origin do frontend também aqui, por garantia.
        'Origin': origemFrontend(),
      },
    })
    if (r.status >= 500) {
      anotarFalha({ servico: 'sncr', operacao: limparOperacao(`POST ${caminho}`), httpStatus: r.status, mensagem: `A API do SNCR respondeu ${r.status}.` })
    }
    return { status: r.status, corpo: r.data === '' || r.data === undefined ? null : r.data }
  } catch (e: any) {
    anotarFalha({ servico: 'sncr', operacao: limparOperacao(`POST ${caminho}`), codigo: e?.code ?? null, mensagem: 'Sem resposta da API do SNCR.' })
    throw new FalhaDeRede(String(e?.message ?? 'falha de rede').slice(0, 300), e?.code ?? null)
  }
}

export interface PrescritorSncr {
  conselho: 'CRM'
  uf: string
  documento: string
}

export function pedirNotificacao(
  token: string,
  p: PrescritorSncr & { receita: TipoNr; quantidade: number }
): Promise<RespostaSncr> {
  return post('/api/v1/numeracoes/notificacao-receita', token, {
    receita: p.receita,
    conselho: p.conselho,
    uf: p.uf,
    documento: p.documento,
    quantidade: p.quantidade,
  })
}

export function pedirEspecialRetencao(
  token: string,
  p: PrescritorSncr & { tipo: TipoBranca; cnpj: string }
): Promise<RespostaSncr> {
  return post('/api/v1/numeracoes/receita-especial-retencao', token, {
    conselho: p.conselho,
    tipo: p.tipo,
    documento: p.documento,
    uf: p.uf,
    cnpj: p.cnpj,
  })
}

/** Lê `exp` do JWT sem validar a assinatura (só para avisar cedo). */
export function segundosAteExpirar(token: string): number | null {
  try {
    const parte = token.split('.')[1]
    if (!parte) return null
    const json = JSON.parse(Buffer.from(parte, 'base64url').toString('utf8'))
    return typeof json.exp === 'number' ? Math.floor(json.exp - Date.now() / 1000) : null
  } catch {
    return null
  }
}
