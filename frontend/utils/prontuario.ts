/**
 * Prontuário em blocos: tipos e operações sobre a estrutura do modelo.
 *
 * A tela é uma pilha de linhas; cada linha divide 12 colunas entre os seus
 * blocos e tem um peso de altura. Assim a grade ocupa a tela inteira, sem
 * buraco e sem rolagem de página. Todo bloco pertence a uma letra do SOAP;
 * os quatro blocos base (S, O, A, P) não saem do modelo.
 *
 * As mesmas regras são conferidas no servidor (backend, services/prontuario).
 */
export type LetraSoap = 'S' | 'O' | 'A' | 'P'
export type TipoBloco = 'texto' | 'vitais' | 'lista' | 'sistemas'
export type CampoBase = 'subjective' | 'objective' | 'assessment' | 'plan' | 'notes'

export interface BlocoDef {
  id: string
  tipo: TipoBloco
  soap: LetraSoap | null
  base: CampoBase | null
  titulo: string
  dica?: string
  w: number
  frases?: string[]
  opcoes?: string[]
  campos?: string[]
  cid?: boolean
  atalhos?: boolean
}
export interface LinhaDef {
  peso: number
  blocos: BlocoDef[]
}
export interface Estrutura {
  linhas: LinhaDef[]
}
export interface ItemBiblioteca extends Omit<BlocoDef, 'id' | 'w'> {
  chave: string
  descricao: string
  escolheLetra?: boolean
}
export interface BlocoSnapshot {
  id: string
  tipo: TipoBloco
  soap: LetraSoap | null
  base: CampoBase | null
  titulo: string
  opcoes?: string[]
  campos?: string[]
}
export interface LayoutSnapshot {
  modelo: { ref: string; nome: string }
  blocos: BlocoSnapshot[]
}
export type ValorSistemas = Record<string, { e: 'n' | 'a'; nota?: string }>

export const LIMITES = { linhas: 5, blocosPorLinha: 4, blocos: 14, larguraMinima: 2 }

export const NOME_SOAP: Record<LetraSoap, string> = { S: 'Subjetivo', O: 'Objetivo', A: 'Avaliação', P: 'Plano' }
export const BASE_DA_LETRA: Record<LetraSoap, CampoBase> = { S: 'subjective', O: 'objective', A: 'assessment', P: 'plan' }

export interface CampoVital {
  chave: string
  rotulo: string
  unidade: string
  exemplo: string
  inteiros?: number
  casas?: number
  max?: number
}
export const VITAIS: Record<string, CampoVital> = {
  bp: { chave: 'bp', rotulo: 'PA', unidade: 'mmHg', exemplo: '120/80' },
  hr: { chave: 'hr', rotulo: 'FC', unidade: 'bpm', exemplo: '72', inteiros: 3, max: 300 },
  rr: { chave: 'rr', rotulo: 'FR', unidade: 'irpm', exemplo: '16', inteiros: 2, max: 80 },
  temp: { chave: 'temp', rotulo: 'Temp', unidade: '°C', exemplo: '36,5', inteiros: 2, casas: 1, max: 45 },
  spo2: { chave: 'spo2', rotulo: 'SpO₂', unidade: '%', exemplo: '98', inteiros: 3, max: 100 },
  weight: { chave: 'weight', rotulo: 'Peso', unidade: 'kg', exemplo: '70,5', inteiros: 3, casas: 2, max: 500 },
  height: { chave: 'height', rotulo: 'Altura', unidade: 'cm', exemplo: '170', inteiros: 3, casas: 1, max: 300 },
  imc: { chave: 'imc', rotulo: 'IMC', unidade: 'automático', exemplo: '-' },
  glucose: { chave: 'glucose', rotulo: 'Glicemia', unidade: 'mg/dL', exemplo: '95', inteiros: 4, max: 1500 },
  waist: { chave: 'waist', rotulo: 'Cintura', unidade: 'cm', exemplo: '88', inteiros: 3, casas: 1, max: 300 },
  headCirc: { chave: 'headCirc', rotulo: 'PC', unidade: 'cm', exemplo: '45', inteiros: 3, casas: 1, max: 100 },
}
export const ORDEM_VITAIS = ['bp', 'hr', 'rr', 'temp', 'spo2', 'weight', 'height', 'imc', 'glucose', 'waist', 'headCirc']

