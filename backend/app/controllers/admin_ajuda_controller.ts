import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import { readFile } from 'node:fs/promises'
import { CATEGORIAS } from '#services/ajuda/catalogo'
import { enviarVideo, retirarVideo, videoDoArtigo, VideoInvalido, VIDEO_MAX_BYTES } from '#services/ajuda/videos'
import { listarLacunasValidator, tratarLacunaValidator } from '#validators/ajuda'

const POR_PAGINA = 50

/** Condição de "lacuna": ninguém respondeu, não ajudou, ou foi mandada ao suporte. */
const LACUNA = `(p.situacao = 'sem_resposta' OR p.util = false OR p.escalada_em IS NOT NULL)`

export default class AdminAjudaController {
  /** GET /api/admin/ajuda : artigos com contagens e vídeo, e os totais. */
  async resumo() {
    const artigos = (
      await db.rawQuery(
        `SELECT a.slug, a.titulo, a.categoria, a.ordem, a.papeis, a.ativo, a.vistas, a.util, a.nao_util,
                (a.narracao IS NOT NULL) AS tem_roteiro, a.atualizado_em,
                v.bytes AS video_bytes, v.duracao_s AS video_duracao, (v.legenda_vtt IS NOT NULL) AS video_legenda, v.criado_em AS video_em,
                (SELECT count(*)::int FROM ajuda_perguntas p WHERE ${LACUNA} AND p.tratada_em IS NULL AND a.slug = ANY(p.artigos)) AS lacunas
           FROM ajuda_artigos a
           LEFT JOIN ajuda_videos v ON v.artigo_slug = a.slug AND v.ativo
          ORDER BY a.ativo DESC, a.ordem, a.titulo`
      )
    ).rows.map((r: any) => ({
      slug: r.slug,
      titulo: r.titulo,
      categoria: r.categoria,
      ordem: Number(r.ordem),
      papeis: r.papeis,
      ativo: r.ativo,
      vistas: Number(r.vistas),
      util: Number(r.util),
      naoUtil: Number(r.nao_util),
      temRoteiro: r.tem_roteiro,
      atualizadoEm: r.atualizado_em,
      video: r.video_bytes
        ? { bytes: Number(r.video_bytes), duracao: r.video_duracao == null ? null : Number(r.video_duracao), legenda: r.video_legenda, em: r.video_em }
        : null,
      lacunas: Number(r.lacunas),
    }))
    const t = (
      await db.rawQuery(
        `SELECT count(*) FILTER (WHERE ${LACUNA} AND p.tratada_em IS NULL)::int AS abertas,
                count(*) FILTER (WHERE p.origem = 'chat' AND p.criado_em > now() - interval '30 days')::int AS perguntas_30d,
                count(*) FILTER (WHERE p.origem = 'chat' AND p.situacao = 'respondida' AND p.criado_em > now() - interval '30 days')::int AS respondidas_30d,
                count(*) FILTER (WHERE p.situacao = 'fora_do_escopo' AND p.criado_em > now() - interval '30 days')::int AS fora_30d
           FROM ajuda_perguntas p`
      )
    ).rows[0]
    return {
      data: {
        categorias: CATEGORIAS,
        artigos,
        totais: {
          lacunasAbertas: Number(t.abertas),
          perguntas30d: Number(t.perguntas_30d),
          respondidas30d: Number(t.respondidas_30d),
          foraDoEscopo30d: Number(t.fora_30d),
        },
        videoMaxBytes: VIDEO_MAX_BYTES,
      },
    }
  }

