'use strict'
/**
 * med.bula Local (claude/medbula-local-windows.md).
 *
 * Um arquivo só, sem dependências, empacotado como aplicativo de arquivo
 * único do Node (SEA) em med.bula-local.exe (local/construir.mjs).
 *
 * O que faz:
 *  1. Na primeira vez, se instala em %LOCALAPPDATA%\med.bula (atalhos, item em
 *     Configurações > Apps) e se abre de lá.
 *  2. Abre a janela do med.bula (Edge em modo app, perfil próprio) com o
 *     endereço do serviço local e o token na parte do endereço que não vai ao
 *     servidor (#medbula-local=<porta>.<token>).
 *  3. Baixa as peças da IA, conferindo o sha256 de cada uma (PECAS abaixo).
 *  4. Serve a IA em 127.0.0.1 para a página do med.bula: transcrição
 *     (whisper-server) e texto (llama-server), ligados só quando pedidos e
 *     desligados depois de 10 minutos parados.
 *
 * Travas (seção 6 do documento):
 *  - só 127.0.0.1; Host conferido; só a origem do med.bula lê as respostas;
 *    token em toda chamada; limite de tamanho, fila e tempo;
 *  - áudio e texto só na memória; o log leva evento, duração e erro, nunca
 *    conteúdo; os servidores dos modelos rodam com log desligado, saída
 *    descartada, sem interface web, offline e com ambiente limpo;
 *  - download só por HTTPS dos domínios fixados, e só usado com o sha256 certo;
 *    os arquivos extraídos são conferidos de novo antes de cada uso.
 *
 * MEDBULA_LOCAL_TESTE=1 (só testes): permite trocar a pasta, o endereço do
 * site, a porta, o espelho dos downloads e não abrir janela.
 */
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const http = require('node:http')
const net = require('node:net')
const zlib = require('node:zlib')
const crypto = require('node:crypto')
const { spawn, execFile } = require('node:child_process')
const { Readable, Transform } = require('node:stream')
const { pipeline } = require('node:stream/promises')

const VERSAO = '1.1.0'
const WINDOWS = process.platform === 'win32'
const ENV = process.env
const TESTE = ENV.MEDBULA_LOCAL_TESTE === '1'
const so = (chave, padrao) => (TESTE && ENV[chave] ? ENV[chave] : padrao)

const APP = so('MEDBULA_LOCAL_APP', 'https://med.bula.com.br')
const ORIGENS = new Set([new URL(APP).origin])
const PORTA_INICIAL = Number(so('MEDBULA_LOCAL_PORTA', '47860'))
const PORTAS = Array.from({ length: 10 }, (_, i) => PORTA_INICIAL + i)
const BASE = so('MEDBULA_LOCAL_DIR', WINDOWS ? path.join(ENV.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'med.bula') : path.join(os.homedir(), '.local', 'share', 'med.bula'))
const ESPELHO = so('MEDBULA_LOCAL_ESPELHO', '')
const SEM_JANELA = TESTE && ENV.MEDBULA_LOCAL_SEM_JANELA === '1'
const PARADO_MS = Number(so('MEDBULA_LOCAL_PARADO_MS', String(10 * 60_000)))
const SEM_USO_MS = Number(so('MEDBULA_LOCAL_SEM_USO_MS', String(3 * 60_000)))
const RETENTAR_MS = Number(so('MEDBULA_LOCAL_RETENTAR_MS', String(5 * 60_000)))
const NOME_EXE = 'med.bula-local.exe'

const LIMITE_AUDIO = 4 * 1024 * 1024
const LIMITE_TEXTO = 200 * 1024
const LIMITE_FILA = 4
const TEMPO_MAXIMO_MS = 10 * 60_000

// ----------------------------------------------------------------- peças
// Versão nova só trocando o endereço e o sha256 aqui (e testando).
const GH_LLAMA = 'https://github.com/ggml-org/llama.cpp/releases/download/b13681'
const GH_WHISPER = 'https://github.com/ggml-org/whisper.cpp/releases/download/b5907'
const HF_GEMMA = 'https://huggingface.co/ggml-org/gemma-4-E2B-it-GGUF/resolve/2a8538c2e2d4687953a86c422c7c623cfd022880'
const HF_GEMMA_E4B = 'https://huggingface.co/ggml-org/gemma-4-E4B-it-GGUF/resolve/8903cb408c7df39cde2ed15fac397e6d7be92951'
const HF_WHISPER = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1'
const PECAS = {
  llama: {
    nome: 'Servidor do modelo de texto (llama.cpp b13681)',
    licenca: 'MIT',
    win32: { url: `${GH_LLAMA}/llama-b13681-bin-win-cpu-x64.zip`, sha256: '786bab26212902096b83a302f2cc6b80e45ebde00129965084f0624902338d33', tamanho: 27768959, pasta: '.', exe: 'llama-server.exe' },
    linux: { url: `${GH_LLAMA}/llama-b13681-bin-ubuntu-x64.tar.gz`, sha256: '1d016eb3f2836426cbc9460136f80ae291d3780bd240757db7f193b89773ed47', tamanho: 24819567, pasta: 'llama-b13681', exe: 'llama-server' },
  },
  whisper: {
    nome: 'Servidor da transcrição (whisper.cpp b5907)',
    licenca: 'MIT',
    win32: { url: `${GH_WHISPER}/whisper-bin-x64.zip`, sha256: 'ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b', tamanho: 9168428, pasta: 'Release', exe: 'whisper-server.exe' },
    linux: { url: `${GH_WHISPER}/whisper-bin-ubuntu-x64.tar.gz`, sha256: 'a6199027fe5b4239c84171d2bca4c0ff44ec86a515494d5a39b237b212d429bd', tamanho: 10413708, pasta: 'whisper-bin-ubuntu-x64', exe: 'whisper-server' },
  },
  gemma: {
    nome: 'Modelo de texto Gemma 4 E2B (Q4_0)',
    licenca: 'Apache-2.0',
    modelo: 'gemma-4-E2B-it-Q4_0',
    // Usa 1,7 GB numa consulta (medido); o resto do arquivo o sistema pode liberar.
    livreGb: 2.5,
    arquivo: { url: `${HF_GEMMA}/gemma-4-E2B-it-Q4_0.gguf`, sha256: '8e30dff3ac4c8434c49a7036fa15564bdbb6044e42bf04550bf1a096ad7e6a52', tamanho: 2841481184 },
  },
  gemmaE4b: {
    nome: 'Modelo de texto Gemma 4 E4B (Q4_0)',
    licenca: 'Apache-2.0',
    modelo: 'gemma-4-E4B-it-Q4_0',
    // Usa 3,2 GB numa consulta (medido). Só em computador com 16 GB.
    livreGb: 4,
    arquivo: { url: `${HF_GEMMA_E4B}/gemma-4-E4B-it-Q4_0.gguf`, sha256: 'a555b900214b477d8880e7832e0b8925e139b0159640036b09fe472b6f2097f2', tamanho: 4590807392 },
  },
  whisperTurbo: {
    nome: 'Transcrição Whisper large-v3-turbo (q5_0)',
    licenca: 'MIT',
    modelo: 'whisper-large-v3-turbo-q5_0',
    livreGb: 1.2,
    arquivo: { url: `${HF_WHISPER}/ggml-large-v3-turbo-q5_0.bin`, sha256: '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2', tamanho: 574041195 },
  },
  whisperSmall: {
    nome: 'Transcrição Whisper small (q8_0)',
    licenca: 'MIT',
    modelo: 'whisper-small-q8_0',
    livreGb: 0.8,
    arquivo: { url: `${HF_WHISPER}/ggml-small-q8_0.bin`, sha256: '49c8fb02b65e6049d5fa6c04f81f53b867b5ec9540406812c643f177317f779f', tamanho: 264464607 },
  },
}
/** Gemma 4 pensa sozinho mesmo com o pensamento desligado: o canal já vai fechado. */
const SEM_PENSAR = '<|channel>thought\n<channel|>'
const HOSTS_DOWNLOAD = [/^github\.com$/, /^objects\.githubusercontent\.com$/, /^release-assets\.githubusercontent\.com$/, /^huggingface\.co$/, /(^|\.)hf\.co$/, /(^|\.)huggingface\.co$/]

