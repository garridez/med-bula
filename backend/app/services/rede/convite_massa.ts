import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import env from '#start/env'
import { RedeErro } from '#services/rede/comum'
import { gerarToken, hashToken } from '#services/rede/convites'
import { enviarTemplate, metaConfigurada } from '#services/whatsapp/cloud_api'
import { normalizarCelular } from '#services/whatsapp/enviar_documento'

/**
 * Convite em massa para a rede de atendimento (decisão do Diego, 21/12/2026:
 * WhatsApp de marketing para todos os verificados do bula, de uma vez).
 *
 * 1. O admin importa a lista exportada do bula (CSV). Cada linha vira um
 *    convite de um lote (tele_convites.onda), sem mensagem ainda.
 * 2. O admin dispara o lote. Para cada convite: gera o token do link (só o
 *    hash fica no banco), GRAVA o envio ('criado') e só então chama a Meta.
 *    "Aceito" não é entrega: entregue, lido e falhou chegam pelo repasse do
 *    bula (callback 'medbula:convite:<envio>').
 *
 * Travas:
 *  - quem recusou pelo link ("Não quero receber convites", na página do
 *    convite) nunca mais recebe (banco). Quem toca em "Parar promoções" na
 *    mensagem vira opt-out no bula, dono do número: a lista exportada de lá
 *    já vem sem essa pessoa. Por isso cada lote usa uma lista recém-exportada;
 *  - no máximo 2 mensagens por convite, uma em andamento (banco);
 *  - convite usado, vencido ou sem celular válido não recebe;
 *  - só das 8h às 21h de Brasília (conferido a cada envio); 5 por vez; o admin
 *    pode parar; 8 erros de envio seguidos param o lote sozinho;
 *  - entrar no convite não dá acesso a paciente: seguem valendo CRM
 *    conferido, chave Pix validada e aprovação no admin.
 */

export const LINHAS_MAX = 2000
const PARALELO = 5
/** Erros de envio seguidos que param o lote sozinho (limite da Meta, modelo pausado, token). */
const ERROS_SEGUIDOS_MAX = 8
const estado = new Map<number, { rodando: boolean; parar: boolean; iniciadoEm: number; motivo: string | null }>()

export function templateDoConvite(): string {
  return (env.get('WHATSAPP_TEMPLATE_CONVITE') ?? '').trim()
}

function primeiroNome(nome: string): string {
  // Pontuação colada ao nome (lista no formato "Sobrenome; Nome") não vai para a mensagem.
  const p = (nome.replace(/^(dr|dra)\.?\s+/i, '').trim().split(/\s+/)[0] ?? '').replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '')
  return p ? p.charAt(0).toLocaleUpperCase('pt-BR') + p.slice(1).toLocaleLowerCase('pt-BR') : 'doutor(a)'
}

/** CSV com cabeçalho; separador vírgula ou ponto e vírgula; aspas opcionais. */
export function lerCsvDeMedicos(texto: string) {
  const linhas = texto.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim())
  if (!linhas.length) return []
  const sep = (linhas[0].match(/;/g)?.length ?? 0) > (linhas[0].match(/,/g)?.length ?? 0) ? ';' : ','
  const partir = (l: string) => {
    const out: string[] = []
    let campo = ''
    let aspas = false
    for (let i = 0; i < l.length; i++) {
      const c = l[i]
      if (aspas) {
        if (c === '"' && l[i + 1] === '"') {
          campo += '"'
          i++
        } else if (c === '"') aspas = false
        else campo += c
      } else if (c === '"') aspas = true
      else if (c === sep) {
        out.push(campo)
        campo = ''
      } else campo += c
    }
    out.push(campo)
    return out.map((x) => x.trim())
  }
  const cab = partir(linhas[0]).map((c) => c.toLowerCase())
  const col = (nomes: string[]) => cab.findIndex((c) => nomes.includes(c))
  const iNome = col(['nome'])
  const iCrm = col(['crm'])
  const iUf = col(['uf', 'crm_uf'])
  const iCel = col(['celular', 'whatsapp', 'telefone'])
  const iEmail = col(['email', 'e-mail'])
  const iRef = col(['id', 'ref', 'medico_id'])
  if (iNome < 0 || iCrm < 0 || iUf < 0 || iCel < 0) {
    throw new RedeErro(422, 'O arquivo precisa das colunas nome, crm, uf e celular.', 'CSV_COLUNAS')
  }
  return linhas.slice(1).map((l) => {
    const c = partir(l)
    return { nome: c[iNome] ?? '', crm: c[iCrm] ?? '', uf: c[iUf] ?? '', celular: c[iCel] ?? '', email: iEmail >= 0 ? c[iEmail] ?? '' : '', ref: iRef >= 0 ? c[iRef] ?? '' : '' }
  })
}

