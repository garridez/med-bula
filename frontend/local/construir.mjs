/**
 * Monta med.bula-local.exe (claude/medbula-local-windows.md, seção 11).
 *
 *   node local/construir.mjs <pasta de saída>
 *
 * 1. Baixa o node.exe oficial para Windows da MESMA versão do Node que roda
 *    este script (o pacote do aplicativo de arquivo único só vale para a
 *    versão que o gerou) e confere pelo SHASUMS256.txt do nodejs.org.
 * 2. Tira a assinatura digital da Node.js Foundation: depois da injeção ela
 *    deixaria de valer de qualquer jeito, e assinatura quebrada é pior que
 *    nenhuma. O ponto para assinar com o certificado do med.bula é depois do
 *    passo 4.
 * 3. Gera o pacote (SEA) com local/agente.cjs, com o ícone embutido, e injeta
 *    com o postject.
 * 4. Troca o subsistema do executável para janela (sem console preto).
 *
 * Saída: med.bula-local.exe e med.bula-local.json (versão, sha256, tamanho).
 * Sem internet o script avisa e sai com 0, sem o .exe: o build da imagem não
 * falha por isso (a página mostra "instalador indisponível agora").
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const AQUI = path.dirname(fileURLToPath(import.meta.url))
const SAIDA = path.resolve(process.argv[2] || path.join(AQUI, 'saida'))
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mbl-'))
const VERSAO_NODE = process.version
const FUSIVEL = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2'

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex')

async function baixar(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(10 * 60_000) })
  if (!r.ok) throw new Error(`${url} respondeu ${r.status}`)
  return Buffer.from(await r.arrayBuffer())
}

/** Tira o certificado (diretório de segurança do PE). */
function semAssinatura(exe) {
  const pe = exe.readUInt32LE(0x3c)
  if (exe.toString('latin1', pe, pe + 4) !== 'PE\0\0') throw new Error('node.exe não é PE')
  const opt = pe + 24
  const magic = exe.readUInt16LE(opt)
  const dirs = opt + (magic === 0x20b ? 112 : 96)
  const seg = dirs + 4 * 8 // entrada 4: certificados
  const inicio = exe.readUInt32LE(seg)
  const tamanho = exe.readUInt32LE(seg + 4)
  if (!inicio || !tamanho) return exe
  exe.writeUInt32LE(0, seg)
  exe.writeUInt32LE(0, seg + 4)
  // O certificado fica no fim do arquivo (fora das seções): sai inteiro.
  return inicio + tamanho >= exe.length - 8 ? exe.subarray(0, inicio) : exe
}

/** Subsistema 2 = Windows GUI (3 = console). */
function semConsole(arquivo) {
  const b = fs.readFileSync(arquivo)
  const pe = b.readUInt32LE(0x3c)
  const pos = pe + 24 + 68
  if (b.readUInt16LE(pos) !== 3 && b.readUInt16LE(pos) !== 2) throw new Error('subsistema inesperado no node.exe')
  b.writeUInt16LE(2, pos)
  fs.writeFileSync(arquivo, b)
}

async function main() {
  fs.mkdirSync(SAIDA, { recursive: true })
  let exe
  try {
    const somas = (await baixar(`https://nodejs.org/dist/${VERSAO_NODE}/SHASUMS256.txt`)).toString('utf8')
    const esperado = /^([0-9a-f]{64})\s+win-x64\/node\.exe$/m.exec(somas)?.[1]
    if (!esperado) throw new Error('SHASUMS256.txt sem win-x64/node.exe')
    exe = await baixar(`https://nodejs.org/dist/${VERSAO_NODE}/win-x64/node.exe`)
    if (sha(exe) !== esperado) throw new Error('node.exe não confere com o SHASUMS256.txt')
  } catch (e) {
    console.warn(`[med.bula-local] sem o node.exe para Windows (${e.message}); o instalador fica de fora desta imagem.`)
    fs.rmSync(TMP, { recursive: true, force: true })
    return
  }

  const fonte = fs.readFileSync(path.join(AQUI, 'agente.cjs'), 'utf8')
  const icone = fs.readFileSync(path.join(AQUI, 'icone.ico')).toString('base64')
  if (!fonte.includes("'__ICONE_ICO_BASE64__'")) throw new Error('agente.cjs sem o lugar do ícone')
  const script = path.join(TMP, 'agente.cjs')
  fs.writeFileSync(script, fonte.replace("'__ICONE_ICO_BASE64__'", `'${icone}'`))
  const blob = path.join(TMP, 'sea.blob')
  fs.writeFileSync(
    path.join(TMP, 'sea.json'),
    JSON.stringify({ main: script, output: blob, disableExperimentalSEAWarning: true, useSnapshot: false, useCodeCache: false })
  )
  execFileSync(process.execPath, ['--experimental-sea-config', path.join(TMP, 'sea.json')], { stdio: 'inherit' })

  const destino = path.join(SAIDA, 'med.bula-local.exe')
  fs.writeFileSync(destino, semAssinatura(exe))
  const { inject } = await import('postject')
  await inject(destino, 'NODE_SEA_BLOB', fs.readFileSync(blob), { sentinelFuse: FUSIVEL })
  semConsole(destino)

  // Só para testar o pacote fora do Windows: o mesmo blob no Node do Linux que montou.
  if (process.env.MBL_LINUX_TAMBEM === '1' && process.platform === 'linux') {
    const linux = path.join(SAIDA, 'med.bula-local-linux')
    fs.copyFileSync(process.execPath, linux)
    await inject(linux, 'NODE_SEA_BLOB', fs.readFileSync(blob), { sentinelFuse: FUSIVEL })
    fs.chmodSync(linux, 0o755)
  }

  const final = fs.readFileSync(destino)
  const versao = /const VERSAO = '([\d.]+)'/.exec(fonte)?.[1]
  const info = { versao, node: VERSAO_NODE, sha256: sha(final), tamanho: final.length, geradoEm: new Date().toISOString() }
  fs.writeFileSync(path.join(SAIDA, 'med.bula-local.json'), JSON.stringify(info, null, 1))
  fs.rmSync(TMP, { recursive: true, force: true })
  console.log(`[med.bula-local] ${destino}: ${(final.length / 1024 ** 2).toFixed(1)} MB, sha256 ${info.sha256}`)
}

main().catch((e) => {
  fs.rmSync(TMP, { recursive: true, force: true })
  console.error(`[med.bula-local] falhou: ${e.message}`)
  process.exit(1)
})
