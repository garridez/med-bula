import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import { anotarFalha } from '#services/integridade/falhas'
import { EfiErro, efiChavePagadora, efiConfigurada, efiPix } from '#services/efi/cliente'
import { mascararCpf, nomesConferem } from '#services/efi/chave_pix'
import { lerConfiguracao } from '#services/configuracoes'
import { iso, RedeErro } from '#services/rede/comum'
import { agoraBrasilia, centavosDe, efeitoDoErro, idNosso, mensagemEfi, reais, resumo, valorEfi } from '#services/dinheiro/comum'
import { cpfValido, somenteDigitos } from '#utils/documentos'

/**
 * Envio do honorário ao médico (PUT /v3/gn/pix/{idEnvio}), com as travas do
 * envio do cashback no bula:
 *  - o envio nasce 'criado' com os créditos dentro (soma = valor, conferida
 *    pelo banco no fim da transação) e vai a 'enviando' ANTES da chamada;
 *  - favorecido = chave vigente + CPF do médico (a Efí recusa chave de outro CPF);
 *  - 2xx = 'em_processamento'; 4xx = 'recusado' (os créditos voltam a esperar);
 *    409/429/5xx/rede = 'incerto';
 *  - pago só pela CONSULTA com REALIZADO; consulta 404 depois de 2 min =
 *    'nao_encontrado', e o reenvio repete o MESMO idEnvio;
 *  - tetos por envio, por médico por dia e total por dia.
 */

export interface Pagamento {
  id: number
  medicoId: number
  chaveTipo: string
  chave: string
  valorCentavos: number
  idEnvio: string
  status: string
  origem: string
  motivo: string | null
  e2e: string | null
  erro: string | null
  recebedorNome: string | null
  recebedorDoc: string | null
  nomeConfere: boolean | null
  tentativas: number
  criadoEm: string | null
  enviadoEm: string | null
  concluidoEm: string | null
}

export function serializarPagamento(p: any): Pagamento {
  return {
    id: Number(p.id),
    medicoId: Number(p.medico_id),
    chaveTipo: p.chave_tipo,
    chave: p.chave,
    valorCentavos: Number(p.valor_centavos),
    idEnvio: p.id_envio,
    status: p.status,
    origem: p.origem,
    motivo: p.motivo ?? null,
    e2e: p.e2e ?? null,
    erro: p.erro ?? null,
    recebedorNome: p.recebedor_nome ?? null,
    recebedorDoc: p.recebedor_doc_mascarado ?? null,
    nomeConfere: p.nome_confere ?? null,
    tentativas: Number(p.tentativas),
    criadoEm: iso(p.criado_em),
    enviadoEm: iso(p.enviado_em),
    concluidoEm: iso(p.concluido_em),
  }
}

export const PAGAMENTO_VIVO = ['criado', 'enviando', 'em_processamento', 'incerto', 'nao_encontrado'] as const
const CONSULTAR_APOS_MS = 2 * 60_000
const INFO_PAGADOR = 'Honorário de atendimento pelo bula.com.br'

/** Soma dos envios que não falharam, hoje (Brasília), de um médico ou de todos. */
async function somaDoDia(trx: any, medicoId: number | null) {
  const r = await trx.rawQuery(
    `SELECT coalesce(sum(valor_centavos), 0)::bigint AS s FROM tele_pagamentos
      WHERE status NOT IN ('recusado', 'nao_realizado')
        AND (criado_em AT TIME ZONE 'America/Sao_Paulo')::date = (now() AT TIME ZONE 'America/Sao_Paulo')::date
        ${medicoId ? 'AND medico_id = ?' : ''}`,
    medicoId ? [medicoId] : []
  )
  return Number(r.rows[0].s)
}

/**
 * Monta um envio com os créditos que o médico tem a receber (liberados e
 * ajustes pendentes), dentro dos tetos, e já manda. Devolve null se não há o
 * que enviar.
 */
