/**
 * O cofre aberto: banco do usuário + chave de dados na memória da aba.
 * Tudo que tem dado de paciente passa por aqui cifrado.
 */
import { apagar, gravar, ler, todos, prefixo, type Store } from './banco'
import { cifrar, cifrarBytes, decifrar, decifrarBytes, uuid } from './cripto'

export const RETENCAO_MS = 30 * 24 * 3600 * 1000

export type TipoOperacao =
  | 'paciente.criar'
  | 'consulta.encaixe'
  | 'consulta.status'
  | 'prontuario.bloco'
  | 'documento.papel'
  | 'consulta.finalizar'
  | 'escuta.abrir'
  | 'acesso.ficha'
  | 'ia.local'

export interface Operacao {
  id: string
  seq: number
  tipo: TipoOperacao
  alvo?: { tipo: 'consulta' | 'paciente'; id: number | string }
  dados?: Record<string, unknown>
  base?: string | null
  criadaEm: string
}

export type EstadoOperacao = 'pendente' | 'enviando' | 'aplicada' | 'conflito' | 'recusada'

export interface LinhaFila {
  seq: number
  estado: EstadoOperacao
  /** Agrupa escritas no mesmo bloco antes de subir: "bloco|<consulta>|<bloco>". */
  chave?: string | null
  /** Alvo em claro ("consulta:12", id da tela): achar pendência sem decifrar a fila. */
  alvo?: string | null
  em: number
  /** Quando o estado final chegou do servidor. */
  resolvidaEm?: number
  motivo?: string | null
  mensagem?: string | null
  retorno?: Record<string, unknown> | null
  /** A recusa já foi vista na tela "Feito sem conexão". */
  visto?: boolean
  c: Awaited<ReturnType<typeof cifrar>>
}

/** Id negativo que a tela usa para o que foi criado sem conexão. */
export interface IdLocal {
  local: string // "p_<uuid>", "c_<uuid>", "e_<uuid>" ou "s_<uuid>"
  /** `sugestao`: da IA deste computador; nunca ganha id do servidor na tela. */
  tipo: 'paciente' | 'consulta' | 'escuta' | 'sugestao'
  servidor?: number
}

export class Cofre {
  constructor(
    readonly db: IDBDatabase,
    readonly cd: CryptoKey,
    readonly userId: number,
    readonly aparelhoId: string
  ) {}

  // ---- meta em claro ----
  meta<T = any>(chave: string) {
    return ler<T>(this.db, 'meta', chave)
  }
  definirMeta(chave: string, valor: unknown) {
    return gravar(this.db, 'meta', chave, valor)
  }

  // ---- cifrados ----
  async lerC<T = any>(store: Store, chave: IDBValidKey): Promise<T | undefined> {
    const r = await ler<{ c: any }>(this.db, store, chave)
    if (!r?.c) return undefined
    try {
      return await decifrar<T>(this.cd, r.c)
    } catch {
      return undefined
    }
  }
  async gravarC(store: Store, chave: IDBValidKey, valor: unknown, extra: Record<string, unknown> = {}) {
    await gravar(this.db, store, chave, { ...extra, em: Date.now(), c: await cifrar(this.cd, valor) })
  }
  apagar(store: Store, chave: IDBValidKey) {
    return apagar(this.db, store, chave)
  }
  async todosC<T = any>(store: Store, p?: string): Promise<Array<{ chave: string; em: number; valor: T; linha: any }>> {
    const linhas = await todos<any>(this.db, store, p ? prefixo(p) : undefined)
    const saida: Array<{ chave: string; em: number; valor: T; linha: any }> = []
    for (const [chave, linha] of linhas) {
      try {
        saida.push({ chave: String(chave), em: linha.em, valor: await decifrar<T>(this.cd, linha.c), linha })
      } catch {
        /* entrada de outra chave: ignora */
      }
    }
    return saida
  }

  // ---- entidades (consulta, paciente, registro) ----
  entidade<T = any>(tipo: string, id: number | string) {
    return this.lerC<T>('entidades', `${tipo}:${id}`)
  }
  guardarEntidade(tipo: string, id: number | string, valor: unknown, dia?: string | null) {
    return this.gravarC('entidades', `${tipo}:${id}`, valor, { tipo, dia: dia ?? null })
  }
  entidades<T = any>(tipo: string) {
    return this.todosC<T>('entidades', `${tipo}:`)
  }

