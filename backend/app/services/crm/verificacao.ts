import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import User from '#models/user'
import { registrarAuditoria } from '#services/admin/auditoria'
import { consultarCfm, type DadosCfm } from '#services/crm/cfm_client'

/**
 * Verificação do CRM de quem prescreve. Sem ela, o med.bula não pede números
 * ao SNCR nem emite receita controlada (lotes_service e emissao).
 *
 * Duas fontes:
 *  - 'manual': o super admin conferiu no portal do CFM e escreve o que viu;
 *  - 'cfm': o web service do CFM confirma CRM, UF, nome e situação Regular.
 *
 * Mudar CRM ou UF apaga a verificação (trigger da migration 0030).
 */

const TITULOS = new Set(['dr', 'dra', 'doutor', 'doutora'])
const LIGACOES = new Set(['de', 'da', 'do', 'das', 'dos', 'e'])

export function tokensNome(nome: string): string[] {
  return (nome ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t && !TITULOS.has(t) && !LIGACOES.has(t))
}

/**
 * O nome do cadastro confere quando todas as palavras dele (sem "Dr." e sem
 * de/da/do) aparecem no nome do CFM, com pelo menos duas palavras.
 */
export function nomeConfere(nomeCadastro: string, nomeCfm: string): boolean {
  const cadastro = tokensNome(nomeCadastro)
  const cfm = new Set(tokensNome(nomeCfm))
  return cadastro.length >= 2 && cadastro.every((t) => cfm.has(t))
}

export class VerificacaoErro extends Error {
  constructor(
    public status: number,
    message: string,
    public extra: Record<string, unknown> = {}
  ) {
    super(message)
  }
}

function exigirCrm(alvo: User) {
  if (!alvo.crm || !alvo.crmUf) {
    throw new VerificacaoErro(422, 'Preencha o CRM e a UF antes de verificar.')
  }
}

export async function verificarManual(alvo: User, admin: User, observacao: string, ip: string | null) {
  exigirCrm(alvo)
  const obs = (observacao ?? '').trim()
  if (obs.length < 5) {
    throw new VerificacaoErro(422, 'Escreva o que você conferiu (por exemplo: "Portal do CFM: situação Regular").')
  }
  await db.transaction(async (trx) => {
    await trx
      .from('users')
      .where('id', alvo.id)
      .update({
        crm_verificado_em: DateTime.now().toSQL(),
        crm_verificado_por: admin.id,
        crm_verificacao_fonte: 'manual',
        crm_verificacao_obs: obs.slice(0, 500),
        crm_verificacao_dados: null,
      })
    await registrarAuditoria(
      {
        adminId: admin.id,
        alvoUserId: alvo.id,
        acao: 'verificar_crm',
        detalhes: { fonte: 'manual', crm: alvo.crm, uf: alvo.crmUf, observacao: obs.slice(0, 500) },
        ip,
      },
      trx
    )
  })
}

export type ResultadoVerificacaoCfm =
  | { verificado: true; dados: DadosCfm }
  | { verificado: false; dados: DadosCfm | null; motivo: string }

export async function verificarPeloCfm(alvo: User, admin: User, ip: string | null): Promise<ResultadoVerificacaoCfm> {
  exigirCrm(alvo)
  const r = await consultarCfm(alvo.crm!, alvo.crmUf!)
  if (!r.ok) {
    if (r.codigo === 'SEM_CHAVE') throw new VerificacaoErro(503, r.mensagem)
    if (r.transitorio) throw new VerificacaoErro(502, r.mensagem, { codigo: r.codigo })
    return { verificado: false, dados: null, motivo: r.mensagem }
  }
  const d = r.dados
  const problemas: string[] = []
  if (d.uf && d.uf.toUpperCase() !== alvo.crmUf!.toUpperCase()) problemas.push(`UF no CFM é ${d.uf}`)
  if (d.situacao !== 'A') problemas.push(`situação no CFM: ${d.situacaoTexto}`)
  if (!nomeConfere(alvo.fullName, d.nome)) problemas.push(`nome no CFM é "${d.nome}"`)
  if (problemas.length) {
    return { verificado: false, dados: d, motivo: `Não confere: ${problemas.join('; ')}.` }
  }

  await db.transaction(async (trx) => {
    await trx
      .from('users')
      .where('id', alvo.id)
      .update({
        crm_verificado_em: DateTime.now().toSQL(),
        crm_verificado_por: admin.id,
        crm_verificacao_fonte: 'cfm',
        crm_verificacao_obs: `CFM: ${d.situacaoTexto}${d.tipoInscricaoTexto ? `, inscrição ${d.tipoInscricaoTexto.toLowerCase()}` : ''}`,
        crm_verificacao_dados: JSON.stringify(d),
      })
    await registrarAuditoria(
      {
        adminId: admin.id,
        alvoUserId: alvo.id,
        acao: 'verificar_crm',
        detalhes: { fonte: 'cfm', crm: alvo.crm, uf: alvo.crmUf, nomeCfm: d.nome, situacao: d.situacao },
        ip,
      },
      trx
    )
  })
  return { verificado: true, dados: d }
}

export async function removerVerificacao(alvo: User, admin: User, motivo: string, ip: string | null) {
  if (!alvo.crmVerificadoEm) return
  await db.transaction(async (trx) => {
    await trx.from('users').where('id', alvo.id).update({
      crm_verificado_em: null,
      crm_verificado_por: null,
      crm_verificacao_fonte: null,
      crm_verificacao_obs: null,
      crm_verificacao_dados: null,
    })
    await registrarAuditoria(
      {
        adminId: admin.id,
        alvoUserId: alvo.id,
        acao: 'remover_verificacao_crm',
        detalhes: { crm: alvo.crm, uf: alvo.crmUf, motivo: (motivo ?? '').trim().slice(0, 500) || null },
        ip,
      },
      trx
    )
  })
}