/**
 * Perfil do computador: o que dá para rodar bem nele, pela memória total.
 * 16 GB aparecem como 14 a 15,9 GB (o vídeo integrado reserva parte); 8 GB, como 7,6 a 7,9.
 *  - forte (13,5 GB ou mais): SOAP com o Gemma 4 E4B, que erra menos;
 *  - completo (7,5 GB ou mais): SOAP com o Gemma 4 E2B;
 *  - leve: só a transcrição.
 * Com 8 núcleos ou mais (e SOAP), a transcrição é a turbo.
 */
function perfil() {
  const memoriaGb = os.totalmem() / 1024 ** 3
  const nucleos = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length
  // Teste: leve, completo, completo-turbo, forte, forte-turbo.
  const forcado = so('MEDBULA_LOCAL_PERFIL', '')
  const nivel = forcado ? forcado.split('-')[0] : memoriaGb >= 13.5 ? 'forte' : memoriaGb >= 7.5 ? 'completo' : 'leve'
  const completo = nivel !== 'leve'
  const transcricao = (forcado ? forcado.endsWith('-turbo') : nucleos >= 8 && completo) ? 'whisperTurbo' : 'whisperSmall'
  const texto = nivel === 'forte' ? 'gemmaE4b' : completo ? 'gemma' : null
  return { memoriaGb: Math.round(memoriaGb * 10) / 10, nucleos, nivel, completo, transcricao, texto }
}

/** Memória livre agora (no Windows conta também o cache que o sistema libera na hora). */
function memoriaLivreGb() {
  if (TESTE) {
    try {
      const v = Number(fs.readFileSync(path.join(BASE, 'teste-memoria-livre-gb'), 'utf8'))
      if (Number.isFinite(v)) return v
    } catch {}
  }
  return os.freemem() / 1024 ** 3
}
const gbTexto = (v) => (Math.floor(v * 10) / 10).toLocaleString('pt-BR')

// ----------------------------------------------------------------- log
const LOG = () => path.join(BASE, 'agente.log')
function log(evento, dados = {}) {
  try {
    fs.mkdirSync(BASE, { recursive: true })
    const linha = JSON.stringify({ em: new Date().toISOString(), evento, ...dados }) + '\n'
    try {
      if (fs.statSync(LOG()).size > 1024 * 1024) fs.renameSync(LOG(), LOG() + '.1')
    } catch {}
    fs.appendFileSync(LOG(), linha)
  } catch {}
}
/** Erro para o log: só o tipo e a mensagem curta, nunca o corpo do pedido. */
const erroCurto = (e) => ({ erro: String(e?.code || e?.name || 'erro'), mensagem: String(e?.message || e).slice(0, 200) })

