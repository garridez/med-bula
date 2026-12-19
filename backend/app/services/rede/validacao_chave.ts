import { randomBytes } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import { EfiErro, efiChavePagadora, efiConfigurada, efiPix } from '#services/efi/cliente'
import { mascararCpf, nomesConferem } from '#services/efi/chave_pix'
import { lerConfiguracao } from '#services/configuracoes'
import { cpfValido, somenteDigitos } from '#utils/documentos'
import { RedeErro } from '#services/rede/comum'

/**
 * Conferência da chave Pix do médico por um Pix de R$ 0,01.
 *
 * O CAMINHO (mesmo do envio do cashback no bula, Services/Saques/EnvioPix):
 *  1. Confere tudo, trava a chave e GRAVA a validação como 'enviando' antes
 *     de chamar a Efí.
 *  2. PUT /v3/gn/pix/{idEnvio} com favorecido.chave + favorecido.cpf (o CPF
 *     do cadastro do médico): a Efí recusa se a chave não for desse CPF
 *     (confirmado em produção no bula em 30/10/2026).
 *       2xx            -> em_processamento (ainda não vale)
 *       4xx (menos 409/429) -> recusado (não saiu)
 *       409, 429, 5xx, rede -> incerto (só a consulta decide)
 *  3. Vale só quando a CONSULTA (GET /v2/gn/pix/enviados/id-envio/{id}) diz
 *     REALIZADO. Aí, na mesma transação, a chave é validada com o e2e. O
 *     gatilho da 0040 calcula a vigência: na hora, se for a primeira chave;
 *     24 h depois, se for uma troca.
 *  4. 404 na consulta de um envio com mais de 2 min = nao_encontrado: não
 *     saiu. Tentar de novo repete o MESMO idEnvio.
 *
 * Nada de chave, CPF ou nome no log.
 */

const VALOR_CENTAVOS = 1
/** Pix de conferência por médico em 24 h (cada um custa a tarifa de envio). */
const LIMITE_DIA_POR_MEDICO = 5
const CONFERIR_APOS_MS = 2 * 60_000
const INFO_PAGADOR = 'Conferência da chave Pix · med.bula'

export const PENDENTES = ['enviando', 'em_processamento', 'incerto'] as const

export interface Validacao {
  id: number
  chaveId: number
  status: string
  erro: string | null
  recebedorNome: string | null
  recebedorDoc: string | null
  nomeConfere: boolean | null
  enviadoEm: string | null
  concluidoEm: string | null
  tentativas: number
}

export function serializarValidacao(l: any): Validacao {
  return {
    id: Number(l.id),
    chaveId: Number(l.chave_id),
    status: l.status,
    erro: l.erro ?? null,
    recebedorNome: l.recebedor_nome ?? null,
    recebedorDoc: l.recebedor_doc_mascarado ?? null,
    nomeConfere: l.nome_confere ?? null,
    enviadoEm: l.enviado_em ? new Date(l.enviado_em).toISOString() : null,
    concluidoEm: l.concluido_em ? new Date(l.concluido_em).toISOString() : null,
    tentativas: Number(l.tentativas),
  }
}

function idEnvio(chaveId: number): string {
  return `mbval${chaveId}x${randomBytes(6).toString('hex')}`.slice(0, 35)
}

/** Erro da Efí para a tela do médico (sem jargão). */
function motivoRecusa(e: EfiErro): string {
  const msg = String(e.corpo?.mensagem ?? e.message ?? '')
  const nome = String(e.corpo?.nome ?? '')
  if (/cpf do favorecido/i.test(msg)) {
    return 'Essa chave Pix não está no seu CPF. Cadastre uma chave que esteja no seu nome.'
  }
  if (nome === 'chave_favorecido_nao_encontrada' || /n[ãa]o foi encontrada/i.test(msg)) {
    return 'Essa chave Pix não existe. Confira o que foi digitado e cadastre de novo.'
  }
  return `O banco recusou o Pix de conferência${msg ? `: ${msg}` : '.'}`.slice(0, 1000)
}

/** Resposta sem nada grande demais para a coluna. */
function resumo(r: unknown) {
  const j = JSON.stringify(r ?? {})
  return j.length > 4000 ? JSON.stringify({ truncado: j.slice(0, 4000) }) : j
}

/**
 * Começa (ou repete) a conferência de uma chave. Devolve a validação já com
 * o resultado do PUT.
 */