export function numeroBr(n: number, casas = 1): string {
  return new Intl.NumberFormat('pt-BR', { maximumFractionDigits: casas }).format(n)
}

/** IMC e a faixa de adulto (OMS). Para criança a faixa depende da idade: só o número. */
export function calcularImc(peso: unknown, alturaCm: unknown, adulto: boolean): { valor: string; faixa: string } | null {
  const kg = Number(peso)
  const m = Number(alturaCm) / 100
  if (!(kg > 0) || !(m > 0.3)) return null
  const v = kg / (m * m)
  if (!Number.isFinite(v) || v > 150) return null
  const faixa = !adulto ? '' : v < 18.5 ? 'baixo peso' : v < 25 ? 'eutrofia' : v < 30 ? 'sobrepeso' : 'obesidade'
  return { valor: numeroBr(v, 1), faixa }
}

export const clonar = <T>(v: T): T => JSON.parse(JSON.stringify(v))

export function todosOsBlocos(e: Estrutura | null | undefined): BlocoDef[] {
  return (e?.linhas ?? []).flatMap((l) => l.blocos)
}

export function novoIdDeBloco(e: Estrutura, prefixo: string): string {
  const usados = new Set(todosOsBlocos(e).map((b) => b.id))
  const base = (prefixo.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^[^a-z]+|_+$/g, '') || 'bloco').slice(0, 20)
  if (base.length >= 2 && !usados.has(base)) return base
  for (let i = 2; i < 99; i++) if (!usados.has(`${base}_${i}`)) return `${base}_${i}`
  return `b_${Date.now().toString(36)}`
}

/** Faz as larguras da linha somarem 12, mexendo primeiro no bloco mais largo. */
export function acertarLarguras(linha: LinhaDef) {
  const min = LIMITES.larguraMinima
  for (const b of linha.blocos) b.w = Math.max(min, Math.min(12, Math.round(b.w) || min))
  let sobra = 12 - linha.blocos.reduce((s, b) => s + b.w, 0)
  let guarda = 60
  while (sobra !== 0 && guarda-- > 0) {
    const ordenados = [...linha.blocos].sort((a, b) => b.w - a.w)
    if (sobra > 0) {
      // dá ao mais estreito
      ordenados[ordenados.length - 1].w++
      sobra--
    } else {
      const alvo = ordenados.find((b) => b.w > min)
      if (!alvo) break
      alvo.w--
      sobra++
    }
  }
}

function localizar(e: Estrutura, id: string): { li: number; bi: number } | null {
  for (let li = 0; li < e.linhas.length; li++) {
    const bi = e.linhas[li].blocos.findIndex((b) => b.id === id)
    if (bi >= 0) return { li, bi }
  }
  return null
}

function tirar(e: Estrutura, id: string): BlocoDef | null {
  const pos = localizar(e, id)
  if (!pos) return null
  const linha = e.linhas[pos.li]
  const [bloco] = linha.blocos.splice(pos.bi, 1)
  if (linha.blocos.length === 0) e.linhas.splice(pos.li, 1)
  else {
    // o vizinho herda a largura
    const vizinho = linha.blocos[Math.min(pos.bi, linha.blocos.length - 1)]
    vizinho.w += bloco.w
    acertarLarguras(linha)
  }
  return bloco
}

export type Destino =
  | { tipo: 'bloco'; id: string; lado: 'antes' | 'depois' }
  | { tipo: 'linha'; indice: number } // nova linha nesta posição (0 = topo)

