/**
 * IA deste computador no modo contingência (claude/medbula-local-windows.md,
 * seção 7): organizar no SOAP, sugestões, decisões e a trilha que sobe na
 * operação `ia.local`.
 *
 * O pedido e a leitura da resposta são os mesmos da IA do servidor
 * (compartilhado/tarefas_ia.ts); o contexto também (compartilhado/contexto_ia.ts),
 * com os dados que o servidor mandou no pacote do dia e o registro como está
 * na tela.
 *
 * Travas a mais (modelo menor, erra mais):
 *  - sugestão daqui nunca entra sozinha no registro (a tela confere `onde`);
 *  - sinal vital só fica se o número foi dito na conversa;
 *  - sem ganchos de conversa e sem SOAP parcial.
 */
import type { Cofre } from './cofre'
import { SemConexao, type Contexto } from './respondedor'
import { textoDoContexto, limpador, type DadosDoContexto } from '~/utils/compartilhado/contexto_ia'
import {
  pedidoOrganizar,
  lerOrganizacao,
  pedidoSugestoes,
  lerRespostaSugestoes,
  textoDosCandidatosCid,
  type PedidoIa,
  type SugestaoIa,
} from '~/utils/compartilhado/tarefas_ia'
import { porExtenso } from '~/utils/compartilhado/extenso'

/** Tamanhos para caber na janela do modelo do computador (16 mil tokens). */
const MAX_CONTEXTO = 12_000
const MAX_TRANSCRICAO = 24_000

export interface SugestaoLocal extends SugestaoIa {
  id: number
  localId: string
  origem: 'registro' | 'transcricao'
  status: 'pendente' | 'aceita' | 'ignorada' | 'substituida'
  onde: 'computador'
  modelo: string
  createdAt: string
  decididaEm: string | null
  /** Já foi na trilha para o servidor com esta situação. */
  enviada: string | null
}

const CHAVE_SUG = (consultaId: number) => `iasug|${consultaId}`
export const CHAVE_CTX = (consultaId: number) => `IACTX ${consultaId}`

export async function sugestoesLocais(cofre: Cofre, consultaId: number): Promise<SugestaoLocal[]> {
  return ((await cofre.lerC<SugestaoLocal[]>('rascunhos', CHAVE_SUG(consultaId))) ?? []).filter(Boolean)
}
async function gravarSugestoes(cofre: Cofre, consultaId: number, lista: SugestaoLocal[]) {
  await cofre.gravarC('rascunhos', CHAVE_SUG(consultaId), lista)
}
export const visaoLocal = (s: SugestaoLocal) => ({
  id: s.id,
  origem: s.origem,
  bloco: s.bloco,
  tipo: s.tipo,
  titulo: s.titulo,
  texto: s.texto,
  dados: s.dados ?? null,
  status: s.status,
  onde: 'computador' as const,
  createdAt: s.createdAt,
})

// ---------------------------------------------------------------- contexto
const ZONA = 'America/Sao_Paulo'
function partesHoje(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: ZONA, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d).map((x) => [x.type, x.value]))
  return { ano: Number(p.year), mes: Number(p.month), dia: Number(p.day) }
}
const dataBr = (d: Date | string) => new Intl.DateTimeFormat('pt-BR', { timeZone: ZONA, day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(d))

/** Idade como o servidor escreve ("38 anos", "12 meses", "1 mês"), contando pelo calendário. */
export function idadeLocal(nascimento: string | null | undefined, hoje = partesHoje()): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(nascimento ?? ''))
  if (!m) return null
  const [a, me, di] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const dias = (ano: number, mes: number) => new Date(Date.UTC(ano, mes, 0)).getUTCDate()
  const mais = (n: number): [number, number, number] => {
    const total = a * 12 + (me - 1) + n
    const ano = Math.floor(total / 12)
    const mes = (total % 12) + 1
    return [ano, mes, Math.min(di, dias(ano, mes))]
  }
  const cmp = (x: [number, number, number], y: [number, number, number]) => x[0] - y[0] || x[1] - y[1] || x[2] - y[2]
  const h: [number, number, number] = [hoje.ano, hoje.mes, hoje.dia]
  let meses = (hoje.ano - a) * 12 + (hoje.mes - me)
  while (meses > 0 && cmp(mais(meses), h) > 0) meses--
  if (meses < 0 || cmp([a, me, di], h) > 0) return null
  const anos = Math.floor(meses / 12)
  if (anos >= 2) return `${anos} anos`
  return meses === 1 ? '1 mês' : `${meses} meses`
}

