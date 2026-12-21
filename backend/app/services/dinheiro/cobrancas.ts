import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import { EfiErro, efiChaveRecebedora, efiConfigurada, efiPix } from '#services/efi/cliente'
import { comoAtor, iso, RedeErro } from '#services/rede/comum'
import { centavosDe, docMascarado, efeitoDoErro, idNosso, mensagemEfi, reais, valorEfi } from '#services/dinheiro/comum'
import { cpfValido, somenteDigitos } from '#utils/documentos'

/**
 * Cobrança Pix do paciente (cob imediata da Efí).
 *
 * Ordem que não muda:
 *  1. a linha nasce 'criando' ANTES de chamar a Efí (txid nosso);
 *  2. PUT /v2/cob/{txid}: 2xx = 'ativa' com o copia-e-cola; 4xx = 'falhou'
 *     (não existe cob); 5xx/rede = continua 'criando' e a consulta decide;
 *  3. 'paga' só pela CONSULTA (GET /v2/cob/{txid} com CONCLUIDA). O webhook
 *     só dispara a consulta;
 *  4. ao vencer, a cob é removida na Efí e consultada de novo antes de o
 *     pedido virar 'sem_pagamento' (o Pix do último segundo vira 'pago').
 *
 * Pedido pago: paciente e consulta nascem na clínica do médico, e o banco cria
 * o crédito do médico (0043). Tudo na mesma transação, como 'efi'.
 */

export interface Cobranca {
  id: number
  pedidoId: number | null
  teste: boolean
  txid: string
  status: string
  valorCentavos: number
  honorarioCentavos: number
  taxaCentavos: number
  expiraEm: string | null
  copiaCola: string | null
  locId: number | null
  e2e: string | null
  pagoValorCentavos: number | null
  pagaEm: string | null
  pagadorNome: string | null
  pagadorDoc: string | null
  erro: string | null
  criadaEm: string | null
}

export function serializarCobranca(c: any): Cobranca {
  return {
    id: Number(c.id),
    pedidoId: c.pedido_id ? Number(c.pedido_id) : null,
    teste: !!c.teste,
    txid: c.txid,
    status: c.status,
    valorCentavos: Number(c.valor_centavos),
    honorarioCentavos: Number(c.honorario_centavos),
    taxaCentavos: Number(c.taxa_centavos),
    expiraEm: iso(c.expira_em),
    copiaCola: c.copia_cola ?? null,
    locId: c.loc_id ? Number(c.loc_id) : null,
    e2e: c.e2e ?? null,
    pagoValorCentavos: c.pago_valor_centavos == null ? null : Number(c.pago_valor_centavos),
    pagaEm: iso(c.paga_em),
    pagadorNome: c.pagador_nome ?? null,
    pagadorDoc: c.pagador_doc_mascarado ?? null,
    erro: c.erro ?? null,
    criadaEm: iso(c.criada_em),
  }
}

const ROTULO_MODALIDADE: Record<string, string> = { video: 'por vídeo', escrita: 'por escrito' }

/** Corpo da cob: valor, prazo, quem paga e as duas linhas do recibo. */
function corpoCob(c: any, devedor: { cpf: string; nome: string } | null, descricao: string) {
  const segundos = Math.max(60, Math.floor((new Date(c.expira_em).getTime() - Date.now()) / 1000))
  const corpo: Record<string, unknown> = {
    calendario: { expiracao: segundos },
    valor: { original: valorEfi(Number(c.valor_centavos)) },
    chave: efiChaveRecebedora(),
    solicitacaoPagador: descricao.slice(0, 140),
    infoAdicionais: c.teste
      ? [{ nome: 'Teste', valor: 'Cobrança de teste do med.bula' }]
      : [
          { nome: 'Honorário do médico', valor: reais(Number(c.honorario_centavos)) },
          { nome: 'Taxa de serviço', valor: reais(Number(c.taxa_centavos)) },
        ],
  }
  if (devedor) corpo.devedor = { cpf: devedor.cpf, nome: devedor.nome.slice(0, 200) }
  return corpo
}

