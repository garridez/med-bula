import { createHash } from 'node:crypto'
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import {
  assertValidKey,
  type PutOptions,
  type SignedUrlOptions,
  type StorageDriver,
  type StoredObject,
} from '#services/storage/storage_driver'
import { anotarFalha } from '#services/integridade/falhas'

/**
 * Amazon S3.
 *
 * Credencial: nenhuma chave no ambiente. O SDK usa a cadeia padrão, que
 * no servidor de produção resolve para o papel (IAM role) da instância
 * EC2, lido do IMDS. Dentro de container isso exige hop limit 2 no
 * metadata da instância, o template em infra/aws já configura.
 *
 * Criptografia: é o padrão do bucket (SSE-KMS). O código não escolhe chave.
 */
export class S3Driver implements StorageDriver {
  readonly name = 's3' as const
  #client: S3Client
  #bucket: string

  constructor(options: { bucket: string; region: string }) {
    this.#bucket = options.bucket
    this.#client = new S3Client({ region: options.region })
  }

  /** Chamada ao S3; a falha (menos "não existe") vai para a tela de integridade. */
  async #enviar<T>(operacao: string, envio: () => Promise<T>): Promise<T> {
    try {
      return await envio()
    } catch (error: any) {
      const status = Number(error?.$metadata?.httpStatusCode) || null
      if (!(error?.name === 'NotFound' || status === 404)) {
        anotarFalha({
          servico: 'armazenamento',
          operacao,
          httpStatus: status,
          codigo: error?.name ?? null,
          mensagem: `O S3 recusou ${operacao}${error?.name ? ` (${error.name})` : ''}.`,
        })
      }
      throw error
    }
  }

  async put(key: string, body: Buffer, options: PutOptions): Promise<StoredObject> {
    assertValidKey(key)
    const digest = createHash('sha256').update(body)
    const sha256Base64 = digest.copy().digest('base64')

    await this.#enviar('gravar arquivo', () => this.#client.send(
      new PutObjectCommand({
        Bucket: this.#bucket,
        Key: key,
        Body: body,
        ContentType: options.contentType,
        // O S3 recalcula e recusa o upload se o conteúdo chegar corrompido.
        ChecksumSHA256: sha256Base64,
      })
    ))

    return { key, size: body.length, sha256: digest.digest('hex') }
  }

  async get(key: string): Promise<Buffer> {
    assertValidKey(key)
    const res = await this.#enviar('ler arquivo', () => this.#client.send(new GetObjectCommand({ Bucket: this.#bucket, Key: key })))
    if (!res.Body) throw new Error(`Objeto sem conteúdo: ${key}`)
    return Buffer.from(await res.Body.transformToByteArray())
  }

  async exists(key: string): Promise<boolean> {
    assertValidKey(key)
    try {
      await this.#enviar('conferir arquivo', () => this.#client.send(new HeadObjectCommand({ Bucket: this.#bucket, Key: key })))
      return true
    } catch (error: any) {
      if (error?.name === 'NotFound' || error?.$metadata?.httpStatusCode === 404) return false
      throw error
    }
  }

  async delete(key: string): Promise<void> {
    assertValidKey(key)
    await this.#enviar('apagar arquivo', () => this.#client.send(new DeleteObjectCommand({ Bucket: this.#bucket, Key: key })))
  }

  async signedUrl(key: string, options: SignedUrlOptions = {}): Promise<string | null> {
    assertValidKey(key)
    const expiresIn = Math.min(Math.max(options.expiresInSeconds ?? 300, 30), 900)

    return getSignedUrl(
      this.#client,
      new GetObjectCommand({
        Bucket: this.#bucket,
        Key: key,
        ResponseContentDisposition: options.downloadName
          ? contentDisposition(options.downloadName)
          : undefined,
      }),
      { expiresIn }
    )
  }
}

/** attachment com nome seguro (sem aspas/quebra de linha) + versão UTF-8. */
function contentDisposition(nome: string): string {
  const limpo = nome.replace(/[\r\n"\\/]/g, '_').slice(0, 150)
  const ascii = limpo.replace(/[^\x20-\x7E]/g, '_')
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(limpo)}`
}
