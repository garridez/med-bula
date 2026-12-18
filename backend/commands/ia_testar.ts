import { BaseCommand } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'
import { iaConfig, pedirJson, IaErro } from '#services/ia/cliente'

/**
 * Confere se a IA está ligada e respondendo, com um pedido mínimo e sem
 * nenhum dado de paciente. Não mostra a chave.
 *
 *   node ace ia:testar
 */
export default class IaTestar extends BaseCommand {
  static commandName = 'ia:testar'
  static description = 'Confere a configuração da IA com um pedido de teste (sem dado de paciente)'

  static options: CommandOptions = {
    startApp: true,
  }

  async run() {
    const cfg = iaConfig()
    this.logger.info(`OpenAI · modelo: ${cfg.modelo} · endereço: ${cfg.base}`)
    if (!cfg.ativa) {
      this.logger.warning('IA desligada: IA_API_KEY não está definida. O prontuário segue funcionando sem ela.')
      return
    }
    try {
      const inicio = Date.now()
      const r = await pedirJson<{ ok: boolean; frase: string }>({
        nome: 'teste_de_configuracao',
        sistema: 'Você está respondendo a um teste de configuração. Responda em português.',
        usuario: 'Devolva ok=true e, em "frase", a frase: IA do med.bula respondendo.',
        esquema: {
          type: 'object',
          properties: { ok: { type: 'boolean' }, frase: { type: 'string' } },
          required: ['ok', 'frase'],
        },
      })
      this.logger.success(
        `Respondeu em ${Date.now() - inicio} ms · modelo ${r.modelo} · tokens ${r.tokensEntrada ?? '?'} de entrada, ${r.tokensSaida ?? '?'} de saída`
      )
      this.logger.info(`Resposta: ${JSON.stringify(r.dados)}`)
    } catch (e) {
      if (e instanceof IaErro) {
        this.logger.error(`Falhou (${e.codigo}): ${e.message}`)
        if (e.codigo === 'nao_configurada') this.logger.error('A OpenAI recusou a chave. Confira IA_API_KEY.')
        else this.logger.error('Confira IA_MODEL: o nome do modelo precisa existir na sua conta da OpenAI.')
      } else {
        this.logger.error(String(e))
      }
      this.exitCode = 1
    }
  }
}