/** Dá para soltar aqui? Devolve o motivo quando não dá. */
export function podeSoltar(e: Estrutura, destino: Destino, movendoId: string | null): string | null {
  if (destino.tipo === 'linha') {
    const origem = movendoId ? localizar(e, movendoId) : null
    const sozinho = origem ? e.linhas[origem.li].blocos.length === 1 : false
    if (e.linhas.length >= LIMITES.linhas && !sozinho) return `O modelo aceita até ${LIMITES.linhas} linhas.`
    return null
  }
  if (destino.id === movendoId) return 'É o mesmo bloco.'
  const pos = localizar(e, destino.id)
  if (!pos) return 'Bloco não encontrado.'
  const linha = e.linhas[pos.li]
  const jaNaLinha = movendoId ? linha.blocos.some((b) => b.id === movendoId) : false
  if (!jaNaLinha && linha.blocos.length >= LIMITES.blocosPorLinha) return `Cada linha aceita até ${LIMITES.blocosPorLinha} blocos.`
  if (!jaNaLinha && linha.blocos[pos.bi].w < LIMITES.larguraMinima * 2) return 'Não há espaço ao lado deste bloco.'
  return null
}

/** Coloca o bloco (novo ou já existente) no destino. Mexe em `e`. */
export function soltarBloco(e: Estrutura, bloco: BlocoDef, destino: Destino, jaExiste: boolean): boolean {
  if (podeSoltar(e, destino, jaExiste ? bloco.id : null)) return false
  if (destino.tipo === 'linha') {
    let indice = destino.indice
    if (jaExiste) {
      const antes = localizar(e, bloco.id)
      const linhaSumiu = antes && e.linhas[antes.li].blocos.length === 1
      tirar(e, bloco.id)
      if (linhaSumiu && antes!.li < indice) indice--
    }
    bloco.w = 12
    e.linhas.splice(Math.max(0, Math.min(indice, e.linhas.length)), 0, { peso: bloco.tipo === 'vitais' ? 1 : 2, blocos: [bloco] })
    return true
  }
  const mesmaLinha = jaExiste && localizar(e, bloco.id)?.li === localizar(e, destino.id)?.li
  if (mesmaLinha) {
    // só troca a ordem dentro da linha
    const linha = e.linhas[localizar(e, bloco.id)!.li]
    const de = linha.blocos.findIndex((b) => b.id === bloco.id)
    linha.blocos.splice(de, 1)
    const para = linha.blocos.findIndex((b) => b.id === destino.id) + (destino.lado === 'depois' ? 1 : 0)
    linha.blocos.splice(para, 0, bloco)
    return true
  }
  if (jaExiste) tirar(e, bloco.id)
  const pos = localizar(e, destino.id)
  if (!pos) return false
  const linha = e.linhas[pos.li]
  const alvo = linha.blocos[pos.bi]
  const metade = Math.max(LIMITES.larguraMinima, Math.floor(alvo.w / 2))
  alvo.w -= metade
  bloco.w = metade
  linha.blocos.splice(pos.bi + (destino.lado === 'depois' ? 1 : 0), 0, bloco)
  acertarLarguras(linha)
  return true
}

export function removerBloco(e: Estrutura, id: string): boolean {
  const pos = localizar(e, id)
  if (!pos) return false
  const b = e.linhas[pos.li].blocos[pos.bi]
  if (b.base && b.base !== 'notes') return false // S, O, A e P não saem
  tirar(e, id)
  return true
}

/** Passa `colunas` do vizinho da direita para o bloco (negativo devolve). */
export function redimensionar(e: Estrutura, id: string, colunas: number): boolean {
  const pos = localizar(e, id)
  if (!pos) return false
  const linha = e.linhas[pos.li]
  const vizinho = linha.blocos[pos.bi + 1] ?? linha.blocos[pos.bi - 1]
  if (!vizinho) return false
  const b = linha.blocos[pos.bi]
  const min = LIMITES.larguraMinima
  const delta = Math.max(min - b.w, Math.min(vizinho.w - min, Math.round(colunas)))
  if (!delta) return false
  b.w += delta
  vizinho.w -= delta
  return true
}