// ----------------------------------------------------------------- arquivos
const lerJson = (arquivo, padrao) => {
  try {
    return JSON.parse(fs.readFileSync(arquivo, 'utf8'))
  } catch {
    return padrao
  }
}
const gravarJson = (arquivo, valor) => {
  fs.mkdirSync(path.dirname(arquivo), { recursive: true })
  const tmp = `${arquivo}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(valor, null, 1))
  fs.renameSync(tmp, arquivo)
}
async function sha256Arquivo(arquivo) {
  const h = crypto.createHash('sha256')
  await pipeline(fs.createReadStream(arquivo), new Transform({ transform(c, _e, cb) { h.update(c); cb() } }))
  return h.digest('hex')
}
async function arquivosDe(pasta, base = pasta) {
  const saida = []
  for (const e of await fsp.readdir(pasta, { withFileTypes: true })) {
    const p = path.join(pasta, e.name)
    if (e.isDirectory()) saida.push(...(await arquivosDe(p, base)))
    else if (e.isFile()) saida.push(path.relative(base, p).split(path.sep).join('/'))
  }
  return saida.sort()
}

/** ZIP sem biblioteca (os do llama.cpp e do whisper.cpp: sem ZIP64, deflate ou guardado). */
function extrairZip(arquivo, destino) {
  const b = fs.readFileSync(arquivo)
  let fim = -1
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) if (b.readUInt32LE(i) === 0x06054b50) { fim = i; break }
  if (fim < 0) throw new Error('zip sem diretório central')
  const total = b.readUInt16LE(fim + 10)
  let p = b.readUInt32LE(fim + 16)
  const raiz = path.resolve(destino)
  for (let n = 0; n < total; n++) {
    if (b.readUInt32LE(p) !== 0x02014b50) throw new Error('zip corrompido')
    const metodo = b.readUInt16LE(p + 10)
    const comprimido = b.readUInt32LE(p + 20)
    const tamanho = b.readUInt32LE(p + 24)
    const nomeLen = b.readUInt16LE(p + 28)
    const extraLen = b.readUInt16LE(p + 30)
    const comentLen = b.readUInt16LE(p + 32)
    const local = b.readUInt32LE(p + 42)
    const nome = b.toString('utf8', p + 46, p + 46 + nomeLen).replace(/\\/g, '/')
    p += 46 + nomeLen + extraLen + comentLen
    if (comprimido === 0xffffffff || tamanho === 0xffffffff) throw new Error('zip64 não suportado')
    const alvo = path.resolve(raiz, nome)
    if (!alvo.startsWith(raiz + path.sep) && alvo !== raiz) throw new Error('caminho fora da pasta no zip')
    if (nome.endsWith('/')) {
      fs.mkdirSync(alvo, { recursive: true })
      continue
    }
    if (b.readUInt32LE(local) !== 0x04034b50) throw new Error('zip corrompido')
    const inicio = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28)
    const dados = b.subarray(inicio, inicio + comprimido)
    const conteudo = metodo === 0 ? dados : metodo === 8 ? zlib.inflateRawSync(dados) : null
    if (!conteudo || conteudo.length !== tamanho) throw new Error(`zip: método ${metodo} ou tamanho inesperado`)
    fs.mkdirSync(path.dirname(alvo), { recursive: true })
    fs.writeFileSync(alvo, conteudo)
  }
}

// ----------------------------------------------------------------- download
const estado = { pecas: {}, erro: null, baixando: false }
const INSTALADO = () => path.join(BASE, 'ia', 'instalado.json')

function enderecoDe(url) {
  if (!ESPELHO) return url
  const u = new URL(url)
  return `${ESPELHO.replace(/\/$/, '')}/${path.posix.basename(u.pathname)}`
}
function hostPermitido(u) {
  if (ESPELHO && u.origin === new URL(ESPELHO).origin) return true
  return u.protocol === 'https:' && HOSTS_DOWNLOAD.some((re) => re.test(u.hostname))
}

async function baixar(id, fonte, destino) {
  const parcial = `${destino}.parcial`
  fs.mkdirSync(path.dirname(destino), { recursive: true })
  const h = crypto.createHash('sha256')
  let feito = 0
  try {
    feito = fs.statSync(parcial).size
    if (feito > fonte.tamanho) {
      fs.rmSync(parcial)
      feito = 0
    } else if (feito > 0) await pipeline(fs.createReadStream(parcial), new Transform({ transform(c, _e, cb) { h.update(c); cb() } }))
  } catch {
    feito = 0
  }
  const marcar = (extra) => (estado.pecas[id] = { ...estado.pecas[id], estado: 'baixando', feito, total: fonte.tamanho, ...extra })
  marcar({})
  if (feito < fonte.tamanho) {
    let url = new URL(enderecoDe(fonte.url))
    let res
    for (let saltos = 0; ; saltos++) {
      if (!hostPermitido(url)) throw new Error(`endereço de download fora da lista: ${url.hostname}`)
      res = await fetch(url, { redirect: 'manual', headers: feito ? { range: `bytes=${feito}-` } : {}, signal: AbortSignal.timeout(60 * 60_000) })
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        if (saltos >= 6) throw new Error('redirecionamentos demais no download')
        url = new URL(res.headers.get('location'), url)
        continue
      }
      break
    }
    if (feito && res.status === 200) {
      // O servidor não continuou de onde parou: recomeça do zero.
      await res.body?.cancel().catch(() => undefined)
      fs.rmSync(parcial, { force: true })
      return baixar(id, fonte, destino)
    }
    if (!(res.status === 200 || res.status === 206)) throw new Error(`download respondeu ${res.status}`)
    const saida = fs.createWriteStream(parcial, { flags: feito ? 'a' : 'w' })
    await pipeline(
      Readable.fromWeb(res.body),
      new Transform({
        transform(c, _e, cb) {
          h.update(c)
          feito += c.length
          marcar({})
          if (feito > fonte.tamanho) return cb(new Error('download maior que o esperado'))
          cb(null, c)
        },
      }),
      saida
    )
  }
  estado.pecas[id] = { ...estado.pecas[id], estado: 'conferindo', feito, total: fonte.tamanho }
  const soma = h.digest('hex')
  if (feito !== fonte.tamanho || soma !== fonte.sha256) {
    fs.rmSync(parcial, { force: true })
    throw new Error('arquivo baixado não confere com o sha256 fixado')
  }
  fs.renameSync(parcial, destino)
}

async function extrairPacote(id, arquivo, fonte) {
  const pasta = path.join(BASE, 'ia', id)
  await fsp.rm(pasta, { recursive: true, force: true })
  fs.mkdirSync(pasta, { recursive: true })
  if (arquivo.endsWith('.zip')) extrairZip(arquivo, pasta)
  else await new Promise((ok, falha) => execFile('tar', ['-xzf', arquivo, '-C', pasta], (e) => (e ? falha(e) : ok())))
  const exe = path.join(pasta, fonte.pasta, fonte.exe)
  if (!fs.existsSync(exe)) throw new Error(`${fonte.exe} não veio no pacote`)
  if (!WINDOWS) fs.chmodSync(exe, 0o755)
  const somas = {}
  for (const rel of await arquivosDe(pasta)) somas[rel] = await sha256Arquivo(path.join(pasta, rel))
  return { pasta, exe: path.posix.join(fonte.pasta, fonte.exe), somas }
}

/**
 * Modelo que cada motor carrega agora: o da faixa, ou o menor que já está aqui
 * enquanto o da faixa baixa (o E2B no computador de 16 GB que veio da 1.0; o
 * small enquanto o turbo baixa). Só lê o instalado.json.
 */
function idDoModelo(motor) {
  const p = perfil()
  const instalado = lerJson(INSTALADO(), {})
  if (motor === 'transcricao') return instalado[p.transcricao] || !instalado.whisperSmall ? p.transcricao : 'whisperSmall'
  if (!p.texto) return null
  return instalado[p.texto] || !(p.texto === 'gemmaE4b' && instalado.gemma) ? p.texto : 'gemma'
}

function pecasNecessarias() {
  const p = perfil()
  return ['whisper', p.transcricao, ...(p.texto ? ['llama', p.texto] : [])]
}

async function prepararPecas() {
  if (estado.baixando) return
  estado.baixando = true
  estado.erro = null
  const instalado = lerJson(INSTALADO(), {})
  try {
    const faltam = pecasNecessarias().filter((id) => !instalado[id])
    // Espaço: o que falta baixar mais 1 GB de folga.
    const precisa = faltam.reduce((s, id) => s + (PECAS[id].arquivo ?? PECAS[id][process.platform]).tamanho * (PECAS[id].arquivo ? 1 : 3), 0)
    if (precisa) {
      fs.mkdirSync(path.join(BASE, 'ia'), { recursive: true })
      try {
        const st = await fsp.statfs(path.join(BASE, 'ia'))
        const livre = st.bavail * st.bsize
        if (livre < precisa + 1024 ** 3) {
          estado.erro = `Falta espaço no disco: a IA precisa de ${((precisa + 1024 ** 3) / 1024 ** 3).toFixed(1)} GB livres e há ${(livre / 1024 ** 3).toFixed(1)} GB.`
          log('disco_cheio', { livreGb: +(livre / 1024 ** 3).toFixed(1) })
          return
        }
      } catch {}
    }
    for (const id of pecasNecessarias()) {
      const peca = PECAS[id]
      if (instalado[id]) {
        estado.pecas[id] = { estado: 'pronta', feito: 1, total: 1 }
        continue
      }
      const fonte = peca.arquivo ?? peca[process.platform]
      if (!fonte) throw new Error(`peça ${id} sem versão para ${process.platform}`)
      const t0 = Date.now()
      const destino = path.join(BASE, 'ia', 'baixado', path.posix.basename(new URL(fonte.url).pathname))
      try {
        if (!(fs.existsSync(destino) && fs.statSync(destino).size === fonte.tamanho && (await sha256Arquivo(destino)) === fonte.sha256)) {
          await baixar(id, fonte, destino)
        }
        if (peca.arquivo) {
          const final = path.join(BASE, 'ia', 'modelos', path.basename(destino))
          fs.mkdirSync(path.dirname(final), { recursive: true })
          fs.renameSync(destino, final)
          instalado[id] = { arquivo: final, sha256: fonte.sha256 }
        } else {
          instalado[id] = await extrairPacote(id, destino, fonte)
          fs.rmSync(destino, { force: true })
        }
        gravarJson(INSTALADO(), instalado)
        estado.pecas[id] = { estado: 'pronta', feito: fonte.tamanho, total: fonte.tamanho }
        log('peca_pronta', { id, segundos: Math.round((Date.now() - t0) / 1000) })
      } catch (e) {
        estado.pecas[id] = { ...estado.pecas[id], estado: 'erro', erro: String(e?.message || e).slice(0, 200) }
        log('peca_falhou', { id, ...erroCurto(e) })
        throw e
      }
    }
    limparModelosSemUso(instalado)
  } catch (e) {
    estado.erro ??= 'Não deu para baixar a IA agora. Ela tenta de novo sozinha.'
    setTimeout(() => void prepararPecas(), RETENTAR_MS).unref()
  } finally {
    estado.baixando = false
  }
}

/**
 * Modelo baixado que este computador não usa mais (a faixa mudou, ou o turbo
 * substituiu o small) sai do disco. Só depois de tudo o que ele precisa estar
 * pronto, e nunca o que está carregado agora; o que não apagar tenta na próxima.
 */
function limparModelosSemUso(instalado) {
  const usa = new Set(pecasNecessarias())
  const carregados = new Set([transcricao, texto].filter((m) => m.proc && m.modelo).map((m) => m.modelo))
  let mudou = false
  for (const [id, i] of Object.entries(instalado)) {
    if (usa.has(id) || !PECAS[id]?.arquivo || !i?.arquivo || carregados.has(PECAS[id].modelo)) continue
    try {
      fs.rmSync(i.arquivo, { force: true })
      fs.rmSync(`${i.arquivo}.conferido`, { force: true })
      delete instalado[id]
      mudou = true
      log('modelo_removido', { id })
    } catch (e) {
      log('modelo_nao_removido', { id, ...erroCurto(e) })
    }
  }
  if (mudou) gravarJson(INSTALADO(), instalado)
}

/** A peça está instalada e os arquivos continuam os mesmos da extração. */
async function conferirPeca(id) {
  const i = lerJson(INSTALADO(), {})[id]
  if (!i) return null
  if (i.arquivo) {
    if (!fs.existsSync(i.arquivo)) return null
    const st = fs.statSync(i.arquivo)
    // Modelo de GB: confere o tamanho a cada uso e o sha256 uma vez por dia.
    const marca = `${i.arquivo}.conferido`
    const fonte = PECAS[id].arquivo
    if (st.size !== fonte.tamanho) return null
    const dia = new Date().toISOString().slice(0, 10)
    if (lerJson(marca, {}).dia !== dia) {
      if ((await sha256Arquivo(i.arquivo)) !== fonte.sha256) return null
      gravarJson(marca, { dia })
    }
    return i
  }
  for (const [rel, soma] of Object.entries(i.somas ?? {})) {
    const p = path.join(i.pasta, rel)
    if (!fs.existsSync(p) || (await sha256Arquivo(p)) !== soma) {
      log('peca_alterada', { id, arquivo: rel })
      return null
    }
  }
  return i
}

// ----------------------------------------------------------------- motores
function portaLivre() {
  return new Promise((ok, falha) => {
    const s = net.createServer()
    s.unref()
    s.on('error', falha)
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port
      s.close(() => ok(p))
    })
  })
}
function ambienteLimpo() {
  // Nada do ambiente do computador muda o comportamento dos servidores (LLAMA_ARG_*, HF_*...).
  const e = {}
  for (const k of ['SystemRoot', 'SYSTEMROOT', 'windir', 'TEMP', 'TMP', 'PATH', 'Path', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'LD_LIBRARY_PATH', 'HOME']) if (ENV[k]) e[k] = ENV[k]
  return e
}
const esperar = (ms) => new Promise((r) => setTimeout(r, ms))

class Motor {
  constructor(nome, comando, pronto) {
    this.nome = nome
    this.comando = comando
    this.pronto = pronto
    /** Memória livre que o modelo deste motor pede para carregar (sem ler o arquivo). */
    this.precisaGb = () => PECAS[idDoModelo(nome)]?.livreGb ?? 0
    this.proc = null
    this.porta = 0
    this.chave = ''
    this.ligando = null
    this.ultimoUso = 0
    this.fila = Promise.resolve()
    this.esperando = 0
    this.quedas = []
    this.modelo = null
    /** Última recusa por falta de memória livre (some quando liga). */
    this.semMemoria = null
    setInterval(() => {
      if (this.proc && !this.esperando && Date.now() - this.ultimoUso > PARADO_MS) this.desligar('parado')
    }, 30_000).unref()
  }
  get ligado() {
    return !!this.proc && !this.ligando
  }
  async ligar() {
    if (this.proc && !this.ligando) return
    if (this.ligando) return this.ligando
    this.ligando = (async () => {
      const t0 = Date.now()
      this.quedas = this.quedas.filter((t) => Date.now() - t < 10 * 60_000)
      if (this.quedas.length >= 3) throw Object.assign(new Error(`${this.nome} caiu 3 vezes em 10 minutos`), { status: 503 })
      // Carregar sem memória livre trava o computador no meio da consulta: espera.
      const precisa = this.precisaGb()
      const livre = memoriaLivreGb()
      if (livre < precisa) {
        this.semMemoria = { precisaGb: precisa, livreGb: Math.floor(livre * 10) / 10, em: new Date().toISOString() }
        log('sem_memoria', { motor: this.nome, modelo: PECAS[idDoModelo(this.nome)]?.modelo ?? null, ...this.semMemoria })
        const tarefa = this.nome === 'texto' ? 'organizar o SOAP' : 'transcrever a escuta'
        throw Object.assign(new Error(`Falta memória livre para a IA deste computador ${tarefa}: ela precisa de ${gbTexto(precisa)} GB livres e há ${gbTexto(livre)} GB. Feche alguns programas e tente de novo.`), { status: 503, codigo: 'SEM_MEMORIA' })
      }
      this.semMemoria = null
      const c = await this.comando()
      if (!c) throw Object.assign(new Error(`${this.nome}: peças não prontas`), { status: 503, codigo: 'NAO_PRONTA' })
      this.porta = await portaLivre()
      this.chave = crypto.randomBytes(24).toString('base64url')
      this.modelo = c.modelo
      const proc = spawn(c.exe, c.args(this.porta, this.chave), { cwd: path.dirname(c.exe), env: ambienteLimpo(), stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
      this.proc = proc
      let saida = ''
      const coletar = (d) => {
        if (saida.length < 4000) saida += d.toString('utf8')
      }
      proc.stderr.on('data', coletar)
      proc.on('exit', (codigo) => {
        if (this.proc === proc) {
          this.proc = null
          if (!this.desligando) {
            this.quedas.push(Date.now())
            log('motor_caiu', { motor: this.nome, codigo })
          }
        }
      })
      proc.on('error', (e) => log('motor_erro', { motor: this.nome, ...erroCurto(e) }))
      const limite = Date.now() + 180_000
      while (Date.now() < limite) {
        if (this.proc !== proc) {
          // Só as primeiras linhas, de antes de qualquer pedido: carga do modelo, nunca conteúdo.
          log('motor_nao_subiu', { motor: this.nome, saida: saida.slice(-600) })
          throw Object.assign(new Error(`${this.nome} não subiu`), { status: 503 })
        }
        if (await this.pronto(this.porta).catch(() => false)) {
          // Daqui em diante a saída é descartada: pode ter conteúdo.
          proc.stderr.off('data', coletar)
          proc.stderr.resume()
          log('motor_ligado', { motor: this.nome, modelo: this.modelo, segundos: Math.round((Date.now() - t0) / 1000) })
          // Carregado de antemão (preparar) conta como uso: senão desligava em 30 s, antes da escuta precisar.
          this.ultimoUso = Date.now()
          return
        }
        await esperar(300)
      }
      this.desligar('demorou')
      throw Object.assign(new Error(`${this.nome} demorou demais para subir`), { status: 503 })
    })()
    try {
      await this.ligando
    } finally {
      this.ligando = null
    }
  }
  desligar(motivo) {
    const p = this.proc
    if (!p) return
    this.desligando = true
    this.proc = null
    try {
      if (WINDOWS) execFile('taskkill', ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true }, () => {})
      else p.kill('SIGTERM')
    } catch {}
    this.desligando = false
    log('motor_desligado', { motor: this.nome, motivo })
  }
  /** Uma tarefa por vez; até LIMITE_FILA esperando. */
  usar(fn) {
    if (this.esperando >= LIMITE_FILA) return Promise.reject(Object.assign(new Error('fila cheia'), { status: 503, codigo: 'OCUPADA' }))
    this.esperando++
    const vez = this.fila.then(async () => {
      try {
        await this.ligar()
        this.ultimoUso = Date.now()
        return await fn(this.porta, this.chave)
      } finally {
        this.ultimoUso = Date.now()
        this.esperando--
      }
    })
    this.fila = vez.catch(() => undefined)
    return vez
  }
}

const threads = () => Math.max(2, Math.min(8, Math.floor(perfil().nucleos / 2) || 2))

const transcricao = new Motor(
  'transcricao',
  async () => {
    const p = perfil()
    const servidor = await conferirPeca('whisper')
    const modelo = (await conferirPeca(p.transcricao)) ?? (p.transcricao !== 'whisperSmall' ? await conferirPeca('whisperSmall') : null)
    if (!servidor || !modelo) return null
    const id = Object.keys(PECAS).find((k) => PECAS[k].arquivo?.sha256 === modelo.sha256)
    return {
      exe: path.join(servidor.pasta, servidor.exe),
      modelo: PECAS[id].modelo,
      args: (porta) => ['-m', modelo.arquivo, '--host', '127.0.0.1', '--port', String(porta), '-l', 'pt', '-t', String(threads()), '-nt'],
    }
  },
  (porta) =>
    new Promise((ok) => {
      const s = net.connect(porta, '127.0.0.1', () => {
        s.destroy()
        ok(true)
      })
      s.on('error', () => ok(false))
    })
)

const texto = new Motor(
  'texto',
  async () => {
    const id = idDoModelo('texto')
    if (!id) return null
    const servidor = await conferirPeca('llama')
    const modelo = await conferirPeca(id)
    if (!servidor || !modelo) return null
    return {
      exe: path.join(servidor.pasta, servidor.exe),
      modelo: PECAS[id].modelo,
      args: (porta, chave) => [
        '-m', modelo.arquivo, '--host', '127.0.0.1', '--port', String(porta), '--api-key', chave,
        '-c', '16384', '-np', '1', '-t', String(Math.max(2, Math.min(8, perfil().nucleos - 1))),
        '--no-webui', '--no-slots', '--offline', '--log-disable', '--cache-ram', '256', '--reasoning', 'off',
      ],
    }
  },
  async (porta) => (await fetch(`http://127.0.0.1:${porta}/health`, { signal: AbortSignal.timeout(2000) })).status === 200
)