export async function iniciarValidacao(medicoId: number, chaveId: number): Promise<Validacao> {
  const config = await lerConfiguracao('tele.rede')
  if (!config.pixValidacaoAtiva) {
    throw new RedeErro(409, 'A conferência da chave por Pix ainda não está ligada. O suporte avisa quando estiver.', 'VALIDACAO_DESLIGADA')
  }
  if (!efiConfigurada()) {
    throw new RedeErro(503, 'A conferência por Pix está indisponível agora. Tente mais tarde.', 'EFI_NAO_CONFIGURADA')
  }

  // Recusado na hora não saiu dinheiro nem tarifa: não conta no limite.
  const hoje = await db
    .from('tele_chave_validacoes')
    .where('medico_id', medicoId)
    .whereNot('status', 'recusado')
    .where('criado_em', '>=', db.raw(`now() - interval '24 hours'`))
    .count('* as n')
    .first()
  if (Number(hoje?.n ?? 0) >= LIMITE_DIA_POR_MEDICO) {
    throw new RedeErro(429, 'Muitas conferências de chave hoje. Tente de novo amanhã ou fale com o suporte.', 'LIMITE_VALIDACOES')
  }

  const { validacao, cpf } = await db.transaction(async (trx) => {
    const ch = (
      await trx.rawQuery(
        `SELECT c.*, u.cpf AS medico_cpf
           FROM tele_medico_chaves c
           JOIN tele_medicos m ON m.id = c.medico_id
           JOIN users u ON u.id = m.user_id
          WHERE c.id = ? AND c.medico_id = ?
          FOR UPDATE OF c`,
        [chaveId, medicoId]
      )
    ).rows[0]
    if (!ch) throw new RedeErro(404, 'Chave não encontrada.')
    if (ch.validada_em) throw new RedeErro(409, 'Esta chave já foi conferida.', 'CHAVE_JA_VALIDADA')
    if (ch.substituida_em) throw new RedeErro(409, 'Esta chave foi descartada. Cadastre de novo.', 'CHAVE_DESCARTADA')
    if (ch.tipo === 'cnpj') {
      throw new RedeErro(422, 'Chave CNPJ ainda não é aceita: o honorário vai para uma chave no seu CPF.', 'CHAVE_CNPJ')
    }
    const cpfMedico = somenteDigitos(ch.medico_cpf)
    if (!cpfValido(cpfMedico)) {
      throw new RedeErro(422, 'Cadastre o seu CPF antes: é por ele que o banco confirma que a chave é sua.', 'SEM_CPF')
    }
    if (ch.tipo === 'cpf' && ch.chave !== cpfMedico) {
      throw new RedeErro(422, 'A chave é um CPF diferente do seu.', 'CHAVE_OUTRO_CPF')
    }

    const ultima = (
      await trx.rawQuery(`SELECT * FROM tele_chave_validacoes WHERE chave_id = ? ORDER BY id DESC LIMIT 1 FOR UPDATE`, [chaveId])
    ).rows[0]
    if (ultima && (PENDENTES as readonly string[]).includes(ultima.status)) {
      throw new RedeErro(409, 'A conferência desta chave já está em andamento. Aguarde o resultado.', 'VALIDACAO_EM_ANDAMENTO', {
        validacao: serializarValidacao(ultima),
      })
    }
    // A Efí não conhece o envio anterior: repete o MESMO idEnvio (se um dia
    // ele aparecer, é o mesmo Pix, não um segundo).
    if (ultima && ultima.status === 'nao_encontrado') {
      const r = await trx.rawQuery(
        `UPDATE tele_chave_validacoes
            SET status = 'enviando', erro = NULL, tentativas = tentativas + 1, enviado_em = now()
          WHERE id = ? RETURNING *`,
        [ultima.id]
      )
      return { validacao: r.rows[0], cpf: cpfMedico }
    }
    const r = await trx.rawQuery(
      `INSERT INTO tele_chave_validacoes (chave_id, medico_id, id_envio, valor_centavos, chave_pagadora)
       VALUES (?, ?, ?, ?, ?) RETURNING *`,
      [chaveId, medicoId, idEnvio(chaveId), VALOR_CENTAVOS, efiChavePagadora()]
    )
    return { validacao: { ...r.rows[0], chave: ch.chave }, cpf: cpfMedico }
  })

  const chave =
    validacao.chave ?? (await db.from('tele_medico_chaves').where('id', chaveId).select('chave').first())?.chave
  logger.info({ validacao: validacao.id, medico: medicoId }, '[rede] conferência de chave: enviando')
  return disparar(validacao, chave, cpf)
}

