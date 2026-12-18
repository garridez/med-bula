import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import env from '#start/env'
import SncrLote from '#models/sncr_lote'
import type User from '#models/user'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import {
  LIMITES_API,
  MINUTOS_PEDIDO_CRIADO,
  MINUTOS_PEDIDO_ENVIADO,
  ROTULO_TIPO,
  SALDO_QUE_BLOQUEIA_PEDIDO,
  TIPOS_SNCR,
  isTipoBranca,
  isTipoNr,
  type AmbienteSncr,
  type TipoSncr,
} from '#services/sncr/tipos'
import {
  FalhaDeRede,
  ambienteSncr,
  pedirEspecialRetencao,
  pedirNotificacao,
  segundosAteExpirar,
  type PrescritorSncr,
  type RespostaSncr,
} from '#services/sncr/sncr_client'
import {
  FaixaInvalida,
  expandirFaixa,
  lerNumerosNotificacao,
  soDigitos,
  type NumeroSncr,
} from '#services/sncr/numeracao'

/**
 * Pedidos de números ao SNCR.
 *
 * Fluxo (o token do SNCR vale 30 segundos, sem refresh):
 *  1. criarPedido: o médico escolhe tipo e quantidade; grava 'criado'.
 *  2. O frontend manda o médico para o login gov.br do SNCR e, na volta,
 *     troca o session_id pelo access_token.
 *  3. executarPedido: o backend marca 'enviado' (grava antes de chamar),
 *     chama a API com o token e grava a resposta crua e os números numa
 *     transação só.
 *
 * Número entregue pelo SNCR já é número gasto e não há devolução. Por isso:
 * sem retry automático, um pedido em aberto por tipo, e 'incerto' quando a
 * resposta não chegou ou não foi gravada.
 */

export class SncrErro extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly codigo: string = 'SNCR'
  ) {
    super(message)
  }
}

const FUSO = 'America/Sao_Paulo'

export function cnpjValido(valor: string): boolean {
  const c = soDigitos(valor)
  if (c.length !== 14 || /^(\d)\1{13}$/.test(c)) return false
  const digito = (base: string) => {
    let soma = 0
    let peso = base.length - 7
    for (const ch of base) {
      soma += Number(ch) * peso--
      if (peso < 2) peso = 9
    }
    const r = soma % 11
    return r < 2 ? 0 : 11 - r
  }
  const d1 = digito(c.slice(0, 12))
  const d2 = digito(c.slice(0, 12) + d1)
  return c.endsWith(`${d1}${d2}`)
}

export function cnpjPlataforma(): string | null {
  const c = soDigitos(env.get('SNCR_CNPJ_PLATAFORMA', '') || '')
  return cnpjValido(c) ? c : null
}

/** Conselho, UF e número do CRM do médico, como o SNCR pede. */
export function prescritorDe(user: User): PrescritorSncr | null {
  const documento = soDigitos(user.crm ?? '')
  const uf = (user.crmUf ?? '').trim().toUpperCase()
  if (!documento || !/^[A-Z]{2}$/.test(uf)) return null
  return { conselho: 'CRM', uf, documento }
}

/** Expira pedido abandonado e marca 'incerto' o que ficou sem resposta. */
async function arrumarPedidosParados(doctorId: number) {
  const agora = DateTime.now()
  await db
    .from('sncr_lotes')
    .where('doctor_id', doctorId)
    .where('status', 'criado')
    .where('created_at', '<', agora.minus({ minutes: MINUTOS_PEDIDO_CRIADO }).toSQL()!)
    .update({
      status: 'expirado',
      mensagem: 'Login no gov.br não foi concluído a tempo. Nada foi pedido ao SNCR.',
      updated_at: agora.toSQL(),
    })
  await db
    .from('sncr_lotes')
    .where('doctor_id', doctorId)
    .where('status', 'enviado')
    .where('enviado_em', '<', agora.minus({ minutes: MINUTOS_PEDIDO_ENVIADO }).toSQL()!)
    .update({
      status: 'incerto',
      mensagem:
        'O pedido foi enviado e a resposta não foi gravada. O SNCR pode ter gerado os números: confira antes de pedir de novo.',
      updated_at: agora.toSQL(),
    })
}