// Falas que o Whisper inventa em silêncio ou ruído.
const ALUCINACOES = [/^legendas? (pela|por) comunidade amara\.org\.?$/i, /^obrigad[oa]( por assistir)?\.?$/i, /^tchau\.?$/i, /^\[?(m[úu]sica|aplausos|risos|sil[êe]ncio)\]?\.?$/i, /^[.…,\s]*$/, /^legendas? .*$/i, /^inscreva-se no canal\.?$/i]

async function transcrever(wav, dica) {
  if (wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') {
    throw Object.assign(new Error('o áudio precisa ser WAV'), { status: 415 })
  }
  return transcricao.usar(async (porta) => {
    const t0 = Date.now()
    const form = new FormData()
    form.append('file', new Blob([wav], { type: 'audio/wav' }), 'trecho.wav')
    form.append('temperature', '0.0')
    form.append('response_format', 'json')
    form.append('language', 'pt')
    if (dica) form.append('prompt', dica.slice(0, 900))
    const r = await fetch(`http://127.0.0.1:${porta}/inference`, { method: 'POST', body: form, signal: AbortSignal.timeout(TEMPO_MAXIMO_MS) })
    if (!r.ok) throw Object.assign(new Error(`transcrição respondeu ${r.status}`), { status: 502 })
    const j = await r.json()
    const partes = String(j?.text ?? '')
      .replace(/\s+/g, ' ')
      .trim()
    const limpo = ALUCINACOES.some((re) => re.test(partes)) ? '' : partes
    return { texto: limpo, ms: Date.now() - t0, modelo: transcricao.modelo }
  })
}

