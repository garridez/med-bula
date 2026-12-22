import { createHash, randomBytes } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import env from '#start/env'
import { enviarTemplate, metaConfigurada } from '#services/whatsapp/cloud_api'
import { lerConfiguracao } from '#services/configuracoes'
import { comoAtor, iso, precosVigentes, RedeErro } from '#services/rede/comum'
import { TERMOS_VERSAO } from '#services/rede/termos'
import { criarCobranca } from '#services/dinheiro/cobrancas'
import { reais } from '#services/dinheiro/comum'

/**
 * Oferta do pedido aos médicos da rede (etapa 4).
 *
 *  - recebe quem está ativo, disponível agora, atende a modalidade, tem chave
 *    Pix vigente e termos atuais; vídeo só sem outro vídeo em andamento;
 *    escrita só abaixo do limite de abertas;
 *  - a oferta NUNCA leva a queixa: modalidade, idade, honorário e prazo;
 *  - WhatsApp com botão para /rede/oferta/<token> (link de uso único, vale
 *    até a oferta vencer) e aviso no painel do médico;
 *  - o aceite é o UPDATE condicional (status 'aberto' e prazo no WHERE), o
 *    mesmo pelo link e pelo painel: quem chega depois recebe zero linhas.
 *    O banco fecha as outras ofertas (perdeu) e confere que o médico recebeu
 *    a oferta, é ativo, atende a modalidade e tem chave.
 */

const MAX_OFERTAS = 30
const hashToken = (t: string) => createHash('sha256').update(t).digest('hex')

export const ROTULO_MODALIDADE: Record<string, string> = { video: 'Vídeo agora', escrita: 'Por escrito' }

export function idadeDe(nascimento: string | Date | null): number | null {
  if (!nascimento) return null
  const n = new Date(nascimento)
  const h = new Date()
  let a = h.getFullYear() - n.getFullYear()
  if (h.getMonth() < n.getMonth() || (h.getMonth() === n.getMonth() && h.getDate() < n.getDate())) a--
  return a
}

/** Médicos que podem receber a oferta de um pedido dessa modalidade agora. */
/** Áreas em que o médico aceita pedido: as que ele marcou; se não marcou, as especialidades dele. */
const SQL_AREAS = `coalesce(m.atende_especialidades,
  (SELECT coalesce(jsonb_agg(e->>'codigo'), '[]'::jsonb) FROM jsonb_array_elements(coalesce(u.especialidades, '[]'::jsonb)) e))`

/**
 * O médico quer receber agora: ligado e (o dia todo ou dentro das faixas dele).
 * A regra é a do banco (migration 0052). `m` é o alias de tele_medicos.
 */
export const SQL_RECEBE_AGORA = `tele_recebe_agora(m.recebe_ofertas, m.recebe_modo, m.recebe_horarios, m.recebe_fuso, now())`

/**
 * Quem pode receber oferta agora, com a marca de quem atende a área do
 * pedido (`area` nula = clínica geral, quem tem `atende_geral`).
 */
export async function elegiveisComArea(
  modalidade: 'video' | 'escrita',
  area: string | null,
  client: any = db
): Promise<Array<{ id: number; naArea: boolean }>> {
  const rede = await lerConfiguracao('tele.rede')
  const r = await client.rawQuery(
    `SELECT m.id, (CASE WHEN ?::text IS NULL THEN m.atende_geral ELSE jsonb_exists(${SQL_AREAS}, ?::text) END) AS na_area
       FROM tele_medicos m JOIN users u ON u.id = m.user_id
      WHERE m.status = 'ativo' AND ${SQL_RECEBE_AGORA} AND u.is_active
        AND m.termos_versao = ?
        AND (CASE ? WHEN 'video' THEN m.aceita_video ELSE m.aceita_escrita END)
        AND tele_chave_vigente(m.id) IS NOT NULL
        AND (? <> 'video' OR NOT EXISTS (SELECT 1 FROM tele_pedidos p WHERE p.medico_id = m.id AND p.modalidade = 'video'
                                           AND p.status IN ('aceito', 'pago', 'em_atendimento')))
        AND (? <> 'escrita' OR (SELECT count(*) FROM tele_pedidos p WHERE p.medico_id = m.id AND p.modalidade = 'escrita'
                                   AND p.status IN ('aceito', 'pago', 'em_atendimento')) < ?)
      ORDER BY m.presenca_em DESC NULLS LAST, m.id
      LIMIT ?`,
    [area, area, TERMOS_VERSAO, modalidade, modalidade, modalidade, rede.escritasAbertasMax, MAX_OFERTAS]
  )
  return r.rows.map((x: any) => ({ id: Number(x.id), naArea: x.na_area === true }))
}

