import { BaseCommand, flags } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'
import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'

/**
 * Carrega a CID-10 em `cid10` a partir de database/dados/cid10_datasus_AAAA.csv
 * (o mais novo da pasta).
 *
 * O CSV sai dos arquivos oficiais do DATASUS (CID-10-CATEGORIAS.CSV e
 * CID-10-SUBCATEGORIAS.CSV de http://www2.datasus.gov.br/cid10/V2008/downloads/CID10CSV.zip,
 * Latin-1, separados por ";"), convertidos para UTF-8 numa tabela só, mais os
 * códigos de emergência da COVID-19 do Ministério da Saúde. Colunas:
 * codigo;nivel;descricao;sexo. Subcategoria com ponto ("G47.0").
 *
 * - Mesmo arquivo (hash) da última carga: pula. Roda no boot.
 * - Código novo entra; existente atualiza a descrição; código que sumiu do
 *   arquivo fica ativo=false (nunca é apagado).
 *
 *   node ace cid:importar [--force] [--arquivo=caminho.csv]
 */
export default class CidImportar extends BaseCommand {
  static commandName = 'cid:importar'
  static description = 'Carrega a CID-10 do DATASUS a partir do CSV do repositório'
  static options: CommandOptions = { startApp: true }

  @flags.boolean({ description: 'Carrega mesmo se o arquivo for o da última carga', default: false })
  declare force: boolean

  @flags.string({ description: 'CSV a carregar (padrão: o cid10_datasus_*.csv mais novo de database/dados)' })
  declare arquivo: string | undefined

  async run() {
    const db = (await import('@adonisjs/lucid/services/db')).default
    const pasta = this.app.makePath('database', 'dados')
    let arquivo = this.arquivo ? path.resolve(this.arquivo) : ''
    if (!arquivo) {
      const nomes = (await fs.readdir(pasta).catch(() => [] as string[])).filter((n) => /^cid10_datasus_\d{4}\.csv$/.test(n)).sort()
      if (!nomes.length) {
        this.logger.warning(`Nenhum cid10_datasus_AAAA.csv em ${pasta}: nada a carregar.`)
        return
      }
      arquivo = path.join(pasta, nomes[nomes.length - 1])
    }
    const versao = /cid10_datasus_(\d{4})\.csv$/.exec(arquivo)?.[1]
    if (!versao) {
      this.logger.error('O nome do arquivo precisa ser cid10_datasus_AAAA.csv (AAAA = versão do DATASUS).')
      this.exitCode = 1
      return
    }
    const buf = await fs.readFile(arquivo)
    const hash = crypto.createHash('sha256').update(buf).digest('hex')
    const ultima = await db.from('cid10_importacoes').orderBy('id', 'desc').first()
    if (!this.force && ultima?.arquivo_hash === hash) {
      this.logger.info(`CID-10 ${versao} já carregada (${ultima.linhas} códigos). Nada a fazer.`)
      return
    }

    const linhas = buf
      .toString('utf8')
      .replace(/^\uFEFF/, '')
      .split(/\r?\n/)
      .filter((l) => l.trim())
      .map((l) => l.split(';'))
    const cab = linhas.shift() ?? []
    if (['codigo', 'nivel', 'descricao', 'sexo'].some((c, i) => cab[i] !== c)) {
      this.logger.error(`Cabeçalho inesperado: ${cab.join(';')}`)
      this.exitCode = 1
      return
    }
    const vistos = new Set<string>()
    const registros: Array<[string, string, string, string | null]> = []
    for (const l of linhas) {
      const codigo = (l[0] ?? '').trim().toUpperCase()
      const nivel = (l[1] ?? '').trim()
      const descricao = (l[2] ?? '').trim()
      const sexo = (l[3] ?? '').trim().toUpperCase()
      const formato =
        (nivel === 'categoria' && /^[A-Z][0-9]{2}$/.test(codigo)) || (nivel === 'subcategoria' && /^[A-Z][0-9]{2}\.[0-9A-Z]$/.test(codigo))
      if (!formato || !descricao || vistos.has(codigo)) continue
      vistos.add(codigo)
      registros.push([codigo, nivel, descricao.slice(0, 400), sexo === 'M' || sexo === 'F' ? sexo : null])
    }
    if (registros.length < 10000) {
      this.logger.error(`Só ${registros.length} códigos válidos: arquivo incompleto, nada foi mudado.`)
      this.exitCode = 1
      return
    }

    const r = await db.transaction(async (trx) => {
      await trx.rawQuery(`CREATE TEMP TABLE cid10_carga (codigo text, nivel text, descricao text, sexo text) ON COMMIT DROP`)
      for (let i = 0; i < registros.length; i += 500) {
        const lote = registros.slice(i, i + 500)
        await trx.rawQuery(`INSERT INTO cid10_carga VALUES ${lote.map(() => '(?, ?, ?, ?)').join(', ')}`, lote.flat() as any[])
      }
      const novos = (
        await trx.rawQuery(`SELECT count(*)::int AS n FROM cid10_carga c WHERE NOT EXISTS (SELECT 1 FROM cid10 t WHERE t.codigo = c.codigo)`)
      ).rows[0].n
      const alterados = (
        await trx.rawQuery(
          `SELECT count(*)::int AS n FROM cid10_carga c JOIN cid10 t ON t.codigo = c.codigo
            WHERE t.descricao IS DISTINCT FROM c.descricao OR t.sexo IS DISTINCT FROM c.sexo OR NOT t.ativo`
        )
      ).rows[0].n
      await trx.rawQuery(
        `INSERT INTO cid10 (codigo, nivel, descricao, sexo, versao, ativo, atualizado_em)
         SELECT codigo, nivel, descricao, sexo, ?, true, now() FROM cid10_carga
         ON CONFLICT (codigo) DO UPDATE
           SET nivel = EXCLUDED.nivel, descricao = EXCLUDED.descricao, sexo = EXCLUDED.sexo,
               versao = EXCLUDED.versao, ativo = true, atualizado_em = now()`,
        [versao]
      )
      const desativados = (
        await trx.rawQuery(
          `UPDATE cid10 t SET ativo = false, atualizado_em = now()
            WHERE t.ativo AND NOT EXISTS (SELECT 1 FROM cid10_carga c WHERE c.codigo = t.codigo)`
        )
      ).rowCount
      await trx.rawQuery(
        `INSERT INTO cid10_importacoes (versao, arquivo_hash, linhas, novos, alterados, desativados) VALUES (?, ?, ?, ?, ?, ?)`,
        [versao, hash, registros.length, novos, alterados, desativados ?? 0]
      )
      return { novos, alterados, desativados: desativados ?? 0 }
    })
    this.logger.success(
      `CID-10 ${versao}: ${registros.length} códigos (${r.novos} novos, ${r.alterados} alterados, ${r.desativados} fora do arquivo).`
    )
  }
}