/** Cria a cob do pedido aceito. Idempotente: se já existe viva, devolve ela. */
export async function criarCobranca(pedidoId: number): Promise<Cobranca> {
  if (!efiConfigurada()) throw new RedeErro(503, 'Pagamento por Pix indisponível agora.', 'EFI_NAO_CONFIGURADA')
  const { cob, devedor, descricao, nova } = await db.transaction(async (trx) => {
    const p = (await trx.rawQuery(`SELECT * FROM tele_pedidos WHERE id = ? FOR UPDATE`, [pedidoId])).rows[0]
    if (!p) throw new RedeErro(404, 'Pedido não encontrado.')
    const viva = (
      await trx.rawQuery(`SELECT * FROM tele_cobrancas WHERE pedido_id = ? AND status IN ('criando', 'ativa', 'paga')`, [pedidoId])
    ).rows[0]
    if (viva) return { cob: viva, devedor: null, descricao: '', nova: false }
    if (p.status !== 'aceito') throw new RedeErro(409, 'Só se cobra pedido aceito pelo médico.', 'PEDIDO_NAO_ACEITO')
    const t = (
      await trx.rawQuery(`SELECT nome, cpf FROM plat_pessoas WHERE conta_id = ? AND titular`, [p.conta_id])
    ).rows[0]
    const cpf = somenteDigitos(t?.cpf)
    if (!cpfValido(cpf)) throw new RedeErro(422, 'Falta o CPF de quem paga.', 'SEM_CPF')
    const r = await trx.rawQuery(
      `INSERT INTO tele_cobrancas (pedido_id, txid, valor_centavos, honorario_centavos, taxa_centavos, expira_em, devedor_doc_mascarado)
       VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      [p.id, idNosso('mbc', p.id, 32), p.total_centavos, p.honorario_centavos, p.taxa_centavos, p.pagamento_expira_em, docMascarado(cpf)]
    )
    return {
      cob: r.rows[0],
      devedor: { cpf, nome: t.nome as string },
      descricao: `Consulta ${ROTULO_MODALIDADE[p.modalidade] ?? ''} pelo bula.com.br, pedido ${p.codigo}`,
      nova: true,
    }
  })
  if (!nova) return serializarCobranca(cob)
  return enviarCob(cob, devedor, descricao)
}

/** Cobrança de teste (centavos, sem pedido): o admin paga pelo celular e depois devolve. */
export async function criarCobrancaTeste(adminId: number, valorCentavos = 1): Promise<Cobranca> {
  if (!efiConfigurada()) throw new RedeErro(503, 'A Efí não está configurada neste servidor.', 'EFI_NAO_CONFIGURADA')
  const r = await db.rawQuery(
    `INSERT INTO tele_cobrancas (teste, txid, valor_centavos, honorario_centavos, taxa_centavos, expira_em, criado_por)
     VALUES (true, ?, ?, 0, ?, now() + interval '1 hour', ?) RETURNING *`,
    [idNosso('mbt', adminId, 32), valorCentavos, valorCentavos, adminId]
  )
  return enviarCob(r.rows[0], null, 'Teste de cobrança do med.bula (será devolvido)')
}

async function enviarCob(cob: any, devedor: { cpf: string; nome: string } | null, descricao: string): Promise<Cobranca> {
  try {
    const r = await efiPix('put', `/v2/cob/${cob.txid}`, corpoCob(cob, devedor, descricao))
    return serializarCobranca(await ativar(cob, r))
  } catch (e) {
    if (efeitoDoErro(e) === 'recusado') {
      const at = await db.rawQuery(
        `UPDATE tele_cobrancas SET status = 'falhou', erro = ? WHERE id = ? AND status = 'criando' RETURNING *`,
        [mensagemEfi(e), cob.id]
      )
      logger.warn({ cobranca: cob.id, http: (e as EfiErro).status }, '[dinheiro] cob recusada pela Efí')
      throw new RedeErro(502, 'Não foi possível gerar o Pix agora. Tente de novo.', 'COB_RECUSADA', {
        cobranca: serializarCobranca(at.rows[0] ?? cob),
      })
    }
    // Incerto: a cob pode existir. A consulta do varredor decide.
    await db.rawQuery(`UPDATE tele_cobrancas SET erro = ? WHERE id = ?`, ['Sem resposta clara da Efí. Conferindo.', cob.id])
    logger.warn({ cobranca: cob.id }, '[dinheiro] cob incerta: conferindo')
    return serializarCobranca({ ...cob, erro: 'Sem resposta clara da Efí. Conferindo.' })
  }
}

async function ativar(cob: any, r: Record<string, any>) {
  const copia = String(r.pixCopiaECola ?? '') || null
  const loc = Number(r.loc?.id) || null
  if (!copia) return cob
  const at = await db.rawQuery(
    `UPDATE tele_cobrancas SET status = 'ativa', copia_cola = ?, loc_id = ?, erro = NULL, ultima_consulta_em = now()
      WHERE id = ? AND status = 'criando' RETURNING *`,
    [copia, loc, cob.id]
  )
  return at.rows[0] ?? (await db.from('tele_cobrancas').where('id', cob.id).first())
}

/** Imagem do QR (base64) da cob ativa, para a tela. */
export async function qrDaCobranca(cobrancaId: number): Promise<string | null> {
  const c = await db.from('tele_cobrancas').where('id', cobrancaId).first()
  if (!c?.loc_id || c.status !== 'ativa') return null
  try {
    const r = await efiPix('get', `/v2/loc/${c.loc_id}/qrcode`)
    return String(r.imagemQrcode ?? '') || null
  } catch {
    return null
  }
}

/**
 * Pergunta à Efí como está a cob e aplica. Idempotente: webhook, varredor e
 * tela podem chamar ao mesmo tempo.
 */
export async function conferirCobranca(cobrancaId: number): Promise<Cobranca> {
  const c = await db.from('tele_cobrancas').where('id', cobrancaId).first()
  if (!c) throw new RedeErro(404, 'Cobrança não encontrada.')
  if (c.status === 'falhou') return serializarCobranca(c)
  if (c.status === 'paga') {
    await efetivarSePreciso(c)
    return serializarCobranca(c)
  }
  let r: Record<string, any>
  try {
    r = await efiPix('get', `/v2/cob/${c.txid}`)
  } catch (e) {
    if (e instanceof EfiErro && e.status === 404 && c.status === 'criando') {
      // Não existe: a criação não chegou na Efí. Tenta criar de novo com o
      // MESMO txid (se tivesse chegado, a consulta teria achado).
      if (Date.now() - new Date(c.criada_em).getTime() > 30_000) {
        const at = await db.rawQuery(`UPDATE tele_cobrancas SET status = 'falhou', erro = ? WHERE id = ? AND status = 'criando' RETURNING *`, [
          'A cobrança não chegou na Efí.',
          c.id,
        ])
        return serializarCobranca(at.rows[0] ?? c)
      }
    }
    await db.rawQuery(`UPDATE tele_cobrancas SET ultima_consulta_em = now() WHERE id = ?`, [c.id])
    return serializarCobranca(c)
  }
  return aplicarCob(c, r)
}

async function aplicarCob(c: any, r: Record<string, any>): Promise<Cobranca> {
  const status = String(r.status ?? '').toUpperCase()
  const pix = Array.isArray(r.pix) && r.pix.length ? r.pix[0] : null
  if (status === 'CONCLUIDA' && pix?.endToEndId) {
    const valor = centavosDe(pix.valor)
    if (!valor) {
      logger.error({ cobranca: c.id }, '[dinheiro] cob CONCLUIDA sem valor legível')
      return serializarCobranca(c)
    }
    const pagador = pix.gnExtras?.pagador ?? pix.pagador ?? {}
    const at = await db.transaction(async (trx) => {
      const atual = (await trx.rawQuery(`SELECT * FROM tele_cobrancas WHERE id = ? FOR UPDATE`, [c.id])).rows[0]
      if (atual.status === 'paga') return atual
      if (atual.status === 'criando') {
        await trx.rawQuery(`UPDATE tele_cobrancas SET status = 'ativa', copia_cola = coalesce(copia_cola, ?) WHERE id = ?`, [
          String(r.pixCopiaECola ?? '') || 'consultada',
          c.id,
        ])
      }
      return (
        await trx.rawQuery(
          `UPDATE tele_cobrancas
              SET status = 'paga', e2e = ?, pago_valor_centavos = ?, paga_em = ?, pagador_nome = ?, pagador_doc_mascarado = ?,
                  erro = NULL, ultima_consulta_em = now()
            WHERE id = ? RETURNING *`,
          [
            String(pix.endToEndId).slice(0, 40),
            valor,
            pix.horario ? new Date(pix.horario) : new Date(),
            String(pagador.nome ?? '').slice(0, 200) || null,
            docMascarado(pagador.cpf ?? pagador.cnpj),
            c.id,
          ]
        )
      ).rows[0]
    })
    logger.info({ cobranca: c.id, pedido: c.pedido_id }, '[dinheiro] Pix recebido')
    if (at.pago_valor_centavos !== at.valor_centavos) {
      logger.error({ cobranca: c.id }, '[dinheiro] valor pago diferente do cobrado: conferência manual')
    }
    await efetivarSePreciso(at)
    return serializarCobranca(at)
  }
  if (status.startsWith('REMOVIDA') && c.status === 'ativa') {
    const at = await db.rawQuery(`UPDATE tele_cobrancas SET status = 'removida', ultima_consulta_em = now() WHERE id = ? AND status = 'ativa' RETURNING *`, [c.id])
    return serializarCobranca(at.rows[0] ?? c)
  }
  if (c.status === 'criando' && r.pixCopiaECola) {
    return serializarCobranca(await ativar(c, r))
  }
  await db.rawQuery(`UPDATE tele_cobrancas SET ultima_consulta_em = now() WHERE id = ?`, [c.id])
  return serializarCobranca(c)
}

/** Cobrança paga com o pedido ainda aceito: o pedido vira pago. */
async function efetivarSePreciso(c: any) {
  if (!c.pedido_id || c.pago_valor_centavos !== c.valor_centavos) return
  const p = await db.from('tele_pedidos').where('id', c.pedido_id).select('status').first()
  if (p?.status !== 'aceito') return
  try {
    await efetivarPagamento(Number(c.pedido_id))
  } catch (e: any) {
    logger.error({ pedido: c.pedido_id, erro: e?.message }, '[dinheiro] Pix recebido, mas o pedido não virou pago: o varredor tenta de novo')
  }
}

/**
 * Pedido aceito + cobrança paga → paciente na clínica do médico, consulta da
 * plataforma e pedido 'pago' (o banco cria o crédito do médico). Idempotente.
 */
export async function efetivarPagamento(pedidoId: number) {
  await db.transaction(async (trx) => {
    await comoAtor(trx, 'efi', null, null)
    const p = (await trx.rawQuery(`SELECT * FROM tele_pedidos WHERE id = ? FOR UPDATE`, [pedidoId])).rows[0]
    if (!p || p.status !== 'aceito') return
    const cob = (await trx.rawQuery(`SELECT * FROM tele_cobrancas WHERE pedido_id = ? AND status = 'paga'`, [pedidoId])).rows[0]
    if (!cob) return
    const m = (await trx.rawQuery(`SELECT user_id, clinic_id FROM tele_medicos WHERE id = ?`, [p.medico_id])).rows[0]
    const pe = (await trx.rawQuery(`SELECT * FROM plat_pessoas WHERE id = ?`, [p.pessoa_id])).rows[0]
    const cpf = somenteDigitos(pe.cpf)

    // Paciente: o mesmo da pessoa na clínica; senão, o do consultório com o
    // mesmo CPF (passa a apontar para a pessoa); senão, um novo.
    let pac = (
      await trx.rawQuery(`SELECT id FROM patients WHERE clinic_id = ? AND plat_pessoa_id = ? FOR UPDATE`, [p.clinic_id, p.pessoa_id])
    ).rows[0]
    if (!pac && cpfValido(cpf)) {
      pac = (
        await trx.rawQuery(
          `UPDATE patients SET plat_pessoa_id = ?, updated_at = now()
            WHERE id = (SELECT id FROM patients WHERE clinic_id = ? AND cpf = ? AND plat_pessoa_id IS NULL LIMIT 1)
            RETURNING id`,
          [p.pessoa_id, p.clinic_id, cpf]
        )
      ).rows[0]
    }
    if (!pac) {
      pac = (
        await trx.rawQuery(
          `INSERT INTO patients (clinic_id, full_name, cpf, birth_date, gender, plat_pessoa_id, is_active, created_at)
           VALUES (?, ?, ?, ?, ?, ?, true, now()) RETURNING id`,
          [p.clinic_id, pe.nome, cpfValido(cpf) ? cpf : null, pe.nascimento, pe.sexo, p.pessoa_id]
        )
      ).rows[0]
    }
    const cons = (
      await trx.rawQuery(
        `INSERT INTO appointments (clinic_id, doctor_id, patient_id, scheduled_at, duration_minutes, status, reason,
                                   modality, origin, external_ref, price, payment_status, payment_method, pix_txid, created_at)
         VALUES (?, ?, ?, now(), 30, 'confirmed', ?, ?, 'bula', ?, ?, 'paid', 'pix', ?, now()) RETURNING id`,
        [
          p.clinic_id,
          m.user_id,
          pac.id,
          p.modalidade === 'video' ? 'Teleconsulta pelo bula.com.br' : 'Atendimento por escrito pelo bula.com.br',
          p.modalidade === 'video' ? 'tele_on_demand' : 'tele_assincrona',
          `pedido:${p.codigo}`,
          (Number(p.honorario_centavos) / 100).toFixed(2),
          cob.txid,
        ]
      )
    ).rows[0]
    await trx.rawQuery(`UPDATE tele_pedidos SET status = 'pago', patient_id = ?, appointment_id = ? WHERE id = ?`, [pac.id, cons.id, p.id])
  })
  logger.info({ pedido: pedidoId }, '[dinheiro] pedido pago')
  // Vídeo: a sala abre já, para o paciente ter por onde entrar.
  const { aoPagar } = await import('#services/rede/atendimento')
  await aoPagar(pedidoId).catch((e) => logger.warn({ pedido: pedidoId, erro: e?.message }, '[dinheiro] sala do pedido não abriu'))
}

/**
 * Cob vencida: remove na Efí, confere de novo e só então o pedido vira
 * 'sem_pagamento'. Se o Pix chegou no último segundo, vira 'pago'.
 */
export async function vencerCobranca(cobrancaId: number) {
  const c = await db.from('tele_cobrancas').where('id', cobrancaId).first()
  if (!c || c.status !== 'ativa' || new Date(c.expira_em).getTime() > Date.now()) return
  try {
    await efiPix('patch', `/v2/cob/${c.txid}`, { status: 'REMOVIDA_PELO_USUARIO_RECEBEDOR' })
  } catch (e) {
    // Já concluída (ou outra recusa): a consulta abaixo decide.
    logger.info({ cobranca: c.id, http: (e as EfiErro)?.status }, '[dinheiro] remoção da cob não aceita; conferindo')
  }
  const r = await conferirCobranca(c.id)
  if (r.status === 'removida' && c.pedido_id) await encerrarSemPagamento(Number(c.pedido_id))
}

/** Pedido aceito sem pagamento no prazo (e sem cobrança paga) → sem_pagamento. */
/**
 * O paciente cancelou antes de pagar: remove a cob na Efí e consulta de novo.
 * Se o Pix entrou nesse meio-tempo, a consulta devolve 'paga' e o pagamento
 * vale (a consulta segue).
 */
export async function removerCobranca(cobrancaId: number): Promise<Cobranca> {
  const c = await db.from('tele_cobrancas').where('id', cobrancaId).first()
  if (!c) throw new RedeErro(404, 'Cobrança não encontrada.')
  if (c.status === 'ativa') {
    try {
      await efiPix('patch', `/v2/cob/${c.txid}`, { status: 'REMOVIDA_PELO_USUARIO_RECEBEDOR' })
    } catch (e) {
      logger.info({ cobranca: c.id, http: (e as EfiErro)?.status }, '[dinheiro] remoção da cob a pedido do paciente não aceita; conferindo')
    }
  }
  return conferirCobranca(c.id)
}

export async function encerrarSemPagamento(pedidoId: number) {
  await db.transaction(async (trx) => {
    await comoAtor(trx, 'sistema', null, 'Pix não pago no prazo')
    await trx.rawQuery(
      `UPDATE tele_pedidos SET status = 'sem_pagamento'
        WHERE id = ? AND status = 'aceito' AND pagamento_expira_em <= now()
          AND NOT EXISTS (SELECT 1 FROM tele_cobrancas WHERE pedido_id = tele_pedidos.id AND status IN ('ativa', 'criando', 'paga'))`,
      [pedidoId]
    )
  })
}