/** Acrescenta um bloco da biblioteca: linha nova embaixo ou, sem espaço, ao lado do mais largo da última linha. */
export function acrescentarDaBiblioteca(e: Estrutura, item: ItemBiblioteca): { bloco: BlocoDef | null; erro?: string } {
  if (todosOsBlocos(e).length >= LIMITES.blocos) return { bloco: null, erro: `O modelo aceita até ${LIMITES.blocos} blocos.` }
  if (item.base === 'notes' && todosOsBlocos(e).some((b) => b.base === 'notes')) {
    return { bloco: null, erro: 'O modelo já tem um bloco de Observações.' }
  }
  if (item.tipo === 'vitais' && todosOsBlocos(e).some((b) => b.tipo === 'vitais')) {
    return { bloco: null, erro: 'O modelo já tem um bloco de sinais vitais.' }
  }
  const { chave, descricao, escolheLetra, ...def } = item
  void descricao
  void escolheLetra
  const bloco: BlocoDef = { ...clonar(def), id: item.base === 'notes' ? 'observacoes' : novoIdDeBloco(e, chave), w: 12 }
  if (bloco.id === 'observacoes' && todosOsBlocos(e).some((b) => b.id === 'observacoes')) bloco.id = novoIdDeBloco(e, 'observacoes')
  if (e.linhas.length < LIMITES.linhas) {
    e.linhas.push({ peso: bloco.tipo === 'vitais' ? 1 : 2, blocos: [bloco] })
    return { bloco }
  }
  for (let li = e.linhas.length - 1; li >= 0; li--) {
    const linha = e.linhas[li]
    if (linha.blocos.length >= LIMITES.blocosPorLinha) continue
    const largo = [...linha.blocos].sort((a, b) => b.w - a.w)[0]
    if (largo.w < LIMITES.larguraMinima * 2) continue
    if (soltarBloco(e, bloco, { tipo: 'bloco', id: largo.id, lado: 'depois' }, false)) return { bloco }
  }
  return { bloco: null, erro: 'Não há espaço: remova um bloco ou aumente a largura de algum.' }
}

/** Erros que o servidor também recusaria, em palavras para o médico. null = válido. */
export function validarEstrutura(e: Estrutura): string | null {
  if (!e.linhas.length) return 'O modelo precisa de pelo menos uma linha.'
  const blocos = todosOsBlocos(e)
  for (const letra of ['S', 'O', 'A', 'P'] as LetraSoap[]) {
    if (blocos.filter((b) => b.base === BASE_DA_LETRA[letra]).length !== 1) return `Falta o bloco base do ${letra}.`
  }
  for (const linha of e.linhas) {
    if (linha.blocos.reduce((s, b) => s + b.w, 0) !== 12) return 'As larguras de uma linha não somam 12 colunas.'
  }
  for (const b of blocos) {
    if (!b.titulo.trim()) return 'Há um bloco sem nome.'
    if ((b.tipo === 'lista' || b.tipo === 'sistemas') && !(b.opcoes ?? []).some((o) => o.trim())) return `O bloco "${b.titulo}" precisa de pelo menos um item.`
    if (b.tipo === 'vitais' && !(b.campos ?? []).length) return 'O bloco de sinais vitais precisa de pelo menos um campo.'
  }
  return null
}

// ---------------------------------------------------------------------------
// Leitura de um registro como SOAP corrido
// ---------------------------------------------------------------------------
export function valorEmTexto(tipo: TipoBloco, valor: unknown): string {
  if (valor === null || valor === undefined) return ''
  if (tipo === 'texto') return String(valor)
  if (tipo === 'lista' && Array.isArray(valor)) return valor.join('; ')
  if (tipo === 'sistemas' && typeof valor === 'object') {
    return Object.entries(valor as ValorSistemas)
      .map(([nome, v]) => `${nome}: ${v.e === 'n' ? 'normal' : `alterado${v.nota ? ` (${v.nota})` : ''}`}`)
      .join('; ')
  }
  return ''
}