async function disparar(v: any, chave: string, cpf: string): Promise<Validacao> {
  const corpo = {
    valor: (v.valor_centavos / 100).toFixed(2),
    pagador: { chave: efiChavePagadora(), infoPagador: INFO_PAGADOR.slice(0, 140) },
    favorecido: { chave, cpf },
  }
  try {
    const r = await efiPix('put', `/v3/gn/pix/${v.id_envio}`, corpo)
    const e2e = (r.e2eId ?? r.endToEndId ?? null) || null
    const at = await db.rawQuery(
      `UPDATE tele_chave_validacoes
          SET status = 'em_processamento', e2e = COALESCE(e2e, ?), resposta = ?::jsonb
        WHERE id = ? AND status = 'enviando' RETURNING *`,
      [e2e, resumo(r), v.id]
    )
    const linha = at.rows[0] ?? v
    if (String(r.status ?? '').toUpperCase() === 'REALIZADO') return conferirValidacao(linha.id)
    return serializarValidacao(linha)
  } catch (e: any) {
    if (e instanceof EfiErro) {
      const incerto = e.status === 409 || e.status === 429 || e.status >= 500
      const at = await db.rawQuery(
        `UPDATE tele_chave_validacoes SET status = ?, erro = ?, resposta = ?::jsonb WHERE id = ? RETURNING *`,
        [incerto ? 'incerto' : 'recusado', incerto ? 'Sem resposta clara da Efí. Conferindo.' : motivoRecusa(e), resumo(e.corpo), v.id]
      )
      logger.warn({ validacao: v.id, http: e.status }, `[rede] conferência de chave: ${incerto ? 'incerto' : 'recusado'}`)
      return serializarValidacao(at.rows[0])
    }
    // Rede/tempo esgotado: a Efí pode ter recebido. Só a consulta decide.
    const at = await db.rawQuery(
      `UPDATE tele_chave_validacoes SET status = 'incerto', erro = 'Sem resposta da Efí. Conferindo.' WHERE id = ? RETURNING *`,
      [v.id]
    )
    logger.warn({ validacao: v.id }, '[rede] conferência de chave: incerto (rede)')
    return serializarValidacao(at.rows[0])
  }
}

/** Pergunta à Efí como está o Pix de conferência e aplica. Idempotente. */
export async function conferirValidacao(validacaoId: number): Promise<Validacao> {
  const v = await db.from('tele_chave_validacoes').where('id', validacaoId).first()
  if (!v) throw new RedeErro(404, 'Conferência não encontrada.')
  if (!(PENDENTES as readonly string[]).includes(v.status)) return serializarValidacao(v)

  let r: Record<string, any>
  try {
    r = await efiPix('get', `/v2/gn/pix/enviados/id-envio/${encodeURIComponent(v.id_envio)}`)
  } catch (e: any) {
    const velho = Date.now() - new Date(v.enviado_em).getTime() > CONFERIR_APOS_MS
    if (e instanceof EfiErro && e.status === 404 && v.status !== 'em_processamento' && velho) {
      const at = await db.rawQuery(
        `UPDATE tele_chave_validacoes
            SET status = 'nao_encontrado', ultima_consulta_em = now(),
                erro = 'O Pix de conferência não saiu. Tente de novo.'
          WHERE id = ? AND status IN ('enviando', 'incerto') RETURNING *`,
        [v.id]
      )
      return serializarValidacao(at.rows[0] ?? v)
    }
    await db.rawQuery(`UPDATE tele_chave_validacoes SET ultima_consulta_em = now() WHERE id = ?`, [v.id])
    return serializarValidacao({ ...v, ultima_consulta_em: new Date() })
  }
  return aplicar(v, r)
}