export async function medicosElegiveis(modalidade: 'video' | 'escrita', client: any = db): Promise<number[]> {
  return (await elegiveisComArea(modalidade, null, client)).map((m) => m.id)
}

/** Áreas (códigos do CFM) que têm pelo menos um médico ativo na rede: é o que a triagem pode escolher. */
export async function areasComMedico(client: any = db): Promise<string[]> {
  const r = await client.rawQuery(
    `SELECT DISTINCT a.codigo FROM tele_medicos m JOIN users u ON u.id = m.user_id,
            LATERAL jsonb_array_elements_text(${SQL_AREAS}) AS a(codigo)
      WHERE m.status = 'ativo' AND u.is_active`
  )
  return r.rows.map((x: any) => String(x.codigo))
}

/** Quantos médicos podem pegar agora, por modalidade (para a tela do paciente). */
export async function disponibilidade() {
  const [rede, precos] = await Promise.all([lerConfiguracao('tele.rede'), precosVigentes()])
  // Sem preço vigente o pedido não abre (SEM_PRECO): para o paciente é o mesmo
  // que não ter médico, e a tela já diz isso na entrada.
  const [video, escrita] = await Promise.all([
    rede.videoAberto && precos.video ? medicosElegiveis('video') : Promise.resolve([]),
    rede.escritaAberta && precos.escrita ? medicosElegiveis('escrita') : Promise.resolve([]),
  ])
  return { video: video.length, escrita: escrita.length }
}

/**
 * Cria as ofertas do pedido recém-aberto (na mesma transação do envio) e
 * devolve o que mandar por WhatsApp depois do commit.
 */
export async function criarOfertas(trx: any, pedido: any, medicos: number[], onda: 1 | 2 = 1) {
  const envios: Array<{ ofertaId: number; medicoId: number; token: string }> = []
  for (const medicoId of medicos) {
    const o = (
      await trx.rawQuery(`INSERT INTO tele_ofertas (pedido_id, medico_id, envio_status, onda) VALUES (?, ?, 'criado', ?) RETURNING id`, [
        pedido.id,
        medicoId,
        onda,
      ])
    ).rows[0]
    const token = randomBytes(24).toString('base64url')
    await trx.rawQuery(
      `INSERT INTO tele_medico_links (medico_id, token_hash, finalidade, pedido_id, expira_em) VALUES (?, ?, 'oferta', ?, ?)`,
      [medicoId, hashToken(token), pedido.id, pedido.oferta_expira_em]
    )
    envios.push({ ofertaId: Number(o.id), medicoId, token })
  }
  return envios
}

/**
 * Segunda onda: o pedido que ficou `minutosOfertaArea` só com os médicos da
 * área, sem aceite, passa a ser ofertado a todos os outros disponíveis. O
 * prazo total da oferta não muda. Roda pelo varredor.
 */
