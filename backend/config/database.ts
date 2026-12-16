import env from '#start/env'
import { defineConfig } from '@adonisjs/lucid'
import { dbSslOptions } from '#utils/db_ssl'

const dbConfig = defineConfig({
  connection: 'postgres',
  connections: {
    postgres: {
      client: 'pg',
      connection: {
        host: env.get('DB_HOST'),
        port: env.get('DB_PORT'),
        user: env.get('DB_USER'),
        password: env.get('DB_PASSWORD'),
        database: env.get('DB_DATABASE'),
        // false em dev; TLS verificado contra a CA da RDS em produção (Aurora).
        ssl: dbSslOptions(),
      },
      // min 0: conexão ociosa é devolvida. No Aurora Serverless v2 é o que
      // permite a capacidade descer (e pausar, se o mínimo do cluster for 0).
      pool: {
        min: env.get('DB_POOL_MIN') ?? 0,
        max: env.get('DB_POOL_MAX') ?? 10,
      },
      migrations: {
        naturalSort: true,
        paths: ['database/migrations'],
      },
    },
  },
})

export default dbConfig
