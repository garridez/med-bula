import crypto from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import encryption from '@adonisjs/core/services/encryption'
import type User from '#models/user'

/**
 * Aparelhos da contingência (migration 0057). Sem cadastro: o primeiro login
 * num navegador registra o aparelho sozinho (decisão do Diego, 23/12/2026).
 *
 * O `segredo_aparelho` embrulha a chave de dados do aparelho (o IndexedDB
 * cifrado). Ele só sai daqui para o dono, com token válido e aparelho não
 * revogado. No banco fica cifrado com a APP_KEY.
 */
const PROPOSITO = 'contingencia-aparelho'

export class ErroAparelho extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string
  ) {
    super(message)
  }
}

/** "Windows · Chrome", "Android · Chrome", "Mac · Safari". Só para a lista. */
export function nomeDoAparelho(userAgent: string | null | undefined): string {
  const ua = userAgent ?? ''
  const sistema = /Android/i.test(ua)
    ? 'Android'
    : /iPhone|iPad|iPod/i.test(ua)
      ? 'iPhone/iPad'
      : /Windows/i.test(ua)
        ? 'Windows'
        : /Mac OS X|Macintosh/i.test(ua)
          ? 'Mac'
          : /Linux/i.test(ua)
            ? 'Linux'
            : 'Computador'
  const navegador = /Edg\//.test(ua)
    ? 'Edge'
    : /OPR\/|Opera/.test(ua)
      ? 'Opera'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Chrome\//.test(ua)
          ? 'Chrome'
          : /Safari\//.test(ua)
            ? 'Safari'
            : 'Navegador'
  return `${sistema} · ${navegador}`
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export async function lerAparelho(id: string) {
  if (!UUID.test(id)) return null
  return db.from('contingencia_aparelhos').where('id', id).first()
}

/** Registra (primeira vez) ou devolve o aparelho do usuário, com o segredo. */
export async function registrarAparelho(user: User, id: string, userAgent: string | null | undefined, versaoApp?: string | null) {
  if (!user.clinicId) throw new ErroAparelho(400, 'SEM_CLINICA', 'Usuário sem clínica não usa a contingência.')
  if (!UUID.test(id)) throw new ErroAparelho(422, 'APARELHO_INVALIDO', 'Identificador de aparelho inválido.')
  let ap = await lerAparelho(id)
  if (ap && ap.user_id !== user.id) {
    // Outro usuário no mesmo id: o aparelho gera outro. Nunca entrega o segredo de outra pessoa.
    throw new ErroAparelho(409, 'APARELHO_DE_OUTRO', 'Este identificador pertence a outro usuário.')
  }
  if (ap?.revogado_em) throw new ErroAparelho(403, 'APARELHO_REVOGADO', 'Este computador foi revogado. Os dados dele são apagados.')
  if (!ap) {
    const segredo = crypto.randomBytes(32).toString('base64url')
    // Duas abas no primeiro login ao mesmo tempo: a segunda não duplica nem troca o segredo.
    await db.rawQuery(
      `INSERT INTO contingencia_aparelhos (id, clinic_id, user_id, nome, segredo_cifrado, versao_app)
       VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`,
      [
        id,
        user.clinicId,
        user.id,
        nomeDoAparelho(userAgent),
        encryption.encrypt(segredo, undefined, PROPOSITO),
        versaoApp ? String(versaoApp).slice(0, 20) : null,
      ]
    )
    ap = await lerAparelho(id)
    if (!ap || ap.user_id !== user.id) throw new ErroAparelho(409, 'APARELHO_DE_OUTRO', 'Este identificador pertence a outro usuário.')
  } else {
    await db
      .from('contingencia_aparelhos')
      .where('id', id)
      .update({ ultimo_contato_em: new Date(), ...(versaoApp ? { versao_app: String(versaoApp).slice(0, 20) } : {}) })
  }
  const segredo = encryption.decrypt<string>(ap.segredo_cifrado, PROPOSITO)
  if (!segredo) throw new ErroAparelho(500, 'SEGREDO_ILEGIVEL', 'Não foi possível ler o segredo deste aparelho.')
  return { aparelho: { id: ap.id as string, nome: ap.nome as string, criadoEm: ap.criado_em }, segredo }
}

/** Aparelho do usuário, pronto para receber operações. */
export async function aparelhoDoUsuario(user: User, id: string) {
  const ap = await lerAparelho(id)
  if (!ap || ap.user_id !== user.id) throw new ErroAparelho(404, 'APARELHO_DESCONHECIDO', 'Aparelho não encontrado.')
  if (ap.revogado_em) throw new ErroAparelho(403, 'APARELHO_REVOGADO', 'Este computador foi revogado. Os dados dele são apagados.')
  return ap
}

/** O aparelho conta como está a fila dele (para a integridade). */
export async function informarContato(id: string, fila: number, maisAntiga: string | null, versaoApp?: string | null) {
  const pendentes = Math.max(0, Math.min(1_000_000, Math.floor(Number(fila) || 0)))
  const antiga = pendentes > 0 && maisAntiga && !Number.isNaN(Date.parse(maisAntiga)) ? new Date(maisAntiga) : null
  await db
    .from('contingencia_aparelhos')
    .where('id', id)
    .update({
      ultimo_contato_em: new Date(),
      fila_pendente: pendentes,
      mais_antiga_pendente_em: antiga,
      ...(versaoApp ? { versao_app: String(versaoApp).slice(0, 20) } : {}),
    })
}

function podeVerDaClinica(user: User) {
  return user.role === 'admin' || user.role === 'super_admin'
}

export async function listarAparelhos(user: User) {
  const q = db
    .from('contingencia_aparelhos as a')
    .join('users as u', 'u.id', 'a.user_id')
    .select(
      'a.id',
      'a.nome',
      'a.user_id',
      'u.full_name as usuario',
      'a.criado_em',
      'a.ultimo_contato_em',
      'a.fila_pendente',
      'a.mais_antiga_pendente_em',
      'a.versao_app',
      'a.revogado_em'
    )
    .orderBy('a.ultimo_contato_em', 'desc')
  if (user.role === 'super_admin') {
    if (user.clinicId) q.where('a.clinic_id', user.clinicId)
  } else if (podeVerDaClinica(user)) q.where('a.clinic_id', user.clinicId!)
  else q.where('a.user_id', user.id)
  const linhas = await q.limit(200)
  return linhas.map((l: any) => ({
    id: l.id,
    nome: l.nome,
    userId: l.user_id,
    usuario: l.usuario,
    criadoEm: l.criado_em,
    ultimoContatoEm: l.ultimo_contato_em,
    filaPendente: l.fila_pendente,
    maisAntigaPendenteEm: l.mais_antiga_pendente_em,
    versaoApp: l.versao_app,
    revogadoEm: l.revogado_em,
  }))
}

/** Revoga: o próprio dono, o admin da clínica ou o super admin. Para sempre. */
export async function revogarAparelho(user: User, id: string) {
  const ap = await lerAparelho(id)
  if (!ap) throw new ErroAparelho(404, 'APARELHO_DESCONHECIDO', 'Aparelho não encontrado.')
  const dono = ap.user_id === user.id
  const admin = (user.role === 'admin' && ap.clinic_id === user.clinicId) || user.role === 'super_admin'
  if (!dono && !admin) throw new ErroAparelho(404, 'APARELHO_DESCONHECIDO', 'Aparelho não encontrado.')
  if (ap.revogado_em) return { jaRevogado: true }
  await db.from('contingencia_aparelhos').where('id', id).update({ revogado_em: new Date(), revogado_por: user.id })
  return { jaRevogado: false }
}
