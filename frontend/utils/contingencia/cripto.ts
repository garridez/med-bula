/**
 * Cifra da contingência (claude/medbula-contingencia-modelo.md, seção 4.2).
 *
 * - Chave de dados (CD): AES-GCM 256, gerada no aparelho, nunca sai dele.
 * - Embrulho 1: AES-KW derivada (HKDF) do segredo que o servidor devolve ao
 *   aparelho com token válido. Com o servidor no ar, abre sem pedir nada.
 * - Embrulho 2: AES-KW derivada (PBKDF2, 600 mil voltas) da senha da conta,
 *   feita no login. Abre sem servidor.
 *
 * O segredo e a senha nunca são guardados: só os dois embrulhos e o sal.
 */

const VOLTAS_PBKDF2 = 600_000
const INFO_HKDF = new TextEncoder().encode('medbula-contingencia-v1')

const texto = new TextEncoder()
const deTexto = new TextDecoder()

/** Bytes sobre ArrayBuffer comum (o que o WebCrypto aceita na tipagem nova). */
export type Bytes = Uint8Array<ArrayBuffer>

export function bytesAleatorios(n: number): Bytes {
  const b = new Uint8Array(new ArrayBuffer(n))
  crypto.getRandomValues(b)
  return b
}

function base64urlParaBytes(s: string): Bytes {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)
  const bin = atob(b64)
  const out = new Uint8Array(new ArrayBuffer(bin.length))
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export async function novaChaveDeDados(): Promise<CryptoKey> {
  return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt'])
}

async function chaveDoSegredo(segredo: string, sal: Bytes): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', base64urlParaBytes(segredo), 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: sal, info: INFO_HKDF },
    base,
    { name: 'AES-KW', length: 256 },
    false,
    ['wrapKey', 'unwrapKey']
  )
}

async function chaveDaSenha(senha: string, sal: Bytes): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', texto.encode(senha) as Bytes, 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: sal, iterations: VOLTAS_PBKDF2 },
    base,
    { name: 'AES-KW', length: 256 },
    false,
    ['wrapKey', 'unwrapKey']
  )
}

async function embrulhar(cd: CryptoKey, kek: CryptoKey): Promise<ArrayBuffer> {
  return crypto.subtle.wrapKey('raw', cd, kek, 'AES-KW')
}

async function desembrulhar(embrulho: ArrayBuffer, kek: CryptoKey): Promise<CryptoKey> {
  // extractable: true para poder embrulhar de novo (senha trocada, segredo novo).
  return crypto.subtle.unwrapKey('raw', embrulho, kek, 'AES-KW', { name: 'AES-GCM', length: 256 }, true, [
    'encrypt',
    'decrypt',
  ])
}

export const embrulharComSegredo = async (cd: CryptoKey, segredo: string, sal: Bytes) =>
  embrulhar(cd, await chaveDoSegredo(segredo, sal))
export const embrulharComSenha = async (cd: CryptoKey, senha: string, sal: Bytes) =>
  embrulhar(cd, await chaveDaSenha(senha, sal))
export const abrirComSegredo = async (e: ArrayBuffer, segredo: string, sal: Bytes) =>
  desembrulhar(e, await chaveDoSegredo(segredo, sal))
export const abrirComSenha = async (e: ArrayBuffer, senha: string, sal: Bytes) =>
  desembrulhar(e, await chaveDaSenha(senha, sal))

export interface Cifrado {
  iv: Bytes
  dados: ArrayBuffer
}

export async function cifrar(cd: CryptoKey, valor: unknown): Promise<Cifrado> {
  const iv = bytesAleatorios(12)
  const dados = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, cd, texto.encode(JSON.stringify(valor)) as Bytes)
  return { iv, dados }
}

export async function decifrar<T = unknown>(cd: CryptoKey, c: Cifrado): Promise<T> {
  const claro = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: c.iv }, cd, c.dados)
  return JSON.parse(deTexto.decode(claro)) as T
}

/** Cifra bytes (áudio, PDF) sem passar por JSON. */
export async function cifrarBytes(cd: CryptoKey, bytes: ArrayBuffer): Promise<Cifrado> {
  const iv = bytesAleatorios(12)
  return { iv, dados: await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, cd, bytes) }
}

export async function decifrarBytes(cd: CryptoKey, c: Cifrado): Promise<ArrayBuffer> {
  return crypto.subtle.decrypt({ name: 'AES-GCM', iv: c.iv }, cd, c.dados)
}

export async function sha256Hex(dados: string | ArrayBuffer | Bytes): Promise<string> {
  const b: BufferSource = typeof dados === 'string' ? (texto.encode(dados) as Bytes) : dados
  const h = await crypto.subtle.digest('SHA-256', b)
  return [...new Uint8Array(h)].map((x) => x.toString(16).padStart(2, '0')).join('')
}

/** uuid v4 (o navegador tem randomUUID em contexto seguro; o resto cai aqui). */
export function uuid(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const b = bytesAleatorios(16)
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}
