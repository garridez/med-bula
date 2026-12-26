/**
 * Modo contingência (claude/medbula-contingencia-modelo.md).
 *
 * Um estado só por aba (módulo, não useState): o vigia da conexão, o cofre
 * aberto, a fila e a sincronização. O useApi passa toda chamada por
 * `interceptar`, e as telas não mudam: sem servidor, quem responde é o
 * respondedor, com o que está no cofre.
 */
import { useAuthStore } from '~/stores/auth'
import { abrirBanco, apagarBanco, ler, gravar, todos, prefixo } from '~/utils/contingencia/banco'
import {
  abrirComSegredo,
  abrirComSenha,
  bytesAleatorios,
  embrulharComSegredo,
  embrulharComSenha,
  novaChaveDeDados,
  uuid,
  type Bytes,
} from '~/utils/contingencia/cripto'
import { Cofre, type Operacao } from '~/utils/contingencia/cofre'
import { capturar, responder, NAO_RESPONDE, SemConexao, transcreverAqui, type Contexto } from '~/utils/contingencia/respondedor'
import { enfileirarTrilhaLocal, CHAVE_CTX } from '~/utils/contingencia/iaLocal'
import { iaLocalParaRespondedor, useIaLocal } from '~/composables/useIaLocal'
import { erroTransitorio } from '~/utils/erros'
import { sha256Hex } from '~/utils/contingencia/cripto'
import { base64DeBytes, controladosDaReceita, desenharPapel } from '~/utils/contingencia/papel'

export type EstadoContingencia = 'online' | 'instavel' | 'contingencia'

const PROTOCOLO = 1
const LOTE_MAX_OPS = 50
const LOTE_MAX_BYTES = 700_000
const SENHA_ERRADA_MAX = 5
const PACOTE_MS = 15 * 60 * 1000
const CONTATO_MS = 3 * 60 * 1000
const LIMPEZA_MS = 60 * 60 * 1000

// ---- estado da aba ----
const estado = ref<EstadoContingencia>('online')
const aberto = ref(false)
/** O cofre existe neste computador mas está fechado (sem servidor para o segredo). */
const fechado = ref(false)
const travado = ref(false)
const pendentes = ref(0)
const problemas = ref(0)
const sincronizando = ref(false)
const pendenciasServidor = ref(0)
const appAntigo = ref(false)
const revogado = ref(false)
const ultimaVolta = ref<number | null>(null)
/** Muda a cada trecho de escuta enviado (o painel relê o texto guardado). */
const versaoEscuta = ref(0)

let cofre: Cofre | null = null
let falhasSeguidas = 0
let acertosSeguidos = 0
let ultimoContatoBom = 0
let desvioRelogioS = 0
let versoesCatalogo: Record<string, { versao: string }> = {}
let timers: any[] = []
let iniciado = false
let pacoteEm = 0
let sincronia: Promise<void> | null = null
let abrindo: Promise<boolean> | null = null
const acessosDaAba = new Set<number>()

function contexto() {
  const auth = useAuthStore()
  const { apiBase } = useRuntimeConfig().public
  const versaoApp = String((useRuntimeConfig().app as any)?.buildId ?? 'dev').slice(0, 20)
  return { auth, apiBase, versaoApp }
}

/** Quem usa a contingência: médico e secretária do consultório (a rede é tele, fica fora). */
function usaContingencia(): boolean {
  const { auth } = contexto()
  const u = auth.user
  if (!u || !auth.token || !u.clinicId) return false
  if (u.role !== 'doctor' && u.role !== 'secretary') return false
  return u.clinic?.plan !== 'portal'
}

async function chamarDireto<T = any>(caminho: string, opts: any = {}): Promise<T> {
  const { auth, apiBase } = contexto()
  return $fetch<T>(`${apiBase}${caminho}`, {
    ...opts,
    headers: { ...(opts.headers ?? {}), ...(auth.token ? { Authorization: `Bearer ${auth.token}` } : {}) },
  })
}

// ---------------------------------------------------------------------------
// Vigia da conexão
// ---------------------------------------------------------------------------

function respondeu() {
  falhasSeguidas = 0
  acertosSeguidos++
  ultimoContatoBom = Date.now()
  if (estado.value === 'instavel') estado.value = 'online'
  if (estado.value === 'contingencia' && acertosSeguidos >= 2) voltou()
}

function falhou() {
  acertosSeguidos = 0
  falhasSeguidas++
  if (estado.value === 'online' && falhasSeguidas >= 1) estado.value = 'instavel'
  if (falhasSeguidas >= 3 || (import.meta.client && navigator.onLine === false)) entrouEmContingencia()
}

function entrouEmContingencia() {
  if (estado.value === 'contingencia') return
  estado.value = 'contingencia'
  // A IA deste computador (med.bula Local) carrega os modelos já, antes de a escuta precisar.
  void useIaLocal().preparar()
  if (cofre) return
  void temCofreNoAparelho().then((tem) => {
    fechado.value = tem && !aberto.value
  })
}

function voltou() {
  estado.value = 'online'
  ultimaVolta.value = Date.now()
  useIaLocal().soltar()
  void (async () => {
    // O cofre ficou fechado durante a queda: abre agora com o segredo.
    if (!aberto.value) await abrirComServidor()
    await sincronizar()
    await contato()
  })()
}

async function pingar() {
  if (!usaContingencia()) return
  // Uma chamada da tela acabou de dar certo: não precisa perguntar.
  if (estado.value === 'online' && Date.now() - ultimoContatoBom < 10_000) return
  const { apiBase } = contexto()
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), 5000)
  try {
    const r = await fetch(`${apiBase}/`, { cache: 'no-store', signal: ctrl.signal })
    if (r.ok) respondeu()
    else if (r.status >= 500) falhou()
    else respondeu()
  } catch {
    falhou()
  } finally {
    clearTimeout(t)
  }
}

