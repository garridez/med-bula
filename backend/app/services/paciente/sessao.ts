import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import env from '#start/env'
import { enviarTemplate, metaConfigurada } from '#services/whatsapp/cloud_api'
import { RedeErro } from '#services/rede/comum'

/**
 * Entrada do paciente: celular + código de 6 dígitos no WhatsApp, sem senha.
 *
 *  - o código é gravado (com HMAC, nunca em claro) ANTES do envio: quem pediu
 *    e não recebeu fica no banco (lição de 14/09);
 *  - vale 10 min, 5 tentativas; 3 códigos por celular em 15 min, 8 por dia;
 *    20 por IP por hora;
 *  - a sessão é um token 'pc_…' (hash no banco), 30 dias, revogável.
 *
 * O template é o de autenticação da conta da Meta (o mesmo do bula):
 * corpo [código] e botão de copiar com o código.
 */

const VALIDADE_MIN = 10
const TENTATIVAS = 5
const SESSAO_DIAS = 30

function chave() {
  return String(env.get('APP_KEY') ?? '')
}
export function hashIp(ip: string | null | undefined): string {
  return createHmac('sha256', chave()).update(`ip:${ip || 'desconhecido'}`).digest('hex')
}
function hashCodigo(celular: string, codigo: string) {
  return createHmac('sha256', chave()).update(`codigo:${celular}:${codigo}`).digest('hex')
}
const hashToken = (t: string) => createHash('sha256').update(t).digest('hex')

/** "(31) 99123-4567" / "+55 31 9 9123 4567" → "5531991234567"; null se não for celular BR. */
export function normalizarCelular(bruto: unknown): string | null {
  let d = String(bruto ?? '').replace(/\D+/g, '')
  if (d.length === 11) d = `55${d}`
  return /^55[1-9][0-9]9[0-9]{8}$/.test(d) ? d : null
}
export const celularMascarado = (c: string) => `(${c.slice(2, 4)}) •••••-${c.slice(-4)}`

export async function pedirCodigo(celularBruto: unknown, ip: string | null) {
  const celular = normalizarCelular(celularBruto)
  if (!celular) throw new RedeErro(422, 'Informe um celular com DDD e o 9.', 'CELULAR_INVALIDO')
  const ipH = hashIp(ip)
  const cont = (
    await db.rawQuery(
      `SELECT count(*) FILTER (WHERE celular = ? AND criado_em > now() - interval '15 minutes') AS c15,
              count(*) FILTER (WHERE celular = ? AND criado_em > now() - interval '1 day') AS cdia,
              count(*) FILTER (WHERE ip_hash = ? AND criado_em > now() - interval '1 hour') AS ip
         FROM plat_codigos WHERE (celular = ? OR ip_hash = ?) AND criado_em > now() - interval '1 day'`,
      [celular, celular, ipH, celular, ipH]
    )
  ).rows[0]
  if (Number(cont.c15) >= 3 || Number(cont.cdia) >= 8 || Number(cont.ip) >= 20) {
    throw new RedeErro(429, 'Muitos códigos pedidos. Espere alguns minutos e tente de novo.', 'LIMITE_CODIGOS')
  }
  const bloqueada = (await db.rawQuery(`SELECT bloqueada_em FROM plat_contas WHERE celular = ?`, [celular])).rows[0]
  if (bloqueada?.bloqueada_em) throw new RedeErro(403, 'Este celular está bloqueado. Fale com o suporte do bula.', 'CONTA_BLOQUEADA')

  const codigo = String(randomInt(0, 1_000_000)).padStart(6, '0')
  const linha = (
    await db.rawQuery(
      `INSERT INTO plat_codigos (celular, codigo_hash, expira_em, ip_hash) VALUES (?, ?, now() + make_interval(mins => ?), ?) RETURNING id, expira_em`,
      [celular, hashCodigo(celular, codigo), VALIDADE_MIN, ipH]
    )
  ).rows[0]

  let enviado = false
  if (metaConfigurada()) {
    const r = await enviarTemplate({
      to: celular,
      template: (env.get('WHATSAPP_TEMPLATE_CODIGO') ?? '').trim() || 'codigo_verificacao',
      idioma: (env.get('WHATSAPP_TEMPLATE_IDIOMA') ?? '').trim() || 'pt_BR',
      corpo: [codigo],
      botaoUrl: codigo,
      callback: `medbula:codigo:${linha.id}`,
    })
    enviado = r.ok
    if (!r.ok) {
      // A tela fica genérica; o log diz o motivo (lição de 14/09).
      logger.error({ codigo: linha.id, meta: r.codigo, titulo: r.titulo, incerto: r.incerto }, '[paciente] código de acesso não saiu')
    }
  } else {
    logger.info({ codigo: linha.id }, '[paciente] código de acesso (WhatsApp de teste: não enviado)')
  }
  const dev = !metaConfigurada() && env.get('NODE_ENV') !== 'production'
  return {
    celular: celularMascarado(celular),
    expiraEm: new Date(linha.expira_em).toISOString(),
    enviado,
    ...(dev ? { codigoDev: codigo } : {}),
  }
}

