import { BaseCommand, flags } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'
import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'

/**
 * Carrega a TUSS 22 (procedimentos e eventos em saúde) da ANS em
 * tuss_procedimentos, a partir de database/dados/tuss22_AAAAMM.csv (o mais
 * novo da pasta).
 *
 * O CSV sai da planilha oficial "TUSS 22 - PROCEDIMENTOS E EVENTOS EM SAÚDE"
 * do pacote "Padrão TISS - Representação de Conceitos em Saúde"
 * (https://www.ans.gov.br/arquivos/extras/tiss/), colunas: codigo, termo,
 * descricao, inicio_vigencia, fim_vigencia.
 *
 * - Mesmo arquivo (hash) da última carga: pula. Roda no boot.
 * - Código novo entra; código existente atualiza termo e vigência; código
 *   que sumiu do arquivo fica ativo=false (nunca é apagado).
 *
 *   node ace tuss:importar [--force] [--arquivo=caminho.csv]
 */
export default class TussImportar extends BaseCommand {
  static commandName = 'tuss:importar'
  static description = 'Carrega a TUSS 22 da ANS (procedimentos e exames) a partir do CSV do repositório'
  static options: CommandOptions = { startApp: true }

  @flags.boolean({ description: 'Carrega mesmo se o arquivo for o da última carga', default: false })
  declare force: boolean

  @flags.string({ description: 'CSV a carregar (padrão: o tuss22_*.csv mais novo de database/dados)' })
  declare arquivo: string | undefined

  async run() {
    const db = (await import('@adonisjs/lucid/services/db')).default
    const pasta = this.app.makePath('database', 'dados')
    let arquivo = this.arquivo ? path.resolve(this.arquivo) : ''
    if (!arquivo) {
      const nomes = (await fs.readdir(pasta).catch(() => [] as string[])).filter((n) => /^tuss22_\d{6}\.csv$/.test(n)).sort()
      if (!nomes.length) {
        this.logger.warning(`Nenhum tuss22_AAAAMM.csv em ${pasta}: nada a carregar.`)
        return
      }
      arquivo = path.join(pasta, nomes[nomes.length - 1])
    }
    const versao = /tuss22_(\d{6})\.csv$/.exec(arquivo)?.[1]
    if (!versao) {
      this.logger.error('O nome do arquivo precisa ser tuss22_AAAAMM.csv (AAAAMM = versão da ANS).')
      this.exitCode = 1
      return
    }
    const buf = await fs.readFile(arquivo)
    const hash = crypto.createHash('sha256').update(buf).digest('hex')
    const ultima = await db.from('tuss_importacoes').orderBy('id', 'desc').first()
    if (!this.force && ultima?.arquivo_hash === hash) {
      this.logger.info(`TUSS ${versao} já carregada (${ultima.linhas} códigos). Nada a fazer.`)
      return
    }

    const linhas = lerCsv(buf.toString('utf8'))
    const cab = linhas.shift() ?? []
    const esperado = ['codigo', 'termo', 'descricao', 'inicio_vigencia', 'fim_vigencia']
    if (esperado.some((c, i) => cab[i] !== c)) {
      this.logger.error(`Cabeçalho inesperado: ${cab.join(',')}`)
      this.exitCode = 1
      return
    }
    const data = (v: string) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null)
    const vistos = new Set<string>()
    const registros: Array<[string, string, string | null, string | null, string | null]> = []
    for (const l of linhas) {
      const codigo = (l[0] ?? '').trim()
      const termo = (l[1] ?? '').trim()
      if (!/^\d{8}$/.test(codigo) || !termo || vistos.has(codigo)) continue
      vistos.add(codigo)
      registros.push([codigo, termo, (l[2] ?? '').trim() || null, data(l[3] ?? ''), data(l[4] ?? '')])
    }
    if (registros.length < 1000) {
      this.logger.error(`Só ${registros.length} códigos válidos: arquivo incompleto, nada foi mudado.`)
      this.exitCode = 1
      return
    }

    const r = await db.transaction(async (trx) => {
      await trx.rawQuery(`CREATE TEMP TABLE tuss_carga (codigo text, termo text, descricao text, ini date, fim date) ON COMMIT DROP`)
      for (let i = 0; i < registros.length; i += 500) {
        const lote = registros.slice(i, i + 500)
        await trx.rawQuery(
          `INSERT INTO tuss_carga VALUES ${lote.map(() => '(?, ?, ?, ?::date, ?::date)').join(', ')}`,
          lote.flat() as any[]
        )
      }
      const novos = (
        await trx.rawQuery(`SELECT count(*)::int AS n FROM tuss_carga c WHERE NOT EXISTS (SELECT 1 FROM tuss_procedimentos t WHERE t.codigo = c.codigo)`)
      ).rows[0].n
      const alterados = (
        await trx.rawQuery(
          `SELECT count(*)::int AS n FROM tuss_carga c JOIN tuss_procedimentos t ON t.codigo = c.codigo
            WHERE t.termo IS DISTINCT FROM c.termo OR t.descricao IS DISTINCT FROM c.descricao
               OR t.fim_vigencia IS DISTINCT FROM c.fim OR NOT t.ativo`
        )
      ).rows[0].n
      await trx.rawQuery(
        `INSERT INTO tuss_procedimentos (codigo, termo, descricao, inicio_vigencia, fim_vigencia, versao, ativo, atualizado_em)
         SELECT codigo, termo, descricao, ini, fim, ?, true, now() FROM tuss_carga
         ON CONFLICT (codigo) DO UPDATE
           SET termo = EXCLUDED.termo, descricao = EXCLUDED.descricao,
               inicio_vigencia = EXCLUDED.inicio_vigencia, fim_vigencia = EXCLUDED.fim_vigencia,
               versao = EXCLUDED.versao, ativo = true, atualizado_em = now()`,
        [versao]
      )
      const desativados = (
        await trx.rawQuery(
          `UPDATE tuss_procedimentos t SET ativo = false, atualizado_em = now()
            WHERE t.ativo AND NOT EXISTS (SELECT 1 FROM tuss_carga c WHERE c.codigo = t.codigo)`
        )
      ).rowCount
      await trx.rawQuery(
        `INSERT INTO tuss_importacoes (versao, arquivo_hash, linhas, novos, alterados, desativados) VALUES (?, ?, ?, ?, ?, ?)`,
        [versao, hash, registros.length, novos, alterados, desativados ?? 0]
      )
      return { novos, alterados, desativados: desativados ?? 0 }
    })
    this.logger.success(
      `TUSS ${versao}: ${registros.length} códigos (${r.novos} novos, ${r.alterados} alterados, ${r.desativados} fora do arquivo).`
    )
  }
}

/** CSV simples (RFC 4180): vírgula, aspas duplas, aspas escapadas por "" e quebra de linha dentro de aspas. */
function lerCsv(texto: string): string[][] {
  const linhas: string[][] = []
  let campo = ''
  let linha: string[] = []
  let aspas = false
  for (let i = 0; i < texto.length; i++) {
    const c = texto[i]
    if (aspas) {
      if (c === '"') {
        if (texto[i + 1] === '"') {
          campo += '"'
          i++
        } else aspas = false
      } else campo += c
    } else if (c === '"') aspas = true
    else if (c === ',') {
      linha.push(campo)
      campo = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && texto[i + 1] === '\n') i++
      linha.push(campo)
      linhas.push(linha)
      linha = []
      campo = ''
    } else campo += c
  }
  if (campo || linha.length) {
    linha.push(campo)
    linhas.push(linha)
  }
  return linhas.filter((l) => l.length > 1 || l[0])
}