/**
 * O texto do contexto, com o registro como está na tela. `semAnteriores`: no
 * organizar no SOAP, o modelo menor misturava a consulta anterior com a de hoje
 * (pôs "manter losartana" da consulta passada no P); lá ele recebe só a ficha
 * e o registro atual.
 */
export async function contextoLocal(cofre: Cofre, consultaId: number, semAnteriores = false): Promise<{ texto: string; nome: string | null }> {
  const pacote = await cofre.lerC<{ dados: DadosDoContexto; dica: string }>('respostas', CHAVE_CTX(consultaId))
  const consulta = await cofre.entidade('consulta', consultaId)
  const paciente = consulta?.patientId ? await cofre.entidade('paciente', Number(consulta.patientId)) : null
  const registro = await cofre.entidade('registro', consultaId)
  const medico = (await cofre.meta<{ especialidade: string | null; outras: string[] }>('iaMedico')) ?? { especialidade: null, outras: [] }
  const base: DadosDoContexto = pacote?.dados ?? {
    // Consulta marcada sem conexão (encaixe): só o que está neste computador.
    hoje: '',
    medico,
    consulta: { data: consulta?.scheduledAt ? dataBr(consulta.scheduledAt) : dataBr(new Date()), motivo: consulta?.reason ?? null },
    paciente: {
      nomeCompleto: paciente?.fullName ?? null,
      idade: idadeLocal(paciente?.birthDate),
      sexo: paciente?.gender ?? null,
      alergias: paciente?.allergies ?? null,
      medicamentos: paciente?.medicationsInUse ?? null,
      diagnosticos: paciente?.diagnoses ?? null,
      clinicos: paciente?.clinicalHistory ?? null,
      cirurgicos: paciente?.surgicalHistory ?? null,
      familiares: paciente?.familyHistory ?? null,
      habitos: paciente?.habits ?? null,
    },
    registroAtual: null,
    receitaAtual: [],
    anteriores: [],
  }
  const dados: DadosDoContexto = {
    ...base,
    hoje: dataBr(new Date()),
    registroAtual: registro && !registro.vazio ? registro : base.registroAtual,
    anteriores: semAnteriores ? [] : base.anteriores,
  }
  return { texto: textoDoContexto(dados).texto.slice(0, MAX_CONTEXTO), nome: dados.paciente.nomeCompleto }
}

export async function dicaDaConsulta(cofre: Cofre, consultaId: number): Promise<string | null> {
  return (await cofre.lerC<{ dica: string }>('respostas', CHAVE_CTX(consultaId)))?.dica ?? null
}

// ---------------------------------------------------------------- travas
/**
 * O número aparece no que foi ouvido, em algarismos ou por extenso. Na
 * pressão, "13 por 8" vale 130/80 (`dezenas`).
 */
function foiDito(valor: number | string, texto: string, dezenas = false): boolean {
  const t = texto.toLowerCase()
  const s = String(valor)
  const formas = new Set([s, s.replace('.', ',')])
  const n = Number(s)
  const extenso = (x: number) => porExtenso(x, 'm').toLowerCase()
  if (Number.isInteger(n) && n >= 0 && n < 1000) formas.add(extenso(n))
  if (dezenas && Number.isInteger(n) && n % 10 === 0 && n > 0) {
    formas.add(String(n / 10))
    formas.add(extenso(n / 10))
  }
  if (!Number.isInteger(n) && Number.isFinite(n)) {
    const [i, d] = s.split('.')
    formas.add(`${extenso(Number(i))} e ${extenso(Number(d))}`)
    formas.add(`${extenso(Number(i))} vírgula ${extenso(Number(d))}`)
    if (d === '5') {
      formas.add(`${i} e meio`)
      formas.add(`${extenso(Number(i))} e meio`)
    }
  }
  return [...formas].some((f) => new RegExp(`(^|[^\\p{L}\\d])${f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\d])`, 'u').test(t))
}

