import axios from 'axios'
import { anotarFalha } from '#services/integridade/falhas'
import env from '#start/env'

/**
 * Web service do CFM, "Consulta Médicos" (Documento de Especificação de
 * Integração WS CFM, versão 3.0, agosto de 2026).
 *
 * SOAP 1.1, document/literal, só TLS 1.2, Content-Type text/xml e SOAPAction
 * vazio. A chave (8 caracteres) vai no corpo de cada chamada; nunca é logada.
 * O serviço não manda SOAP Fault: erro vem com HTTP 200 e o campo codigoErro.
 * Campo sem valor não vem na resposta.
 */

const URL_PADRAO = 'https://ws.cfm.org.br:8080/WebServiceConsultaMedicos/ServicoConsultaMedicos'

export const SITUACAO_CFM: Record<string, string> = {
  A: 'Regular',
  B: 'Suspensão parcial permanente',
  C: 'Cassado',
  E: 'Inoperante',
  F: 'Falecido',
  G: 'Sem o exercício da profissão na UF',
  I: 'Interdição cautelar, total',
  J: 'Suspenso por ordem judicial, parcial',
  L: 'Cancelado',
  M: 'Suspensão total temporária',
  N: 'Interdição cautelar, parcial',
  O: 'Suspenso por ordem judicial, total',
  P: 'Aposentado',
  R: 'Suspensão temporária',
  S: 'Suspenso, total',
  T: 'Transferido',
  U: 'Inscrição anulada',
  X: 'Suspenso, parcial',
}

export const TIPO_INSCRICAO_CFM: Record<string, string> = {
  P: 'Principal',
  S: 'Secundária',
  V: 'Provisória',
}

const ERRO_CFM: Record<string, string> = {
  '2010': 'Falha no CFM ao validar a chave. Tente de novo em alguns minutos.',
  '2030': 'Falha no CFM ao gravar o log de acesso. Tente de novo em alguns minutos.',
  '2040': 'Falha no CFM ao consultar o médico. Tente de novo em alguns minutos.',
  '3010': 'A chave do web service do CFM é inválida ou venceu.',
  '4000': 'UF não informada.',
  '4010': 'CRM não informado.',
  '4020': 'Chave do CFM não informada.',
  '8101': 'Médico não encontrado no CFM com esse CRM e UF.',
}

export interface DadosCfm {
  crm: string
  uf: string
  nome: string
  situacao: string
  situacaoTexto: string
  tipoInscricao: string | null
  tipoInscricaoTexto: string | null
  dataAtualizacao: string | null
  especialidades: string[]
}

export type ResultadoCfm =
  | { ok: true; dados: DadosCfm }
  | { ok: false; codigo: string; mensagem: string; transitorio: boolean }

export function cfmConfigurado(): boolean {
  return !!(env.get('CFM_WS_CHAVE', '') || '').trim()
}

function escaparXml(s: string): string {
  return s.replace(/[<>&'"]/g, (c) => `&#${c.charCodeAt(0)};`)
}

function desescaparXml(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

/** Todas as ocorrências de um elemento, com ou sem prefixo de namespace. */
export function elementos(xml: string, nome: string): string[] {
  const re = new RegExp(`<(?:[\\w.-]+:)?${nome}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w.-]+:)?${nome}>`, 'g')
  const out: string[] = []
  for (const m of xml.matchAll(re)) out.push(desescaparXml(m[1]).replace(/\s+/g, ' ').trim())
  return out
}

export function interpretarResposta(xml: string): ResultadoCfm {
  const codigo = elementos(xml, 'codigoErro')[0]
  if (codigo) {
    return {
      ok: false,
      codigo,
      mensagem: ERRO_CFM[codigo] ?? `O CFM respondeu com o código ${codigo}.`,
      transitorio: codigo.startsWith('2'),
    }
  }
  const nome = elementos(xml, 'nome')[0]
  const situacao = elementos(xml, 'situacao')[0]
  if (!nome || !situacao) {
    return { ok: false, codigo: 'RESPOSTA', mensagem: 'Resposta do CFM sem nome ou situação.', transitorio: true }
  }
  const tipo = elementos(xml, 'tipoInscricao')[0] ?? null
  return {
    ok: true,
    dados: {
      crm: elementos(xml, 'crm')[0] ?? '',
      uf: elementos(xml, 'uf')[0] ?? '',
      nome,
      situacao,
      situacaoTexto: SITUACAO_CFM[situacao] ?? `Código ${situacao}`,
      tipoInscricao: tipo,
      tipoInscricaoTexto: tipo ? (TIPO_INSCRICAO_CFM[tipo] ?? `Código ${tipo}`) : null,
      dataAtualizacao: elementos(xml, 'dataAtualizacao')[0] ?? null,
      especialidades: elementos(xml, 'especialidade'),
    },
  }
}

/**
 * Operação Consultar. CRM só com os números da inscrição (sem prefixo, sufixo
 * ou o "52-" do Rio), UF em maiúsculas.
 */
export async function consultarCfm(crm: string, uf: string): Promise<ResultadoCfm> {
  const chave = (env.get('CFM_WS_CHAVE', '') || '').trim()
  if (!chave) {
    return { ok: false, codigo: 'SEM_CHAVE', mensagem: 'Web service do CFM não configurado.', transitorio: false }
  }
  const numero = String(Number((crm ?? '').replace(/\D+/g, '') || '0'))
  const envelope =
    '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ser="http://servico.cfm.org.br/">' +
    '<soapenv:Body><ser:Consultar>' +
    `<crm>${escaparXml(numero)}</crm>` +
    `<uf>${escaparXml((uf ?? '').trim().toUpperCase())}</uf>` +
    `<chave>${escaparXml(chave)}</chave>` +
    '</ser:Consultar></soapenv:Body></soapenv:Envelope>'

  const url = (env.get('CFM_WS_URL', '') || '').trim() || URL_PADRAO
  try {
    const res = await axios.post(url, envelope, {
      headers: { 'Content-Type': 'text/xml; charset=utf-8', 'SOAPAction': '""' },
      timeout: 15000,
      responseType: 'text',
      transformResponse: (d) => d,
      validateStatus: () => true,
    })
    if (res.status !== 200) {
      anotarFalha({ servico: 'cfm', operacao: 'Consultar', httpStatus: res.status, mensagem: `O CFM respondeu HTTP ${res.status}.` })
      return { ok: false, codigo: `HTTP_${res.status}`, mensagem: `O CFM respondeu HTTP ${res.status}.`, transitorio: true }
    }
    const resultado = interpretarResposta(String(res.data ?? ''))
    // Chave recusada (3010) e indisponibilidade (2xxx) são falha de comunicação; "não encontrado" não é.
    if (!resultado.ok && (resultado.codigo === '3010' || resultado.codigo.startsWith('2'))) {
      anotarFalha({ servico: 'cfm', operacao: 'Consultar', codigo: resultado.codigo, mensagem: resultado.mensagem })
    }
    return resultado
  } catch (err: any) {
    // Só o código do erro: o objeto do axios carrega o corpo, com a chave.
    anotarFalha({ servico: 'cfm', operacao: 'Consultar', codigo: err?.code ?? 'REDE', mensagem: 'Sem resposta do web service do CFM.' })
    return {
      ok: false,
      codigo: err?.code ?? 'REDE',
      mensagem: 'Não foi possível falar com o CFM agora. Tente de novo em alguns minutos.',
      transitorio: true,
    }
  }
}