/**
 * Números disponíveis que servem ao CRM atual do médico. Número pedido com
 * outro CRM ou UF (o médico corrigiu o cadastro depois) não sai em receita.
 */
async function saldoDisponivel(
  doctorId: number,
  ambiente: AmbienteSncr,
  tipo: TipoSncr,
  prescritor: PrescritorSncr
) {
  const r = await db
    .from('sncr_numeros as n')
    .join('sncr_lotes as l', 'l.id', 'n.lote_id')
    .where({ 'n.doctor_id': doctorId, 'n.ambiente': ambiente, 'n.tipo': tipo, 'n.status': 'disponivel' })
    .where({ 'l.documento': prescritor.documento, 'l.uf': prescritor.uf })
    .count('* as total')
    .first()
  return Number(r?.total ?? 0)
}

export async function criarPedido(user: User, tipo: TipoSncr, quantidade: number | null) {
  const prescritor = prescritorDe(user)
  if (!prescritor) {
    throw new SncrErro(
      422,
      'Cadastre o número do CRM e a UF no seu perfil (Configurações) antes de pedir números ao SNCR.',
      'SNCR_SEM_CRM'
    )
  }
  if (!user.crmVerificadoEm) {
    throw new SncrErro(
      422,
      'Seu CRM ainda não foi verificado pelo med.bula. Fale com o suporte: sem essa verificação, o med.bula não pede números ao SNCR.',
      'SNCR_CRM_NAO_VERIFICADO'
    )
  }
  const ambiente = ambienteSncr()
  let cnpj: string | null = null
  if (isTipoBranca(tipo)) {
    cnpj = cnpjPlataforma()
    if (!cnpj) {
      throw new SncrErro(
        503,
        'O CNPJ da empresa do med.bula ainda não está configurado para o SNCR (SNCR_CNPJ_PLATAFORMA). Avise o suporte.',
        'SNCR_SEM_CNPJ'
      )
    }
  }

  await arrumarPedidosParados(user.id)

  const emAndamento = await SncrLote.query()
    .where({ doctorId: user.id, ambiente, tipo, status: 'enviado' })
    .first()
  if (emAndamento) {
    throw new SncrErro(409, `Já há um pedido de ${ROTULO_TIPO[tipo]} em andamento. Espere a resposta.`)
  }

  const disponiveis = await saldoDisponivel(user.id, ambiente, tipo, prescritor)
  if (disponiveis >= SALDO_QUE_BLOQUEIA_PEDIDO[tipo]) {
    throw new SncrErro(
      409,
      `Você ainda tem ${disponiveis} números de ${ROTULO_TIPO[tipo]} no med.bula. A Anvisa pede para não pedir antes da hora: a mesma cota serve às outras plataformas que você usa.`,
      'SNCR_SALDO_SUFICIENTE'
    )
  }

  let qtd: number | null = null
  if (isTipoNr(tipo)) {
    const pedida = Math.trunc(quantidade ?? LIMITES_API.nrMinPorPedido)
    if (pedida < LIMITES_API.nrMinPorPedido || pedida > LIMITES_API.nrMaxPorPedido) {
      throw new SncrErro(422, `A quantidade de Notificações vai de ${LIMITES_API.nrMinPorPedido} a ${LIMITES_API.nrMaxPorPedido}.`)
    }
    const hoje = DateTime.now().setZone(FUSO).startOf('day').toUTC().toSQL()!
    const r = await db
      .from('sncr_lotes')
      .where({ doctor_id: user.id, ambiente, tipo, status: 'concluido' })
      .where('respondido_em', '>=', hoje)
      .sum('quantidade_recebida as total')
      .first()
    const recebidasHoje = Number(r?.total ?? 0)
    const restante = LIMITES_API.nrMaxPorDia - recebidasHoje
    if (restante < LIMITES_API.nrMinPorPedido) {
      throw new SncrErro(
        409,
        `Hoje você já recebeu ${recebidasHoje} números de ${ROTULO_TIPO[tipo]} pelo med.bula. O SNCR libera até ${LIMITES_API.nrMaxPorDia} por dia, em pedidos de no mínimo ${LIMITES_API.nrMinPorPedido}.`,
        'SNCR_LIMITE_DIA'
      )
    }
    qtd = Math.min(pedida, restante)
  } else {
    const inicioMes = DateTime.now().setZone(FUSO).startOf('month').toUTC().toSQL()!
    const r = await db
      .from('sncr_lotes')
      .where({ doctor_id: user.id, ambiente, tipo, status: 'concluido' })
      .where('respondido_em', '>=', inicioMes)
      .count('* as total')
      .first()
    if (Number(r?.total ?? 0) >= LIMITES_API.brancaPedidosPorMes) {
      throw new SncrErro(
        409,
        `Você já fez ${LIMITES_API.brancaPedidosPorMes} pedidos de ${ROTULO_TIPO[tipo]} este mês, o limite do SNCR.`,
        'SNCR_LIMITE_MES'
      )
    }
  }

  // Pedido 'criado' anterior do mesmo tipo (login abandonado) dá lugar ao novo.
  await db
    .from('sncr_lotes')
    .where({ doctor_id: user.id, ambiente, tipo, status: 'criado' })
    .update({
      status: 'expirado',
      mensagem: 'Substituído por um pedido novo antes do login no gov.br.',
      updated_at: DateTime.now().toSQL(),
    })

  try {
    return await SncrLote.create({
      clinicId: user.clinicId,
      doctorId: user.id,
      ambiente,
      tipo,
      conselho: prescritor.conselho,
      uf: prescritor.uf,
      documento: prescritor.documento,
      cnpj,
      quantidadePedida: qtd,
      status: 'criado',
    })
  } catch (e: any) {
    if (e?.code === '23505') {
      throw new SncrErro(409, 'Já há um pedido deste tipo em aberto. Recarregue a página.')
    }
    throw e
  }
}