async function gerar(pedido) {
  return texto.usar(async (porta, chave) => {
    const t0 = Date.now()
    const h = { 'content-type': 'application/json', authorization: `Bearer ${chave}` }
    const tpl = await fetch(`http://127.0.0.1:${porta}/apply-template`, {
      method: 'POST',
      headers: h,
      body: JSON.stringify({ messages: [{ role: 'system', content: pedido.sistema }, { role: 'user', content: pedido.usuario }] }),
      signal: AbortSignal.timeout(60_000),
    })
    if (!tpl.ok) throw Object.assign(new Error(`modelo respondeu ${tpl.status}`), { status: 502 })
    const { prompt } = await tpl.json()
    const r = await fetch(`http://127.0.0.1:${porta}/completion`, {
      method: 'POST',
      headers: h,
      body: JSON.stringify({ prompt: prompt + SEM_PENSAR, json_schema: pedido.esquema, n_predict: Math.min(2500, Math.max(64, Number(pedido.maxTokens) || 1500)), temperature: 0.2, cache_prompt: true }),
      signal: AbortSignal.timeout(TEMPO_MAXIMO_MS),
    })
    if (r.status === 400) {
      const e = await r.json().catch(() => ({}))
      if (/context|exceed|too long/i.test(JSON.stringify(e))) throw Object.assign(new Error('texto grande demais para a IA deste computador'), { status: 413, codigo: 'GRANDE_DEMAIS' })
    }
    if (!r.ok) throw Object.assign(new Error(`modelo respondeu ${r.status}`), { status: 502 })
    const j = await r.json()
    let dados
    try {
      dados = JSON.parse(String(j?.content ?? ''))
    } catch {
      throw Object.assign(new Error('o modelo respondeu fora do formato'), { status: 502, codigo: 'FORA_DO_FORMATO' })
    }
    if (!dados || typeof dados !== 'object' || Array.isArray(dados)) throw Object.assign(new Error('o modelo respondeu fora do formato'), { status: 502, codigo: 'FORA_DO_FORMATO' })
    return { dados, modelo: texto.modelo, tokensEntrada: j.tokens_evaluated ?? null, tokensSaida: j.tokens_predicted ?? null, ms: Date.now() - t0 }
  })
}

