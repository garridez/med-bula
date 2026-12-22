import { BaseCommand, flags } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'
import fs from 'node:fs/promises'
import path from 'node:path'

/**
 * Carrega os artigos da central de ajuda (database/dados/ajuda/*.md) em
 * ajuda_artigos. Roda no boot.
 *
 * - Artigo com o mesmo hash da carga anterior: não mexe.
 * - Artigo novo entra; alterado atualiza; arquivo que sumiu fica ativo=false
 *   (as contagens e o vídeo continuam lá, para o caso de voltar).
 * - Qualquer arquivo inválido (cabeçalho, link para artigo que não existe,
 *   travessão) faz a carga inteira parar sem mudar nada.
 *
 * Depois dos artigos, publica os vídeos de database/dados/ajuda/videos
 * (<slug>.mp4 + <slug>.vtt) no storage, como o envio do admin. Vídeo igual ao
 * que está no ar não sobe de novo, e vídeo trocado ou tirado no admin fica
 * como o admin deixou. Erro num vídeo não muda o código de saída.
 *
 *   node ace ajuda:importar [--pasta=caminho] [--sem-videos]
 */
export default class AjudaImportar extends BaseCommand {
  static commandName = 'ajuda:importar'
  static description = 'Carrega os artigos da central de ajuda a partir do repositório'
  static options: CommandOptions = { startApp: true }

  @flags.string({ description: 'Pasta dos artigos (padrão: database/dados/ajuda)' })
  declare pasta: string | undefined

  @flags.boolean({ description: 'Só os artigos, sem publicar os vídeos da pasta videos/' })
  declare semVideos: boolean | undefined

  async run() {
    const db = (await import('@adonisjs/lucid/services/db')).default
    const { lerArtigo, ArtigoInvalido } = await import('#services/ajuda/catalogo')
    const pasta = this.pasta ? path.resolve(this.pasta) : this.app.makePath('database', 'dados', 'ajuda')
    const nomes = (await fs.readdir(pasta).catch(() => [] as string[])).filter((n) => n.endsWith('.md')).sort()
    if (!nomes.length) {
      this.logger.warning(`Nenhum artigo em ${pasta}: nada a carregar.`)
      return
    }

    const artigos: Array<ReturnType<typeof lerArtigo>> = []
    try {
      for (const nome of nomes) artigos.push(lerArtigo(nome, await fs.readFile(path.join(pasta, nome), 'utf8')))
    } catch (e) {
      if (e instanceof ArtigoInvalido) {
        this.logger.error(`Artigo inválido, nada foi mudado. ${e.message}`)
        this.exitCode = 1
        return
      }
      throw e
    }
    const slugs = new Set(artigos.map((a) => a.slug))
    for (const a of artigos) {
      for (const [, alvo] of a.corpoMd.matchAll(/\]\(\/ajuda\/([a-z0-9-]+)\)/g)) {
        if (!slugs.has(alvo)) {
          this.logger.error(`Artigo inválido, nada foi mudado. ${a.slug}.md aponta para /ajuda/${alvo}, que não existe.`)
          this.exitCode = 1
          return
        }
      }
    }

    const r = await db.transaction(async (trx) => {
      const atuais = new Map<string, { hash: string; ativo: boolean }>(
        (await trx.from('ajuda_artigos').select('slug', 'arquivo_hash', 'ativo')).map((x: any) => [x.slug, { hash: x.arquivo_hash, ativo: x.ativo }])
      )
      let novos = 0
      let alterados = 0
      for (const a of artigos) {
        const atual = atuais.get(a.slug)
        if (atual && atual.hash === a.hash && atual.ativo) continue
        const valores: any[] = [a.titulo, a.resumo, a.categoria, a.ordem, a.papeis, a.palavras, a.corpoMd, a.corpoHtml, a.narracao, a.hash]
        if (atual) {
          await trx.rawQuery(
            `UPDATE ajuda_artigos
                SET titulo = ?, resumo = ?, categoria = ?, ordem = ?, papeis = ?::text[], palavras = ?, corpo_md = ?,
                    corpo_html = ?, narracao = ?, arquivo_hash = ?, ativo = true, atualizado_em = now()
              WHERE slug = ?`,
            [...valores, a.slug]
          )
          alterados++
        } else {
          await trx.rawQuery(
            `INSERT INTO ajuda_artigos (titulo, resumo, categoria, ordem, papeis, palavras, corpo_md, corpo_html, narracao, arquivo_hash, slug)
             VALUES (?, ?, ?, ?, ?::text[], ?, ?, ?, ?, ?, ?)`,
            [...valores, a.slug]
          )
          novos++
        }
      }
      const desativados = (
        await trx.rawQuery(`UPDATE ajuda_artigos SET ativo = false, atualizado_em = now() WHERE ativo AND NOT (slug = ANY(?::text[]))`, [
          [...slugs],
        ])
      ).rowCount
      return { novos, alterados, desativados: desativados ?? 0 }
    })
    if (r.novos + r.alterados + r.desativados === 0) this.logger.info(`Central de ajuda: ${artigos.length} artigos, nada mudou.`)
    else this.logger.success(`Central de ajuda: ${artigos.length} artigos (${r.novos} novos, ${r.alterados} alterados, ${r.desativados} retirados).`)

    if (this.semVideos) return
    const { publicarVideosDaPasta } = await import('#services/ajuda/videos')
    const v = await publicarVideosDaPasta(path.join(pasta, 'videos'))
    const total = v.publicados.length + v.legendas.length + v.iguais + v.doAdmin.length + v.erros.length
    if (!total) return
    if (v.publicados.length) this.logger.success(`Vídeos publicados (${v.publicados.length}): ${v.publicados.join(', ')}.`)
    if (v.legendas.length) this.logger.success(`Legendas atualizadas (${v.legendas.length}): ${v.legendas.join(', ')}.`)
    if (v.iguais) this.logger.info(`${v.iguais} vídeo(s) já publicados, sem mudança.`)
    if (v.doAdmin.length) this.logger.info(`Mantido o vídeo trocado ou retirado no admin: ${v.doAdmin.join(', ')}.`)
    for (const e of v.erros) this.logger.warning(`Vídeo ${e.arquivo} não publicado: ${e.motivo}`)
  }
}