// ---------------------------------------------------------------------------
// Cofre: abrir, fechar, apagar
// ---------------------------------------------------------------------------

async function temCofreNoAparelho(): Promise<boolean> {
  const { auth } = contexto()
  if (!auth.user) return false
  try {
    const db = await abrirBanco(auth.user.id)
    const e = await ler(db, 'meta', 'embrulhoSenha')
    travado.value = ((await ler<number>(db, 'meta', 'errosSenha')) ?? 0) >= SENHA_ERRADA_MAX
    db.close()
    return !!e
  } catch {
    return false
  }
}

async function registrarAparelho(db: IDBDatabase): Promise<{ id: string; segredo: string }> {
  const { versaoApp } = contexto()
  let id = (await ler<string>(db, 'meta', 'aparelho')) ?? null
  if (!id) {
    id = uuid()
    await gravar(db, 'meta', 'aparelho', id)
  }
  const r = await chamarDireto<any>('/api/contingencia/aparelho', { method: 'POST', body: { id, versaoApp } })
  const d = r.data
  desvioRelogioS = Math.round((Date.now() - Date.parse(d.agora)) / 1000)
  versoesCatalogo = d.catalogos ?? {}
  if (d.protocolo !== PROTOCOLO) appAntigo.value = true
  return { id, segredo: d.segredo }
}

/**
 * Abre (ou cria) o cofre do usuário com o servidor no ar. Com a senha (login),
 * refaz também o embrulho da senha, que é o que abre sem servidor.
 */
async function abrirComServidor(senha?: string): Promise<boolean> {
  if (abrindo) return abrindo
  abrindo = (async () => {
    const { auth } = contexto()
    if (!usaContingencia() || !auth.user) return false
    const userId = auth.user.id
    let db = await abrirBanco(userId)
    let reg: { id: string; segredo: string }
    try {
      reg = await registrarAparelho(db)
    } catch (e: any) {
      const code = e?.data?.code
      if (erroTransitorio(e)) {
        // Servidor fora ao abrir o app: já entra em contingência, e o que está
        // aqui espera a senha (as chamadas da tela aguardam o cofre abrir).
        const tem = !!(await ler(db, 'meta', 'embrulhoSenha'))
        travado.value = ((await ler<number>(db, 'meta', 'errosSenha')) ?? 0) >= SENHA_ERRADA_MAX
        db.close()
        fechado.value = tem
        falhasSeguidas = Math.max(falhasSeguidas, 2)
        falhou()
        return false
      }
      if (code === 'APARELHO_REVOGADO' || code === 'APARELHO_DE_OUTRO') {
        // Revogado: apaga tudo deste computador e começa com outro aparelho.
        db.close()
        await apagarBanco(userId)
        if (code === 'APARELHO_REVOGADO') revogado.value = true
        db = await abrirBanco(userId)
        reg = await registrarAparelho(db)
      } else {
        db.close()
        return false
      }
    }
    let sal = await ler<Bytes>(db, 'meta', 'sal')
    if (!sal) {
      sal = bytesAleatorios(16)
      await gravar(db, 'meta', 'sal', sal)
    }
    let cd: CryptoKey | null = null
    const e1 = await ler<ArrayBuffer>(db, 'meta', 'embrulhoSegredo')
    const e2 = await ler<ArrayBuffer>(db, 'meta', 'embrulhoSenha')
    if (e1) cd = await abrirComSegredo(e1, reg.segredo, sal).catch(() => null)
    if (!cd && e2 && senha) cd = await abrirComSenha(e2, senha, sal).catch(() => null)
    if (!cd && (e1 || e2)) {
      // Nada abre o que está aqui (não deveria acontecer): o conteúdo é ilegível.
      db.close()
      await apagarBanco(userId)
      db = await abrirBanco(userId)
      await gravar(db, 'meta', 'aparelho', reg.id)
      sal = bytesAleatorios(16)
      await gravar(db, 'meta', 'sal', sal)
    }
    if (!cd) cd = await novaChaveDeDados()
    await gravar(db, 'meta', 'embrulhoSegredo', await embrulharComSegredo(cd, reg.segredo, sal))
    if (senha) {
      await gravar(db, 'meta', 'embrulhoSenha', await embrulharComSenha(cd, senha, sal))
      await gravar(db, 'meta', 'errosSenha', 0)
      travado.value = false
    }
    cofre = new Cofre(db, cd, userId, reg.id)
    aberto.value = true
    fechado.value = false
    ultimoContatoBom = Date.now()
    try {
      await navigator.storage?.persist?.()
    } catch {}
    await atualizarResumo()
    void cofre.limpar().catch(() => {})
    void baixarPacote()
    if (pendentes.value) void sincronizar()
    return true
  })()
  try {
    return await abrindo
  } finally {
    abrindo = null
  }
}