export function soVitaisDitos(lista: SugestaoIa[], ouvido: string): SugestaoIa[] {
  return lista.flatMap((s) => {
    if (s.tipo !== 'vitais' || !s.dados) return [s]
    const dados: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(s.dados)) {
      if (k === 'bp' && typeof v === 'string') {
        const [a, b] = v.split('/')
        if (foiDito(a, ouvido, true) && foiDito(b, ouvido, true)) dados.bp = v
      } else if (typeof v === 'number' && foiDito(v, ouvido)) dados[k] = v
    }
    if (!Object.keys(dados).length) return []
    return [{ ...s, texto: Object.entries(dados).map(([k, x]) => `${k}: ${x}`).join('; '), dados }]
  })
}

// ---------------------------------------------------------------- tarefas
function exigir(ctx: Contexto) {
  if (ctx.user.role !== 'doctor') throw new SemConexao('Só o médico da consulta usa a IA.')
  if (!ctx.ia?.prontaTexto()) throw new SemConexao('Sem conexão, a IA organiza o texto quando a conexão voltar. O texto ouvido continua na aba IA.')
}

async function guardarNovas(cofre: Cofre, consultaId: number, origem: SugestaoLocal['origem'], lista: SugestaoIa[], modelo: string) {
  const atuais = await sugestoesLocais(cofre, consultaId)
  const agora = new Date().toISOString()
  // As pendentes da mesma origem dão lugar às novas, como no servidor.
  for (const s of atuais) if (s.origem === origem && s.status === 'pendente') Object.assign(s, { status: 'substituida', decididaEm: agora })
  for (const s of lista) {
    const { id, local } = await cofre.novoIdLocal('sugestao')
    atuais.push({ ...s, id, localId: local, origem, status: 'pendente', onde: 'computador', modelo, createdAt: agora, decididaEm: null, enviada: null })
  }
  await gravarSugestoes(cofre, consultaId, atuais)
  return atuais.filter((s) => s.status === 'pendente').map(visaoLocal)
}

/**
 * Formato da IA deste computador para organizar no SOAP: os quatro blocos
 * sempre, na ordem S, O, A, P, e vazio o que não tiver nada. Com a lista livre
 * do servidor os modelos daqui fechavam a lista cedo: o Gemma 4 E4B entregou
 * só o S em 3 de 4 rodadas de uma consulta de angina, e o E2B pulou o P em 2
 * de 6. Com os quatro fixos, 12 de 12 saíram completos (26/12/2026). O pedido
 * do servidor não muda; a resposta volta ao formato dele antes da leitura.
 */
export const FORMATO_BLOCOS_FIXOS =
  '\n\nFormato desta resposta: os quatro blocos S, O, A e P, nesta ordem, cada um com o texto a acrescentar. Bloco sem nada a acrescentar fica vazio ("").'
export function comBlocosFixos(pedido: PedidoIa): PedidoIa {
  const { blocos: _blocos, ...resto } = ((pedido.esquema as any)?.properties ?? {}) as Record<string, unknown>
  const texto = { type: 'string' }
  return {
    ...pedido,
    sistema: pedido.sistema + FORMATO_BLOCOS_FIXOS,
    esquema: { type: 'object', properties: { S: texto, O: texto, A: texto, P: texto, ...resto }, required: ['S', 'O', 'A', 'P'] },
  }
}
export function blocosDaResposta(dados: any): any {
  if (!dados || typeof dados !== 'object' || Array.isArray(dados)) return dados
  const { S, O, A, P, ...resto } = dados
  const blocos = (
    [
      ['S', S],
      ['O', O],
      ['A', A],
      ['P', P],
    ] as const
  )
    .filter(([, t]) => typeof t === 'string' && t.trim())
    .map(([bloco, texto]) => ({ bloco, texto }))
  return { ...resto, blocos }
}