export function vitaisEmTexto(v: Record<string, unknown> | null | undefined): string {
  if (!v) return ''
  return ORDEM_VITAIS.filter((k) => k !== 'imc' && v[k] !== null && v[k] !== undefined && v[k] !== '')
    .map((k) => `${VITAIS[k].rotulo} ${typeof v[k] === 'number' ? numeroBr(v[k] as number, 2) : v[k]}${k === 'bp' ? '' : ` ${VITAIS[k].unidade}`}`)
    .join(' · ')
}

export interface RegistroLegivel {
  subjective?: string | null
  objective?: string | null
  assessment?: string | null
  plan?: string | null
  notes?: string | null
  vitals?: Record<string, unknown> | null
  blocks?: Record<string, unknown> | null
  cids?: Array<{ code: string; description?: string | null }> | null
  layoutSnapshot?: LayoutSnapshot | null
}

export interface SecaoSoap {
  letra: LetraSoap | null
  titulo: string
  itens: Array<{ rotulo: string | null; texto: string }>
}

/** O registro lido na ordem S, O, A, P, com cada bloco extra debaixo da sua letra. */
export function soapCorrido(r: RegistroLegivel | null | undefined): SecaoSoap[] {
  if (!r) return []
  const blocos = r.layoutSnapshot?.blocos ?? []
  const tituloBase = (base: CampoBase, padrao: string) => blocos.find((b) => b.base === base)?.titulo ?? padrao
  const secoes: SecaoSoap[] = (['S', 'O', 'A', 'P'] as LetraSoap[]).map((letra) => ({ letra, titulo: NOME_SOAP[letra], itens: [] }))
  const obs: SecaoSoap = { letra: null, titulo: 'Observações', itens: [] }
  const por = (letra: LetraSoap | null, rotulo: string | null, texto: string) => {
    if (!texto.trim()) return
    ;(letra ? secoes.find((s) => s.letra === letra)! : obs).itens.push({ rotulo, texto })
  }
  for (const letra of ['S', 'O', 'A', 'P'] as LetraSoap[]) {
    const base = BASE_DA_LETRA[letra]
    const titulo = tituloBase(base, NOME_SOAP[letra])
    por(letra, titulo === NOME_SOAP[letra] ? null : titulo, String((r as any)[base] ?? ''))
    if (letra === 'O') por('O', 'Sinais vitais', vitaisEmTexto(r.vitals))
    if (letra === 'A' && r.cids?.length) por('A', 'CID-10', r.cids.map((c) => [c.code, c.description].filter(Boolean).join(' ')).join('; '))
  }
  for (const b of blocos) {
    if (b.base !== null || b.tipo === 'vitais') continue
    por(b.soap, b.titulo, valorEmTexto(b.tipo, r.blocks?.[b.id]))
  }
  por(null, null, String(r.notes ?? ''))
  return [...secoes, obs].filter((s) => s.itens.length)
}

export function registroTemConteudo(r: RegistroLegivel | null | undefined): boolean {
  return soapCorrido(r).length > 0
}

/** Valor do mesmo bloco em outro registro (para "Última consulta"). */
export function valorDoBlocoEm(bloco: BlocoDef, r: RegistroLegivel | null | undefined): string {
  if (!r) return ''
  if (bloco.base) return String((r as any)[bloco.base] ?? '').trim()
  if (bloco.tipo === 'vitais') return vitaisEmTexto(r.vitals)
  const antigo = (r.layoutSnapshot?.blocos ?? []).find((b) => b.id === bloco.id && b.tipo === bloco.tipo)
  return antigo ? valorEmTexto(antigo.tipo, r.blocks?.[antigo.id]) : ''
}