// ----------------------------------------------------------------- HTTP
const CONFIG = () => path.join(BASE, 'agente.json')
let token = ''
let porta = 0
let ultimaChamada = Date.now()

function lerCorpo(req, limite) {
  return new Promise((ok, falha) => {
    const partes = []
    let n = 0
    req.on('data', (c) => {
      n += c.length
      if (n > limite) {
        falha(Object.assign(new Error('pedido grande demais'), { status: 413 }))
        req.destroy()
        return
      }
      partes.push(c)
    })
    req.on('end', () => ok(Buffer.concat(partes)))
    req.on('error', falha)
  })
}
function tokenOk(req) {
  const m = /^Bearer (\S+)$/.exec(String(req.headers.authorization ?? ''))
  if (!m) return false
  const a = Buffer.from(m[1])
  const b = Buffer.from(token)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

function estadoPublico() {
  const p = perfil()
  const instalado = lerJson(INSTALADO(), {})
  const pecas = pecasNecessarias().map((id) => {
    const e = estado.pecas[id] ?? (instalado[id] ? { estado: 'pronta' } : { estado: 'falta' })
    const total = (PECAS[id].arquivo ?? PECAS[id][process.platform])?.tamanho ?? 0
    return { id, nome: PECAS[id].nome, licenca: PECAS[id].licenca, estado: e.estado, feito: e.estado === 'pronta' ? total : (e.feito ?? 0), total, erro: e.erro ?? null }
  })
  const pronta = (ids) => ids.every((id) => instalado[id])
  // Modelo de texto que roda agora: o da faixa, ou o E2B enquanto o E4B baixa.
  const idTexto = idDoModelo('texto')
  return {
    app: 'med.bula-local',
    versao: VERSAO,
    maquina: { memoriaGb: p.memoriaGb, memoriaLivreGb: Math.floor(memoriaLivreGb() * 10) / 10, nucleos: p.nucleos, sistema: process.platform },
    perfil: p.nivel,
    pecas,
    erro: estado.erro,
    transcricao: {
      pronta: pronta(['whisper']) && (pronta([p.transcricao]) || pronta(['whisperSmall'])),
      ligada: transcricao.ligado,
      modelo: transcricao.modelo ?? PECAS[p.transcricao].modelo,
      semMemoria: transcricao.ligado ? null : transcricao.semMemoria,
    },
    texto: {
      pronta: !!idTexto && pronta(['llama', idTexto]),
      ligada: texto.ligado,
      modelo: texto.ligado ? texto.modelo : idTexto ? PECAS[idTexto].modelo : null,
      // O modelo da faixa (o E4B no computador forte), mesmo antes de baixar.
      modeloDaFaixa: p.texto ? PECAS[p.texto].modelo : null,
      semMemoria: texto.ligado ? null : texto.semMemoria,
    },
  }
}

function responder(res, status, corpo, origem) {
  const h = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
  if (origem) Object.assign(h, { 'access-control-allow-origin': origem, vary: 'Origin' })
  res.writeHead(status, h)
  res.end(JSON.stringify(corpo))
}

async function atender(req, res) {
  const origem = req.headers.origin
  // Contra DNS rebinding: só o endereço do próprio serviço.
  if (![`127.0.0.1:${porta}`, `localhost:${porta}`].includes(String(req.headers.host ?? ''))) return responder(res, 421, { erro: 'Host inválido' })
  if (origem && !ORIGENS.has(origem)) return responder(res, 403, { erro: 'Origem não permitida' })
  const cors = origem && ORIGENS.has(origem) ? origem : null
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${porta}`)

  if (req.method === 'OPTIONS') {
    if (!cors) return responder(res, 403, { erro: 'Origem não permitida' })
    res.writeHead(204, {
      'access-control-allow-origin': cors,
      'access-control-allow-methods': 'GET, POST',
      'access-control-allow-headers': 'authorization, content-type, x-dica',
      'access-control-allow-private-network': 'true',
      'access-control-max-age': '600',
      vary: 'Origin',
    })
    return res.end()
  }
  // Para a segunda cópia do programa achar a primeira. Sem dado nenhum.
  if (req.method === 'GET' && url.pathname === '/v1/ping') return responder(res, 200, { app: 'med.bula-local', versao: VERSAO }, cors)
  if (!tokenOk(req)) return responder(res, 401, { erro: 'Token inválido' }, cors)
  ultimaChamada = Date.now()

  try {
    if (req.method === 'GET' && url.pathname === '/v1/estado') return responder(res, 200, estadoPublico(), cors)
    if (req.method === 'POST' && url.pathname === '/v1/preparar') {
      const quer = url.searchParams.get('motores') ?? 'transcricao,texto'
      const e = estadoPublico()
      if (quer.includes('transcricao') && e.transcricao.pronta) transcricao.ligar().catch((er) => log('preparar_falhou', { motor: 'transcricao', ...erroCurto(er) }))
      if (quer.includes('texto') && e.texto.pronta) texto.ligar().catch((er) => log('preparar_falhou', { motor: 'texto', ...erroCurto(er) }))
      return responder(res, 202, estadoPublico(), cors)
    }
    if (req.method === 'POST' && url.pathname === '/v1/transcrever') {
      const wav = await lerCorpo(req, LIMITE_AUDIO)
      let dica = ''
      try {
        dica = req.headers['x-dica'] ? Buffer.from(String(req.headers['x-dica']), 'base64url').toString('utf8') : ''
      } catch {}
      const r = await transcrever(wav, dica)
      log('transcreveu', { ms: r.ms, kb: Math.round(wav.length / 1024) })
      return responder(res, 200, r, cors)
    }
    if (req.method === 'POST' && url.pathname === '/v1/gerar') {
      const corpo = JSON.parse((await lerCorpo(req, LIMITE_TEXTO)).toString('utf8'))
      if (typeof corpo?.sistema !== 'string' || typeof corpo?.usuario !== 'string' || !corpo?.esquema || typeof corpo.esquema !== 'object') {
        return responder(res, 422, { erro: 'Pedido inválido' }, cors)
      }
      if (JSON.stringify(corpo.esquema).length > 20_000) return responder(res, 413, { erro: 'Formato grande demais' }, cors)
      const r = await gerar(corpo)
      log('gerou', { tarefa: String(corpo.nome ?? '').replace(/[^\w]/g, '').slice(0, 40), ms: r.ms, entrada: r.tokensEntrada, saida: r.tokensSaida })
      return responder(res, 200, r, cors)
    }
    if (req.method === 'POST' && url.pathname === '/v1/abrir') {
      abrirJanela(url.searchParams.get('caminho'))
      return responder(res, 200, { ok: true }, cors)
    }
    if (req.method === 'POST' && url.pathname === '/v1/sair') {
      responder(res, 200, { ok: true }, cors)
      setTimeout(() => sair(0), 100)
      return
    }
    return responder(res, 404, { erro: 'Não existe' }, cors)
  } catch (e) {
    const status = Number(e?.status) || (e instanceof SyntaxError ? 400 : 500)
    log('pedido_falhou', { rota: url.pathname, status, ...erroCurto(e) })
    return responder(res, status, { erro: status === 500 ? 'Erro no serviço local' : String(e?.message ?? 'erro').slice(0, 200), codigo: e?.codigo ?? null }, cors)
  }
}

async function outroRodando() {
  const cfg = lerJson(CONFIG(), null)
  if (!cfg?.porta || !cfg?.token) return null
  try {
    const r = await fetch(`http://127.0.0.1:${cfg.porta}/v1/estado`, { headers: { authorization: `Bearer ${cfg.token}` }, signal: AbortSignal.timeout(2000) })
    if (r.ok && (await r.json()).app === 'med.bula-local') return cfg
  } catch {}
  return null
}