/** Sem servidor: a senha da conta abre o que está neste computador. */
async function abrirSemServidor(senha: string): Promise<{ ok: boolean; erro?: string }> {
  const { auth } = contexto()
  if (!auth.user) return { ok: false, erro: 'Entre de novo.' }
  const db = await abrirBanco(auth.user.id)
  const erros = (await ler<number>(db, 'meta', 'errosSenha')) ?? 0
  if (erros >= SENHA_ERRADA_MAX) {
    travado.value = true
    db.close()
    return { ok: false, erro: 'Senha errada vezes demais. O que está neste computador abre quando a conexão voltar.' }
  }
  const e2 = await ler<ArrayBuffer>(db, 'meta', 'embrulhoSenha')
  const sal = await ler<Bytes>(db, 'meta', 'sal')
  const aparelho = await ler<string>(db, 'meta', 'aparelho')
  if (!e2 || !sal || !aparelho) {
    db.close()
    return { ok: false, erro: 'Este computador ainda não guardou nada para usar sem conexão.' }
  }
  const cd = await abrirComSenha(e2, senha, sal).catch(() => null)
  if (!cd) {
    await gravar(db, 'meta', 'errosSenha', erros + 1)
    const resta = SENHA_ERRADA_MAX - erros - 1
    if (resta <= 0) travado.value = true
    db.close()
    return {
      ok: false,
      erro: resta > 0 ? `Senha errada. Restam ${resta} tentativa${resta > 1 ? 's' : ''}.` : 'Senha errada vezes demais. O que está neste computador abre quando a conexão voltar.',
    }
  }
  await gravar(db, 'meta', 'errosSenha', 0)
  cofre = new Cofre(db, cd, auth.user.id, aparelho)
  aberto.value = true
  fechado.value = false
  // Limpeza dos 30 dias também ao abrir sem servidor (o que não subiu fica).
  await cofre.limpar().catch(() => {})
  await atualizarResumo()
  return { ok: true }
}

function fecharCofre() {
  try {
    cofre?.db.close()
  } catch {}
  cofre = null
  aberto.value = false
}

/**
 * "Sair" apaga tudo deste computador (decisão 4). Com operação que não subiu,
 * pergunta antes: só sai descartando por escolha explícita.
 */
async function aoSair(confirmar: (msg: string) => Promise<boolean>): Promise<boolean> {
  const { auth } = contexto()
  if (!auth.user) return true
  if (cofre && pendentes.value > 0) {
    if (estado.value === 'online') await sincronizar()
    if (pendentes.value > 0) {
      const ok = await confirmar(
        `Há ${pendentes.value} ${pendentes.value === 1 ? 'alteração feita' : 'alterações feitas'} sem conexão que ainda não ${pendentes.value === 1 ? 'chegou' : 'chegaram'} ao servidor. Sair agora apaga isso deste computador para sempre.`
      )
      if (!ok) return false
    }
  }
  const userId = auth.user.id
  fecharCofre()
  await apagarBanco(userId)
  pendentes.value = 0
  problemas.value = 0
  return true
}

// ---------------------------------------------------------------------------
// Fila e sincronização
// ---------------------------------------------------------------------------

async function atualizarResumo() {
  if (!cofre) return
  const r = await cofre.resumoDaFila()
  pendentes.value = r.pendentes
  problemas.value = r.problemas
}

async function sincronizar(): Promise<void> {
  if (sincronia) return sincronia
  if (!cofre || estado.value === 'contingencia') return
  sincronia = (async () => {
    // O que a IA deste computador fez sem conexão vai na fila, antes de subir.
    await enfileirarTrilhaLocal(cofre!).catch(() => 0)
    await subirFila()
    // Com as operações em dia (a escuta aberta no servidor), o áudio vira texto.
    await enviarAudios()
  })().finally(() => {
    sincronia = null
  })
  return sincronia
}

async function subirFila(): Promise<void> {
  {
    sincronizando.value = true
    let loteDeUm = false
    try {
      for (let rodada = 0; rodada < 200; rodada++) {
        const c = cofre
        if (!c) return
        const fila = (await c.fila(['pendente', 'enviando'])).sort((a, b) => a.linha.seq - b.linha.seq)
        if (!fila.length) return
        const lote: Array<{ seq: number; op: Operacao }> = []
        let bytes = 0
        for (const { linha, op } of fila) {
          const envio = await paraEnvio(c, op)
          const tamanho = JSON.stringify(envio).length
          if (lote.length && (loteDeUm || lote.length >= LOTE_MAX_OPS || bytes + tamanho > LOTE_MAX_BYTES)) break
          lote.push({ seq: linha.seq, op: envio })
          bytes += tamanho
        }
        for (const l of lote) await c.marcar(l.seq, { estado: 'enviando' })
        const resumo = await c.resumoDaFila()
        const { versaoApp } = contexto()
        let r: any
        try {
          r = await chamarDireto('/api/contingencia/sincronizar', {
            method: 'POST',
            body: {
              aparelhoId: c.aparelhoId,
              protocolo: PROTOCOLO,
              versaoApp,
              desvioRelogioS,
              fila: resumo.pendentes,
              maisAntiga: resumo.maisAntiga ? new Date(resumo.maisAntiga).toISOString() : null,
              ops: lote.map((l) => l.op),
            },
          })
          respondeu()
        } catch (e: any) {
          for (const l of lote) await c.marcar(l.seq, { estado: 'pendente' })
          const code = e?.data?.code
          const status = e?.status ?? e?.statusCode ?? e?.response?.status
          if (code === 'APP_ANTIGO') appAntigo.value = true
          else if (code === 'APARELHO_REVOGADO') await aparelhoRevogado()
          else if (status === 422) {
            // O servidor não aceitou o formato do lote. Manda uma por vez para
            // achar a que não passa; essa fica recusada aqui e a fila segue.
            if (lote.length > 1) {
              loteDeUm = true
              continue
            }
            const msg = e?.data?.errors?.[0]?.message ?? 'O servidor não aceitou esta alteração.'
            await c.marcar(lote[0].seq, { estado: 'recusada', resolvidaEm: Date.now(), motivo: 'DADOS_INVALIDOS', mensagem: msg })
            await atualizarResumo()
            continue
          } else if (erroTransitorio(e)) falhou()
          return
        }
        let parou = false
        for (const res of r?.data?.resultados ?? []) {
          const seq = Number(res.seq)
          if (res.resultado === 'aguardando') {
            await c.marcar(seq, { estado: 'pendente' })
            parou = true
            continue
          }
          const final = res.resultado === 'ja_aplicada' ? (res.gravado ?? 'aplicada') : res.resultado
          await c.marcar(seq, {
            estado: final,
            resolvidaEm: Date.now(),
            motivo: res.motivo ?? null,
            mensagem: res.mensagem ?? null,
            retorno: res.retorno ?? null,
          })
          const ret = res.retorno ?? {}
          if (typeof ret.localId === 'string') {
            const servidor = Number(ret.consultaId ?? ret.pacienteId ?? ret.escutaId)
            if (servidor > 0) await c.ligarIdLocal(ret.localId, servidor)
          }
        }
        await atualizarResumo()
        if (parou) return
      }
    } finally {
      sincronizando.value = false
      await atualizarResumo()
    }
  }
}

