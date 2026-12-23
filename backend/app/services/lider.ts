import os from 'node:os'
import pg from 'pg'
import env from '#start/env'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import { dbSslOptions } from '#utils/db_ssl'

/**
 * Quem roda os laços (dinheiro, pedidos, limpezas, conferência da rede,
 * verificação automática da integridade) quando há dois backends ao mesmo
 * tempo: na troca sem queda do deploy, o novo sobe com o antigo ainda de pé.
 *
 * A vez é de quem segura a trava do Postgres (pg_try_advisory_lock), numa
 * conexão só dela, fora do pool. O processo que sai solta a trava (ou o
 * banco solta quando a conexão cai) e o outro assume na volta seguinte do
 * laço. As travas do próprio dinheiro continuam valendo: esta só evita o
 * trabalho e as chamadas à Efí em dobro.
 *
 * Cada volta do líder grava a batida em `lacos_batidas` (migration 0056):
 * a integridade avisa quando ninguém bate há mais de 2 minutos.
 */

/** Número fixo da trava ("medbula-lacos"). Nenhum outro código usa. */
const TRAVA = 727_001

const instancia = `${os.hostname()}:${process.pid}`
let cliente: pg.Client | null = null
let lider = false
let ocupado = false
let ultimoAvisoDeFalha = 0

export const instanciaAtual = () => instancia

function soltar(motivo?: string) {
  if (lider && motivo) logger.warn({ motivo, instancia }, '[lider] deixou de ser o líder dos laços')
  lider = false
  const c = cliente
  cliente = null
  c?.removeAllListeners('error')
  c?.on('error', () => undefined)
  void c?.end().catch(() => undefined)
}

async function conectar(): Promise<pg.Client> {
  const c = new pg.Client({
    host: env.get('DB_HOST'),
    port: env.get('DB_PORT'),
    user: env.get('DB_USER'),
    password: env.get('DB_PASSWORD'),
    database: env.get('DB_DATABASE'),
    ssl: dbSslOptions() || undefined,
    application_name: 'medbula-lider',
    connectionTimeoutMillis: 5000,
    keepAlive: true,
  })
  c.on('error', (e) => soltar(e?.message ?? 'conexão caiu'))
  c.on('end', () => {
    if (cliente === c) soltar('conexão encerrada')
  })
  await c.connect()
  return c
}

/**
 * É a vez deste processo? Pega a trava se ela estiver livre e confere que a
 * conexão da trava continua viva. Quem não é líder não segura conexão.
 */
export async function vezDoLider(): Promise<boolean> {
  if (ocupado) return lider
  ocupado = true
  try {
    if (lider && cliente) {
      await cliente.query('SELECT 1')
      return true
    }
    const c = await conectar()
    const r = await c.query('SELECT pg_try_advisory_lock($1) AS ok', [TRAVA])
    if (r.rows[0]?.ok) {
      cliente = c
      lider = true
      logger.info({ instancia }, '[lider] assumiu os laços')
      return true
    }
    await c.end().catch(() => undefined)
    return false
  } catch (e: any) {
    // Sem a conexão da trava ninguém roda os laços: avisa no log (uma vez por
    // minuto) e a integridade acusa o laço parado.
    if (!lider && Date.now() - ultimoAvisoDeFalha > 60_000) {
      ultimoAvisoDeFalha = Date.now()
      logger.error({ erro: e?.message, instancia }, '[lider] não conectou para a trava: os laços não rodam neste processo')
    }
    soltar(e?.message ?? 'erro')
    return false
  } finally {
    ocupado = false
  }
}

/** Batida do laço, para a integridade saber que ele anda e quem roda. */
export async function baterLaco(nome: string): Promise<void> {
  try {
    await db.rawQuery(
      `INSERT INTO lacos_batidas (nome, instancia, batida_em) VALUES (?, ?, now())
       ON CONFLICT (nome) DO UPDATE SET instancia = EXCLUDED.instancia, batida_em = now()`,
      [nome, instancia]
    )
  } catch (e: any) {
    // Antes da 0056 a tabela não existe.
    if (e?.code !== '42P01') logger.warn({ erro: e?.message }, '[lider] batida não gravada')
  }
}

/** Saída limpa: solta a trava na hora, para o outro processo assumir já. */
export async function largarLideranca(): Promise<void> {
  if (cliente && lider) await cliente.query('SELECT pg_advisory_unlock($1)', [TRAVA]).catch(() => undefined)
  soltar()
}

export const souLider = () => lider