function ouvir() {
  return new Promise((ok, falha) => {
    const servidor = http.createServer((req, res) => {
      atender(req, res).catch(() => {
        try {
          responder(res, 500, { erro: 'Erro no serviço local' })
        } catch {}
      })
    })
    servidor.requestTimeout = TEMPO_MAXIMO_MS + 30_000
    let i = 0
    const tentar = () => {
      servidor.once('error', (e) => {
        if (e.code === 'EADDRINUSE' && ++i < PORTAS.length) return tentar()
        falha(e)
      })
      servidor.listen(PORTAS[i], '127.0.0.1', () => ok(PORTAS[i]))
    }
    tentar()
  })
}

// ----------------------------------------------------------------- janela
/** Processos do navegador que este serviço abriu e que continuam vivos. */
const navegadores = new Set()
function acharNavegador() {
  if (!WINDOWS) return null
  const bases = [ENV['ProgramFiles(x86)'], ENV.ProgramFiles, ENV.LOCALAPPDATA].filter(Boolean)
  for (const rel of [['Microsoft', 'Edge', 'Application', 'msedge.exe'], ['Google', 'Chrome', 'Application', 'chrome.exe']]) {
    for (const b of bases) {
      const p = path.join(b, ...rel)
      if (fs.existsSync(p)) return p
    }
  }
  return null
}
function enderecoDaJanela(caminho) {
  const c = typeof caminho === 'string' && /^\/[\w\-/]*$/.test(caminho) ? caminho : '/inicio'
  return `${APP}${c}#medbula-local=${porta}.${token}`
}
function abrirJanela(caminho) {
  const url = enderecoDaJanela(caminho)
  if (SEM_JANELA) {
    gravarJson(path.join(BASE, 'janela.json'), { url, em: new Date().toISOString() })
    return
  }
  const exe = acharNavegador()
  if (exe) {
    const p = spawn(exe, [`--app=${url}`, `--user-data-dir=${path.join(BASE, 'navegador')}`, '--no-first-run', '--no-default-browser-check'], { detached: false, stdio: 'ignore', windowsHide: false })
    const inicio = Date.now()
    navegadores.add(p)
    p.on('exit', () => {
      // Saiu na hora: entregou a janela ao navegador deste perfil que já estava aberto.
      navegadores.delete(p)
      ultimaChamada = Date.now()
      log('janela_fechada', { segundos: Math.round((Date.now() - inicio) / 1000) })
    })
    log('janela_aberta', { navegador: path.basename(exe) })
  } else if (WINDOWS) {
    // Sem Edge nem Chrome: o navegador padrão (sem janela própria).
    spawn('explorer.exe', [url], { detached: true, stdio: 'ignore' }).unref()
    log('janela_aberta', { navegador: 'padrao' })
  } else {
    spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref()
  }
}

// ----------------------------------------------------------------- Windows: instalar e desinstalar
const ICONE_ICO = '__ICONE_ICO_BASE64__'
const CHAVE_APPS = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\med.bula'

function powershell(script) {
  return new Promise((ok) => {
    const codificado = Buffer.from(script, 'utf16le').toString('base64')
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', codificado], { windowsHide: true, timeout: 60_000 }, (e, saida) =>
      ok({ ok: !e, saida: String(saida ?? '').trim() })
    )
  })
}
const ps = (s) => `'${String(s).replace(/'/g, "''")}'`