/** POST /api/ia/consultas/:id/transcricao, sem conexão e com a IA deste computador. */
export async function organizarLocal(cofre: Cofre, ctx: Contexto, consultaId: number, corpo: any) {
  exigir(ctx)
  if (corpo?.parcial) throw new SemConexao('Sem conexão o SOAP é organizado no fim da escuta.')
  const consulta = await cofre.entidade('consulta', consultaId)
  if (!consulta) throw new SemConexao('Esta consulta não está neste computador.')
  if (['completed', 'cancelled', 'no_show', 'expired'].includes(consulta.status)) throw new SemConexao('Esta consulta já foi encerrada.')
  const ouvido = String(corpo?.texto ?? '')
  const { texto: contexto, nome } = await contextoLocal(cofre, consultaId, true)
  const r = await ctx.ia!.gerar(comBlocosFixos(pedidoOrganizar(contexto, limpador(nome)(ouvido, MAX_TRANSCRICAO), {})), 1500)
  const { sugestoes } = lerOrganizacao(blocosDaResposta(r.dados), {})
  const lista = soVitaisDitos(sugestoes, ouvido)
  const pendentes = await guardarNovas(cofre, consultaId, 'transcricao', lista, r.modelo)
  return { data: { sugestoes: pendentes, novas: lista.length, ganchos: 0, local: true } }
}

/** Candidatos de CID do texto da Avaliação, na tabela oficial guardada aqui. */
async function candidatosLocais(ctx: Contexto, avaliacao: string | null | undefined, buscar: (q: string, n: number) => Promise<any[]>) {
  const texto = String(avaliacao ?? '').trim()
  if (texto.length < 3) return []
  const trechos = texto
    .split(/[\n.;,/]+| - | e (?=[a-záéíóúâêôãõç])/i)
    .map((t) => t.replace(/^(hipotese|hd|hipótese diagnóstica|diagnostico|diagnóstico)\s*[:\-]?\s*/i, '').trim())
    .filter((t) => t.length >= 3)
    .slice(0, 8)
  const vistos = new Map<string, { codigo: string; descricao: string }>()
  for (const t of trechos) {
    for (const item of await buscar(t, 6)) if (item?.ativo !== false && !vistos.has(item.codigo)) vistos.set(item.codigo, { codigo: item.codigo, descricao: item.descricao })
    if (vistos.size >= 25) break
  }
  return [...vistos.values()].slice(0, 25)
}

/** POST /api/ia/consultas/:id/sugestoes, sem conexão e com a IA deste computador. */
export async function sugerirLocal(cofre: Cofre, ctx: Contexto, consultaId: number, buscar: (q: string, n: number) => Promise<any[]>) {
  exigir(ctx)
  const consulta = await cofre.entidade('consulta', consultaId)
  if (!consulta) throw new SemConexao('Esta consulta não está neste computador.')
  if (['completed', 'cancelled', 'no_show', 'expired'].includes(consulta.status)) throw new SemConexao('Esta consulta já foi encerrada.')
  const registro = await cofre.entidade('registro', consultaId)
  const candidatos = await candidatosLocais(ctx, registro?.assessment, buscar)
  const { texto: contexto } = await contextoLocal(cofre, consultaId)
  const r = await ctx.ia!.gerar(pedidoSugestoes(contexto + textoDosCandidatosCid(candidatos)), 1200)
  const oficiais = new Map(candidatos.map((c) => [c.codigo.replace('.', ''), c]))
  const lista = lerRespostaSugestoes(r.dados).flatMap((s) => {
    if (s.tipo !== 'cid') return [s]
    const oficial = oficiais.get(String((s.dados as any)?.code ?? '').replace('.', ''))
    return oficial ? [{ ...s, dados: { code: oficial.codigo, description: oficial.descricao } }] : []
  })
  const pendentes = await guardarNovas(cofre, consultaId, 'registro', lista, r.modelo)
  return { data: { sugestoes: pendentes, novas: lista.length, local: true } }
}