  // ---- ids locais ----
  async novoIdLocal(tipo: IdLocal['tipo']): Promise<{ id: number; local: string }> {
    const proximo = ((await this.meta<number>('proximoLocal')) ?? 0) - 1
    await this.definirMeta('proximoLocal', proximo)
    const local = `${tipo[0]}_${uuid()}`
    await this.definirMeta(`local:${proximo}`, { local, tipo } satisfies IdLocal)
    return { id: proximo, local }
  }
  idLocal(id: number) {
    return this.meta<IdLocal>(`local:${id}`)
  }
  /** Como a operação manda o alvo: número do servidor, ou "c_..." se ainda não subiu. */
  async alvoParaEnvio(id: number | string): Promise<number | string> {
    const n = Number(id)
    if (!Number.isInteger(n) || n >= 0) return id
    const l = await this.idLocal(n)
    if (!l) return id
    return l.servidor ?? l.local
  }
  /** Id do servidor para um id negativo, se já subiu. */
  async idDoServidor(id: number): Promise<number | null> {
    if (id >= 0) return id
    return (await this.idLocal(id))?.servidor ?? null
  }
  async ligarIdLocal(local: string, servidor: number) {
    const linhas = await todos<IdLocal>(this.db, 'meta', prefixo('local:'))
    for (const [chave, v] of linhas) {
      if (v?.local === local && v.servidor !== servidor) await gravar(this.db, 'meta', chave, { ...v, servidor })
    }
  }

  /** Linhas cruas de um store pelo começo da chave (meta em claro; nos outros, só a chave serve). */
  async chavesDe(store: 'meta' | 'rascunhos' | 'respostas', p: string): Promise<Array<[IDBValidKey, any]>> {
    return todos<any>(this.db, store, prefixo(p))
  }

  // ---- áudio da escuta (só até virar texto) ----
  /**
   * `soLocal`: escuta com o termo da IA deste computador (v3-local). O paciente
   * foi avisado de que o áudio não sai do computador: este trecho só vira texto
   * aqui e nunca é enviado ao servidor.
   */
  async guardarAudio(escutaId: number, segundos: number, blob: Blob, soLocal = false) {
    const ordem = ((await this.meta<number>(`escutaOrdem:${escutaId}`)) ?? 0) + 1
    await this.definirMeta(`escutaOrdem:${escutaId}`, ordem)
    const c = await cifrarBytes(this.cd, await blob.arrayBuffer())
    const chave = `${String(escutaId).padStart(12, '0')}|${String(ordem).padStart(6, '0')}`
    await gravar(this.db, 'audio', chave, { escuta: escutaId, ordem, segundos, tipo: blob.type || 'audio/webm', em: Date.now(), soLocal, c })
  }
  async audios(): Promise<Array<{ chave: string; escuta: number; ordem: number; segundos: number; tipo: string; em: number; soLocal: boolean }>> {
    return (await todos<any>(this.db, 'audio')).map(([k, v]) => ({ chave: String(k), escuta: v.escuta, ordem: v.ordem, segundos: v.segundos, tipo: v.tipo, em: v.em, soLocal: v.soLocal === true }))
  }
  async bytesDoAudio(chave: string): Promise<ArrayBuffer | null> {
    const v = await ler<any>(this.db, 'audio', chave)
    if (!v?.c) return null
    return decifrarBytes(this.cd, v.c)
  }