export async function abrirOfertasParaTodos() {
  const rede = await lerConfiguracao('tele.rede')
  const pendentes = (
    await db.rawQuery(
      `SELECT id FROM tele_pedidos
        WHERE status = 'aberto' AND oferta_geral_em IS NULL AND oferta_expira_em > now()
          AND enviado_em <= now() - make_interval(mins => ?) LIMIT 50`,
      [rede.minutosOfertaArea]
    )
  ).rows
  for (const { id } of pendentes) {
    try {
      const r = await db.transaction(async (trx) => {
        await comoAtor(trx, 'sistema', null, 'Oferta aberta a todos os médicos')
        const p = (await trx.rawQuery(`SELECT * FROM tele_pedidos WHERE id = ? FOR UPDATE`, [id])).rows[0]
        if (!p || p.status !== 'aberto' || p.oferta_geral_em || new Date(p.oferta_expira_em).getTime() <= Date.now()) return null
        const ja = new Set(
          (await trx.rawQuery(`SELECT medico_id FROM tele_ofertas WHERE pedido_id = ?`, [id])).rows.map((x: any) => Number(x.medico_id))
        )
        const novos = (await elegiveisComArea(p.modalidade, p.especialidade ?? null, trx)).map((m) => m.id).filter((m) => !ja.has(m))
        const aberto = (await trx.rawQuery(`UPDATE tele_pedidos SET oferta_geral_em = now() WHERE id = ? RETURNING *`, [id])).rows[0]
        return { aberto, envios: await criarOfertas(trx, aberto, novos, 2) }
      })
      if (r?.envios.length) {
        logger.info({ pedido: id, ofertas: r.envios.length }, '[rede] oferta aberta a todos')
        avisarOfertas(r.aberto, r.envios).catch((e) => logger.error({ erro: e?.message }, '[rede] aviso da segunda onda falhou'))
      }
    } catch (e: any) {
      logger.warn({ pedido: id, erro: e?.message }, '[rede] segunda onda falhou')
    }
  }
}

/** Manda o WhatsApp de cada oferta (depois do commit). Sem template configurado, só o painel. */
export async function avisarOfertas(pedido: any, envios: Array<{ ofertaId: number; medicoId: number; token: string }>) {
  const template = (env.get('WHATSAPP_TEMPLATE_OFERTA') ?? '').trim()
  if (!template || !metaConfigurada()) {
    if (envios.length) {
      await db.rawQuery(`UPDATE tele_ofertas SET envio_status = NULL WHERE id = ANY(?) AND envio_status = 'criado'`, [envios.map((e) => e.ofertaId)])
    }
    return
  }
  const pessoa = (await db.rawQuery(`SELECT nascimento FROM plat_pessoas WHERE id = ?`, [pedido.pessoa_id])).rows[0]
  const idade = idadeDe(pessoa?.nascimento)
  const minutos = Math.max(1, Math.round((new Date(pedido.oferta_expira_em).getTime() - Date.now()) / 60_000))
  // Os celulares numa consulta só, e os envios em paralelo (6 por vez): o
  // primeiro que aceita leva, então o 30º médico não pode receber segundos
  // depois do 1º só por estar no fim da fila.
  const fones = new Map<number, string>(
    (
      await db.rawQuery(`SELECT m.id, u.phone FROM tele_medicos m JOIN users u ON u.id = m.user_id WHERE m.id = ANY(?)`, [
        envios.map((e) => e.medicoId),
      ])
    ).rows.map((x: any) => [Number(x.id), String(x.phone ?? '')])
  )
  const enviarUma = async (e: { ofertaId: number; medicoId: number; token: string }) => {
    const to = String(fones.get(e.medicoId) ?? '').replace(/\D+/g, '')
    if (!/^\d{10,11}$/.test(to)) {
      await db.rawQuery(`UPDATE tele_ofertas SET envio_status = 'erro_envio' WHERE id = ?`, [e.ofertaId])
      return
    }
    const r = await enviarTemplate({
      to: `55${to}`,
      template,
      idioma: (env.get('WHATSAPP_TEMPLATE_IDIOMA') ?? '').trim() || 'pt_BR',
      corpo: [
        ROTULO_MODALIDADE[pedido.modalidade] ?? pedido.modalidade,
        idade == null ? 'idade não informada' : `${idade} anos`,
        reais(Number(pedido.honorario_centavos)),
        String(minutos),
      ],
      botaoUrl: e.token,
      callback: `medbula:oferta:${e.ofertaId}`,
    })
    await db.rawQuery(`UPDATE tele_ofertas SET envio_status = ?, wamid = ? WHERE id = ? AND envio_status IN ('criado', 'incerto')`, [
      r.ok ? 'aceito' : r.incerto ? 'incerto' : 'erro_envio',
      r.ok ? r.wamid : null,
      e.ofertaId,
    ])
    if (!r.ok) logger.warn({ oferta: e.ofertaId, meta: r.codigo, titulo: r.titulo }, '[rede] WhatsApp da oferta não saiu')
  }
  const fila = [...envios]
  await Promise.all(
    Array.from({ length: Math.min(6, fila.length) }, async () => {
      for (let e = fila.shift(); e; e = fila.shift()) {
        await enviarUma(e).catch((err) => logger.warn({ oferta: e!.ofertaId, erro: err?.message }, '[rede] WhatsApp da oferta falhou'))
      }
    })
  )
}