/** POST /api/ia/sugestoes/:id/decidir de uma sugestão daqui. */
export async function decidirLocal(cofre: Cofre, sugestaoId: number, corpo: any) {
  const decisao = corpo?.decisao === 'aceita' ? 'aceita' : corpo?.decisao === 'ignorada' ? 'ignorada' : null
  if (!decisao) throw new SemConexao('Decisão inválida.')
  // A sugestão diz de que consulta é pela lista em que está.
  for (const [chave] of await cofre.chavesDe('rascunhos', 'iasug|')) {
    const consultaId = Number(String(chave).split('|')[1])
    const lista = await sugestoesLocais(cofre, consultaId)
    const s = lista.find((x) => x.id === sugestaoId)
    if (!s) continue
    if (s.status !== 'pendente' && s.status !== 'substituida') throw new SemConexao('Esta sugestão já foi decidida.')
    const consulta = await cofre.entidade('consulta', consultaId)
    if (decisao === 'aceita' && ['completed', 'cancelled', 'no_show', 'expired'].includes(consulta?.status)) throw new SemConexao('Esta consulta já foi encerrada.')
    s.status = decisao
    s.decididaEm = new Date().toISOString()
    await gravarSugestoes(cofre, consultaId, lista)
    return { data: visaoLocal(s) }
  }
  throw new SemConexao('Sugestão não encontrada neste computador.')
}

/** O painel guardado mais as sugestões pendentes daqui. */
export async function comSugestoesLocais(cofre: Cofre, consultaId: number, painel: any, ctx: Contexto) {
  const locais = (await sugestoesLocais(cofre, consultaId)).filter((s) => s.status === 'pendente').map(visaoLocal)
  const d = painel?.data ?? {}
  const pronta = !!ctx.ia?.prontaTexto()
  return {
    ...painel,
    data: {
      ...d,
      ia: { ...(d.ia ?? {}), ...(pronta ? { ativa: true, local: true, restanteHoje: Math.max(1, Number(d.ia?.restanteHoje ?? 0)) } : {}) },
      sugestoes: [...(d.sugestoes ?? []), ...locais],
    },
  }
}

// ---------------------------------------------------------------- escuta
export interface ContadoresLocais {
  segundos: number
  trechos: number
  caracteres: number
  falhas: number
  modelo: string | null
}
const vazio = (): ContadoresLocais => ({ segundos: 0, trechos: 0, caracteres: 0, falhas: 0, modelo: null })

export async function contarEscutaLocal(cofre: Cofre, escutaId: number, d: Partial<ContadoresLocais>) {
  const m = (await cofre.meta<any>(`escuta:${escutaId}`)) ?? {}
  const c: ContadoresLocais = { ...vazio(), ...(m.localPendente ?? {}) }
  c.segundos += d.segundos ?? 0
  c.trechos += d.trechos ?? 0
  c.caracteres += d.caracteres ?? 0
  c.falhas += d.falhas ?? 0
  if (d.modelo) c.modelo = d.modelo
  await cofre.definirMeta(`escuta:${escutaId}`, { ...m, localPendente: c })
}

/** O texto transcrito aqui entra junto do que a escuta gravada sem conexão já virou. */
export async function anotarTextoDaEscuta(cofre: Cofre, consultaId: number, texto: string) {
  const atual = (await cofre.lerC<{ textos: string[]; perdidos: number }>('rascunhos', `escuta|${consultaId}`)) ?? { textos: [], perdidos: 0 }
  atual.textos.push(texto)
  await cofre.gravarC('rascunhos', `escuta|${consultaId}`, atual)
}

