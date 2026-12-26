import { BaseCommand, flags } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'
import fs from 'node:fs/promises'
import path from 'node:path'

/**
 * Atualiza o catálogo pela lista de preços da CMED na hora, sem esperar a
 * rotina diária do servidor (claude/catalogo-cmed-e-fora-do-catalogo.md).
 *
 *   node ace catalogo:cmed            confere a página; só baixa se a lista mudou
 *   node ace catalogo:cmed --forcar   baixa e aplica mesmo sem lista nova
 *   node ace catalogo:cmed --arquivo=/caminho/lista_pmc_20261224.xlsx
 */
export default class CatalogoCmed extends BaseCommand {
  static commandName = 'catalogo:cmed'
  static description = 'Completa o catálogo de medicamentos com a lista de preços da CMED (Anvisa)'

  static options: CommandOptions = { startApp: true }

  @flags.boolean({ description: 'Baixa e aplica mesmo que a lista seja a mesma da última vez', default: false })
  declare forcar: boolean

  @flags.string({ description: 'Usa um .xlsx já baixado em vez da página da CMED' })
  declare arquivo: string | undefined

  async run() {
    const { atualizarCatalogoCmed } = await import('#services/catalogo/cmed')
    const r = this.arquivo
      ? await atualizarCatalogoCmed({ arquivo: await fs.readFile(this.arquivo), nomeArquivo: path.basename(this.arquivo) })
      : await atualizarCatalogoCmed({ forcar: this.forcar })
    if (r.status === 'erro') {
      this.logger.error(`Falhou: ${r.erro}`)
      this.exitCode = 1
      return
    }
    if (r.status === 'ocupado') {
      this.logger.warning('Outra atualização está rodando agora. Tente de novo em alguns minutos.')
      return
    }
    if (r.status === 'sem_mudanca') {
      this.logger.info(`Lista da CMED sem mudança (${r.arquivo}). Use --forcar para aplicar de novo.`)
      return
    }
    this.logger.success(
      `Lista da CMED de ${r.publicadaEm} aplicada: ${r.linhas} linhas lidas, ${r.novos} itens novos, ` +
        `${r.atualizados} atualizados, ${r.desativados} desativados, ${r.ignorados} deixados de fora por segurança.`
    )
  }
}