function mensagemDaResposta(corpo: unknown): string | null {
  const pegar = (o: any): string | null => {
    if (!o || typeof o !== 'object') return null
    const m = o.mensagem ?? o.message ?? o.errorObject?.description ?? o.error ?? o.descricao
    return typeof m === 'string' ? m : null
  }
  if (Array.isArray(corpo)) {
    const msgs = corpo.map(pegar).filter(Boolean)
    return msgs.length ? msgs.join(' | ') : null
  }
  if (typeof corpo === 'string') return corpo.slice(0, 300)
  return pegar(corpo)
}

export interface ResultadoPedido {
  lote: SncrLote
  recebidos: number
}

export async function executarPedido(
  loteId: string,
  user: User,
  accessToken: string
): Promise<ResultadoPedido> {
  const restam = segundosAteExpirar(accessToken)
  if (restam !== null && restam <= 0) {
    throw new SncrErro(
      401,
      'O login no gov.br expirou antes do pedido (o acesso ao SNCR vale 30 segundos). Nada foi pedido: tente de novo.',
      'SNCR_TOKEN_EXPIRADO'
    )
  }

  // 1. Reserva o pedido e grava 'enviado' ANTES de chamar o SNCR.
  const reservado = await db.transaction(async (trx) => {
    const l = await SncrLote.query({ client: trx })
      .where('id', loteId)
      .where('doctor_id', user.id)
      .forUpdate()
      .first()
    if (!l) throw new SncrErro(404, 'Pedido não encontrado.')
    if (l.status !== 'criado') {
      throw new SncrErro(409, `Este pedido já foi processado (${l.status}).`, 'SNCR_PEDIDO_USADO')
    }
    if (l.createdAt < DateTime.now().minus({ minutes: MINUTOS_PEDIDO_CRIADO })) {
      l.status = 'expirado'
      l.mensagem = 'Login no gov.br não foi concluído a tempo. Nada foi pedido ao SNCR.'
      await l.save()
      return null
    }
    l.status = 'enviado'
    l.enviadoEm = DateTime.now()
    await l.save()
    return l.id
  })
  if (!reservado) throw new SncrErro(410, 'O pedido expirou. Faça um novo.', 'SNCR_PEDIDO_EXPIRADO')
  // Fora da transação já encerrada: instância nova, sem trx presa.
  const lote = await SncrLote.findOrFail(reservado)

  // 2. Chama o SNCR. Sem retry: cada chamada pode gastar cota.
  const prescritor: PrescritorSncr = { conselho: 'CRM', uf: lote.uf, documento: lote.documento }
  let resp: RespostaSncr
  try {
    if (isTipoNr(lote.tipo)) {
      resp = await pedirNotificacao(accessToken, {
        ...prescritor,
        receita: lote.tipo,
        quantidade: lote.quantidadePedida ?? LIMITES_API.nrMinPorPedido,
      })
    } else if (isTipoBranca(lote.tipo)) {
      resp = await pedirEspecialRetencao(accessToken, { ...prescritor, tipo: lote.tipo, cnpj: lote.cnpj! })
    } else {
      throw new SncrErro(422, 'Tipo de receituário desconhecido.')
    }
  } catch (e) {
    if (e instanceof SncrErro) throw e
    const falha = e instanceof FalhaDeRede ? e : null
    lote.status = 'incerto'
    lote.respondidoEm = DateTime.now()
    lote.mensagem = `Sem resposta do SNCR (${falha?.codigo ?? 'falha de rede'}). Os números podem ter sido gerados: confira no SNCR antes de pedir de novo.`
    await lote.save()
    logger.warn({ loteId: lote.id, codigo: falha?.codigo }, 'sncr: pedido sem resposta')
    return { lote, recebidos: 0 }
  }

  // 3. Grava resposta e números numa transação só.
  try {
    return await registrarResposta(lote, resp)
  } catch (e: any) {
    // Os números podem ter sido entregues e não gravados: a resposta crua
    // vai para o log (só números, sem dado pessoal) e o lote fica 'incerto'.
    logger.error(
      { loteId: lote.id, http: resp.status, resposta: resp.corpo, erro: String(e?.message ?? e).slice(0, 300) },
      'sncr: resposta recebida e não gravada'
    )
    await db
      .from('sncr_lotes')
      .where('id', lote.id)
      .whereIn('status', ['enviado'])
      .update({
        status: 'incerto',
        http_status: resp.status,
        resposta: JSON.stringify(resp.corpo ?? null),
        respondido_em: DateTime.now().toSQL(),
        mensagem: 'A resposta do SNCR chegou e não foi gravada. Os números estão no log do servidor: avise o suporte.',
        updated_at: DateTime.now().toSQL(),
      })
      .catch(() => {})
    throw new SncrErro(500, 'A resposta do SNCR chegou mas não foi gravada. Avise o suporte antes de pedir de novo.')
  }
}