  // ---- fila ----
  async enfileirar(
    tipo: TipoOperacao,
    campos: { alvo?: Operacao['alvo']; dados?: Record<string, unknown>; base?: string | null },
    chave?: string
  ): Promise<Operacao> {
    // Escrever de novo no mesmo bloco antes de subir substitui a operação
    // (mesmo id e mesmo seq: o servidor ainda não viu nenhuma das duas).
    if (chave) {
      for (const l of await todos<LinhaFila>(this.db, 'fila')) {
        const linha = l[1]
        if (linha.chave === chave && linha.estado === 'pendente') {
          const op = await decifrar<Operacao>(this.cd, linha.c)
          const nova: Operacao = { ...op, dados: campos.dados, criadaEm: new Date().toISOString() }
          await gravar(this.db, 'fila', linha.seq, { ...linha, em: Date.now(), c: await cifrar(this.cd, nova) })
          return nova
        }
      }
    }
    const seq = ((await this.meta<number>('seq')) ?? 0) + 1
    await this.definirMeta('seq', seq)
    const op: Operacao = {
      id: uuid(),
      seq,
      tipo,
      ...(campos.alvo ? { alvo: campos.alvo } : {}),
      dados: campos.dados ?? {},
      base: campos.base ?? null,
      criadaEm: new Date().toISOString(),
    }
    const linha: Omit<LinhaFila, 'c'> = {
      seq,
      estado: 'pendente',
      chave: chave ?? null,
      alvo: op.alvo ? `${op.alvo.tipo}:${op.alvo.id}` : null,
      em: Date.now(),
    }
    await gravar(this.db, 'fila', seq, { ...linha, c: await cifrar(this.cd, op) })
    return op
  }

  /** Linhas da fila sem decifrar (estado, alvo, chave). */
  async linhas(): Promise<LinhaFila[]> {
    return (await todos<LinhaFila>(this.db, 'fila')).map(([, l]) => l)
  }

  /** Operações decifradas; com `estados`, só as que estão neles (a fila guarda 30 dias). */
  async fila(estados?: EstadoOperacao[]): Promise<Array<{ linha: LinhaFila; op: Operacao }>> {
    const saida: Array<{ linha: LinhaFila; op: Operacao }> = []
    for (const [, linha] of await todos<LinhaFila>(this.db, 'fila')) {
      if (estados && !estados.includes(linha.estado)) continue
      try {
        saida.push({ linha, op: await decifrar<Operacao>(this.cd, linha.c) })
      } catch {
        /* outra chave */
      }
    }
    return saida
  }

  async marcar(seq: number, mudanca: Partial<Omit<LinhaFila, 'seq' | 'c'>>) {
    const linha = await ler<LinhaFila>(this.db, 'fila', seq)
    if (!linha) return
    await gravar(this.db, 'fila', seq, { ...linha, ...mudanca })
  }

  /** O que ainda não subiu (pendente ou no meio do envio). */
  async resumoDaFila(): Promise<{ pendentes: number; maisAntiga: number | null; problemas: number }> {
    let pendentes = 0
    let maisAntiga: number | null = null
    let problemas = 0
    for (const [, l] of await todos<LinhaFila>(this.db, 'fila')) {
      if (l.estado === 'pendente' || l.estado === 'enviando') {
        pendentes++
        if (maisAntiga === null || l.em < maisAntiga) maisAntiga = l.em
      } else if (l.estado === 'recusada' && !l.visto) problemas++
    }
    return { pendentes, maisAntiga, problemas }
  }

  // ---- limpeza (decisão 4: 30 dias para o que já subiu) ----
  async limpar(agora = Date.now()) {
    const limite = agora - RETENCAO_MS
    const pendentesPorConsulta = new Set<string>()
    for (const linha of await this.linhas()) {
      const subiu = linha.estado !== 'pendente' && linha.estado !== 'enviando'
      if (subiu && (linha.resolvidaEm ?? linha.em) < limite) await apagar(this.db, 'fila', linha.seq)
      else if (!subiu && linha.alvo) pendentesPorConsulta.add(linha.alvo)
    }
    for (const store of ['entidades', 'respostas', 'rascunhos'] as const) {
      for (const [chave, linha] of await todos<any>(this.db, store)) {
        const k = String(chave)
        const alvo = k.startsWith('registro') ? `consulta:${k.split(':')[1]}` : k
        if (linha.em < limite && !pendentesPorConsulta.has(alvo)) await apagar(this.db, store, chave)
      }
    }
    // Áudio: some assim que vira texto; o que nunca subiu sai em 30 dias e conta como perdido.
    for (const [chave, linha] of await todos<any>(this.db, 'audio')) {
      if (linha.em < limite) await apagar(this.db, 'audio', chave)
    }
  }
}