/** O que o médico vê de uma oferta (nunca a queixa). */
export function serializarOferta(l: any) {
  return {
    ofertaId: Number(l.oferta_id ?? l.id),
    pedidoCodigo: l.codigo,
    modalidade: l.modalidade,
    idade: idadeDe(l.nascimento),
    sexo: l.sexo ?? null,
    dependente: l.titular === false,
    honorarioCentavos: Number(l.honorario_centavos),
    expiraEm: iso(l.oferta_expira_em),
    resposta: l.resposta ?? null,
    pedidoStatus: l.status,
  }
}

const SQL_OFERTA = `SELECT o.id AS oferta_id, o.resposta, o.medico_id, o.vista_em, p.id AS pedido_id, p.codigo, p.modalidade, p.status,
                           p.honorario_centavos, p.oferta_expira_em, pe.nascimento, pe.sexo, pe.titular
                      FROM tele_ofertas o JOIN tele_pedidos p ON p.id = o.pedido_id JOIN plat_pessoas pe ON pe.id = p.pessoa_id`

/** Ofertas abertas do médico (painel). Marca a entrega no painel. */
export async function ofertasAbertas(medicoId: number) {
  const r = await db.rawQuery(
    `${SQL_OFERTA} WHERE o.medico_id = ? AND o.resposta IS NULL AND p.status = 'aberto' AND p.oferta_expira_em > now() ORDER BY p.oferta_expira_em`,
    [medicoId]
  )
  if (r.rows.length) {
    await db.rawQuery(`UPDATE tele_ofertas SET painel_entregue_em = now() WHERE id = ANY(?) AND painel_entregue_em IS NULL`, [
      r.rows.map((x: any) => x.oferta_id),
    ])
  }
  return r.rows.map(serializarOferta)
}

/** Oferta pelo link do WhatsApp. Marca como vista. */
export async function ofertaDoLink(token: string) {
  if (!/^[A-Za-z0-9_-]{30,40}$/.test(token)) return null
  const l = (
    await db.rawQuery(
      `SELECT k.id AS link_id, k.medico_id AS link_medico, k.usado_em, k.expira_em AS link_expira, u.full_name AS medico_nome
         FROM tele_medico_links k JOIN tele_medicos m ON m.id = k.medico_id JOIN users u ON u.id = m.user_id
        WHERE k.token_hash = ? AND k.finalidade = 'oferta'`,
      [hashToken(token)]
    )
  ).rows[0]
  if (!l) return null
  const o = (
    await db.rawQuery(`${SQL_OFERTA} WHERE o.medico_id = ? AND o.pedido_id = (SELECT pedido_id FROM tele_medico_links WHERE id = ?)`, [
      l.link_medico,
      l.link_id,
    ])
  ).rows[0]
  if (!o) return null
  if (!o.vista_em) await db.rawQuery(`UPDATE tele_ofertas SET vista_em = now() WHERE id = ?`, [o.oferta_id])
  return { linkId: Number(l.link_id), medicoId: Number(l.link_medico), medicoNome: l.medico_nome as string, oferta: serializarOferta(o), pedidoId: Number(o.pedido_id) }
}

/**
 * Aceite (link ou painel). Devolve o pedido aceito ou um RedeErro claro.
 * A cobrança Pix é criada logo depois; se a Efí falhar, o varredor cria.
 */
