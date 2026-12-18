import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import encryption from '@adonisjs/core/services/encryption'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { TIPOS_NR } from '#services/sncr/tipos'

/**
 * Assinatura do dia (migration 0032).
 *
 * O médico aprova uma vez no aplicativo do certificado e marca "Manter a
 * assinatura ativa hoje". O token que o provedor devolve fica cifrado no banco
 * e só é usado pelo próprio médico, no mesmo login, até o fim do dia, enquanto
 * ele estiver usando o sistema.
 *
 * Nada aqui devolve o token para fora do servidor, e nada o escreve em log.
 */

export const FUSO = 'America/Sao_Paulo'
/** Tempo sem usar o sistema que derruba a assinatura do dia. */
export const INATIVIDADE_MIN = 30
/** Teto do prazo pedido ao provedor, em segundos. */
export const PRAZO_MAX_S = 12 * 3600
const PROPOSITO = 'assinatura-do-dia'

export type MotivoEncerramento =
  | 'medico'
  | 'logout'
  | 'expirada'
  | 'inatividade'
  | 'substituida'
  | 'senha_alterada'
  | 'usuario_desativado'
  | 'cadastro_alterado'
  | 'recusada_provedor'

export interface AutorizacaoAtiva {
  id: string
  userId: number
  provider: string
  loginTokenId: number
  expiraEm: DateTime
  assinaturas: number
}

/**
 * Notificação de receita (amarela, azul, retinoide, talidomida) gasta número
 * do SNCR e nunca sai pela assinatura do dia: pede a aprovação do médico no
 * aplicativo a cada receita.
 */
export function exigeAprovacaoNoAplicativo(sncrTipo: string | null | undefined): boolean {
  return !!sncrTipo && (TIPOS_NR as readonly string[]).includes(sncrTipo)
}

/** Fim do dia de hoje no horário de Brasília. */
export function fimDoDia(agora: DateTime = DateTime.now()): DateTime {
  return agora.setZone(FUSO).endOf('day')
}

/** Prazo (em segundos) a pedir ao provedor: até o fim do dia, no máximo 12 horas. */
export function prazoPedido(agora: DateTime = DateTime.now()): number {
  const ateOFim = Math.floor(fimDoDia(agora).diff(agora).as('seconds'))
  return Math.max(60, Math.min(PRAZO_MAX_S, ateOFim))
}

/** Login aberto pelo super admin em nome do usuário ("Personificar"). */
export function ehPersonificacao(tokenDeAcesso: { name?: string | null } | null | undefined): boolean {
  return String(tokenDeAcesso?.name ?? '').startsWith('impersonate:')
}

function linhaParaAtiva(l: any): AutorizacaoAtiva {
  return {
    id: l.id,
    userId: Number(l.user_id),
    provider: l.provider,
    loginTokenId: Number(l.login_token_id),
    expiraEm: DateTime.fromJSDate(new Date(l.expira_em)),
    assinaturas: Number(l.assinaturas),
  }
}

async function encerrarPorId(
  id: string,
  motivo: MotivoEncerramento,
  client?: TransactionClientContract
): Promise<void> {
  await (client ?? db)
    .from('signature_authorizations')
    .where('id', id)
    .whereNull('encerrada_em')
    .update({ encerrada_em: new Date(), motivo_encerramento: motivo, token_cifrado: null })
}

/** Encerra a autorização ativa do médico, se houver. Devolve se encerrou. */
export async function encerrar(
  userId: number,
  motivo: MotivoEncerramento,
  client?: TransactionClientContract
): Promise<boolean> {
  const n = await (client ?? db)
    .from('signature_authorizations')
    .where('user_id', userId)
    .whereNull('encerrada_em')
    .update({ encerrada_em: new Date(), motivo_encerramento: motivo, token_cifrado: null })
  return Number(Array.isArray(n) ? n[0] : n) > 0
}

/**
 * Abre a autorização do dia depois que o médico aprovou no aplicativo.
 * A anterior, se houver, é encerrada. Devolve null (e não guarda nada) se o
 * login em que ele pediu já não existe ou se o provedor deu um prazo que não
 * serve.
 */