async function registrarResposta(lote: SncrLote, resp: RespostaSncr): Promise<ResultadoPedido> {
  return db.transaction((trx) => registrarRespostaNaTransacao(trx, lote, resp, false))
}

/**
 * Lê os números de uma resposta do SNCR sem gravar nada. Devolve [] se não
 * houver número legível (ou se a faixa de RCE/RET não puder ser lida).
 */
function numerosDaResposta(tipo: TipoSncr, corpoCru: unknown): NumeroSncr[] {
  const corpo = (corpoCru && typeof corpoCru === 'object' ? corpoCru : {}) as Record<string, any>
  if (isTipoNr(tipo)) return lerNumerosNotificacao(corpo)
  try {
    return expandirFaixa(String(corpo.inicio ?? ''), String(corpo.fim ?? ''))
  } catch {
    return []
  }
}

/**
 * Recupera números que o SNCR entregou e o med.bula não leu.
 *
 * Aconteceu em 18/12/2026: o leitor só aceitava sequencial de 7 dígitos (o do
 * manual) e os números de produção têm 9, então o pedido ficava como "sem
 * números" com a cota já gasta. A resposta fica gravada no lote; aqui ela é
 * lida de novo, uma única vez por lote, sem chamar o SNCR.
 */
export async function recuperarNumerosNaoLidos(doctorId: number): Promise<number> {
  const candidatos = await db
    .from('sncr_lotes')
    .where('doctor_id', doctorId)
    .whereIn('status', ['sem_saldo', 'incerto'])
    .whereNotNull('resposta')
    .whereNull('recuperado_em')
    .whereBetween('http_status', [200, 299])
    .whereNot('http_status', 204)
    .select('id', 'tipo', 'resposta')
  let recuperados = 0
  for (const c of candidatos) {
    // Sem número legível: não toca no lote.
    if (!numerosDaResposta(c.tipo, c.resposta).length) continue
    try {
      const r = await db.transaction(async (trx) => {
        const lote = await SncrLote.query({ client: trx })
          .where('id', c.id)
          .whereIn('status', ['sem_saldo', 'incerto'])
          .whereNull('recuperado_em')
          .forUpdate()
          .first()
        if (!lote) return null
        return registrarRespostaNaTransacao(trx, lote, { status: lote.httpStatus!, corpo: lote.resposta }, true)
      })
      if (r) {
        recuperados += r.recebidos
        logger.warn({ loteId: c.id, recebidos: r.recebidos }, 'sncr: números recuperados da resposta gravada')
      }
    } catch (e: any) {
      logger.error({ loteId: c.id, erro: String(e?.message ?? e).slice(0, 300) }, 'sncr: recuperação falhou')
    }
  }
  return recuperados
}