// ---------------------------------------------------------------------------
// Escuta gravada sem conexão: sobe em ordem, vira texto e o áudio é apagado
// ---------------------------------------------------------------------------

let enviandoAudio = false

async function textosGuardados(c: Cofre, consultaId: number): Promise<{ textos: string[]; perdidos: number }> {
  return (await c.lerC('rascunhos', `escuta|${consultaId}`)) ?? { textos: [], perdidos: 0 }
}

async function enviarAudios() {
  const c = cofre
  if (!c || enviandoAudio || estado.value === 'contingencia') return
  enviandoAudio = true
  try {
    const { apiBase, auth } = contexto()
    const recusadas = new Set<number>()
    for (const { op } of await c.fila(['recusada'])) {
      if (op.tipo === 'escuta.abrir' && typeof op.dados?.localId === 'string') {
        const loc = await idDoLocal(c, op.dados.localId as string)
        if (loc !== null) recusadas.add(loc)
      }
    }
    for (const a of (await c.audios()).sort((x, y) => (x.chave < y.chave ? -1 : 1))) {
      const meta = (await c.meta<{ consultaId?: number; encerrada?: boolean }>(`escuta:${a.escuta}`)) ?? {}
      const consultaId = Number(meta.consultaId ?? 0)
      // O paciente foi avisado de que este áudio não sai do computador: só a IA daqui transcreve.
      if (a.soLocal) continue
      const anotar = async (texto: string | null, perdido: boolean) => {
        if (!consultaId) return
        const atual = await textosGuardados(c, consultaId)
        if (texto) atual.textos.push(texto)
        if (perdido) atual.perdidos++
        await c.gravarC('rascunhos', `escuta|${consultaId}`, atual)
      }
      if (recusadas.has(a.escuta)) {
        await c.apagar('audio', a.chave)
        await anotar(null, true)
        continue
      }
      const srv = a.escuta > 0 ? a.escuta : await c.idDoServidor(a.escuta)
      if (!srv) continue // a escuta ainda não abriu no servidor
      const bytes = await c.bytesDoAudio(a.chave)
      if (!bytes) {
        await c.apagar('audio', a.chave)
        continue
      }
      try {
        const r = await $fetch<any>(`${apiBase}/api/ia/escutas/${srv}/audio?segundos=${Math.max(1, Math.round(a.segundos))}`, {
          method: 'POST',
          body: new Blob([bytes], { type: a.tipo }),
          headers: { 'content-type': a.tipo, Authorization: `Bearer ${auth.token}` },
        })
        await anotar(String(r?.data?.texto ?? '').trim() || null, false)
        await c.apagar('audio', a.chave)
        versaoEscuta.value++
      } catch (e: any) {
        const status = e?.status ?? e?.statusCode ?? e?.response?.status
        // Sessão vencida: espera o próximo login. Servidor fora: tenta depois.
        if (status === 401) return
        if (erroTransitorio(e)) {
          falhou()
          return
        }
        // Recusa de verdade (escuta encerrada, limite do dia, IA desligada): o
        // trecho não tem para onde ir e conta como perdido.
        await c.apagar('audio', a.chave)
        await anotar(null, true)
      }
    }
    // Escuta encerrada aqui e com o áudio todo enviado: encerra no servidor também.
    const restantes = new Set((await c.audios()).filter((a) => !a.soLocal).map((a) => a.escuta))
    for (const [chave, v] of await todosMeta(c, 'escuta:')) {
      const id = Number(chave.slice(7))
      if (!v?.encerrada || restantes.has(id)) continue
      const srv = id > 0 ? id : await c.idDoServidor(id)
      if (srv) {
        try {
          await $fetch(`${apiBase}/api/ia/escutas/${srv}/encerrar`, { method: 'POST', body: {}, headers: { Authorization: `Bearer ${auth.token}` } })
        } catch {}
      }
      if (srv || recusadas.has(id)) await c.apagar('meta', chave)
    }
  } finally {
    enviandoAudio = false
  }
}

async function todosMeta(c: Cofre, p: string): Promise<Array<[string, any]>> {
  return (await todos<any>(c.db, 'meta', prefixo(p))).map(([k, v]) => [String(k), v])
}

/** Id negativo da tela para um "e_..."/"c_..."/"p_..." local. */
async function idDoLocal(c: Cofre, local: string): Promise<number | null> {
  for (const [chave, v] of await todosMeta(c, 'local:')) if (v?.local === local) return Number(chave.slice(6))
  return null
}

/** A mesma consulta pelos dois ids: o da tela (negativo, criada sem conexão) e o do servidor. */
async function idsDaConsulta(c: Cofre, id: number): Promise<Set<number>> {
  const out = new Set([id])
  if (id < 0) {
    const s = await c.idDoServidor(id)
    if (s) out.add(s)
  } else {
    for (const [chave, v] of await todosMeta(c, 'local:')) if (v?.tipo === 'consulta' && v.servidor === id) out.add(Number(chave.slice(6)))
  }
  return out
}

