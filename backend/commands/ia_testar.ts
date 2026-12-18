import { BaseCommand } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'
import { iaConfig, pedirJson, transcreverAudio, IaErro } from '#services/ia/cliente'
import { abrirVivo, fecharVivo } from '#services/ia/vivo'

/**
 * Confere se a IA está ligada e respondendo, com um pedido mínimo e sem
 * nenhum dado de paciente. Confere também a transcrição (escuta da consulta),
 * com um segundo de tom gerado aqui mesmo. Não mostra a chave.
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
      return
    }

    // Escuta da consulta: manda um segundo de tom, gerado aqui, para conferir
    // a chave e o nome do modelo de transcrição. O texto de volta não importa.
    this.logger.info(`Transcrição · modelo: ${cfg.modeloTranscricao}`)
    try {
      const inicio = Date.now()
      const r = await transcreverAudio(tomDeTeste(), 'audio/wav')
      this.logger.success(`Transcrição respondeu em ${Date.now() - inicio} ms · modelo ${r.modelo}`)
    } catch (e) {
      this.logger.error(`Transcrição falhou: ${e instanceof IaErro ? `(${e.codigo}) ${e.message}` : String(e)}`)
      this.logger.error('Confira IA_TRANSCRICAO_MODEL: o modelo precisa existir na sua conta da OpenAI. Sem ele, só a escuta pelo microfone fica fora do ar.')
      this.exitCode = 1
    }

    // Escuta ao vivo: abre e fecha uma sessão, sem mandar som.
    this.logger.info(`Ao vivo · modelo: ${cfg.modeloVivo}`)
    try {
      const inicio = Date.now()
      await abrirVivo({ escutaId: 0, doctorId: 0, segundosRestantes: 1, contexto: 'Teste de configuração.', palavras: [] })
      await fecharVivo(0, 0)
      this.logger.success(`Ao vivo abriu em ${Date.now() - inicio} ms`)
    } catch (e) {
      this.logger.error(`Ao vivo falhou: ${e instanceof IaErro ? `(${e.codigo}) ${e.message}` : String(e)}`)
      this.logger.error('Enquanto isso, deixe a escuta em "Por trechos" no painel do dono (/admin/ia). Mesmo em "Ao vivo", a tela cai sozinha para trechos quando a sessão não abre.')
      this.exitCode = 1
    }
  }
}

/** WAV de 1 segundo, mono, 16 kHz, com um tom de 440 Hz. */
function tomDeTeste(): Buffer {
  const taxa = 16000
  const dados = Buffer.alloc(taxa * 2)
  for (let i = 0; i < taxa; i++) dados.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / taxa)), i * 2)
  const cab = Buffer.alloc(44)
  cab.write('RIFF', 0)
  cab.writeUInt32LE(36 + dados.length, 4)
  cab.write('WAVEfmt ', 8)
  cab.writeUInt32LE(16, 16)
  cab.writeUInt16LE(1, 20)
  cab.writeUInt16LE(1, 22)
  cab.writeUInt32LE(taxa, 24)
  cab.writeUInt32LE(taxa * 2, 28)
  cab.writeUInt16LE(2, 32)
  cab.writeUInt16LE(16, 34)
  cab.write('data', 36)
  cab.writeUInt32LE(dados.length, 40)
  return Buffer.concat([cab, dados])
}
