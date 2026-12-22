import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import { iaConfig, IaErro } from '#services/ia/cliente'
import { CATEGORIAS } from '#services/ajuda/catalogo'
import {
  LIMITE_DIA,
  LIMITE_HORA,
  DIAS_TEXTO,
  buscarArtigos,
  contextoDaConta,
  lerArtigoPublicado,
  limparPergunta,
  limparTela,
  listarArtigos,
  papelDe,
  registrarPergunta,
  usoDoUsuario,
} from '#services/ajuda/servico'
import { responderAjuda } from '#services/ajuda/ia'
import { arquivoDoVideo, conferirAssinatura, videoDoArtigo } from '#services/ajuda/videos'
import { avaliarAjudaValidator, buscaAjudaValidator, perguntarAjudaValidator } from '#validators/ajuda'

const EMAIL_SUPORTE = 'contato@bula.com.br'

const PAPEL: Record<string, string> = { doctor: 'Médico', secretary: 'Secretária', admin: 'Administrador', super_admin: 'Suporte' }

/** Texto de fallback (IA desligada ou fora do ar): os artigos que a busca achou. */
function respostaSemIa(achados: Array<{ titulo: string }>): string {
  if (!achados.length) {
    return 'Ainda não tenho uma instrução sobre isso. Registrei a sua dúvida para a equipe do med.bula, e você também pode falar com o suporte.'
  }
  return achados.length === 1
    ? `Este artigo deve ajudar: "${achados[0].titulo}".`
    : `Estes artigos devem ajudar: ${achados.map((a) => `"${a.titulo}"`).join(', ')}.`
}

export default class AjudaController {
  /** GET /api/ajuda/artigos?q=&registrar= : índice (sem q) ou busca. */
  async artigos(ctx: HttpContext) {
    const user = ctx.auth.getUserOrFail()
    const { q, registrar, tela } = await ctx.request.validateUsing(buscaAjudaValidator)
    const papel = papelDe(user)
    if (!q || q.length < 2) {
      return { data: { categorias: CATEGORIAS, artigos: await listarArtigos(papel) } }
    }
    const achados = await buscarArtigos(q, papel, 12)
    // Busca que não achou nada, quando a pessoa terminou de digitar: vira lacuna
    // (uma vez a cada 10 min para o mesmo texto).
    if (registrar && !achados.length) {
      const texto = limparPergunta(q)
      const repetida = (
        await db.rawQuery(
          `SELECT 1 FROM ajuda_perguntas WHERE user_id = ? AND origem = 'busca' AND pergunta = ? AND criado_em > now() - interval '10 minutes'`,
          [user.id, texto]
        )
      ).rows[0]
      if (!repetida) {
        await registrarPergunta({ user, origem: 'busca', tela: limparTela(tela), pergunta: texto, resposta: null, artigos: [], situacao: 'sem_resposta' })
      }
    }
    return { data: { categorias: CATEGORIAS, artigos: achados } }
  }

  /** GET /api/ajuda/artigos/:slug */
  async artigo(ctx: HttpContext) {
    const user = ctx.auth.getUserOrFail()
    const papel = papelDe(user)
    const a = await lerArtigoPublicado(String(ctx.params.slug), papel)
    if (!a) return ctx.response.notFound({ error: 'Artigo não encontrado.' })
    await db.rawQuery(`UPDATE ajuda_artigos SET vistas = vistas + 1 WHERE slug = ?`, [a.slug])
    const relacionados = (await listarArtigos(papel)).filter((x) => x.categoria === a.categoria && x.slug !== a.slug).slice(0, 4)
    return { data: { ...a, relacionados } }
  }

  /** GET /api/ajuda/artigos/:slug/video : URL de 15 min e a legenda. */
  async video(ctx: HttpContext) {
    const user = ctx.auth.getUserOrFail()
    const a = await lerArtigoPublicado(String(ctx.params.slug), papelDe(user))
    if (!a) return ctx.response.notFound({ error: 'Artigo não encontrado.' })
    const v = await videoDoArtigo(a.slug)
    if (!v) return ctx.response.notFound({ error: 'Este artigo ainda não tem vídeo.', code: 'SEM_VIDEO' })
    return { data: v }
  }

