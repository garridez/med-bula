import { createReadStream, existsSync, statSync } from 'node:fs'
import { join } from 'node:path'

/**
 * GET /baixar/med.bula-local.exe e /baixar/med.bula-local.json
 *
 * O instalador do med.bula para Windows (claude/medbula-local-windows.md,
 * seção 11), montado no build da imagem (local/construir.mjs) e guardado fora
 * de public/: é servido em partes, sem ir inteiro para a memória.
 */
const ARQUIVOS: Record<string, string> = {
  'med.bula-local.exe': 'application/vnd.microsoft.portable-executable',
  'med.bula-local.json': 'application/json; charset=utf-8',
}

export default defineEventHandler((event) => {
  const nome = getRouterParam(event, 'arquivo') ?? ''
  const tipo = ARQUIVOS[nome]
  if (!tipo) throw createError({ statusCode: 404 })
  const pasta = process.env.MEDBULA_INSTALADOR_DIR || '/app/instalador'
  const arquivo = join(pasta, nome)
  if (!existsSync(arquivo)) throw createError({ statusCode: 404, statusMessage: 'Instalador indisponível' })
  setResponseHeaders(event, {
    'content-type': tipo,
    'content-length': statSync(arquivo).size,
    // O nome não muda entre versões: sem cache, o .exe e o sha256 da página andam juntos.
    'cache-control': 'no-cache',
    'x-content-type-options': 'nosniff',
    ...(nome.endsWith('.exe') ? { 'content-disposition': 'attachment; filename="med.bula-local.exe"' } : {}),
  })
  return sendStream(event, createReadStream(arquivo))
})
