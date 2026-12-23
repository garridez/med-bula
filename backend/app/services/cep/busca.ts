import env from '#start/env'
import logger from '@adonisjs/core/services/logger'
import { anotarFalha } from '#services/integridade/falhas'
import { somenteDigitos } from '#utils/documentos'

/**
 * Endereço pelo CEP, para preencher os formulários (paciente, consultório,
 * clínica). Primeiro o ViaCEP; se ele cair ou demorar, a BrasilAPI. O
 * resultado fica em memória: CEP não muda de rua.
 *
 * O que vai para fora é só o CEP (8 números), nunca nome ou documento.
 * Falha das duas fontes vai para a integridade (serviço "cep"); o formulário
 * continua aceitando o endereço digitado.
 */

export interface EnderecoCep {
  cep: string
  logradouro: string
  complemento: string
  bairro: string
  cidade: string
  uf: string
  fonte: 'viacep' | 'brasilapi'
}

export type ResultadoCep =
  | { ok: true; endereco: EnderecoCep }
  | { ok: false; motivo: 'invalido' | 'nao_encontrado' | 'fora' }

const TEMPO_MS = 3500
const ACHADO_MS = 30 * 24 * 3600 * 1000
const NAO_ACHADO_MS = 24 * 3600 * 1000
const MAX_CACHE = 20_000

type Guardado = { r: ResultadoCep; ate: number }
const cache = new Map<string, Guardado>()

const urlViaCep = () => String(env.get('CEP_VIACEP_URL') || 'https://viacep.com.br').replace(/\/+$/, '')
const urlBrasilApi = () => String(env.get('CEP_BRASILAPI_URL') || 'https://brasilapi.com.br').replace(/\/+$/, '')

export const FONTES_CEP = { viacep: urlViaCep, brasilapi: urlBrasilApi }

const texto = (v: unknown, max = 120) =>
  String(v ?? '')
    .replace(/[\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)

class SemResposta extends Error {
  constructor(
    public status: number | null,
    msg: string
  ) {
    super(msg)
  }
}

async function pedir(url: string): Promise<{ status: number; json: any }> {
  let r: Response
  try {
    r = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(TEMPO_MS) })
  } catch (e: any) {
    throw new SemResposta(null, e?.name === 'TimeoutError' ? `Não respondeu em ${TEMPO_MS / 1000} s.` : 'Falha de rede.')
  }
  const corpo = await r.text().catch(() => '')
  let json: any = null
  try {
    json = corpo ? JSON.parse(corpo) : null
  } catch {
    json = null
  }
  return { status: r.status, json }
}

/** null = não existe; lança SemResposta quando a fonte está fora. */
async function viaCep(cep: string): Promise<EnderecoCep | null> {
  const r = await pedir(`${urlViaCep()}/ws/${cep}/json/`)
  if (r.status === 400) return null
  if (r.status !== 200 || !r.json) throw new SemResposta(r.status, `ViaCEP respondeu HTTP ${r.status}.`)
  // CEP que não existe: 200 com {"erro": true} (ou "true").
  if (r.json.erro === true || r.json.erro === 'true') return null
  const uf = texto(r.json.uf, 2).toUpperCase()
  const cidade = texto(r.json.localidade)
  if (!/^[A-Z]{2}$/.test(uf) || !cidade) throw new SemResposta(200, 'ViaCEP respondeu sem cidade ou UF.')
  return {
    cep,
    logradouro: texto(r.json.logradouro, 200),
    complemento: texto(r.json.complemento),
    bairro: texto(r.json.bairro),
    cidade,
    uf,
    fonte: 'viacep',
  }
}

async function brasilApi(cep: string): Promise<EnderecoCep | null> {
  const r = await pedir(`${urlBrasilApi()}/api/cep/v2/${cep}`)
  if (r.status === 404) return null
  if (r.status !== 200 || !r.json) throw new SemResposta(r.status, `BrasilAPI respondeu HTTP ${r.status}.`)
  const uf = texto(r.json.state, 2).toUpperCase()
  const cidade = texto(r.json.city)
  if (!/^[A-Z]{2}$/.test(uf) || !cidade) throw new SemResposta(200, 'BrasilAPI respondeu sem cidade ou UF.')
  return {
    cep,
    logradouro: texto(r.json.street, 200),
    complemento: '',
    bairro: texto(r.json.neighborhood),
    cidade,
    uf,
    fonte: 'brasilapi',
  }
}

function guardar(cep: string, r: ResultadoCep) {
  if (cache.size >= MAX_CACHE) {
    // O mais antigo sai primeiro (Map mantém a ordem de inserção).
    const primeiro = cache.keys().next().value
    if (primeiro) cache.delete(primeiro)
  }
  cache.set(cep, { r, ate: Date.now() + (r.ok ? ACHADO_MS : NAO_ACHADO_MS) })
}

/** Está no cache? (não conta no limite de buscas de quem pediu) */
export function cepGuardado(cep: string): ResultadoCep | null {
  const g = cache.get(somenteDigitos(cep))
  if (!g) return null
  if (g.ate < Date.now()) {
    cache.delete(somenteDigitos(cep))
    return null
  }
  return g.r
}

export async function buscarCep(entrada: unknown): Promise<ResultadoCep> {
  const cep = somenteDigitos(entrada)
  if (cep.length !== 8 || /^(\d)\1{7}$/.test(cep)) return { ok: false, motivo: 'invalido' }
  const guardado = cepGuardado(cep)
  if (guardado) return guardado

  const fontes = [
    { nome: 'ViaCEP', fn: viaCep },
    { nome: 'BrasilAPI', fn: brasilApi },
  ]
  const falhas: string[] = []
  for (const f of fontes) {
    try {
      const e = await f.fn(cep)
      const r: ResultadoCep = e ? { ok: true, endereco: e } : { ok: false, motivo: 'nao_encontrado' }
      guardar(cep, r)
      if (falhas.length) logger.info({ falhas }, '[cep] primeira fonte falhou, a segunda respondeu')
      return r
    } catch (e: any) {
      falhas.push(`${f.nome}: ${e?.message ?? 'erro'}`)
      anotarFalha({
        servico: 'cep',
        operacao: `buscar CEP (${f.nome})`,
        httpStatus: e instanceof SemResposta ? e.status : null,
        mensagem: e?.message ?? 'erro',
      })
    }
  }
  logger.warn({ falhas }, '[cep] nenhuma fonte respondeu')
  return { ok: false, motivo: 'fora' }
}

/** Para os testes. */
export function esquecerCeps() {
  cache.clear()
}