// ---------------------------------------------------------------- trilha
/**
 * Põe na fila uma operação `ia.local` por consulta com o que a IA daqui fez e
 * ainda não subiu: os números da escuta (sem texto) e as sugestões com a
 * decisão do médico. `soConsulta`: só esta (antes de finalizar sem conexão).
 */
export async function enfileirarTrilhaLocal(cofre: Cofre, soConsulta?: number) {
  const porConsulta = new Map<number, { escutas: Array<{ id: number; c: ContadoresLocais }>; sugestoes: SugestaoLocal[] }>()
  const de = (id: number) => {
    if (!porConsulta.has(id)) porConsulta.set(id, { escutas: [], sugestoes: [] })
    return porConsulta.get(id)!
  }
  for (const [chave, m] of await cofre.chavesDe('meta', 'escuta:')) {
    const c: ContadoresLocais | undefined = m?.localPendente
    if (!c || !(c.segundos || c.trechos || c.caracteres || c.falhas)) continue
    const consultaId = Number(m.consultaId)
    if (!consultaId || (soConsulta !== undefined && consultaId !== soConsulta)) continue
    de(consultaId).escutas.push({ id: Number(String(chave).slice(7)), c })
  }
  for (const [chave] of await cofre.chavesDe('rascunhos', 'iasug|')) {
    const consultaId = Number(String(chave).split('|')[1])
    if (soConsulta !== undefined && consultaId !== soConsulta) continue
    const lista = await sugestoesLocais(cofre, consultaId)
    // Substituída sem nunca ter subido: não chegou a ser vista no servidor e fica de fora.
    const novas = lista.filter((s) => s.enviada !== s.status && !(s.status === 'substituida' && !s.enviada))
    if (novas.length) de(consultaId).sugestoes.push(...novas)
  }
  let n = 0
  for (const [consultaId, t] of porConsulta) {
    const escutas = t.escutas.length ? t.escutas : [null]
    for (const [i, e] of escutas.entries()) {
      const sugestoes = i === 0 ? t.sugestoes : []
      if (!e && !sugestoes.length) continue
      const dados: Record<string, unknown> = {}
      if (e) {
        const l = e.id < 0 ? await cofre.idLocal(e.id) : null
        const id = e.id > 0 ? e.id : (l?.servidor ?? l?.local)
        if (!id) continue
        dados.escuta = { id, ...e.c }
      }
      if (sugestoes.length) {
        dados.modelo = sugestoes[0].modelo
        dados.sugestoes = sugestoes.slice(0, 40).map((s) => ({
          localId: s.localId,
          origem: s.origem,
          bloco: s.bloco,
          tipo: s.tipo,
          titulo: s.titulo,
          texto: s.texto,
          dados: s.dados ?? null,
          // O servidor não recebe "substituída" do aparelho: a que saiu sem decisão sobe pendente.
          status: s.status === 'substituida' ? 'pendente' : s.status,
          criadaEm: s.createdAt,
          decididaEm: s.decididaEm,
        }))
      }
      await cofre.enfileirar('ia.local', { alvo: { tipo: 'consulta', id: consultaId }, dados })
      n++
      if (e) {
        const m = (await cofre.meta<any>(`escuta:${e.id}`)) ?? {}
        await cofre.definirMeta(`escuta:${e.id}`, { ...m, localPendente: vazio(), localEnviado: somar(m.localEnviado, e.c) })
      }
      if (sugestoes.length) {
        const lista = await sugestoesLocais(cofre, consultaId)
        const subiu = new Set(sugestoes.slice(0, 40).map((s) => s.localId))
        for (const s of lista) if (subiu.has(s.localId)) s.enviada = s.status
        await gravarSugestoes(cofre, consultaId, lista)
      }
    }
  }
  return n
}
function somar(a: ContadoresLocais | undefined, b: ContadoresLocais): ContadoresLocais {
  const x = { ...vazio(), ...(a ?? {}) }
  return { segundos: x.segundos + b.segundos, trechos: x.trechos + b.trechos, caracteres: x.caracteres + b.caracteres, falhas: x.falhas + b.falhas, modelo: b.modelo ?? x.modelo }
}