async function registrarRespostaNaTransacao(
  trx: TransactionClientContract,
  lote: SncrLote,
  resp: RespostaSncr,
  recuperacao: boolean
): Promise<ResultadoPedido> {
  {
    lote.useTransaction(trx)
    lote.httpStatus = resp.status
    if (recuperacao) {
      lote.recuperadoEm = DateTime.now()
    } else {
      lote.resposta = resp.corpo ?? null
      lote.respondidoEm = DateTime.now()
    }
    const msgApi = mensagemDaResposta(resp.corpo)
    const corpo = (resp.corpo && typeof resp.corpo === 'object' ? resp.corpo : {}) as Record<string, any>

    if (resp.status === 204) {
      lote.status = 'sem_saldo'
      lote.mensagem = 'O SNCR não tem números disponíveis para você neste tipo. Peça a liberação à vigilância sanitária.'
      await lote.save()
      return { lote, recebidos: 0 }
    }

    if (resp.status < 200 || resp.status >= 300) {
      lote.status = 'erro'
      lote.mensagem =
        resp.status === 401
          ? 'O SNCR não aceitou o login (401). Entre no gov.br de novo.'
          : `O SNCR recusou o pedido (HTTP ${resp.status})${msgApi ? `: ${msgApi}` : '.'}`
      lote.mensagem = lote.mensagem.slice(0, 500)
      await lote.save()
      return { lote, recebidos: 0 }
    }

    let numeros: NumeroSncr[] = []
    if (isTipoNr(lote.tipo)) {
      numeros = lerNumerosNotificacao(corpo)
      lote.quantidadeInformada = numeros.length
      lote.saldoSncr = typeof corpo.saldoReceitas === 'number' ? corpo.saldoReceitas : null
    } else {
      lote.inicio = typeof corpo.inicio === 'string' ? corpo.inicio.slice(0, 30) : null
      lote.fim = typeof corpo.fim === 'string' ? corpo.fim.slice(0, 30) : null
      lote.quantidadeInformada = typeof corpo.quantidade === 'number' ? corpo.quantidade : null
      try {
        numeros = expandirFaixa(lote.inicio ?? '', lote.fim ?? '')
      } catch (e) {
        if (!(e instanceof FaixaInvalida)) throw e
        lote.status = 'incerto'
        lote.mensagem = `O SNCR respondeu, mas a faixa não pôde ser lida (${e.message}). Os números estão na resposta gravada: avise o suporte.`.slice(0, 500)
        await lote.save()
        return { lote, recebidos: 0 }
      }
    }

    if (!numeros.length) {
      lote.status = 'sem_saldo'
      lote.mensagem = (
        msgApi ??
        'O SNCR respondeu sem números. A cota que a vigilância sanitária liberou para este CRM pode já ter sido toda puxada (inclusive por outro sistema de prescrição), ou ainda não há numeração eletrônica liberada.'
      ).slice(0, 500)
      await lote.save()
      return { lote, recebidos: 0 }
    }

    const agora = DateTime.now().toSQL()
    let inseridos = 0
    for (let i = 0; i < numeros.length; i += 500) {
      const linhas = numeros.slice(i, i + 500).map((n) => ({
        lote_id: lote.id,
        clinic_id: lote.clinicId,
        doctor_id: lote.doctorId,
        ambiente: lote.ambiente,
        tipo: lote.tipo,
        numero: n.numero.slice(0, 30),
        numero_digitos: n.digitos,
        status: 'disponivel',
        created_at: agora,
        updated_at: agora,
      }))
      // knex direto (o insert do Lucid não tem onConflict). Número repetido
      // não derruba o lote: é ignorado e contado.
      const r = await trx
        .knexQuery()
        .table('sncr_numeros')
        .insert(linhas)
        .onConflict(['ambiente', 'numero_digitos'])
        .ignore()
        .returning('id')
      inseridos += r.length
    }

    const repetidos = numeros.length - inseridos
    if (inseridos === 0) {
      lote.status = 'incerto'
      lote.quantidadeRecebida = 0
      lote.mensagem = `O SNCR devolveu ${numeros.length} números que já estavam no med.bula. Nada novo foi gravado: avise o suporte.`
      await lote.save()
      return { lote, recebidos: 0 }
    }
    const partes = [`${inseridos} números de ${ROTULO_TIPO[lote.tipo]} recebidos.`]
    if (lote.quantidadeInformada !== null && lote.quantidadeInformada !== numeros.length && isTipoBranca(lote.tipo)) {
      partes.push(`O SNCR informou ${lote.quantidadeInformada}; a faixa tinha ${numeros.length}.`)
    }
    if (repetidos > 0) partes.push(`${repetidos} já estavam no med.bula e foram ignorados.`)
    if (msgApi && !/sucesso/i.test(msgApi)) partes.push(msgApi)
    if (recuperacao) partes.push('Recuperados da resposta que o SNCR já tinha dado, sem novo pedido.')
    lote.status = 'concluido'
    lote.quantidadeRecebida = inseridos
    lote.mensagem = partes.join(' ').slice(0, 500)
    await lote.save()
    return { lote, recebidos: inseridos }
  }
}