  /** GET /api/public/ajuda/videos/:id?ate=&ass= : o arquivo, quando não há S3 (dev). Responde com Range. */
  async arquivo(ctx: HttpContext) {
    const id = Number(ctx.params.id)
    if (!conferirAssinatura(id, Number(ctx.request.input('ate')), String(ctx.request.input('ass') ?? ''))) {
      return ctx.response.forbidden({ error: 'Link do vídeo vencido. Abra o artigo de novo.' })
    }
    const buf = await arquivoDoVideo(id)
    if (!buf) return ctx.response.notFound({ error: 'Vídeo não encontrado.' })
    ctx.response.header('Content-Type', 'video/mp4')
    ctx.response.header('Accept-Ranges', 'bytes')
    ctx.response.header('Cache-Control', 'private, max-age=600')
    ctx.response.header('X-Content-Type-Options', 'nosniff')
    const range = /^bytes=(\d*)-(\d*)$/.exec(String(ctx.request.header('range') ?? ''))
    if (range && (range[1] || range[2])) {
      let ini = range[1] ? Number(range[1]) : buf.length - Number(range[2])
      let fim = range[1] && range[2] ? Number(range[2]) : buf.length - 1
      ini = Math.max(0, ini)
      fim = Math.min(buf.length - 1, fim)
      if (ini > fim) {
        ctx.response.header('Content-Range', `bytes */${buf.length}`)
        return ctx.response.status(416).send('')
      }
      ctx.response.header('Content-Range', `bytes ${ini}-${fim}/${buf.length}`)
      ctx.response.status(206)
      return ctx.response.send(buf.subarray(ini, fim + 1))
    }
    return ctx.response.send(buf)
  }

  /** POST /api/ajuda/artigos/:slug/avaliar { util, comentario? } */
  async avaliarArtigo(ctx: HttpContext) {
    const user = ctx.auth.getUserOrFail()
    const d = await ctx.request.validateUsing(avaliarAjudaValidator)
    const a = await lerArtigoPublicado(String(ctx.params.slug), papelDe(user))
    if (!a) return ctx.response.notFound({ error: 'Artigo não encontrado.' })
    const jaVotou = (
      await db.rawQuery(
        `SELECT id FROM ajuda_perguntas WHERE user_id = ? AND origem = 'artigo' AND artigos = ARRAY[?]::text[] AND criado_em > now() - interval '1 day'`,
        [user.id, a.slug]
      )
    ).rows[0]
    if (jaVotou) {
      // Mesmo dia: só completa o comentário de quem disse que não ajudou.
      if (!d.util && d.comentario) {
        await db.rawQuery(`UPDATE ajuda_perguntas SET pergunta = ? WHERE id = ? AND util = false`, [limparPergunta(d.comentario), jaVotou.id])
      }
      return { data: { ok: true } }
    }
    await db.rawQuery(`UPDATE ajuda_artigos SET ${d.util ? 'util = util + 1' : 'nao_util = nao_util + 1'} WHERE slug = ?`, [a.slug])
    await registrarPergunta({
      user,
      origem: 'artigo',
      tela: limparTela(d.tela),
      pergunta: d.comentario ? limparPergunta(d.comentario) : null,
      resposta: null,
      artigos: [a.slug],
      situacao: 'respondida',
      util: d.util,
    })
    return { data: { ok: true } }
  }