/** Importa a lista como um lote novo. Devolve o que entrou e por que cada linha ficou de fora. */
export async function importarLote(adminId: number, csv: string, validadeDias = 30) {
  const linhas = lerCsvDeMedicos(csv)
  if (!linhas.length) throw new RedeErro(422, 'O arquivo não tem nenhum médico.', 'CSV_VAZIO')
  if (linhas.length > LINHAS_MAX) throw new RedeErro(422, `Até ${LINHAS_MAX} médicos por arquivo.`, 'CSV_GRANDE')
  const fora: Record<string, number> = {}
  const pular = (motivo: string) => (fora[motivo] = (fora[motivo] ?? 0) + 1)

  return db.transaction(async (trx) => {
    await trx.rawQuery('SELECT pg_advisory_xact_lock(?, ?)', [49_001, 1])
    const lote = Number((await trx.rawQuery(`SELECT coalesce(max(onda), 0) + 1 AS n FROM tele_convites`)).rows[0].n)
    const vistos = new Set<string>()
    let criados = 0
    for (const l of linhas) {
      const nome = l.nome.replace(/\s+/g, ' ').trim().slice(0, 200)
      const crm = l.crm.replace(/\D/g, '').slice(0, 30)
      const uf = l.uf.trim().toUpperCase()
      const cel = normalizarCelular(l.celular)
      if (nome.length < 3 || !crm || !/^[A-Z]{2}$/.test(uf)) {
        pular('dados_incompletos')
        continue
      }
      if (!cel) {
        pular('celular_invalido')
        continue
      }
      if (vistos.has(`${uf}${crm}`) || vistos.has(cel)) {
        pular('repetido_no_arquivo')
        continue
      }
      vistos.add(`${uf}${crm}`)
      vistos.add(cel)
      const ja = (
        await trx.rawQuery(
          `SELECT
             EXISTS (SELECT 1 FROM tele_convites WHERE ((crm = ? AND crm_uf = ?) OR celular = ?) AND recusado_em IS NOT NULL) AS recusou,
             EXISTS (SELECT 1 FROM users WHERE crm = ? AND crm_uf = ? AND role = 'doctor') AS usuario,
             EXISTS (SELECT 1 FROM tele_convites WHERE ((crm = ? AND crm_uf = ?) OR celular = ?) AND user_id IS NULL AND expira_em > now()) AS aberto`,
          [crm, uf, cel, crm, uf, crm, uf, cel]
        )
      ).rows[0]
      if (ja.recusou) {
        pular('recusou_antes')
        continue
      }
      if (ja.usuario) {
        pular('ja_tem_conta')
        continue
      }
      if (ja.aberto) {
        pular('ja_convidado')
        continue
      }
      const email = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(l.email) ? l.email.toLowerCase().slice(0, 254) : null
      const ref = l.ref.replace(/[^0-9A-Za-z_-]/g, '').slice(0, 40)
      await trx.rawQuery(
        `INSERT INTO tele_convites (token_hash, nome, crm, crm_uf, celular, email, origem, onda, canal, expira_em, criado_por)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'whatsapp', now() + make_interval(days => ?), ?)`,
        // O token de verdade nasce no envio; este hash aleatório não abre nada.
        [hashToken(gerarToken()), nome, crm, uf, cel, email, ref ? `bula:medico:${ref}` : 'bula:lista', lote, validadeDias, adminId] as any[]
      )
      criados++
    }
    return { lote: criados ? lote : null, linhas: linhas.length, criados, fora }
  })
}