/** O que a escuta gravada sem conexão desta consulta já virou de texto. */
async function textosDaEscuta(consultaId: number) {
  const c = cofre
  if (!c) return { textos: [] as string[], perdidos: 0, aguardando: 0, aguardandoAqui: 0 }
  const ids = await idsDaConsulta(c, consultaId)
  const textos: string[] = []
  let perdidos = 0
  for (const id of ids) {
    const t = await textosGuardados(c, id)
    textos.push(...t.textos)
    perdidos += t.perdidos
  }
  let aguardando = 0
  let aguardandoAqui = 0
  for (const a of await c.audios()) {
    const m = await c.meta<{ consultaId?: number }>(`escuta:${a.escuta}`)
    if (!ids.has(Number(m?.consultaId))) continue
    aguardando++
    if (a.soLocal) aguardandoAqui++
  }
  /** aguardandoAqui: dos que esperam, os que só a IA deste computador pode transcrever. */
  return { textos, perdidos, aguardando, aguardandoAqui }
}

/** Finalizar com áudio que não virou texto: o médico escolhe descartar (seção 6). */
async function descartarAudioDaConsulta(consultaId: number) {
  const c = cofre
  if (!c) return
  const ids = await idsDaConsulta(c, consultaId)
  for (const a of await c.audios()) {
    const m = await c.meta<{ consultaId?: number }>(`escuta:${a.escuta}`)
    if (ids.has(Number(m?.consultaId))) await c.apagar('audio', a.chave)
  }
}

/**
 * Trecho de uma escuta aberta online que não conseguiu subir no tempo de espera:
 * fica no cofre, cifrado, e vira texto quando a conexão voltar (em vez de perder).
 */
async function guardarTrechoDaEscuta(escutaId: number, consultaId: number, segundos: number, blob: Blob): Promise<false | { texto: string | null }> {
  const c = cofre
  if (!c || blob.size < 600) return false
  try {
    const m = (await c.meta<{ consultaId?: number; encerrada?: boolean }>(`escuta:${escutaId}`)) ?? {}
    if (!m.consultaId) await c.definirMeta(`escuta:${escutaId}`, { ...m, consultaId, encerrada: m.encerrada ?? false })
    // Com a IA deste computador, o trecho vira texto aqui mesmo, e na hora.
    const texto = await transcreverAqui(c, contextoDoRespondedor(), escutaId, consultaId, Math.max(1, Math.round(segundos)), blob)
    if (texto !== null) {
      versaoEscuta.value++
      return { texto }
    }
    await c.guardarAudio(escutaId, Math.max(1, Math.round(segundos)), blob)
    return { texto: null }
  } catch {
    return false
  }
}

/**
 * Trechos da escuta com o termo da IA deste computador que ela não
 * transcreveu na hora (estava desligada, caiu): viram texto aqui quando ela volta.
 */
let transcrevendoAqui = false
async function transcreverPendentesAqui() {
  const c = cofre
  if (!c || transcrevendoAqui || !useIaLocal().prontaTranscricao.value) return
  transcrevendoAqui = true
  try {
    for (const a of (await c.audios()).filter((x) => x.soLocal).sort((x, y) => (x.chave < y.chave ? -1 : 1))) {
      const meta = (await c.meta<{ consultaId?: number }>(`escuta:${a.escuta}`)) ?? {}
      const bytes = await c.bytesDoAudio(a.chave)
      if (!bytes) {
        await c.apagar('audio', a.chave)
        continue
      }
      const texto = await transcreverAqui(c, contextoDoRespondedor(), a.escuta, Number(meta.consultaId ?? 0), a.segundos, new Blob([bytes], { type: a.tipo }))
      if (texto === null) return
      await c.apagar('audio', a.chave)
      versaoEscuta.value++
    }
  } finally {
    transcrevendoAqui = false
  }
}

/** Rascunho de receita, exames e atestado da consulta, cifrado no cofre. */
async function guardarRascunho(consultaId: number, dados: unknown) {
  await cofre?.gravarC('rascunhos', `doc|${consultaId}`, dados).catch(() => {})
}
async function rascunho<T>(consultaId: number): Promise<T | null> {
  return ((await cofre?.lerC<T>('rascunhos', `doc|${consultaId}`)) as T | undefined) ?? null
}
async function apagarRascunho(consultaId: number) {
  await cofre?.apagar('rascunhos', `doc|${consultaId}`)
}

/**
 * Receita simples ou atestado em papel, sem conexão (decisão 1). Desenha o PDF
 * aqui, guarda a operação (com o PDF e o hash) e devolve para imprimir.
 */
