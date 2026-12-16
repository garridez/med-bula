import fs from 'node:fs'
import env from '#start/env'

/**
 * TLS da conexão com o Postgres.
 *
 *  - Dev (Postgres do docker-compose.yml): DB_SSL ausente → sem TLS.
 *  - Produção (Aurora): DB_SSL=true → TLS com verificação completa
 *    (cadeia + nome do host) contra o bundle de CAs da RDS, que o
 *    Dockerfile baixa e aponta em DB_SSL_CA.
 *
 * As CAs da RDS são privadas da AWS: não estão na lista do Node. Por
 * isso o bundle. Nunca "resolver" erro de certificado com
 * rejectUnauthorized:false — isso desliga a verificação e deixa a
 * conexão do prontuário aberta a interceptação.
 */
export type DbSsl = false | { ca?: string; rejectUnauthorized: true }

export function dbSslOptions(): DbSsl {
  if (!env.get('DB_SSL')) return false

  const caPath = env.get('DB_SSL_CA')
  if (!caPath) return { rejectUnauthorized: true }

  // Falha alto se o arquivo não existir: melhor não subir do que subir
  // sem verificar o certificado do banco.
  return { ca: fs.readFileSync(caPath, 'utf8'), rejectUnauthorized: true }
}
