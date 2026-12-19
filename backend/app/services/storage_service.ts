import { randomUUID } from 'node:crypto'
import path from 'node:path'
import env from '#start/env'
import { LocalDriver } from '#services/storage/local_driver'
import { S3Driver } from '#services/storage/s3_driver'
import type { StorageDriver } from '#services/storage/storage_driver'

/**
 * Ponto único de acesso aos arquivos (imagens e anexos).
 *
 *   import { storage, storageKeys } from '#services/storage_service'
 *
 *   const key = storageKeys.patientAttachment({ clinicId, patientId, ext: 'pdf' })
 *   const { sha256, size } = await storage().put(key, buffer, { contentType })
 *   // grave key + sha256 + size + nome original + mime no banco
 *
 * STORAGE_DRIVER=s3  → Amazon S3 (produção; S3_BUCKET e S3_REGION)
 * STORAGE_DRIVER=local (ou ausente) → disco em STORAGE_LOCAL_DIR (dev)
 */
let instancia: StorageDriver | null = null

export function storage(): StorageDriver {
  if (instancia) return instancia

  if (env.get('STORAGE_DRIVER') === 's3') {
    const bucket = env.get('S3_BUCKET')
    const region = env.get('S3_REGION')
    if (!bucket || !region) {
      throw new Error('STORAGE_DRIVER=s3 exige S3_BUCKET e S3_REGION.')
    }
    instancia = new S3Driver({ bucket, region })
  } else {
    instancia = new LocalDriver(
      env.get('STORAGE_LOCAL_DIR') || path.join(process.cwd(), 'tmp', 'storage')
    )
  }

  return instancia
}

const EXT_VALIDA = /^[a-z0-9]{1,8}$/

function ext(valor: string): string {
  const e = valor.replace(/^\./, '').toLowerCase()
  if (!EXT_VALIDA.test(e)) throw new Error(`Extensão inválida: ${JSON.stringify(valor)}`)
  return e
}

/**
 * Layout do bucket. Tudo começa por clinics/{id}/, o isolamento por
 * clínica aparece na chave, e dá para escrever política ou regra de
 * retenção por prefixo. O nome do arquivo é sempre um UUID.
 */
export const storageKeys = {
  /** Logo, foto do médico e outras imagens da clínica (não clínicas). */
  clinicImage(p: { clinicId: number; kind: 'logo' | 'foto'; ext: string }): string {
    return `clinics/${p.clinicId}/imagens/${p.kind}-${randomUUID()}.${ext(p.ext)}`
  },

  /** Anexo de paciente (exame, laudo, foto clínica). DADO SENSÍVEL. */
  patientAttachment(p: { clinicId: number; patientId: number; ext: string }): string {
    return `clinics/${p.clinicId}/patients/${p.patientId}/anexos/${randomUUID()}.${ext(p.ext)}`
  },

  /** Foto que o paciente anexa ao pedido de consulta avulsa. DADO SENSÍVEL. */
  pedidoAnexo(p: { pedidoId: number; ext: string }): string {
    return `plataforma/pedidos/${p.pedidoId}/anexos/${randomUUID()}.${ext(p.ext)}`
  },

  /** Usado só pelo `node ace storage:check`. Uma regra do bucket apaga em 1 dia. */
  healthcheck(): string {
    return `_healthcheck/${randomUUID()}.txt`
  },
}
