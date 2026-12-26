/**
 * IndexedDB da contingência, um banco por usuário: `medbula-contingencia-<id>`.
 * Dois médicos no mesmo computador têm bancos e chaves separados.
 *
 * Stores (todos com o valor cifrado pela chave de dados, menos `meta`):
 *   meta       chave -> valor em claro: aparelho, sal, embrulhos, seq, ids locais
 *   entidades  "consulta:12", "paciente:5", "registro:12" -> {tipo, dia, em, c}
 *   respostas  "GET /api/..." -> {em, c}
 *   fila       seq -> {seq, estado, em, c} (c = a operação inteira; o papel vai com o PDF)
 *   audio      "<escuta>|<ordem>" -> {escuta, ordem, segundos, tipo, em, c} (só até virar texto)
 *   rascunhos  "doc|<consulta>" e "escuta|<consulta>" -> {em, c}
 *
 * A base de cada trecho do prontuário sai do registro do servidor guardado em
 * entidades ("registroSrv:<consulta>"), não de um store próprio.
 */
const VERSAO = 1
export const STORES = ['meta', 'entidades', 'respostas', 'fila', 'audio', 'rascunhos'] as const
export type Store = (typeof STORES)[number]

export const nomeDoBanco = (userId: number) => `medbula-contingencia-${userId}`

export function abrirBanco(userId: number): Promise<IDBDatabase> {
  return new Promise((ok, falha) => {
    const req = indexedDB.open(nomeDoBanco(userId), VERSAO)
    req.onupgradeneeded = () => {
      const db = req.result
      for (const s of STORES) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s)
    }
    req.onsuccess = () => ok(req.result)
    req.onerror = () => falha(req.error)
    req.onblocked = () => falha(new Error('Banco da contingência em uso por outra aba.'))
  })
}

export function apagarBanco(userId: number): Promise<void> {
  return new Promise((ok) => {
    const req = indexedDB.deleteDatabase(nomeDoBanco(userId))
    req.onsuccess = () => ok()
    req.onerror = () => ok()
    req.onblocked = () => ok()
  })
}

function promessa<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((ok, falha) => {
    req.onsuccess = () => ok(req.result)
    req.onerror = () => falha(req.error)
  })
}

export function ler<T = any>(db: IDBDatabase, store: Store, chave: IDBValidKey): Promise<T | undefined> {
  return promessa(db.transaction(store).objectStore(store).get(chave))
}

export function gravar(db: IDBDatabase, store: Store, chave: IDBValidKey, valor: unknown): Promise<IDBValidKey> {
  return promessa(db.transaction(store, 'readwrite').objectStore(store).put(valor, chave))
}

export function apagar(db: IDBDatabase, store: Store, chave: IDBValidKey): Promise<undefined> {
  return promessa(db.transaction(store, 'readwrite').objectStore(store).delete(chave))
}

/** Todas as entradas [chave, valor], na ordem da chave. */
export function todos<T = any>(db: IDBDatabase, store: Store, faixa?: IDBKeyRange): Promise<Array<[IDBValidKey, T]>> {
  return new Promise((ok, falha) => {
    const saida: Array<[IDBValidKey, T]> = []
    const req = db.transaction(store).objectStore(store).openCursor(faixa)
    req.onsuccess = () => {
      const c = req.result
      if (!c) return ok(saida)
      saida.push([c.key, c.value as T])
      c.continue()
    }
    req.onerror = () => falha(req.error)
  })
}

export function contar(db: IDBDatabase, store: Store): Promise<number> {
  return promessa(db.transaction(store).objectStore(store).count())
}

/** Chaves que começam com um prefixo de texto. */
export const prefixo = (p: string) => IDBKeyRange.bound(p, p + '\uffff')
