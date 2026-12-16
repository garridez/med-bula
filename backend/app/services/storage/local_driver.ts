import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import {
  assertValidKey,
  type StorageDriver,
  type StoredObject,
} from '#services/storage/storage_driver'

/**
 * Disco local — SÓ desenvolvimento.
 *
 * Em produção o container é descartável: arquivo gravado aqui some no
 * próximo deploy. Produção usa STORAGE_DRIVER=s3.
 */
export class LocalDriver implements StorageDriver {
  readonly name = 'local' as const
  #root: string

  constructor(root: string) {
    this.#root = path.resolve(root)
  }

  #pathFor(key: string): string {
    assertValidKey(key)
    const full = path.resolve(this.#root, key)
    if (!full.startsWith(this.#root + path.sep)) {
      throw new Error(`Chave fora do diretório de arquivos: ${key}`)
    }
    return full
  }

  async put(key: string, body: Buffer): Promise<StoredObject> {
    const file = this.#pathFor(key)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, body)
    return { key, size: body.length, sha256: createHash('sha256').update(body).digest('hex') }
  }

  async get(key: string): Promise<Buffer> {
    return fs.readFile(this.#pathFor(key))
  }

  async exists(key: string): Promise<boolean> {
    try {
      await fs.access(this.#pathFor(key))
      return true
    } catch {
      return false
    }
  }

  async delete(key: string): Promise<void> {
    await fs.rm(this.#pathFor(key), { force: true })
  }

  async signedUrl(): Promise<string | null> {
    return null
  }
}