export async function aceitarOferta(medicoId: number, pedidoId: number) {
  const rede = await lerConfiguracao('tele.rede')
  const aceito = await db.transaction(async (trx) => {
    await comoAtor(trx, 'medico', medicoId, null)
    const p = (await trx.rawQuery(`SELECT status, modalidade, oferta_expira_em, medico_id FROM tele_pedidos WHERE id = ?`, [pedidoId])).rows[0]
    if (!p) throw new RedeErro(404, 'Pedido não encontrado.')
    if (p.status !== 'aberto') {
      if (p.medico_id === medicoId) throw new RedeErro(409, 'Você já aceitou este pedido.', 'JA_ACEITO')
      if (p.medico_id) throw new RedeErro(409, 'Outro médico já aceitou este pedido.', 'JA_ACEITO')
      throw new RedeErro(409, 'Este pedido não está mais disponível (o paciente cancelou ou o prazo acabou).', 'INDISPONIVEL')
    }
    if (new Date(p.oferta_expira_em).getTime() <= Date.now()) throw new RedeErro(410, 'A oferta venceu.', 'OFERTA_VENCIDA')
    const minha = (await trx.rawQuery(`SELECT resposta FROM tele_ofertas WHERE pedido_id = ? AND medico_id = ?`, [pedidoId, medicoId])).rows[0]
    if (!minha) throw new RedeErro(404, 'Este pedido não foi oferecido a você.', 'SEM_OFERTA')
    if (minha.resposta) throw new RedeErro(409, 'Você já respondeu a esta oferta.', 'JA_RESPONDIDA')
    // Limite de escritas abertas (o de vídeo é índice no banco).
    if (p.modalidade === 'escrita') {
      const n = (
        await trx.rawQuery(
          `SELECT count(*) AS n FROM tele_pedidos WHERE medico_id = ? AND modalidade = 'escrita' AND status IN ('aceito', 'pago', 'em_atendimento')`,
          [medicoId]
        )
      ).rows[0].n
      if (Number(n) >= rede.escritasAbertasMax) {
        throw new RedeErro(409, `Você já tem ${rede.escritasAbertasMax} atendimentos por escrito em aberto.`, 'LIMITE_ESCRITAS')
      }
    }
    try {
      const r = await trx.rawQuery(
        `UPDATE tele_pedidos SET status = 'aceito', medico_id = ?, pagamento_expira_em = now() + make_interval(mins => ?)
          WHERE id = ? AND status = 'aberto' AND oferta_expira_em > now() RETURNING *`,
        [medicoId, rede.minutosPagamento, pedidoId]
      )
      if (!r.rows[0]) throw new RedeErro(409, 'Outro médico já aceitou este pedido.', 'JA_ACEITO')
      return r.rows[0]
    } catch (e: any) {
      if (e?.constraint === 'tele_pedidos_um_video_por_medico') {
        throw new RedeErro(409, 'Você já tem uma consulta por vídeo em andamento.', 'VIDEO_EM_ANDAMENTO')
      }
      throw e
    }
  })
  await db.rawQuery(`UPDATE tele_medico_links SET usado_em = now() WHERE pedido_id = ? AND medico_id = ? AND finalidade = 'oferta' AND usado_em IS NULL`, [
    pedidoId,
    medicoId,
  ])
  logger.info({ pedido: pedidoId, medico: medicoId }, '[rede] pedido aceito')
  try {
    await criarCobranca(pedidoId)
  } catch (e: any) {
    logger.warn({ pedido: pedidoId, erro: e?.message }, '[rede] cobrança não criada no aceite: o varredor tenta')
  }
  return aceito
}

export async function recusarOferta(medicoId: number, pedidoId: number) {
  const r = await db.rawQuery(
    `UPDATE tele_ofertas SET resposta = 'recusou' WHERE medico_id = ? AND pedido_id = ? AND resposta IS NULL RETURNING id`,
    [medicoId, pedidoId]
  )
  if (!r.rows[0]) throw new RedeErro(409, 'Esta oferta já foi respondida.', 'JA_RESPONDIDA')
  await db.rawQuery(`UPDATE tele_medico_links SET usado_em = now() WHERE pedido_id = ? AND medico_id = ? AND finalidade = 'oferta' AND usado_em IS NULL`, [
    pedidoId,
    medicoId,
  ])
}

/** Oferta vencida sem aceite: o pedido fecha como sem médico (o banco fecha as ofertas). */
export async function encerrarSemMedico(pedidoId: number) {
  await db.transaction(async (trx) => {
    await comoAtor(trx, 'sistema', null, 'Nenhum médico aceitou no prazo')
    await trx.rawQuery(`UPDATE tele_pedidos SET status = 'sem_medico' WHERE id = ? AND status = 'aberto' AND oferta_expira_em <= now()`, [pedidoId])
  })
}
