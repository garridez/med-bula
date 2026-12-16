/**
 * Contrato dos drivers de arquivo (imagens e anexos).
 *
 * Regras que valem para qualquer driver:
 *  - A CHAVE nunca carrega dado de pessoa (nome do paciente, nome
 *    original do arquivo). Use as funções de storage_service.ts, que
 *    geram UUID. O nome original vai para o banco, não para o bucket.
 *  - Nada é público. Quem entrega o arquivo é o backend (stream, depois
 *    de checar clínica e papel) ou uma URL assinada de vida curta.
 */

export interface PutOptions {
  /** MIME já validado por quem chama (ex.: 'image/png', 'application/pdf'). */
  contentType: string
}

export interface StoredObject {
  key: string
  size: number
  /** SHA-256 em hexadecimal — guarde no banco para provar integridade. */
  sha256: string
}

export interface SignedUrlOptions {
  /** Padrão 300 s; teto 900 s. */
  expiresInSeconds?: number
  /** Nome que o navegador mostra ao baixar. */
  downloadName?: string
}

export interface StorageDriver {
  readonly name: 'local' | 's3'
  put(key: string, body: Buffer, options: PutOptions): Promise<StoredObject>
  get(key: string): Promise<Buffer>
  exists(key: string): Promise<boolean>
  /**
   * No S3 com versionamento isso só cria um marcador de exclusão: o
   * conteúdo continua recuperável, e o papel da aplicação não tem
   * permissão para apagar versões.
   */
  delete(key: string): Promise<void>
  /** URL temporária de download. null quando o driver não assina (local). */
  signedUrl(key: string, options?: SignedUrlOptions): Promise<string | null>
}

const CHAVE_VALIDA = /^[A-Za-z0-9_][A-Za-z0-9/_.-]{0,510}$/

/** Barra chave fora do padrão (e, com isso, path traversal no driver local). */
export function assertValidKey(key: string): void {
  if (!CHAVE_VALIDA.test(key) || key.includes('..') || key.includes('//') || key.endsWith('/')) {
    throw new Error(`Chave de arquivo inválida: ${JSON.stringify(key)}`)
  }
}