async function emitirPapel(
  consultaId: number,
  tipo: 'prescription' | 'medical_certificate',
  payload: any
): Promise<{ documento: any; bytes: Uint8Array }> {
  const c = cofre
  const { auth } = contexto()
  const u = auth.user
  if (!c || !u) throw new SemConexao('O que está neste computador não está aberto.')
  if (u.role !== 'doctor') throw new SemConexao('Só o médico emite documentos.')
  const consulta = await c.entidade('consulta', consultaId)
  if (!consulta) throw new SemConexao('Esta consulta não está neste computador.')
  const paciente = (await c.entidade('paciente', consulta.patientId)) ?? consulta.patient ?? {}
  if (tipo === 'prescription') {
    const controlados = controladosDaReceita(payload?.items ?? [], (await c.meta('catalogo:medicamentos')) ?? null)
    if (controlados === null) {
      throw new SemConexao('O catálogo de medicamentos ainda não está neste computador, então não dá para conferir a receita sem conexão. Ela sai quando a conexão voltar.')
    }
    if (controlados.length) {
      throw new SemConexao(
        `${controlados.join(', ')} ${controlados.length === 1 ? 'precisa' : 'precisam'} de receita controlada, que não sai sem conexão. Tire ${controlados.length === 1 ? 'o item' : 'os itens'} desta receita ou emita quando a conexão voltar.`
      )
    }
  }
  const documentoId = uuid()
  const emitidoEm = new Date()
  const bytes = await desenharPapel({
    tipo,
    payload,
    emitidoEm,
    paciente: {
      fullName: paciente.fullName ?? '',
      cpf: paciente.cpf ?? null,
      birthDate: paciente.birthDate ?? null,
      address: paciente.address ?? null,
      city: paciente.city ?? null,
      state: paciente.state ?? null,
      zipcode: paciente.zipcode ?? null,
    },
    medico: { fullName: u.fullName, crm: u.crm ?? null, crmUf: u.crmUf ?? null, specialty: u.specialty ?? null, phone: u.phone ?? null },
    clinica: { name: u.clinic?.name ?? '', address: u.clinic?.address ?? null, cnpj: u.clinic?.cnpj ?? null, phone: u.clinic?.phone ?? null },
    papel: { codigo: documentoId.slice(0, 6) },
  })
  const titulo = tipo === 'prescription' ? 'Receituário médico (papel)' : 'Atestado médico (papel)'
  await c.enfileirar('documento.papel', {
    alvo: { tipo: 'consulta', id: consultaId },
    dados: {
      documentoId,
      tipo,
      titulo,
      payload,
      pdfBase64: base64DeBytes(bytes),
      pdfSha256: await sha256Hex(bytes as Uint8Array<ArrayBuffer>),
      impressoEm: emitidoEm.toISOString(),
    },
  })
  const documento = {
    id: documentoId,
    clinicId: u.clinicId,
    patientId: consulta.patientId,
    doctorId: u.id,
    appointmentId: consultaId,
    type: tipo,
    title: titulo,
    payload,
    status: 'papel',
    createdAt: emitidoEm.toISOString(),
    semConexao: true,
  }
  const chave = `GET /api/documents?appointmentId=${consultaId}`
  const lista = (await c.lerC<any>('respostas', chave)) ?? { data: [] }
  await c.gravarC('respostas', chave, { ...lista, data: [documento, ...(lista.data ?? [])] })
  await atualizarResumo()
  return { documento, bytes }
}

const NOMES_OPERACAO: Record<string, string> = {
  'paciente.criar': 'Cadastro de paciente',
  'consulta.encaixe': 'Encaixe',
  'consulta.status': 'Mudança na consulta',
  'prontuario.bloco': 'Trecho do prontuário',
  'documento.papel': 'Documento em papel',
  'consulta.finalizar': 'Finalizar consulta',
  'escuta.abrir': 'Escuta',
  'acesso.ficha': 'Ficha aberta',
  'ia.local': 'IA deste computador',
}

/** O que este computador mandou e o servidor recusou (com o motivo). */
async function operacoesRecusadas() {
  if (!cofre) return []
  const lista = []
  for (const { linha, op } of await cofre.fila(['recusada'])) {
    if (linha.visto) continue
    const consulta = op.alvo?.tipo === 'consulta' ? await cofre.entidade('consulta', Number(op.alvo.id)) : null
    lista.push({
      seq: linha.seq,
      nome: NOMES_OPERACAO[op.tipo] ?? op.tipo,
      motivo: linha.motivo ?? null,
      mensagem: linha.mensagem ?? null,
      feitaEm: op.criadaEm,
      paciente: consulta?.patient?.fullName ?? (op.dados?.fullName as string | undefined) ?? null,
    })
  }
  return lista
}

async function marcarVisto(seq: number) {
  await cofre?.marcar(seq, { visto: true })
  await atualizarResumo()
}

async function esquecerTextosDaEscuta(consultaId: number) {
  const c = cofre
  if (!c) return
  for (const id of await idsDaConsulta(c, consultaId)) await c.apagar('rascunhos', `escuta|${id}`)
}

/** Troca, na hora de mandar, os ids negativos da tela pelos do servidor (ou pelo "c_..."). */
async function paraEnvio(c: Cofre, op: Operacao): Promise<Operacao> {
  const envio: Operacao = { ...op, dados: { ...(op.dados ?? {}) } }
  if (op.alvo) envio.alvo = { ...op.alvo, id: await c.alvoParaEnvio(op.alvo.id) }
  if (envio.dados && 'pacienteId' in envio.dados) envio.dados.pacienteId = await c.alvoParaEnvio(envio.dados.pacienteId as any)
  return envio
}

async function aparelhoRevogado() {
  const { auth } = contexto()
  revogado.value = true
  if (!auth.user) return
  const id = auth.user.id
  fecharCofre()
  await apagarBanco(id)
  pendentes.value = 0
  problemas.value = 0
}

async function contato() {
  if (!cofre || estado.value === 'contingencia') return
  const c = cofre
  const r = await c.resumoDaFila()
  try {
    const res = await chamarDireto<any>('/api/contingencia/contato', {
      method: 'POST',
      body: { aparelhoId: c.aparelhoId, fila: r.pendentes, maisAntiga: r.maisAntiga ? new Date(r.maisAntiga).toISOString() : null },
    })
    pendenciasServidor.value = Number(res.data?.pendencias ?? 0)
    desvioRelogioS = Math.round((Date.now() - Date.parse(res.data.agora)) / 1000)
    respondeu()
  } catch (e: any) {
    if (e?.data?.code === 'APARELHO_REVOGADO') await aparelhoRevogado()
  }
}

// ---------------------------------------------------------------------------
// Pacote do dia: o que a agenda e a consulta vão pedir, lido com o servidor no ar
// ---------------------------------------------------------------------------