  /** GET /api/admin/ajuda/lacunas?tratadas=&pagina= */
  async lacunas(ctx: HttpContext) {
    const { tratadas, pagina = 1 } = await ctx.request.validateUsing(listarLacunasValidator)
    const r = await db.rawQuery(
      `SELECT p.id, p.origem, p.situacao, p.util, p.escalada_em, p.pergunta, p.resposta, p.artigos, p.papel, p.tela, p.criado_em,
              p.tratada_em, p.tratada_nota, t.full_name AS tratada_por_nome,
              u.full_name AS usuario_nome, u.email AS usuario_email, c.name AS clinica
         FROM ajuda_perguntas p
         LEFT JOIN users u ON u.id = p.user_id
         LEFT JOIN users t ON t.id = p.tratada_por
         LEFT JOIN clinics c ON c.id = p.clinic_id
        WHERE ${LACUNA} AND (p.tratada_em IS ${tratadas ? 'NOT ' : ''}NULL)
        ORDER BY p.criado_em DESC
        LIMIT ? OFFSET ?`,
      [POR_PAGINA + 1, (pagina - 1) * POR_PAGINA]
    )
    const linhas = r.rows.slice(0, POR_PAGINA).map((x: any) => ({
      id: Number(x.id),
      origem: x.origem,
      situacao: x.situacao,
      util: x.util,
      escaladaEm: x.escalada_em,
      pergunta: x.pergunta,
      resposta: x.resposta,
      artigos: x.artigos,
      papel: x.papel,
      tela: x.tela,
      criadoEm: x.criado_em,
      tratadaEm: x.tratada_em,
      tratadaNota: x.tratada_nota,
      tratadaPor: x.tratada_por_nome,
      usuario: x.usuario_nome ? { nome: x.usuario_nome, email: x.usuario_email, clinica: x.clinica } : null,
    }))
    return { data: { linhas, pagina, temMais: r.rows.length > POR_PAGINA } }
  }

  /** POST /api/admin/ajuda/lacunas/:id/tratar { nota? } */
  async tratar(ctx: HttpContext) {
    const user = ctx.auth.getUserOrFail()
    const { nota } = await ctx.request.validateUsing(tratarLacunaValidator)
    const r = await db.rawQuery(
      `UPDATE ajuda_perguntas p SET tratada_em = now(), tratada_por = ?, tratada_nota = ?
        WHERE p.id = ? AND ${LACUNA} RETURNING id`,
      [user.id, nota || null, Number(ctx.params.id)]
    )
    if (!r.rows[0]) return ctx.response.notFound({ error: 'Pergunta não encontrada.' })
    return { data: { ok: true } }
  }

  /** DELETE /api/admin/ajuda/lacunas/:id/tratar : reabre. */
  async reabrir(ctx: HttpContext) {
    const r = await db.rawQuery(
      `UPDATE ajuda_perguntas SET tratada_em = NULL, tratada_por = NULL, tratada_nota = NULL WHERE id = ? RETURNING id`,
      [Number(ctx.params.id)]
    )
    if (!r.rows[0]) return ctx.response.notFound({ error: 'Pergunta não encontrada.' })
    return { data: { ok: true } }
  }

  /** POST /api/admin/ajuda/videos/:slug (multipart: video, legenda?) */
  async enviarVideo(ctx: HttpContext) {
    const user = ctx.auth.getUserOrFail()
    const video = ctx.request.file('video', { size: '20mb', extnames: ['mp4'] })
    if (!video) return ctx.response.unprocessableEntity({ error: 'Escolha o arquivo .mp4 do vídeo.', code: 'VIDEO' })
    if (!video.isValid) {
      const grande = video.errors.some((e) => e.type === 'size')
      return ctx.response.status(grande ? 413 : 422).send({ error: grande ? 'Vídeo acima de 20 MB.' : 'O vídeo precisa ser .mp4.', code: 'VIDEO' })
    }
    if (!video.tmpPath) return ctx.response.unprocessableEntity({ error: 'O vídeo não chegou. Tente de novo.', code: 'VIDEO' })
    const legenda = ctx.request.file('legenda', { size: '1mb', extnames: ['vtt'] })
    if (legenda && !legenda.isValid) return ctx.response.unprocessableEntity({ error: 'A legenda precisa ser .vtt de até 1 MB.', code: 'LEGENDA' })
    try {
      const r = await enviarVideo(
        String(ctx.params.slug),
        await readFile(video.tmpPath),
        legenda?.tmpPath ? await readFile(legenda.tmpPath, 'utf8') : null,
        user.id
      )
      return { data: r }
    } catch (e) {
      if (e instanceof VideoInvalido) return ctx.response.status(e.status).send({ error: e.message, code: e.code })
      throw e
    }
  }

  /** DELETE /api/admin/ajuda/videos/:slug */
  async retirarVideo(ctx: HttpContext) {
    const ok = await retirarVideo(String(ctx.params.slug))
    if (!ok) return ctx.response.notFound({ error: 'Este artigo não tem vídeo.' })
    return { data: { ok: true } }
  }

  /** GET /api/admin/ajuda/videos/:slug : para conferir o vídeo (inclusive de artigo retirado). */
  async verVideo(ctx: HttpContext) {
    const v = await videoDoArtigo(String(ctx.params.slug))
    if (!v) return ctx.response.notFound({ error: 'Este artigo não tem vídeo.' })
    return { data: v }
  }
}