export async function montarEnvio(
  medicoId: number,
  opcoes: {
    origem: 'automatico' | 'admin'
    adminId?: number
    motivo?: string
    soAjustesDeTeste?: boolean
    /** Saldo lido na Efí nesta rodada (envio automático). Sem saldo, o envio nem é montado. */
    saldo?: { centavos: number }
  }
): Promise<Pagamento | null> {
  if (!efiConfigurada()) throw new RedeErro(503, 'A Efí não está configurada neste servidor.', 'EFI_NAO_CONFIGURADA')
  const cfg = await lerConfiguracao('tele.dinheiro')
  const criado = await db.transaction(async (trx) => {
    // Um médico por vez: dois envios montados juntos pegariam o mesmo crédito.
    const m = (
      await trx.rawQuery(
        `SELECT m.id, u.cpf, u.full_name FROM tele_medicos m JOIN users u ON u.id = m.user_id WHERE m.id = ? FOR UPDATE OF m`,
        [medicoId]
      )
    ).rows[0]
    if (!m) throw new RedeErro(404, 'Médico não encontrado na rede.')
    const vivo = (
      await trx.rawQuery(`SELECT id FROM tele_pagamentos WHERE medico_id = ? AND status = ANY(?)`, [medicoId, PAGAMENTO_VIVO as any])
    ).rows[0]
    if (vivo) throw new RedeErro(409, 'Já há um envio em andamento para este médico.', 'ENVIO_EM_ANDAMENTO')
    const ch = (await trx.rawQuery(`SELECT * FROM tele_medico_chaves WHERE id = tele_chave_vigente(?)`, [medicoId])).rows[0]
    if (!ch) throw new RedeErro(409, 'O médico não tem chave Pix conferida.', 'SEM_CHAVE')
    if (!cpfValido(somenteDigitos(m.cpf))) throw new RedeErro(409, 'O médico está sem CPF no cadastro.', 'SEM_CPF')

    const ajustes = (
      await trx.rawQuery(
        `SELECT id, valor_centavos FROM tele_ajustes
          WHERE medico_id = ? AND status = 'pendente' ${opcoes.soAjustesDeTeste ? 'AND teste' : ''}
          ORDER BY (valor_centavos < 0) DESC, criado_em FOR UPDATE`,
        [medicoId]
      )
    ).rows
    const repasses = opcoes.soAjustesDeTeste
      ? []
      : (
          await trx.rawQuery(
            `SELECT id, valor_centavos FROM tele_repasses WHERE medico_id = ? AND status = 'liberado' ORDER BY liberado_em FOR UPDATE`,
            [medicoId]
          )
        ).rows

    // Débitos entram primeiro; créditos em ordem, até o teto do envio.
    let total = 0
    const ajusteIds: number[] = []
    const repasseIds: number[] = []
    for (const a of ajustes.filter((x: any) => x.valor_centavos < 0)) {
      total += a.valor_centavos
      ajusteIds.push(a.id)
    }
    let barradoPeloTeto = false
    const creditos = [
      ...ajustes.filter((x: any) => x.valor_centavos > 0).map((x: any) => ({ ...x, tipo: 'ajuste' })),
      ...repasses.map((x: any) => ({ ...x, tipo: 'repasse' })),
    ]
    for (const c of creditos) {
      if (total + c.valor_centavos > cfg.tetoEnvioCentavos) {
        barradoPeloTeto = true
        continue
      }
      total += c.valor_centavos
      ;(c.tipo === 'ajuste' ? ajusteIds : repasseIds).push(c.id)
    }
    const temCredito = repasseIds.length > 0 || ajustes.some((a: any) => a.valor_centavos > 0 && ajusteIds.includes(a.id))
    if (!temCredito || total <= 0) {
      if (barradoPeloTeto) {
        throw new RedeErro(409, `Crédito acima do teto por envio (${reais(cfg.tetoEnvioCentavos)}). Ajuste o teto ou envie à mão.`, 'TETO_ENVIO')
      }
      return null
    }
    const doMedico = await somaDoDia(trx, medicoId)
    if (doMedico + total > cfg.tetoMedicoDiaCentavos) {
      throw new RedeErro(409, `Passa do teto por médico por dia (${reais(cfg.tetoMedicoDiaCentavos)}).`, 'TETO_MEDICO_DIA')
    }
    const doDia = await somaDoDia(trx, null)
    if (doDia + total > cfg.tetoDiaCentavos) {
      throw new RedeErro(409, `Passa do teto total por dia (${reais(cfg.tetoDiaCentavos)}).`, 'TETO_DIA')
    }
    if (opcoes.saldo && total > opcoes.saldo.centavos) {
      throw new RedeErro(409, `Sem saldo na Efí para o envio de ${reais(total)}.`, 'SEM_SALDO')
    }

    const pg = (
      await trx.rawQuery(
        `INSERT INTO tele_pagamentos (medico_id, chave_id, chave, chave_tipo, favorecido_doc_mascarado, valor_centavos, id_envio, origem, motivo, criado_por)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
        [
          medicoId,
          ch.id,
          ch.chave,
          ch.tipo,
          mascararCpf(m.cpf),
          total,
          idNosso('mbp', medicoId, 32),
          opcoes.origem,
          opcoes.origem === 'admin' ? (opcoes.motivo ?? '').slice(0, 300) : null,
          opcoes.origem === 'admin' ? opcoes.adminId : null,
        ]
      )
    ).rows[0]
    if (repasseIds.length) {
      await trx.rawQuery(`UPDATE tele_repasses SET status = 'em_pagamento', pagamento_id = ? WHERE id = ANY(?)`, [pg.id, repasseIds])
    }
    if (ajusteIds.length) {
      await trx.rawQuery(`UPDATE tele_ajustes SET status = 'em_pagamento', pagamento_id = ? WHERE id = ANY(?)`, [pg.id, ajusteIds])
    }
    // O mesmo saldo serve aos outros médicos da rodada.
    if (opcoes.saldo) opcoes.saldo.centavos -= total
    return pg
  })
  if (!criado) return null
  logger.info({ pagamento: criado.id, medico: medicoId, origem: opcoes.origem }, '[dinheiro] envio ao médico montado')
  return enviarPagamento(Number(criado.id))
}

/** Manda (ou repete, com o mesmo idEnvio) um envio criado ou não encontrado. */
export async function enviarPagamento(pagamentoId: number): Promise<Pagamento> {
  const pronto = await db.transaction(async (trx) => {
    const p = (await trx.rawQuery(`SELECT * FROM tele_pagamentos WHERE id = ? FOR UPDATE`, [pagamentoId])).rows[0]
    if (!p) throw new RedeErro(404, 'Envio não encontrado.')
    if (!['criado', 'nao_encontrado'].includes(p.status)) return { p, enviar: false, cpf: '' }
    const u = (
      await trx.rawQuery(`SELECT u.cpf FROM tele_medicos m JOIN users u ON u.id = m.user_id WHERE m.id = ?`, [p.medico_id])
    ).rows[0]
    const at = (await trx.rawQuery(`UPDATE tele_pagamentos SET status = 'enviando', erro = NULL WHERE id = ? RETURNING *`, [p.id])).rows[0]
    return { p: at, enviar: true, cpf: somenteDigitos(u.cpf) }
  })
  if (!pronto.enviar) return serializarPagamento(pronto.p)
  const p = pronto.p
  try {
    const r = await efiPix('put', `/v3/gn/pix/${p.id_envio}`, {
      valor: valorEfi(Number(p.valor_centavos)),
      pagador: { chave: efiChavePagadora(), infoPagador: INFO_PAGADOR },
      favorecido: { chave: p.chave, cpf: pronto.cpf },
    })
    const e2e = String(r.e2eId ?? r.endToEndId ?? '') || null
    const at = await db.rawQuery(
      `UPDATE tele_pagamentos SET status = 'em_processamento', e2e = coalesce(e2e, ?), resposta = ?::jsonb
        WHERE id = ? AND status = 'enviando' RETURNING *`,
      [e2e, resumo(r), p.id]
    )
    const linha = at.rows[0] ?? p
    if (String(r.status ?? '').toUpperCase() === 'REALIZADO') return conferirPagamento(linha.id)
    return serializarPagamento(linha)
  } catch (e) {
    const efeito = efeitoDoErro(e)
    const at = await db.rawQuery(
      `UPDATE tele_pagamentos SET status = ?, erro = ?, resposta = ?::jsonb WHERE id = ? AND status = 'enviando' RETURNING *`,
      [
        efeito,
        efeito === 'recusado' ? mensagemEfi(e) : 'Sem resposta clara da Efí. Conferindo.',
        resumo(e instanceof EfiErro ? e.corpo : {}),
        p.id,
      ]
    )
    logger.warn({ pagamento: p.id, http: (e as EfiErro)?.status }, `[dinheiro] envio ao médico ${efeito}`)
    if (efeito === 'recusado') {
      anotarFalha({
        servico: 'efi',
        operacao: 'envio do honorário',
        httpStatus: e instanceof EfiErro ? e.status : null,
        codigo: e instanceof EfiErro ? (e.corpo?.nome ?? null) : null,
        mensagem: `A Efí recusou o envio do honorário: ${mensagemEfi(e)}`,
        ref: `pagamento:${p.id}`,
      })
    }
    return serializarPagamento(at.rows[0] ?? p)
  }
}

/** Pergunta à Efí como está o envio e aplica. Idempotente. */
export async function conferirPagamento(pagamentoId: number): Promise<Pagamento> {
  const p = await db.from('tele_pagamentos').where('id', pagamentoId).first()
  if (!p) throw new RedeErro(404, 'Envio não encontrado.')
  if (!['enviando', 'em_processamento', 'incerto'].includes(p.status)) return serializarPagamento(p)
  let r: Record<string, any>
  try {
    r = await efiPix('get', `/v2/gn/pix/enviados/id-envio/${encodeURIComponent(p.id_envio)}`)
  } catch (e) {
    const velho = Date.now() - new Date(p.enviado_em).getTime() > CONSULTAR_APOS_MS
    if (e instanceof EfiErro && e.status === 404 && velho && p.status !== 'em_processamento') {
      // 'enviando' parado (o processo caiu no meio) passa por 'incerto'.
      if (p.status === 'enviando') {
        await db.rawQuery(`UPDATE tele_pagamentos SET status = 'incerto' WHERE id = ? AND status = 'enviando'`, [p.id])
      }
      const at = await db.rawQuery(
        `UPDATE tele_pagamentos SET status = 'nao_encontrado', ultima_consulta_em = now(),
                erro = 'O envio não chegou na Efí. O reenvio repete o mesmo id.'
          WHERE id = ? AND status = 'incerto' RETURNING *`,
        [p.id]
      )
      return serializarPagamento(at.rows[0] ?? p)
    }
    await db.rawQuery(`UPDATE tele_pagamentos SET ultima_consulta_em = now() WHERE id = ?`, [p.id])
    return serializarPagamento(p)
  }
  const st = String(r.status ?? '').toUpperCase()
  const e2e = String(r.endToEndId ?? r.e2eId ?? '') || null
  if (p.status === 'enviando') {
    await db.rawQuery(`UPDATE tele_pagamentos SET status = 'incerto' WHERE id = ? AND status = 'enviando'`, [p.id])
  }
  if (st === 'REALIZADO' && (e2e || p.e2e)) {
    const nome = String(r.favorecido?.identificacao?.nome ?? '').slice(0, 200) || null
    const doc = String(r.favorecido?.identificacao?.cpf ?? r.favorecido?.identificacao?.cnpj ?? '').slice(0, 30) || null
    const u = await db
      .from('tele_medicos as m')
      .join('users as u', 'u.id', 'm.user_id')
      .where('m.id', p.medico_id)
      .select('u.full_name')
      .first()
    const confere = nome && u ? nomesConferem(u.full_name, nome) : null
    const at = await db.rawQuery(
      `UPDATE tele_pagamentos
          SET status = 'realizado', e2e = coalesce(e2e, ?), recebedor_nome = ?, recebedor_doc_mascarado = ?,
              nome_confere = ?, erro = NULL, ultima_consulta_em = now(), resposta = ?::jsonb
        WHERE id = ? AND status IN ('em_processamento', 'incerto') RETURNING *`,
      [e2e, nome, doc, confere, resumo(r), p.id]
    )
    const linha = at.rows[0] ?? (await db.from('tele_pagamentos').where('id', p.id).first())
    logger.info({ pagamento: p.id, medico: p.medico_id }, '[dinheiro] honorário pago ao médico')
    if (confere === false) logger.warn({ pagamento: p.id }, '[dinheiro] envio realizado, mas o nome do recebedor não bate com o cadastro')
    return serializarPagamento(linha)
  }
  if (st === 'NAO_REALIZADO') {
    const motivo = r.gnExtras?.erro?.motivo ?? r.erro?.motivo ?? r.motivo ?? null
    const at = await db.rawQuery(
      `UPDATE tele_pagamentos SET status = 'nao_realizado', e2e = coalesce(e2e, ?), ultima_consulta_em = now(), erro = ?, resposta = ?::jsonb
        WHERE id = ? AND status IN ('em_processamento', 'incerto') RETURNING *`,
      [e2e, `O banco não completou o envio${motivo ? `: ${String(motivo).slice(0, 300)}` : '.'}`, resumo(r), p.id]
    )
    logger.error({ pagamento: p.id }, '[dinheiro] envio ao médico NÃO realizado: os créditos voltam a esperar')
    anotarFalha({
      servico: 'efi',
      operacao: 'envio do honorário',
      codigo: 'nao_realizado',
      mensagem: `O banco não completou o envio do honorário${motivo ? `: ${String(motivo).slice(0, 200)}` : '.'}`,
      ref: `pagamento:${p.id}`,
    })
    return serializarPagamento(at.rows[0] ?? p)
  }
  const at = await db.rawQuery(
    `UPDATE tele_pagamentos SET status = CASE WHEN status = 'incerto' THEN 'em_processamento' ELSE status END,
            e2e = coalesce(e2e, ?), ultima_consulta_em = now()
      WHERE id = ? RETURNING *`,
    [e2e, p.id]
  )
  return serializarPagamento(at.rows[0] ?? p)
}

/** Depois de faltar saldo, quanto o envio automático espera para tentar de novo. */
const ESPERA_SEM_SALDO_MS =
  Number(process.env.DINHEIRO_SEM_SALDO_ESPERA_MS) >= 1000 ? Number(process.env.DINHEIRO_SEM_SALDO_ESPERA_MS) : 10 * 60_000
let semSaldoAte = 0

/** Até quando o envio automático está esperando saldo (tela de integridade). */
export function envioAutomaticoEsperandoSaldo(): string | null {
  return semSaldoAte > Date.now() ? new Date(semSaldoAte).toISOString() : null
}

/**
 * Monta os envios automáticos que estão na hora: chave geral ligada,
 * conferência recente fechando e o modo do médico (imediato; semanal no dia
 * e hora; mensal no dia e hora).
 *
 * Travas (decisão do Diego, 21/12/2026: "se não tiver saldo, eu vou na mão"):
 *  - Antes de montar, lê o saldo da Efí. Sem saldo para o médico, o envio nem é
 *    criado (nenhum Pix tentado), e o automático espera 10 min para ler de novo.
 *  - Médico cujo último envio terminou recusado ou não realizado fica fora do
 *    automático até um envio dar certo (o admin envia à mão). Nada de tentar
 *    a mesma chave a cada 20 s.
 */
export async function montarEnviosAutomaticos(): Promise<number> {
  const cfg = await lerConfiguracao('tele.dinheiro')
  if (!cfg.envioAutomatico || !efiConfigurada()) return 0
  if (Date.now() < semSaldoAte) return 0
  const ultima = (
    await db.rawQuery(`SELECT ok, rodada_em FROM tele_conciliacoes ORDER BY rodada_em DESC, id DESC LIMIT 1`)
  ).rows[0]
  if (!ultima?.ok || Date.now() - new Date(ultima.rodada_em).getTime() > 26 * 3600_000) return 0
  const rede = await lerConfiguracao('tele.rede')
  const agora = agoraBrasilia()
  const candidatos = (
    await db.rawQuery(
      `SELECT m.id, coalesce(m.modo_repasse, ?) AS modo,
              EXISTS (SELECT 1 FROM tele_pagamentos p WHERE p.medico_id = m.id AND p.origem = 'automatico'
                        AND (p.criado_em AT TIME ZONE 'America/Sao_Paulo')::date = (now() AT TIME ZONE 'America/Sao_Paulo')::date) AS ja_hoje
         FROM tele_medicos m
        WHERE EXISTS (SELECT 1 FROM tele_repasses r WHERE r.medico_id = m.id AND r.status = 'liberado')
          AND NOT EXISTS (SELECT 1 FROM tele_pagamentos p WHERE p.medico_id = m.id AND p.status = ANY(?))
          AND coalesce((SELECT p.status FROM tele_pagamentos p WHERE p.medico_id = m.id
                         ORDER BY p.criado_em DESC, p.id DESC LIMIT 1), '') NOT IN ('recusado', 'nao_realizado')`,
      [rede.modoRepassePadrao, PAGAMENTO_VIVO as any]
    )
  ).rows
  const naHora = candidatos.filter(
    (c: any) =>
      c.modo === 'imediato' ||
      (c.modo === 'semanal' && agora.diaSemana === cfg.diaSemana && agora.hora >= cfg.horaEnvio && !c.ja_hoje) ||
      (c.modo === 'mensal' && agora.diaMes === cfg.diaMes && agora.hora >= cfg.horaEnvio && !c.ja_hoje)
  )
  if (!naHora.length) return 0
  let saldo: { centavos: number }
  try {
    const centavos = centavosDe((await efiPix('get', '/v2/gn/saldo')).saldo)
    if (centavos == null) throw new Error('saldo ilegível')
    saldo = { centavos }
  } catch (e: any) {
    // Sem ler o saldo, não manda: a falha da Efí já foi para o registro.
    logger.warn({ erro: e?.message }, '[dinheiro] envio automático: saldo da Efí indisponível')
    return 0
  }
  let n = 0
  let semSaldo = 0
  for (const c of naHora) {
    try {
      if (await montarEnvio(Number(c.id), { origem: 'automatico', saldo })) n++
    } catch (e: any) {
      if (e?.code === 'SEM_SALDO') semSaldo++
      else logger.warn({ medico: c.id, code: e?.code, erro: e?.message }, '[dinheiro] envio automático não montado')
    }
  }
  if (semSaldo) {
    semSaldoAte = Date.now() + ESPERA_SEM_SALDO_MS
    const min = Math.round(ESPERA_SEM_SALDO_MS / 60_000)
    anotarFalha({
      servico: 'efi',
      operacao: 'envio automático do honorário',
      codigo: 'sem_saldo',
      mensagem: `Sem saldo na Efí para ${semSaldo} envio(s) de honorário. O automático tenta de novo em ${min || 1} min; ou envie pelo Dinheiro.`,
    })
    logger.warn({ semSaldo }, '[dinheiro] envio automático sem saldo na Efí')
  }
  return n
}
