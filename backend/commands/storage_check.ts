import { BaseCommand } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'
import { randomBytes } from 'node:crypto'
import { storage, storageKeys } from '#services/storage_service'

/**
 * Prova que o backend consegue gravar, ler, assinar URL e apagar no
 * storage configurado. No S3, é o teste do papel da instância, do
 * bucket, da região e da chave KMS de uma vez só.
 *
 *   node ace storage:check
 *
 * Roda no entrypoint quando STORAGE_DRIVER=s3 (só avisa, não derruba).
 */
export default class StorageCheck extends BaseCommand {
  static commandName = 'storage:check'
  static description = 'Grava, lê e apaga um objeto de teste no storage configurado'

  static options: CommandOptions = {
    startApp: false,
  }

  async run() {
    const driver = storage()
    const key = storageKeys.healthcheck()
    const corpo = Buffer.from(`med.bula storage:check ${randomBytes(16).toString('hex')}`)

    let passo = 'put'
    try {
      const gravado = await driver.put(key, corpo, { contentType: 'text/plain' })

      passo = 'exists'
      if (!(await driver.exists(key))) throw new Error('o objeto gravado não foi encontrado')

      passo = 'get'
      const lido = await driver.get(key)
      if (!lido.equals(corpo)) throw new Error('o conteúdo lido difere do gravado')

      passo = 'signedUrl'
      const url = await driver.signedUrl(key, { expiresInSeconds: 60 })
      if (url) {
        const res = await fetch(url)
        const viaUrl = Buffer.from(await res.arrayBuffer())
        if (!res.ok || !viaUrl.equals(corpo)) {
          throw new Error(`a URL assinada respondeu ${res.status}`)
        }
      }

      passo = 'delete'
      await driver.delete(key)

      this.logger.success(
        `storage ok (${driver.name}): put, exists, get${url ? ', URL assinada' : ''} e delete. ` +
          `sha256 ${gravado.sha256.slice(0, 12)}…`
      )
    } catch (error: any) {
      this.logger.error(
        `storage FALHOU no passo "${passo}" (${driver.name}): ${error?.name ?? 'Erro'} — ${error?.message}`
      )
      if (driver.name === 's3') {
        this.logger.error(
          'Confira: S3_BUCKET, S3_REGION, o papel (IAM role) da instância com acesso ao bucket ' +
            'e à chave KMS, e o hop limit 2 do metadata da EC2 (o container precisa alcançar o IMDS).'
        )
      }
      this.exitCode = 1
    }
  }
}