async function mensagem(textoMsg, pergunta = false) {
  if (!WINDOWS) return true
  const r = await powershell(
    `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.MessageBox]::Show(${ps(textoMsg)}, 'med.bula', '${pergunta ? 'YesNo' : 'OK'}', '${pergunta ? 'Warning' : 'Information'}')`
  )
  return !pergunta || r.saida === 'Yes'
}

async function instalarNoWindows() {
  const destino = path.join(BASE, NOME_EXE)
  if (path.resolve(process.execPath).toLowerCase() === path.resolve(destino).toLowerCase()) return false
  fs.mkdirSync(BASE, { recursive: true })
  const outro = await outroRodando()
  if (outro) {
    await fetch(`http://127.0.0.1:${outro.porta}/v1/sair`, { method: 'POST', headers: { authorization: `Bearer ${outro.token}` } }).catch(() => null)
    await esperar(1500)
  }
  fs.copyFileSync(process.execPath, destino)
  // O médico já aceitou rodar o arquivo baixado: a cópia instalada não pede de novo.
  try {
    fs.rmSync(`${destino}:Zone.Identifier`, { force: true })
  } catch {}
  const icone = path.join(BASE, 'med.bula.ico')
  if (!ICONE_ICO.startsWith('__')) fs.writeFileSync(icone, Buffer.from(ICONE_ICO, 'base64'))
  const tamanhoKb = Math.round(fs.statSync(destino).size / 1024)
  const r = await powershell(`
$ws = New-Object -ComObject WScript.Shell
foreach ($pasta in @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Desktop'))) {
  $l = $ws.CreateShortcut((Join-Path $pasta 'med.bula.lnk'))
  $l.TargetPath = ${ps(destino)}
  $l.WorkingDirectory = ${ps(BASE)}
  $l.IconLocation = ${ps(icone)}
  $l.Description = 'med.bula, com a IA deste computador'
  $l.Save()
}
New-Item -Path ${ps(CHAVE_APPS)} -Force | Out-Null
Set-ItemProperty -Path ${ps(CHAVE_APPS)} -Name DisplayName -Value 'med.bula'
Set-ItemProperty -Path ${ps(CHAVE_APPS)} -Name DisplayVersion -Value ${ps(VERSAO)}
Set-ItemProperty -Path ${ps(CHAVE_APPS)} -Name Publisher -Value 'med.bula'
Set-ItemProperty -Path ${ps(CHAVE_APPS)} -Name DisplayIcon -Value ${ps(icone)}
Set-ItemProperty -Path ${ps(CHAVE_APPS)} -Name InstallLocation -Value ${ps(BASE)}
Set-ItemProperty -Path ${ps(CHAVE_APPS)} -Name UninstallString -Value ${ps(`"${destino}" --desinstalar`)}
Set-ItemProperty -Path ${ps(CHAVE_APPS)} -Name EstimatedSize -Value ${tamanhoKb} -Type DWord
Set-ItemProperty -Path ${ps(CHAVE_APPS)} -Name NoModify -Value 1 -Type DWord
Set-ItemProperty -Path ${ps(CHAVE_APPS)} -Name NoRepair -Value 1 -Type DWord
`)
  log('instalado', { atalhos: r.ok })
  spawn(destino, [], { detached: true, stdio: 'ignore', windowsHide: true }).unref()
  return true
}

async function desinstalar() {
  const ok = await mensagem(
    'Desinstalar o med.bula deste computador?\n\nSai a IA deste computador e a janela do med.bula, com o que ela guardou para trabalhar sem conexão. O que foi feito sem conexão e ainda não subiu para o servidor se perde: antes, abra o med.bula com internet e espere a faixa "sem conexão" sumir.\n\nO med.bula continua funcionando no navegador.',
    true
  )
  if (!ok) return
  const outro = await outroRodando()
  if (outro) await fetch(`http://127.0.0.1:${outro.porta}/v1/sair`, { method: 'POST', headers: { authorization: `Bearer ${outro.token}` } }).catch(() => null)
  const perfilNavegador = path.join(BASE, 'navegador')
  await powershell(`
Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains(${ps(perfilNavegador)}) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith(${ps(path.join(BASE, 'ia'))}) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
foreach ($pasta in @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Desktop'))) { Remove-Item -LiteralPath (Join-Path $pasta 'med.bula.lnk') -Force -ErrorAction SilentlyContinue }
Remove-Item -Path ${ps(CHAVE_APPS)} -Recurse -Force -ErrorAction SilentlyContinue
`)
  // O próprio .exe está na pasta: ela sai depois que ele fechar.
  spawn('cmd.exe', ['/d', '/s', '/c', `"ping -n 4 127.0.0.1 >nul & rmdir /s /q "${BASE}""`], { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true }).unref()
  log('desinstalado')
}

// ----------------------------------------------------------------- ciclo
function sair(codigo) {
  transcricao.desligar('saida')
  texto.desligar('saida')
  log('saiu', { codigo })
  setTimeout(() => process.exit(codigo), 200)
}

async function principal() {
  const args = process.argv.slice(2)
  if (WINDOWS && args.includes('--desinstalar')) return desinstalar()
  if (WINDOWS && !TESTE && (await instalarNoWindows())) return

  // Já rodando: abre outra janela nele e sai.
  const outro = await outroRodando()
  if (outro) {
    await fetch(`http://127.0.0.1:${outro.porta}/v1/abrir`, { method: 'POST', headers: { authorization: `Bearer ${outro.token}` } }).catch(() => null)
    return
  }
  const cfg = lerJson(CONFIG(), {})
  token = typeof cfg.token === 'string' && cfg.token.length >= 40 ? cfg.token : crypto.randomBytes(32).toString('base64url')
  porta = await ouvir()
  gravarJson(CONFIG(), { token, porta, pid: process.pid, versao: VERSAO })
  const p = perfil()
  log('ligou', { versao: VERSAO, porta, perfil: p.nivel, transcricao: p.transcricao, memoriaGb: p.memoriaGb, nucleos: p.nucleos })
  void prepararPecas()
  if (!args.includes('--sem-janela')) abrirJanela('/inicio')

  // Fecha sozinho: sem janela do med.bula aberta por ele e sem chamada há SEM_USO_MS.
  setInterval(() => {
    if (!navegadores.size && !estado.baixando && Date.now() - ultimaChamada > SEM_USO_MS) sair(0)
  }, 15_000).unref()
  process.on('SIGTERM', () => sair(0))
  process.on('SIGINT', () => sair(0))
}

if (require.main === module) {
  principal().catch(async (e) => {
    log('falhou', erroCurto(e))
    await mensagem(`O med.bula não conseguiu abrir: ${String(e?.message || e).slice(0, 200)}`)
    process.exit(1)
  })
}

module.exports = { extrairZip, PECAS, perfil, VERSAO }