export async function entrar(celularBruto: unknown, codigoBruto: unknown, ip: string | null, origem?: string | null) {
  const celular = normalizarCelular(celularBruto)
  const codigo = String(codigoBruto ?? '').replace(/\D+/g, '')
  if (!celular || codigo.length !== 6) throw new RedeErro(422, 'Código inválido.', 'CODIGO_INVALIDO')
  return db.transaction(async (trx) => {
    const c = (
      await trx.rawQuery(
        `SELECT * FROM plat_codigos WHERE celular = ? AND usado_em IS NULL ORDER BY id DESC LIMIT 1 FOR UPDATE`,
        [celular]
      )
    ).rows[0]
    if (!c || new Date(c.expira_em).getTime() < Date.now()) {
      throw new RedeErro(410, 'O código venceu. Peça outro.', 'CODIGO_VENCIDO')
    }
    if (c.tentativas >= TENTATIVAS) throw new RedeErro(429, 'Tentativas demais. Peça outro código.', 'CODIGO_ESGOTADO')
    const certo = Buffer.from(hashCodigo(celular, codigo))
    const gravado = Buffer.from(String(c.codigo_hash))
    if (certo.length !== gravado.length || !timingSafeEqual(certo, gravado)) {
      await trx.rawQuery(`UPDATE plat_codigos SET tentativas = tentativas + 1 WHERE id = ?`, [c.id])
      return { erro: true as const, restam: TENTATIVAS - c.tentativas - 1 }
    }
    await trx.rawQuery(`UPDATE plat_codigos SET usado_em = now() WHERE id = ?`, [c.id])
    let conta = (await trx.rawQuery(`SELECT * FROM plat_contas WHERE celular = ? FOR UPDATE`, [celular])).rows[0]
    if (!conta) {
      conta = (
        await trx.rawQuery(`INSERT INTO plat_contas (celular, verificado_em, origem_primeira) VALUES (?, now(), ?) RETURNING *`, [
          celular,
          String(origem ?? '').trim().slice(0, 120) || null,
        ] as any[])
      ).rows[0]
    } else if (!conta.verificado_em) {
      await trx.rawQuery(`UPDATE plat_contas SET verificado_em = now() WHERE id = ?`, [conta.id])
    }
    if (conta.bloqueada_em) throw new RedeErro(403, 'Este celular está bloqueado. Fale com o suporte do bula.', 'CONTA_BLOQUEADA')
    const token = `pc_${randomBytes(32).toString('base64url')}`
    await trx.rawQuery(
      `INSERT INTO plat_sessoes (conta_id, token_hash, expira_em, ip_hash) VALUES (?, ?, now() + make_interval(days => ?), ?)`,
      [conta.id, hashToken(token), SESSAO_DIAS, hashIp(ip)]
    )
    return { erro: false as const, token, contaId: Number(conta.id) }
  }).then((r) => {
    if (r.erro) {
      throw new RedeErro(422, r.restam > 0 ? `Código errado. Restam ${r.restam} tentativa(s).` : 'Código errado. Peça outro.', 'CODIGO_ERRADO')
    }
    return { token: r.token, contaId: r.contaId }
  })
}

/** Sessão do token 'pc_…' (cabeçalho Authorization). */
export async function sessaoDoToken(token: string) {
  if (!/^pc_[A-Za-z0-9_-]{40,60}$/.test(token)) return null
  const s = (
    await db.rawQuery(
      `SELECT s.id, s.conta_id, s.ultimo_uso_em, c.bloqueada_em FROM plat_sessoes s JOIN plat_contas c ON c.id = s.conta_id
        WHERE s.token_hash = ? AND s.revogada_em IS NULL AND s.expira_em > now()`,
      [hashToken(token)]
    )
  ).rows[0]
  if (!s || s.bloqueada_em) return null
  if (!s.ultimo_uso_em || Date.now() - new Date(s.ultimo_uso_em).getTime() > 5 * 60_000) {
    await db.rawQuery(`UPDATE plat_sessoes SET ultimo_uso_em = now() WHERE id = ?`, [s.id])
  }
  return { sessaoId: Number(s.id), contaId: Number(s.conta_id) }
}

export async function sair(sessaoId: number) {
  await db.rawQuery(`UPDATE plat_sessoes SET revogada_em = now() WHERE id = ? AND revogada_em IS NULL`, [sessaoId])
}