const SQL_A_ENVIAR = `FROM tele_convites c
  WHERE c.onda = ? AND c.canal = 'whatsapp' AND c.user_id IS NULL AND c.recusado_em IS NULL AND c.expira_em > now()
    AND c.celular IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM tele_convite_envios e WHERE e.convite_id = c.id AND e.status <> 'erro_envio')`

/** Resumo de cada lote para o admin (sem nome nem telefone). */
export async function lotes() {
  const r = await db.rawQuery(
    `SELECT c.onda AS lote, min(c.criado_em) AS criado_em, count(*)::int AS convites,
            count(*) FILTER (WHERE c.aberto_em IS NOT NULL)::int AS abriram,
            count(*) FILTER (WHERE c.user_id IS NOT NULL)::int AS cadastraram,
            count(*) FILTER (WHERE c.recusado_em IS NOT NULL)::int AS recusaram,
            count(*) FILTER (WHERE c.user_id IS NULL AND c.recusado_em IS NULL AND c.expira_em > now()
                               AND NOT EXISTS (SELECT 1 FROM tele_convite_envios e WHERE e.convite_id = c.id AND e.status <> 'erro_envio'))::int AS a_enviar,
            (SELECT count(*)::int FROM tele_convite_envios e JOIN tele_convites x ON x.id = e.convite_id WHERE x.onda = c.onda AND e.status <> 'erro_envio') AS enviados,
            (SELECT count(*)::int FROM tele_convite_envios e JOIN tele_convites x ON x.id = e.convite_id WHERE x.onda = c.onda AND e.status IN ('entregue', 'lido')) AS entregues,
            (SELECT count(*)::int FROM tele_convite_envios e JOIN tele_convites x ON x.id = e.convite_id WHERE x.onda = c.onda AND e.status = 'lido') AS lidos,
            (SELECT count(*)::int FROM tele_convite_envios e JOIN tele_convites x ON x.id = e.convite_id WHERE x.onda = c.onda AND e.status IN ('erro_envio', 'falhou')) AS falhas
       FROM tele_convites c WHERE c.canal = 'whatsapp' AND c.onda > 0
      GROUP BY c.onda ORDER BY c.onda DESC LIMIT 50`
  )
  const erros = await db.rawQuery(
    `SELECT x.onda AS lote, e.erro_codigo, max(e.erro_titulo) AS erro_titulo, count(*)::int AS n
       FROM tele_convite_envios e JOIN tele_convites x ON x.id = e.convite_id
      WHERE e.status IN ('erro_envio', 'falhou') GROUP BY x.onda, e.erro_codigo ORDER BY n DESC LIMIT 100`
  )
  return {
    disponivel: metaConfigurada() && templateDoConvite() !== '',
    template: templateDoConvite() || null,
    lotes: r.rows.map((l: any) => ({
      lote: Number(l.lote),
      criadoEm: new Date(l.criado_em).toISOString(),
      convites: l.convites,
      aEnviar: l.a_enviar,
      enviados: l.enviados,
      entregues: l.entregues,
      lidos: l.lidos,
      falhas: l.falhas,
      abriram: l.abriram,
      cadastraram: l.cadastraram,
      recusaram: l.recusaram,
      rodando: estado.get(Number(l.lote))?.rodando === true,
      /** O envio parou sozinho (erros seguidos ou fim do horário): o motivo, até o próximo disparo. */
      parouPor: estado.get(Number(l.lote))?.motivo ?? null,
      erros: erros.rows
        .filter((e: any) => Number(e.lote) === Number(l.lote))
        .map((e: any) => ({ codigo: e.erro_codigo, titulo: e.erro_titulo, total: e.n })),
    })),
  }
}