  /** POST /api/ajuda/perguntar { pergunta, tela?, historico? } */
  async perguntar(ctx: HttpContext) {
    const user = ctx.auth.getUserOrFail()
    const d = await ctx.request.validateUsing(perguntarAjudaValidator)
    const uso = await usoDoUsuario(user.id)
    if (uso.hora >= LIMITE_HORA || uso.dia >= LIMITE_DIA) {
      return ctx.response.tooManyRequests({
        code: 'AJUDA_LIMITE',
        error: 'Você fez muitas perguntas seguidas. Use a busca da central de ajuda ou fale com o suporte.',
      })
    }
    const papel = papelDe(user)
    const pergunta = limparPergunta(d.pergunta)
    const tela = limparTela(d.tela)
    const achados = await buscarArtigos(pergunta, papel, 5)
    const indice = await listarArtigos(papel)
    const porSlug = new Map(indice.map((a) => [a.slug, a]))

    let situacao: 'respondida' | 'sem_resposta' | 'fora_do_escopo' | 'falhou'
    let resposta: string
    let artigos: string[]
    let sugerirSuporte: boolean
    let modelo: string | null = null
    let tokens: { entrada: number | null; saida: number | null } = { entrada: null, saida: null }

    if (!iaConfig().ativa) {
      situacao = achados.length ? 'respondida' : 'sem_resposta'
      resposta = respostaSemIa(achados.slice(0, 3))
      artigos = achados.slice(0, 3).map((a) => a.slug)
      sugerirSuporte = !achados.length
    } else {
      try {
        const textos = []
        for (const a of achados) {
          const c = await lerArtigoPublicado(a.slug, papel)
          if (c) textos.push({ slug: c.slug, titulo: c.titulo, texto: c.texto })
        }
        const r = await responderAjuda({
          pergunta,
          artigos: textos,
          indice: indice.map((a) => ({ slug: a.slug, titulo: a.titulo })),
          conta: await contextoDaConta(user, (ctx.auth.user as any)?.currentAccessToken),
          tela,
          historico: (d.historico ?? []).map((h) => ({ pergunta: limparPergunta(h.pergunta), resposta: h.resposta.slice(0, 1500) })),
        })
        situacao = r.dados.situacao
        resposta = r.dados.resposta
        artigos = r.dados.artigos
        sugerirSuporte = r.dados.sugerirSuporte
        modelo = r.modelo
        tokens = { entrada: r.tokensEntrada, saida: r.tokensSaida }
      } catch (e) {
        if (!(e instanceof IaErro)) throw e
        // IA fora: responde com a busca, para a pessoa não ficar sem nada.
        situacao = 'falhou'
        resposta = respostaSemIa(achados.slice(0, 3))
        artigos = achados.slice(0, 3).map((a) => a.slug)
        sugerirSuporte = !achados.length
      }
    }

    const id = await registrarPergunta({
      user,
      origem: 'chat',
      tela,
      pergunta,
      resposta,
      artigos,
      situacao,
      modelo,
      tokensEntrada: tokens.entrada,
      tokensSaida: tokens.saida,
    })
    return {
      data: {
        id,
        situacao: situacao === 'falhou' ? (artigos.length ? 'respondida' : 'sem_resposta') : situacao,
        resposta,
        artigos: artigos.map((s) => porSlug.get(s)).filter(Boolean),
        sugerirSuporte,
        // Só faz sentido perguntar "ajudou?" quando houve resposta de verdade.
        podeAvaliar: situacao === 'respondida',
        restantesHoje: Math.max(0, LIMITE_DIA - uso.dia - 1),
      },
    }
  }

  /** POST /api/ajuda/perguntas/:id/avaliar { util } */
  async avaliarPergunta(ctx: HttpContext) {
    const user = ctx.auth.getUserOrFail()
    const d = await ctx.request.validateUsing(avaliarAjudaValidator)
    const r = await db.rawQuery(
      `UPDATE ajuda_perguntas SET util = ?
        WHERE id = ? AND user_id = ? AND origem = 'chat' AND situacao = 'respondida'
          AND criado_em > now() - make_interval(days => ?) AND pergunta IS NOT NULL
        RETURNING id`,
      [d.util, Number(ctx.params.id), user.id, DIAS_TEXTO]
    )
    if (!r.rows[0]) return ctx.response.notFound({ error: 'Pergunta não encontrada.' })
    return { data: { ok: true } }
  }

  /**
   * POST /api/ajuda/perguntas/:id/suporte : marca como enviada ao suporte e
   * devolve o e-mail pronto (a tela abre o programa de e-mail da pessoa).
   */
  async suporte(ctx: HttpContext) {
    const user = ctx.auth.getUserOrFail()
    await user.load('clinic')
    const r = await db.rawQuery(
      `UPDATE ajuda_perguntas SET escalada_em = coalesce(escalada_em, now())
        WHERE id = ? AND user_id = ? AND origem = 'chat' AND pergunta IS NOT NULL
        RETURNING id, pergunta, resposta, tela`,
      [Number(ctx.params.id), user.id]
    )
    const p = r.rows[0]
    if (!p) return ctx.response.notFound({ error: 'Pergunta não encontrada.' })
    const corpo = [
      'Olá, equipe do med.bula.',
      '',
      `Minha dúvida: ${p.pergunta}`,
      '',
      `A ajuda respondeu: ${p.resposta ?? '(sem resposta)'}`,
      '',
      '---',
      `Nome: ${user.fullName}`,
      `E-mail da conta: ${user.email}`,
      `Perfil: ${PAPEL[user.role] ?? user.role}`,
      user.clinic ? `Clínica: ${user.clinic.name}` : null,
      p.tela ? `Tela: ${p.tela}` : null,
      `Pergunta nº ${p.id} da central de ajuda`,
    ]
      .filter((l) => l !== null)
      .join('\n')
    return { data: { email: EMAIL_SUPORTE, assunto: `Ajuda do med.bula: pergunta nº ${p.id}`, corpo } }
  }
}