async function baixarPacote(forcar = false) {
  if (!cofre || estado.value !== 'online') return
  if (!forcar && Date.now() - pacoteEm < PACOTE_MS) return
  pacoteEm = Date.now()
  const { auth } = contexto()
  const u = auth.user!
  const medico = u.role === 'doctor'
  const ini = new Date()
  ini.setHours(0, 0, 0, 0)
  const fim = new Date(ini)
  fim.setDate(fim.getDate() + 1)
  fim.setHours(12, 0, 0, 0)
  const ler = async (caminho: string) => {
    try {
      const r = await chamarDireto(caminho)
      if (cofre) await capturar(cofre, 'GET', caminho, r)
      return r as any
    } catch {
      return null
    }
  }
  const qs = new URLSearchParams({ from: ini.toISOString(), to: fim.toISOString() })
  if (medico) qs.set('doctorId', String(u.id))
  const agenda = await ler(`/api/appointments?${qs}`)
  if (!agenda) {
    pacoteEm = 0
    return
  }
  // Encaixe e paciente novo sem conexão: a tela de marcar precisa dos médicos e convênios.
  const medicos = await ler('/api/clinics/doctors')
  for (const d of medico ? [{ id: u.id }] : (medicos?.data ?? [])) await ler(`/api/insurances/by-doctor/${d.id}`)
  if (medico) {
    await ler('/api/ia/status')
    await ler('/api/prontuario/modelos')
    await ler('/api/exames/modelos')
  }
  for (const a of agenda.data ?? []) {
    if (!cofre || estado.value !== 'online') return
    if (['cancelled', 'expired'].includes(a.status)) continue
    await ler(`/api/patients/${a.patientId}`)
    if (medico && a.doctorId === u.id) {
      await ler(`/api/medical-records?appointmentId=${a.id}`)
      await ler(`/api/patients/${a.patientId}/history?limit=8&excludeAppointmentId=${a.id}`)
      await ler(`/api/documents?appointmentId=${a.id}`)
      try {
        const r = await chamarDireto(`/api/ia/consultas/${a.id}/painel`, { method: 'POST', body: { rascunho: [] } })
        if (cofre) await capturar(cofre, 'POST', `/api/ia/consultas/${a.id}/painel`, r)
      } catch {}
    }
  }
  if (medico) await baixarCatalogos()
  if (medico) await baixarContextoDaIa((agenda.data ?? []).filter((a: any) => a.doctorId === u.id && !['cancelled', 'expired'].includes(a.status)).map((a: any) => a.id))
}

/**
 * Só neste computador com o med.bula Local: os dados com que o servidor monta
 * o contexto de cada consulta do dia (ficha e consultas anteriores, sem
 * identificação no texto final) e a dica da transcrição, para a IA daqui.
 */
async function baixarContextoDaIa(ids: number[]) {
  if (!cofre || !useIaLocal().temAgente.value || !ids.length) return
  for (let i = 0; i < ids.length; i += 60) {
    try {
      const r = await chamarDireto<any>(`/api/contingencia/ia-contexto?consultas=${ids.slice(i, i + 60).join(',')}`)
      if (!cofre) return
      for (const item of r?.data ?? []) await cofre.gravarC('respostas', CHAVE_CTX(item.consultaId), { dados: item.dados, dica: item.dica })
      if (r?.medico) await cofre.definirMeta('iaMedico', r.medico)
    } catch {
      return
    }
  }
}

async function baixarCatalogos() {
  if (!cofre) return
  for (const nome of ['cid', 'tuss', 'medicamentos'] as const) {
    const quer = versoesCatalogo[nome]?.versao
    const tem = await cofre.meta<{ versao: string }>(`catalogo:${nome}`)
    if (quer && tem?.versao === quer) continue
    try {
      const r = await chamarDireto<any>(`/api/contingencia/catalogo/${nome}`)
      if (cofre && r?.colunas && r?.linhas) await cofre.definirMeta(`catalogo:${nome}`, r)
    } catch {
      /* tenta no próximo pacote */
    }
  }
}

// ---------------------------------------------------------------------------
// O gancho do useApi
// ---------------------------------------------------------------------------

/**
 * Leitura ou escrita de uma consulta com fila pendente dela: espera a fila
 * subir antes, senão leria o texto velho ou passaria na frente da fila.
 */
function consultaDoCaminho(caminho: string): number | null {
  const m =
    caminho.match(/^\/api\/appointments\/(-?\d+)$/) ||
    caminho.match(/^\/api\/medical-records\?appointmentId=(-?\d+)/) ||
    caminho.match(/^\/api\/medical-records\/consulta\/(-?\d+)$/) ||
    caminho.match(/^\/api\/atendimentos\/(-?\d+)\/finalizar$/)
  return m ? Number(m[1]) : null
}

async function temPendenteDaConsulta(id: number) {
  if (!cofre) return false
  for (const linha of await cofre.linhas()) {
    if (linha.estado !== 'pendente' && linha.estado !== 'enviando') continue
    if (!linha.alvo?.startsWith('consulta:')) continue
    const alvo = Number(linha.alvo.slice(9))
    if (alvo === id || (alvo < 0 && (await cofre.idDoServidor(alvo)) === id)) return true
  }
  return false
}

/** Id negativo (criado sem conexão) que já subiu: a tela pede pelo id do servidor. */
async function trocarIdsLocais(caminho: string): Promise<string> {
  if (!cofre || !/\/-\d+/.test(caminho) && !/=-\d+/.test(caminho)) return caminho
  let saida = caminho
  for (const m of [...caminho.matchAll(/([/=])(-\d+)(?=$|[/?&])/g)]) {
    const s = await cofre.idDoServidor(Number(m[2]))
    if (s) saida = saida.replace(`${m[1]}${m[2]}`, `${m[1]}${s}`)
  }
  return saida
}

function esperarCofre(): Promise<void> {
  return new Promise((ok) => {
    const parar = watch(
      [aberto, estado, fechado],
      () => {
        if (aberto.value || estado.value !== 'contingencia' || !fechado.value) {
          parar()
          ok()
        }
      },
      { immediate: false }
    )
  })
}