function janela(): [number, number] {
  const m = /^(\d{1,2})-(\d{1,2})$/.exec((env.get('CONVITE_HORARIO') ?? '').trim())
  const de = m ? Number(m[1]) : 8
  const ate = m ? Number(m[2]) : 21
  return de >= 0 && ate <= 24 && de < ate ? [de, ate] : [8, 21]
}

function horaDeBrasilia(): number {
  return Number(new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', hour: 'numeric', hour12: false }).format(new Date()))
}

async function enviarUm(adminId: number, conviteId: number, template: string, idioma: string): Promise<{ r: 'aceito' | 'incerto' | 'erro' | 'pulado'; titulo?: string | null }> {
  const token = gerarToken()
  const prep = await db.transaction(async (trx) => {
    const c = (await trx.rawQuery(`SELECT * FROM tele_convites WHERE id = ? FOR UPDATE`, [conviteId])).rows[0]
    if (!c || c.user_id || c.recusado_em || !c.celular || new Date(c.expira_em).getTime() <= Date.now()) return null
    const ativo = (await trx.rawQuery(`SELECT 1 FROM tele_convite_envios WHERE convite_id = ? AND status <> 'erro_envio' LIMIT 1`, [conviteId])).rows[0]
    if (ativo) return null
    await trx.rawQuery(`UPDATE tele_convites SET token_hash = ?, enviado_em = now() WHERE id = ?`, [hashToken(token), conviteId])
    const e = (
      await trx.rawQuery(
        `INSERT INTO tele_convite_envios (convite_id, enviado_por, telefone, template, idioma) VALUES (?, ?, ?, ?, ?) RETURNING id`,
        [conviteId, adminId, c.celular, template, idioma]
      )
    ).rows[0]
    return { envioId: Number(e.id), telefone: c.celular as string, nome: c.nome as string }
  })
  if (!prep) return { r: 'pulado' }
  const r = await enviarTemplate({
    to: prep.telefone,
    template,
    idioma,
    corpo: [primeiroNome(prep.nome)],
    // Botão 1 do modelo: URL /rede/convite/{{1}}. O botão 2 é a resposta rápida
    // "Parar promoções", que o bula já trata (opt-out de marketing do número).
    botaoUrl: token,
    callback: `medbula:convite:${prep.envioId}`,
  })
  if (r.ok) {
    await db.rawQuery(`UPDATE tele_convite_envios SET status = 'aceito', wamid = ?, aceito_em = now() WHERE id = ? AND status = 'criado'`, [r.wamid, prep.envioId])
    return { r: 'aceito' }
  } else if (r.incerto) {
    await db.rawQuery(`UPDATE tele_convite_envios SET status = 'incerto', erro_titulo = ? WHERE id = ? AND status = 'criado'`, [r.titulo, prep.envioId])
    return { r: 'incerto', titulo: r.titulo }
  } else {
    await db.rawQuery(
      `UPDATE tele_convite_envios SET status = 'erro_envio', erro_codigo = ?, erro_titulo = ?, falhou_em = now() WHERE id = ? AND status = 'criado'`,
      [r.codigo, r.titulo, prep.envioId]
    )
    return { r: 'erro', titulo: r.codigo ? `${r.titulo} (${r.codigo})` : r.titulo }
  }
}

/** Dispara o lote em segundo plano e devolve quantos convites entraram na fila. */
export async function dispararLote(adminId: number, lote: number, opcoes: { foraDoHorario?: boolean } = {}) {
  if (!metaConfigurada()) throw new RedeErro(503, 'O WhatsApp do bula não está configurado neste servidor.', 'SEM_INTEGRACAO')
  const template = templateDoConvite()
  if (!template) throw new RedeErro(503, 'O modelo de convite ainda não foi ativado (WHATSAPP_TEMPLATE_CONVITE).', 'SEM_TEMPLATE')
  const h = horaDeBrasilia()
  const [de, ate] = janela()
  if (!opcoes.foraDoHorario && (h < de || h >= ate)) {
    throw new RedeErro(409, `O convite só sai entre ${de}h e ${ate}h (horário de Brasília).`, 'FORA_DO_HORARIO')
  }
  if (estado.get(lote)?.rodando) throw new RedeErro(409, 'Este lote já está sendo enviado.', 'EM_ANDAMENTO')
  // Envio que ficou "criado" de uma rodada interrompida vira incerto e não é reenviado sozinho.
  await db.rawQuery(
    `UPDATE tele_convite_envios SET status = 'incerto', erro_titulo = 'Envio interrompido antes da resposta da Meta'
      WHERE status = 'criado' AND criado_em < now() - interval '2 minutes'`
  )
  const ids: number[] = (await db.rawQuery(`SELECT c.id ${SQL_A_ENVIAR} ORDER BY c.id`, [lote])).rows.map((x: any) => Number(x.id))
  if (!ids.length) throw new RedeErro(409, 'Não há convite a enviar neste lote.', 'NADA_A_ENVIAR')
  const idioma = (env.get('WHATSAPP_TEMPLATE_IDIOMA') ?? '').trim() || 'pt_BR'
  const st = { rodando: true, parar: false, iniciadoEm: Date.now(), motivo: null as string | null }
  estado.set(lote, st)
  const fila = [...ids]
  // Erro atrás de erro é sinal de problema do número (limite diário da Meta,
  // modelo pausado, token), não do destinatário: insistir só queima a
  // segunda e última tentativa de cada convite. O lote para sozinho.
  let seguidos = 0
  void Promise.all(
    Array.from({ length: Math.min(PARALELO, fila.length) }, async () => {
      for (let id = fila.shift(); id !== undefined && !st.parar; id = fila.shift()) {
        if (!opcoes.foraDoHorario) {
          const agora = horaDeBrasilia()
          const [a, b] = janela()
          if (agora < a || agora >= b) {
            st.parar = true
            st.motivo = `O horário de envio acabou (${b}h). O restante sai no próximo disparo.`
            break
          }
        }
        const res = await enviarUm(adminId, id, template, idioma).catch((e) => {
          logger.warn({ convite: id, erro: e?.message }, '[convite] envio falhou')
          return { r: 'erro' as const, titulo: 'Falha interna no envio' }
        })
        if (res.r === 'erro' || res.r === 'incerto') seguidos++
        else if (res.r === 'aceito') seguidos = 0
        if (seguidos >= ERROS_SEGUIDOS_MAX && !st.parar) {
          st.parar = true
          st.motivo = `Parado sozinho depois de ${ERROS_SEGUIDOS_MAX} erros seguidos. Último: ${res.titulo ?? 'sem descrição'}. Confira o limite diário e o modelo no WhatsApp Manager antes de enviar de novo.`
          logger.warn({ lote, motivo: st.motivo }, '[convite] lote parado por erros seguidos')
        }
      }
    })
  ).finally(() => {
    st.rodando = false
    logger.info({ lote, convites: ids.length, parado: st.parar, motivo: st.motivo }, '[convite] lote terminou')
  })
  logger.info({ lote, convites: ids.length }, '[convite] lote disparado')
  return { naFila: ids.length }
}

export function pararLote(lote: number) {
  const st = estado.get(lote)
  if (st?.rodando) st.parar = true
  return { parado: !!st?.rodando }
}

/** "Não quero receber": o convite fica recusado para sempre. */
export async function recusarConvite(token: string): Promise<boolean> {
  const r = await db.rawQuery(
    `UPDATE tele_convites SET recusado_em = coalesce(recusado_em, now()) WHERE token_hash = ? AND user_id IS NULL RETURNING id`,
    [hashToken(token)]
  )
  if (r.rows.length) logger.info({ convite: r.rows[0].id }, '[convite] recusado')
  return r.rows.length > 0
}
