import { Env } from '@adonisjs/core/env'

export default await Env.create(new URL('../', import.meta.url), {
  NODE_ENV: Env.schema.enum(['development', 'production', 'test'] as const),
  PORT: Env.schema.number(),
  APP_KEY: Env.schema.string(),
  HOST: Env.schema.string({ format: 'host' }),
  LOG_LEVEL: Env.schema.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']),

  DB_HOST: Env.schema.string({ format: 'host' }),
  DB_PORT: Env.schema.number(),
  DB_USER: Env.schema.string(),
  DB_PASSWORD: Env.schema.string.optional(),
  DB_DATABASE: Env.schema.string(),
  // Aurora: DB_SSL=true + DB_SSL_CA (o Dockerfile já define o caminho do bundle).
  DB_SSL: Env.schema.boolean.optional(),
  DB_SSL_CA: Env.schema.string.optional(),
  DB_POOL_MIN: Env.schema.number.optional(),
  DB_POOL_MAX: Env.schema.number.optional(),

  FRONTEND_URL: Env.schema.string(),

  VIDAAS_BASE_URL: Env.schema.string.optional(),
  VIDAAS_CLIENT_ID: Env.schema.string.optional(),
  VIDAAS_CLIENT_SECRET: Env.schema.string.optional(),
  VIDAAS_REDIRECT_URI: Env.schema.string.optional(),

  WHATSAPP_PROVIDER: Env.schema.enum.optional(['mock', 'zapi', 'twilio', 'meta'] as const),

  // Arquivos (imagens e anexos). 'local' em dev, 's3' em produção.
  // No S3 não há chave de acesso: a credencial é o papel da instância EC2.
  STORAGE_DRIVER: Env.schema.enum.optional(['local', 's3'] as const),
  STORAGE_LOCAL_DIR: Env.schema.string.optional(),
  S3_BUCKET: Env.schema.string.optional(),
  S3_REGION: Env.schema.string.optional(),

  // Catálogo de medicamentos (default: scripts/cliquerx-scraper/data).
  MEDICATIONS_DATA_DIR: Env.schema.string.optional(),

  // Seeder de demonstração (usuários com senha fixa). Só o compose de dev liga.
  ALLOW_DEMO_SEED: Env.schema.boolean.optional(),

  // Primeiro super_admin de produção (node ace bootstrap:admin). Sem fallback.
  SUPER_ADMIN_EMAIL: Env.schema.string.optional(),
  SUPER_ADMIN_PASSWORD: Env.schema.string.optional(),
  SUPER_ADMIN_NAME: Env.schema.string.optional(),
})