function contextoDoRespondedor(): Contexto {
  const { auth } = contexto()
  const u = auth.user!
  return {
    user: { id: u.id, role: u.role, clinicId: u.clinicId, fullName: u.fullName, consultationPrice: u.consultationPrice ?? null },
    catalogo: async (nome) => (cofre ? ((await cofre.meta(`catalogo:${nome}`)) ?? null) : null),
    ia: iaLocalParaRespondedor(),
    semServidor: estado.value !== 'online',
    acessou: (pacienteId) => {
      if (!cofre || acessosDaAba.has(pacienteId)) return
      acessosDaAba.add(pacienteId)
      void cofre
        .enfileirar('acesso.ficha', { alvo: { tipo: 'paciente', id: pacienteId } })
        .then(atualizarResumo)
    },
  }
}

async function interceptar<T>(metodo: string, caminho: string, corpo: unknown, rede: (caminho: string) => Promise<T>): Promise<T> {
  if (!usaContingencia() || caminho.startsWith('/api/contingencia/') || caminho.startsWith('/api/auth/')) {
    return rede(caminho)
  }
  // O cofre está abrindo (início do app, login): espera.
  if (!cofre && abrindo) await abrindo.catch(() => false)
  // Sem servidor e com o cofre fechado neste computador: a chamada espera a
  // senha (ContingenciaCofre) ou o servidor voltar.
  if (!cofre && estado.value === 'contingencia' && fechado.value) {
    await esperarCofre()
    if (!cofre && abrindo) await abrindo.catch(() => false)
  }
  // Sem cofre: segue como sempre (a tela mostra "sem conexão").
  if (!cofre) {
    try {
      const r = await rede(caminho)
      respondeu()
      return r
    } catch (e) {
      if (erroTransitorio(e)) falhou()
      throw e
    }
  }
  const c = cofre
  /** Responde daqui; NAO_RESPONDE quando o cofre não tem como (a tela segue o caminho de sempre). */
  const local = async () => {
    const r = await responder(c, contextoDoRespondedor(), metodo, caminho, corpo)
    if (r !== NAO_RESPONDE) await atualizarResumo()
    return r
  }

  if (estado.value === 'contingencia') {
    // Sem servidor, nem tenta: responde daqui na hora. O que o cofre não
    // responde ainda vai à rede (falha de passagem, que as telas já sabem esperar).
    const r = await local()
    if (r !== NAO_RESPONDE) return r as T
  }

  let caminhoReal = await trocarIdsLocais(caminho)
  // Id criado sem conexão que ainda não subiu: só existe aqui.
  if (/\/-\d+(?=$|[/?])|=-\d+/.test(caminhoReal)) {
    const r = await local()
    if (r === NAO_RESPONDE) throw new SemConexao('Este cadastro foi feito sem conexão e ainda não chegou ao servidor.')
    return r as T
  }

  const consulta = consultaDoCaminho(caminhoReal)
  if (consulta !== null && (await temPendenteDaConsulta(consulta))) {
    await Promise.race([sincronizar(), new Promise((r) => setTimeout(r, 8000))])
    if (await temPendenteDaConsulta(consulta)) {
      const r = await local()
      if (r !== NAO_RESPONDE) return r as T
    }
    caminhoReal = await trocarIdsLocais(caminho)
  }

  try {
    const r = await rede(caminhoReal)
    respondeu()
    void capturar(c, metodo, caminhoReal, r).catch(() => {})
    return r
  } catch (e) {
    if (!erroTransitorio(e)) throw e
    falhou()
    const r = await local()
    if (r === NAO_RESPONDE) throw e
    return r as T
  }
}

// ---------------------------------------------------------------------------
// Ciclo
// ---------------------------------------------------------------------------

function iniciar() {
  if (iniciado || import.meta.server) return
  iniciado = true
  window.addEventListener('offline', () => entrouEmContingencia())
  window.addEventListener('online', () => void pingar())
  timers.push(setInterval(() => void pingar(), 10_000))
  timers.push(setInterval(() => void contato(), CONTATO_MS))
  timers.push(setInterval(() => void baixarPacote(), PACOTE_MS))
  timers.push(setInterval(() => void cofre?.limpar().catch(() => {}), LIMPEZA_MS))
  timers.push(setInterval(() => void transcreverPendentesAqui().catch(() => {}), 30_000))
  if (usaContingencia()) void abrirComServidor()
}

export function useContingencia() {
  return {
    estado: readonly(estado),
    aberto: readonly(aberto),
    fechado: readonly(fechado),
    travado: readonly(travado),
    pendentes: readonly(pendentes),
    problemas: readonly(problemas),
    sincronizando: readonly(sincronizando),
    pendenciasServidor: readonly(pendenciasServidor),
    appAntigo: readonly(appAntigo),
    revogado,
    ultimaVolta: readonly(ultimaVolta),
    versaoEscuta: readonly(versaoEscuta),
    usaContingencia,
    iniciar,
    abrirComServidor,
    abrirSemServidor,
    aoSair,
    sincronizar,
    baixarPacote,
    interceptar,
    /** Para telas que gravam direto no cofre (escuta, rascunho, papel). */
    cofre: () => cofre,
    textosDaEscuta,
    descartarAudioDaConsulta,
    esquecerTextosDaEscuta,
    enviarAudios,
    guardarRascunho,
    rascunho,
    apagarRascunho,
    emitirPapel,
    guardarTrechoDaEscuta,
    operacoesRecusadas,
    marcarVisto,
    aparelhoAtual: () => cofre?.aparelhoId ?? null,
    atualizarPendencias: () => contato(),
    atualizarResumo,
  }
}