export async function abrir(dados: {
  userId: number
  provider: string
  accessToken: string
  expiresIn: number
  loginTokenId: number
  ip?: string | null
  userAgent?: string | null
}): Promise<{ id: string; expiraEm: DateTime } | null> {
  const agora = DateTime.now()
  const segundos = Math.floor(Number(dados.expiresIn) || 0)
  if (segundos < 60) return null
  const expiraEm = DateTime.min(agora.plus({ seconds: Math.min(segundos, PRAZO_MAX_S) }), fimDoDia(agora))

  return db.transaction(async (trx) => {
    const login = await trx
      .from('auth_access_tokens')
      .where('id', dados.loginTokenId)
      .where('tokenable_id', dados.userId)
      .first()
    if (!login || ehPersonificacao(login)) return null

    const usuario = await trx.from('users').where('id', dados.userId).forUpdate().first()
    if (!usuario || usuario.is_active === false || usuario.role !== 'doctor') return null

    await encerrar(dados.userId, 'substituida', trx)

    // Fora do prazo o texto cifrado deixa de abrir, mesmo que a linha sobreviva.
    const tokenCifrado = encryption.encrypt(
      dados.accessToken,
      Math.max(1, Math.ceil(expiraEm.diff(agora).as('seconds'))) * 1000,
      PROPOSITO
    )
    const [linha] = await trx
      .table('signature_authorizations')
      .insert({
        user_id: dados.userId,
        provider: dados.provider,
        token_cifrado: tokenCifrado,
        login_token_id: dados.loginTokenId,
        expira_em: expiraEm.toJSDate(),
        ultima_atividade_em: agora.toJSDate(),
        ip: dados.ip ? dados.ip.slice(0, 45) : null,
        user_agent: dados.userAgent ? dados.userAgent.slice(0, 255) : null,
      })
      .returning('id')
    return { id: typeof linha === 'object' ? linha.id : linha, expiraEm }
  })
}

/**
 * Autorização que este login pode usar agora. Encerra na passagem a que venceu
 * ou ficou parada. Devolve null quando não há, ou quando a que existe é de
 * outro login do mesmo médico (outro computador).
 */
export async function ativa(userId: number, loginTokenId: number): Promise<AutorizacaoAtiva | null> {
  const linha = await db
    .from('signature_authorizations')
    .where('user_id', userId)
    .whereNull('encerrada_em')
    .first()
  if (!linha) return null

  const agora = Date.now()
  if (new Date(linha.expira_em).getTime() <= agora) {
    await encerrarPorId(linha.id, 'expirada')
    return null
  }
  if (new Date(linha.ultima_atividade_em).getTime() <= agora - INATIVIDADE_MIN * 60_000) {
    await encerrarPorId(linha.id, 'inatividade')
    return null
  }
  if (Number(linha.login_token_id) !== Number(loginTokenId)) return null
  return linhaParaAtiva(linha)
}

/**
 * Marca que o médico está usando o sistema. Não reaviva autorização parada há
 * mais de INATIVIDADE_MIN nem vencida, e grava no máximo uma vez por minuto.
 */
export async function tocar(userId: number, loginTokenId: number): Promise<void> {
  const agora = Date.now()
  await db
    .from('signature_authorizations')
    .where('user_id', userId)
    .where('login_token_id', loginTokenId)
    .whereNull('encerrada_em')
    .where('expira_em', '>', new Date(agora))
    .where('ultima_atividade_em', '>', new Date(agora - INATIVIDADE_MIN * 60_000))
    .where('ultima_atividade_em', '<', new Date(agora - 60_000))
    .update({ ultima_atividade_em: new Date(agora) })
}

/**
 * Trava a autorização dentro da transação da assinatura e devolve o token
 * aberto. Enquanto a transação durar, ninguém a encerra pela metade. Devolve
 * null se ela foi encerrada ou venceu nesse meio tempo.
 */
export async function travarEAbrirToken(
  id: string,
  trx: TransactionClientContract
): Promise<string | null> {
  const linha = await trx.from('signature_authorizations').where('id', id).forUpdate().first()
  if (!linha || linha.encerrada_em || !linha.token_cifrado) return null
  if (new Date(linha.expira_em).getTime() <= Date.now()) return null
  return encryption.decrypt<string>(linha.token_cifrado, PROPOSITO)
}

export async function contarUso(id: string, trx: TransactionClientContract): Promise<void> {
  await trx.rawQuery(
    `UPDATE signature_authorizations
        SET ultimo_uso_em = now(), assinaturas = assinaturas + 1
      WHERE id = ? AND encerrada_em IS NULL`,
    [id]
  )
}

export async function encerrarPorRecusa(id: string): Promise<void> {
  await encerrarPorId(id, 'recusada_provedor')
}

/** O que a tela pode saber: nunca o token. */
export async function resumo(userId: number, tokenDeAcesso: { identifier?: any; name?: string | null } | null | undefined) {
  const personificado = ehPersonificacao(tokenDeAcesso)
  const a = personificado || !tokenDeAcesso ? null : await ativa(userId, Number(tokenDeAcesso.identifier))
  return {
    ativa: !!a,
    expiraEm: a ? a.expiraEm.toISO() : null,
    provider: a ? a.provider : null,
    assinaturas: a ? a.assinaturas : 0,
    inatividadeMin: INATIVIDADE_MIN,
    /** Pode pedir para manter a assinatura ativa (nunca em login personificado). */
    podeManter: !personificado,
  }
}