export async function resumo(user: User) {
  await arrumarPedidosParados(user.id)
  await recuperarNumerosNaoLidos(user.id)
  const ambiente = ambienteSncr()

  const prescritor = prescritorDe(user)
  const linhas: Array<{ tipo: TipoSncr; status: string; do_crm: boolean; total: string | number }> = await db
    .from('sncr_numeros as n')
    .join('sncr_lotes as l', 'l.id', 'n.lote_id')
    .where({ 'n.doctor_id': user.id, 'n.ambiente': ambiente })
    .select(
      'n.tipo',
      'n.status',
      db.raw('(l.documento = ? AND l.uf = ?) as do_crm', [prescritor?.documento ?? '', prescritor?.uf ?? ''])
    )
    .count('* as total')
    .groupBy('n.tipo', 'n.status', 'do_crm')

  // 'disponivel' conta só o que serve ao CRM atual; 'outroCrm' é o que foi
  // pedido com CRM ou UF antigos e não sai mais em receita.
  const saldo = Object.fromEntries(
    TIPOS_SNCR.map((t) => [t, { disponivel: 0, usado: 0, inutilizado: 0, outroCrm: 0 }])
  ) as Record<TipoSncr, { disponivel: number; usado: number; inutilizado: number; outroCrm: number }>
  for (const l of linhas) {
    const s = saldo[l.tipo]
    if (!s) continue
    const total = Number(l.total)
    if (l.status === 'disponivel') {
      if (l.do_crm) s.disponivel += total
      else s.outroCrm += total
    } else if (l.status === 'usado' || l.status === 'inutilizado') {
      s[l.status] += total
    }
  }

  // Quanto ainda há na cota da vigilância, por tipo: o SNCR só informa na
  // resposta de um pedido (não existe consulta de saldo), então vale o que
  // veio no último pedido respondido com o CRM atual.
  const respostas: Array<{ tipo: TipoSncr; saldo_sncr: number; respondido_em: Date }> = await db
    .from('sncr_lotes')
    .where({ doctor_id: user.id, ambiente })
    .where('documento', prescritor?.documento ?? '')
    .where('uf', prescritor?.uf ?? '')
    .whereNotNull('saldo_sncr')
    .whereNotNull('respondido_em')
    .orderBy('respondido_em', 'desc')
    .select('tipo', 'saldo_sncr', 'respondido_em')
  const naVigilancia: Partial<Record<TipoSncr, { saldo: number; em: string }>> = {}
  for (const r of respostas) {
    if (!naVigilancia[r.tipo]) {
      naVigilancia[r.tipo] = { saldo: Number(r.saldo_sncr), em: new Date(r.respondido_em).toISOString() }
    }
  }

  const lotes = await SncrLote.query()
    .where('doctor_id', user.id)
    .orderBy('created_at', 'desc')
    .limit(20)

  return { ambiente, saldo, naVigilancia, lotes, crmVerificado: !!user.crmVerificadoEm }
}
