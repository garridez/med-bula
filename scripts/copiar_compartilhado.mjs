#!/usr/bin/env node
// Copia o código compartilhado do backend para o frontend.
//
//   node scripts/copiar_compartilhado.mjs            copia
//   node scripts/copiar_compartilhado.mjs --conferir  só confere (sai com 1 se diferente)
//
// Backend e frontend têm builds separados (cada Dockerfile só enxerga a própria
// pasta), então o mesmo arquivo não pode ser importado pelos dois. A fonte é
// backend/app/services/compartilhado/; a cópia em frontend/utils/compartilhado/
// leva um cabeçalho e não deve ser editada. Os testes da contingência rodam o
// --conferir.
import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..')
const origem = join(raiz, 'backend/app/services/compartilhado')
const destino = join(raiz, 'frontend/utils/compartilhado')
const conferir = process.argv.includes('--conferir')
const CABECALHO = '// GERADO de backend/app/services/compartilhado/ por scripts/copiar_compartilhado.mjs. Não edite aqui.\n'

if (!existsSync(destino)) mkdirSync(destino, { recursive: true })
let diferentes = 0
for (const nome of readdirSync(origem).filter((n) => n.endsWith('.ts')).sort()) {
  const esperado = CABECALHO + readFileSync(join(origem, nome), 'utf8')
  const alvo = join(destino, nome)
  const atual = existsSync(alvo) ? readFileSync(alvo, 'utf8') : null
  if (atual === esperado) continue
  diferentes++
  if (conferir) console.log(`diferente: frontend/utils/compartilhado/${nome}`)
  else {
    writeFileSync(alvo, esperado)
    console.log(`copiado: ${nome}`)
  }
}
for (const nome of readdirSync(destino).filter((n) => n.endsWith('.ts'))) {
  if (!existsSync(join(origem, nome))) {
    diferentes++
    console.log(`sobrando no frontend (sem fonte no backend): ${nome}`)
  }
}
if (conferir) {
  console.log(diferentes ? `${diferentes} arquivo(s) fora de sincronia` : 'compartilhado em sincronia')
  process.exit(diferentes ? 1 : 0)
}