async function aplicar(v: any, r: Record<string, any>): Promise<Validacao> {
  const status = String(r.status ?? '').toUpperCase()
  const e2e = String(r.endToEndId ?? r.e2eId ?? '') || null
  const nome = String(r.favorecido?.identificacao?.nome ?? '').slice(0, 200) || null
  const doc = String(r.favorecido?.identificacao?.cpf ?? r.favorecido?.identificacao?.cnpj ?? '').slice(0, 30) || null

  if (status === 'REALIZADO') {
    if (!e2e && !v.e2e) {
      await db.rawQuery(`UPDATE tele_chave_validacoes SET ultima_consulta_em = now() WHERE id = ?`, [v.id])
      return serializarValidacao(v)
    }
    const linha = await db.transaction(async (trx) => {
      const atual = (await trx.rawQuery(`SELECT * FROM tele_chave_validacoes WHERE id = ? FOR UPDATE`, [v.id])).rows[0]
      if (atual.status === 'realizado') return atual
      const usuario = (
        await trx.rawQuery(
          `SELECT u.full_name, u.cpf FROM tele_medicos m JOIN users u ON u.id = m.user_id WHERE m.id = ?`,
          [atual.medico_id]
        )
      ).rows[0]
      const confere = nome && usuario ? nomesConferem(usuario.full_name, nome) : null
      const at = (
        await trx.rawQuery(
          `UPDATE tele_chave_validacoes
              SET status = 'realizado', e2e = COALESCE(e2e, ?), concluido_em = now(), ultima_consulta_em = now(),
                  erro = NULL, recebedor_nome = ?, recebedor_doc_mascarado = ?, nome_confere = ?, resposta = ?::jsonb
            WHERE id = ? RETURNING *`,
          [e2e, nome, doc ?? mascararCpf(usuario?.cpf), confere, resumo(r), atual.id]
        )
      ).rows[0]
      // A chave só vale se ainda não foi descartada enquanto o Pix andava.
      const ch = (await trx.rawQuery(`SELECT * FROM tele_medico_chaves WHERE id = ? FOR UPDATE`, [atual.chave_id])).rows[0]
      if (ch && !ch.validada_em && !ch.substituida_em) {
        await trx.rawQuery(
          `UPDATE tele_medico_chaves SET validada_em = now(), validacao_e2e = ?, titular_doc_mascarado = ? WHERE id = ?`,
          [at.e2e, at.recebedor_doc_mascarado, ch.id]
        )
      }
      return at
    })
    if (linha.nome_confere === false) {
      logger.warn({ validacao: linha.id, medico: linha.medico_id }, '[rede] chave conferida, mas o nome do titular não bate com o cadastro')
    }
    logger.info({ validacao: linha.id, medico: linha.medico_id }, '[rede] chave conferida')
    return serializarValidacao(linha)
  }

  if (status === 'NAO_REALIZADO') {
    const motivo = r.gnExtras?.erro?.motivo ?? r.erro?.motivo ?? r.motivo ?? null
    const at = await db.rawQuery(
      `UPDATE tele_chave_validacoes
          SET status = 'nao_realizado', concluido_em = now(), ultima_consulta_em = now(),
              e2e = COALESCE(e2e, ?), erro = ?, resposta = ?::jsonb
        WHERE id = ? AND status IN ('enviando', 'em_processamento', 'incerto') RETURNING *`,
      [e2e, `O banco não completou o Pix de conferência${motivo ? `: ${String(motivo).slice(0, 300)}` : '.'} Confira a chave e tente de novo.`, resumo(r), v.id]
    )
    return serializarValidacao(at.rows[0] ?? v)
  }

  // EM_PROCESSAMENTO (ou algo novo): só atualiza.
  const at = await db.rawQuery(
    `UPDATE tele_chave_validacoes
        SET status = CASE WHEN status = 'realizado' THEN status ELSE 'em_processamento' END,
            e2e = COALESCE(e2e, ?), ultima_consulta_em = now(), resposta = ?::jsonb
      WHERE id = ? RETURNING *`,
    [e2e, resumo(r), v.id]
  )
  return serializarValidacao(at.rows[0] ?? v)
}

/**
 * Rede de segurança: confere as validações paradas (o médico fechou a tela
 * antes do resultado). Chamada pelo varredor do processo (start/rede.ts).
 */
export async function varrerValidacoes(limite = 20): Promise<number> {
  if (!efiConfigurada()) return 0
  const r = await db.rawQuery(
    `SELECT id FROM tele_chave_validacoes
      WHERE (status = 'em_processamento' AND coalesce(ultima_consulta_em, enviado_em) < now() - interval '20 seconds')
         OR (status IN ('enviando', 'incerto') AND enviado_em < now() - interval '2 minutes'
             AND coalesce(ultima_consulta_em, enviado_em) < now() - interval '1 minute')
      ORDER BY enviado_em
      LIMIT ?`,
    [limite]
  )
  let n = 0
  for (const l of r.rows) {
    try {
      await conferirValidacao(Number(l.id))
      n++
    } catch (e: any) {
      logger.warn({ validacao: l.id, erro: e?.message }, '[rede] varredor: conferência falhou')
    }
  }
  return n
}
