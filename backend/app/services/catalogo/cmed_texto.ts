import crypto from 'node:crypto'
import { dosesDoTitulo, volumeDoSubtitulo } from '#services/catalogo/dose_aplicacao'
import {
  normalizar,
  palavraPrincipal,
  classificarCatalogo,
  maisRigoroso,
  type TipoSncr,
} from '#services/compartilhado/classificacao_sncr'

/**
 * Lista de preços da CMED → linhas do catálogo. Funções puras (sem banco nem
 * rede), usadas pela rotina em services/catalogo/cmed.ts e pelo teste.
 * Desenho em claude/catalogo-cmed-e-fora-do-catalogo.md.
 */

/** Namespace fixo do UUID v5 dos itens da CMED (o id não pode mudar entre listas). */
const NAMESPACE = '6b1f4f2e-6a0b-5c3d-9e7f-0c4d2a1b8e55'

// ---------------------------------------------------------------------------
// Texto da CMED → campos do catálogo (funções puras, testadas sozinhas)
// ---------------------------------------------------------------------------

const MINUSCULAS = new Set(['de', 'da', 'do', 'das', 'dos', 'e', 'com', 'para', 'em', 'a', 'o'])

/** "SEMAVY" → "Semavy"; "CLORIDRATO DE SERTRALINA" → "Cloridrato de sertralina". */
export function tituloCmed(texto: string, primeiraMaiuscula = true): string {
  const palavras = limparEspacos(texto).toLowerCase().split(' ')
  return palavras
    .map((p, i) => {
      if (!p) return p
      if (i > 0 && MINUSCULAS.has(p)) return p
      if (i > 0 && !primeiraMaiuscula) return p
      return p.replace(/^(\p{L})/u, (c) => c.toUpperCase())
    })
    .join(' ')
}

export function limparEspacos(s: string | null | undefined): string {
  return String(s ?? '').replace(/[\u00a0\s]+/g, ' ').trim()
}

const UNIDADES: Record<string, string> = {
  MG: 'mg', MCG: 'mcg', UG: 'mcg', G: 'g', ML: 'mL', L: 'L', UI: 'UI', U: 'U', MEQ: 'mEq', MUI: 'MUI',
  MMOL: 'mmol', NG: 'ng', KG: 'kg', DOSE: 'dose', DOSES: 'doses', GOTA: 'gota', H: 'h', DIA: 'dia', ACION: 'acionamento',
}
/** Primeira palavra da forma farmacêutica: onde a concentração acaba. */
const COMECO_FORMA = new Set([
  'COM', 'COMP', 'CAP', 'SOL', 'SUS', 'XPE', 'CREM', 'POM', 'GEL', 'PO', 'PÓ', 'EMU', 'GRAN', 'ADES', 'PAS', 'LOC', 'AER',
  'SPR', 'DRG', 'ELX', 'SUP', 'XAMP', 'OVL', 'ESM', 'GOM', 'FILM', 'IMPL', 'PAST', 'DISP', 'SIST', 'ESP', 'BAST',
  'OLEO', 'ÓLEO', 'TINT', 'PEL', 'CPR', 'GLOB', 'SAB', 'LIQ',
])

/**
 * "1,34 MG/ML SOL INJ SC CT CAR..." → { conc: "1,34 mg/mL", resto: "SOL INJ SC CT CAR..." }.
 * "(50 + 1000) MG COM REV ..." → "50 mg + 1000 mg".
 */
export function concentracaoDaApresentacao(apresentacao: string): { conc: string | null; resto: string } {
  const tokens = limparEspacos(apresentacao).toUpperCase().split(' ')
  let i = 0
  while (i < tokens.length && !COMECO_FORMA.has(tokens[i])) i++
  const prefixo = tokens.slice(0, i).join(' ')
  const resto = tokens.slice(i).join(' ')
  if (!/\d/.test(prefixo) || i === tokens.length) return { conc: null, resto: i === tokens.length ? limparEspacos(apresentacao).toUpperCase() : resto }
  return { conc: formatarConcentracao(prefixo), resto }
}

function formatarConcentracao(bruto: string): string {
  let s = bruto.replace(/\s+/g, ' ').trim()
  // "(50 + 1000) MG" → "50 MG + 1000 MG"
  s = s.replace(/\(([^()]+)\)\s*([A-Z]+(?:\/[A-Z0-9,.]+)?)/g, (_, dentro: string, unid: string) =>
    dentro.split('+').map((p) => `${p.trim()} ${unid}`).join(' + ')
  )
  s = s.replace(/(\d)([A-Z])/g, '$1 $2')
  s = s.replace(/\s*\+\s*/g, ' + ').replace(/\s*\/\s*/g, '/')
  s = s.replace(/\b([A-Z]+)\b/g, (u: string) => UNIDADES[u] ?? u.toLowerCase())
  return s.trim()
}

type Genero = 'm' | 'f'
const NOMES: Record<string, [string, Genero]> = {
  COM: ['comprimido', 'm'], COMP: ['comprimido', 'm'], CAP: ['cápsula', 'f'], SOL: ['solução', 'f'], SUS: ['suspensão', 'f'],
  XPE: ['xarope', 'm'], CREM: ['creme', 'm'], POM: ['pomada', 'f'], GEL: ['gel', 'm'], PO: ['pó', 'm'],
  PÓ: ['pó', 'm'], EMU: ['emulsão', 'f'], GRAN: ['granulado', 'm'], ADES: ['adesivo', 'm'], PAS: ['pastilha', 'f'],
  LOC: ['loção', 'f'], AER: ['aerossol', 'm'], SPR: ['spray', 'm'], DRG: ['drágea', 'f'], ELX: ['elixir', 'm'],
  SUP: ['supositório', 'm'], XAMP: ['xampu', 'm'], OVL: ['óvulo', 'm'], ESM: ['esmalte', 'm'], GOM: ['goma', 'f'],
  FILM: ['filme', 'm'], IMPL: ['implante', 'm'],
}
/** Adjetivo: [masculino, feminino]. Frase fixa: o mesmo nos dois. */
const QUALIFICADORES: Record<string, [string, string]> = {
  REV: ['revestido', 'revestida'], ORODISP: ['orodispersível', 'orodispersível'], SUBL: ['sublingual', 'sublingual'],
  MAST: ['mastigável', 'mastigável'], EFEV: ['efervescente', 'efervescente'], DURA: ['duro', 'dura'],
  MOLE: ['mole', 'mole'], INJ: ['injetável', 'injetável'], OR: ['oral', 'oral'], OFT: ['oftálmico', 'oftálmica'],
  NAS: ['nasal', 'nasal'], TOP: ['tópico', 'tópica'], DERM: ['dermatológico', 'dermatológica'], VAG: ['vaginal', 'vaginal'],
  CAPI: ['capilar', 'capilar'], LIOF: ['liofilizado', 'liofilizada'], TRANSD: ['transdérmico', 'transdérmica'],
  INFUS: ['para infusão', 'para infusão'], INAL: ['para inalação', 'para inalação'], DIL: ['para diluição', 'para diluição'],
  RET: ['retal', 'retal'], OTO: ['otológico', 'otológica'], BUC: ['bucal', 'bucal'], DISP: ['dispersível', 'dispersível'],
}
const LIBERACAO: Record<string, string> = {
  PROL: 'de liberação prolongada', RETARD: 'de liberação retardada', CONTROL: 'de liberação controlada',
  MODIF: 'de liberação modificada', ENT: 'de liberação entérica', RAP: 'de liberação rápida',
}
/** Via (IV, IM, SC...) não faz parte da forma farmacêutica impressa. */
const VIAS = /^(IV|IM|SC|ID|IA|IT|EV|IM\/IV|IV\/IM|SC\/IV|IV\/SC|SC\/IM|IM\/SC|EP|PER)$/

/**
 * "COM REV LIB PROL CT BL..." → "Comprimido revestido de liberação prolongada".
 * "PO LIOF SOL INJ IV CT FA" → "Pó liofilizado para solução injetável".
 * Devolve null quando a primeira palavra não é uma forma conhecida.
 */
export function formaDaApresentacao(resto: string): string | null {
  const t = limparEspacos(resto).toUpperCase().split(' ')
  const primeira = NOMES[t[0]]
  if (!primeira) return null
  const partes: string[] = [primeira[0]]
  let genero: Genero = primeira[1]
  let gotas = false
  let spray = false
  let base = primeira[0]
  for (let i = 1; i < t.length; i++) {
    const k = t[i]
    if (VIAS.test(k)) continue
    if (k === 'LIB' && LIBERACAO[t[i + 1]]) {
      partes.push(LIBERACAO[t[i + 1]])
      i++
      continue
    }
    if (k === 'GOT') {
      gotas = true
      continue
    }
    if (k === 'SPR' && base !== 'spray') {
      spray = true
      continue
    }
    if (k === 'GEL' && base === 'cápsula') {
      partes.push('gelatinosa')
      continue
    }
    const q = QUALIFICADORES[k]
    if (q) {
      partes.push(genero === 'm' ? q[0] : q[1])
      continue
    }
    // "PÓ ... SOL INJ" → "pó para solução injetável"; "COM SUS" → "comprimido para suspensão".
    const outro = NOMES[k]
    if (outro && ['pó', 'comprimido', 'granulado'].includes(base) && ['solução', 'suspensão', 'emulsão'].includes(outro[0])) {
      partes.push(`para ${outro[0]}`)
      genero = outro[1]
      base = outro[0]
      continue
    }
    break
  }
  let texto = partes.join(' ')
  if (spray) texto += ' em spray'
  if (gotas) texto += ' em gotas'
  return texto.charAt(0).toUpperCase() + texto.slice(1)
}

/** "... CT 2 CAR VD TRANS X 3 ML + 2 CAN APLIC" → "2 × 3 mL"; "... X 30" → "30 un". */
export function embalagemDaApresentacao(apresentacao: string): string | null {
  const a = limparEspacos(apresentacao).toUpperCase()
  const todos = [...a.matchAll(/\bX\s*(\d+(?:[.,]\d+)?)\s*(ML|G|L|MG|DOSES?|UN|UNID|ACION)?(?![A-Z])/g)]
  if (!todos.length) return null
  const ultimo = todos[todos.length - 1]
  const unidade = ultimo[2] ? (UNIDADES[ultimo[2]] ?? ultimo[2].toLowerCase()) : 'un'
  const q = `${ultimo[1]} ${unidade === 'unid' ? 'un' : unidade}`
  const caixa = /\bCT\s+(?:X\s+)?(\d+)\s+(?:CAR|FA|AMP|SER|FR|BL|ENV|BG|TB|BOLS|FLAC)\b/.exec(a)
  return caixa && Number(caixa[1]) > 1 && unidade !== 'un' ? `${caixa[1]} × ${q}` : q
}

/** Unidade para "Unidades" na receita: caneta, frasco, comprimido... */
export function unidadeDaApresentacao(forma: string | null, apresentacao: string): [string, string] | null {
  const a = ` ${limparEspacos(apresentacao).toUpperCase()} `
  const f = normalizar(forma)
  if (f.startsWith('comprimido')) return ['comprimido', 'comprimidos']
  if (f.startsWith('capsula')) return ['cápsula', 'cápsulas']
  if (f.startsWith('dragea')) return ['drágea', 'drágeas']
  if (/ (CAN|SIST) APLIC| CAN /.test(a)) return ['caneta', 'canetas']
  if (/ SER /.test(a)) return ['seringa', 'seringas']
  if (/ FA /.test(a)) return ['frasco-ampola', 'frasco-ampolas']
  if (/ AMP /.test(a)) return ['ampola', 'ampolas']
  if (/ BG /.test(a)) return ['bisnaga', 'bisnagas']
  if (/ TB /.test(a)) return ['tubo', 'tubos']
  if (/ ENV /.test(a)) return ['envelope', 'envelopes']
  if (/ FR /.test(a)) return ['frasco', 'frascos']
  return null
}

/** UUID v5 (RFC 4122) a partir de um texto. */
export function uuidV5(nome: string, namespace = NAMESPACE): string {
  const ns = Buffer.from(namespace.replace(/-/g, ''), 'hex')
  const h = crypto.createHash('sha1').update(Buffer.concat([ns, Buffer.from(nome, 'utf8')])).digest()
  h[6] = (h[6] & 0x0f) | 0x50
  h[8] = (h[8] & 0x3f) | 0x80
  const x = h.subarray(0, 16).toString('hex')
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`
}

/** Chave de cada substância: "FOSFATO DE CODEÍNA" → "codeina". Associação: uma por componente. */
export function chavesDaSubstancia(texto: string, separador: RegExp): string[] | null {
  const partes = String(texto ?? '').split(separador).map((p) => p.trim()).filter(Boolean)
  if (!partes.length) return null
  const chaves: string[] = []
  for (const p of partes) {
    const k = palavraPrincipal(p)
    if (!k) return null
    chaves.push(k)
  }
  return [...new Set(chaves)].sort()
}

const grupoDaForma = (forma: string | null) => normalizar(forma).split(/\s+/)[0] || ''
const chaveConcentracao = (c: string | null) => normalizar(c).replace(/\s+/g, '').replace(/\./g, ',')

// ---------------------------------------------------------------------------
// O catálogo de sempre, para comparar e herdar o tipo de receita
// ---------------------------------------------------------------------------

/**
 * Versão das regras de montagem. Mudou a regra, a próxima checagem diária
 * refaz a lista que já está no banco (sem esperar a CMED publicar outra).
 *   1: primeira versão (26/12/2026)
 *   2: dose por aplicação no título das canetas (26/12/2026)
 */
export const REGRAS_CMED = '2'

export interface LinhaBase {
  title: string | null
  subtitle: string | null
  description: string | null
  list_type: string | null
  prescription_type: string | null
  ean1: string | null
}

export interface Referencia {
  eans: Set<string>
  marcaConcentracao: Set<string>
  /** chave da substância (componentes ordenados, "|") → itens do Cliquerx com ela. */
  porSubstancia: Map<string, Array<{ grupo: string; list_type: string | null; prescription_type: string | null; tipo: TipoSncr | null }>>
  /**
   * "substância|concentração|volume" → dose por aplicação que o Cliquerx põe
   * no título ("0,25 e 0,5 mg/dose"). null quando os itens discordam.
   */
  dosePorVolume: Map<string, string | null>
}

const RE_CONC_DESCRICAO = /\d+(?:[.,]\d+)*\s?(?:mg|mcg|µg|g|ml|ui|u|%|meq)(?:\s?\/\s?(?:\d+(?:[.,]\d+)?\s?)?(?:ml|g|dose))?/gi

export function montarReferencia(linhas: Iterable<LinhaBase>): Referencia {
  const eans = new Set<string>()
  const marcaConcentracao = new Set<string>()
  const porSubstancia: Referencia['porSubstancia'] = new Map()
  const dosePorVolume: Referencia['dosePorVolume'] = new Map()
  for (const r of linhas) {
    if (r.ean1) eans.add(String(r.ean1).trim())
    const marca = normalizar(r.title).split(/[^a-z0-9]+/)[0]
    const conc = [...String(r.description ?? r.title ?? '').matchAll(RE_CONC_DESCRICAO)].map((m) => m[0]).join('+')
    if (marca && conc) marcaConcentracao.add(`${marca}|${chaveConcentracao(conc)}`)
    const chaves = chavesDaSubstancia(String(r.description ?? '').replace(RE_CONC_DESCRICAO, ' '), /\+/)
    if (!chaves) continue
    const k = chaves.join('|')
    const dose = dosesDoTitulo(r.title)
    const volume = volumeDoSubtitulo(r.subtitle)
    if (dose && volume && conc) {
      const kd = `${k}|${chaveConcentracao(conc)}|${volume}`
      const atual = dosePorVolume.get(kd)
      dosePorVolume.set(kd, atual === undefined || atual === dose.texto ? dose.texto : null)
    }
    const lista = porSubstancia.get(k) ?? []
    lista.push({
      grupo: grupoDaForma((r.subtitle ?? '').split('•')[0]),
      list_type: r.list_type,
      prescription_type: r.prescription_type,
      tipo: classificarCatalogo(r.list_type, r.prescription_type, r.description),
    })
    porSubstancia.set(k, lista)
  }
  return { eans, marcaConcentracao, porSubstancia, dosePorVolume }
}

/** O tipo de receita da substância: mesma forma primeiro; entre eles, o mais rigoroso. */
function tipoHerdado(ref: Referencia, chave: string, grupo: string) {
  const todos = ref.porSubstancia.get(chave)
  if (!todos?.length) return null
  const mesmos = todos.filter((x) => x.grupo === grupo)
  const base = mesmos.length ? mesmos : todos
  let melhor = base[0]
  for (const x of base) {
    if (!melhor.tipo && x.tipo) melhor = x
    else if (melhor.tipo && x.tipo && maisRigoroso(melhor.tipo, x.tipo) === x.tipo && x.tipo !== melhor.tipo) melhor = x
  }
  return melhor
}

export interface LinhaNova {
  id: string
  title: string
  subtitle: string
  description: string
  laboratory_name: string | null
  category: string | null
  list_type: string | null
  prescription_type: string | null
  ean1: string | null
  unit_singular: string | null
  unit_plural: string | null
  cmed: Record<string, string | null>
}

export type Decisao =
  | { entra: true; linha: LinhaNova }
  | { entra: false; motivo: 'hospitalar' | 'duplicado' | 'incompleto' | 'seguranca' }

/** Uma linha da planilha → o item do catálogo, ou por que fica de fora. */
export function decidirLinha(c: Record<string, string>, ref: Referencia, lista: string): Decisao {
  const produto = limparEspacos(c['PRODUTO'])
  const apresentacao = limparEspacos(c['APRESENTAÇÃO'])
  const substancia = limparEspacos(c['SUBSTÂNCIA'])
  const ggrem = limparEspacos(c['CÓDIGO GGREM'])
  if (!produto || !apresentacao || !substancia || !ggrem) return { entra: false, motivo: 'incompleto' }
  if (normalizar(c['RESTRIÇÃO HOSPITALAR']) === 'sim') return { entra: false, motivo: 'hospitalar' }
  const ean = limparEspacos(c['EAN 1']).replace(/\D/g, '') || null
  if (ean && ref.eans.has(ean)) return { entra: false, motivo: 'duplicado' }

  const { conc, resto } = concentracaoDaApresentacao(apresentacao)
  const forma = formaDaApresentacao(resto)
  const marca = normalizar(produto).split(/[^a-z0-9]+/)[0]
  if (conc && ref.marcaConcentracao.has(`${marca}|${chaveConcentracao(conc)}`)) return { entra: false, motivo: 'duplicado' }

  const chaves = chavesDaSubstancia(substancia, /;/)
  const herdado = chaves ? tipoHerdado(ref, chaves.join('|'), grupoDaForma(forma)) : null
  const tarja = normalizar(c['TARJA'])
  let list_type: string | null = null
  let prescription_type: string | null = null
  if (herdado) {
    list_type = herdado.list_type
    prescription_type = herdado.prescription_type
  } else {
    // Substância que o catálogo não conhece: pode ser controlada de lista que
    // não sabemos. Só entra o que a tarja diz que não retém receita.
    if (!(tarja === 'tarja vermelha' || tarja === 'tarja sem tarja' || tarja === 'sem tarja')) {
      return { entra: false, motivo: 'seguranca' }
    }
    prescription_type = tarja === 'tarja vermelha' ? 'Simples' : null
  }

  const nomeSubstancia = substancia
    .split(';')
    .map((s) => tituloCmed(s, false))
    .join(' + ')
  const emb = embalagemDaApresentacao(apresentacao)
  const unidade = unidadeDaApresentacao(forma, apresentacao)
  // Caneta com dose por aplicação conhecida no catálogo (mesma substância,
  // concentração e volume): o título diz qual dose ela aplica, no padrão do
  // Cliquerx. "Semavy 1,34 mg/mL (0,25 e 0,5 mg/dose)".
  const volume = volumeDoSubtitulo(emb)
  const dose = chaves && conc && volume ? ref.dosePorVolume.get(`${chaves.join('|')}|${chaveConcentracao(conc)}|${volume}`) : null
  const titulo = `${tituloCmed(produto)}${conc ? ` ${conc}` : ''}${dose ? ` (${dose})` : ''}`.slice(0, 300)
  return {
    entra: true,
    linha: {
      id: uuidV5(`cmed:${ggrem}`),
      title: titulo,
      // Sem forma reconhecida, o subtítulo começa pelo "•": formaDe() devolve
      // vazio e a receita controlada manda preencher "Fora do catálogo".
      subtitle: `${forma ?? ''} • ${emb ?? apresentacao.toLowerCase()}`.trim().slice(0, 300),
      description: `${nomeSubstancia}${conc ? ` ${conc}` : ''}`.slice(0, 500),
      laboratory_name: tituloCmed(limparEspacos(c['LABORATÓRIO'])).slice(0, 200) || null,
      category: limparEspacos(c['TIPO DE PRODUTO (STATUS DO PRODUTO)']).replace(/^-+$/, '').slice(0, 50) || null,
      list_type,
      prescription_type,
      ean1: ean ? ean.slice(0, 20) : null,
      unit_singular: unidade?.[0] ?? null,
      unit_plural: unidade?.[1] ?? null,
      cmed: {
        ggrem,
        registro: limparEspacos(c['REGISTRO']) || null,
        substancia,
        apresentacao,
        tarja: limparEspacos(c['TARJA']) || null,
        lista,
        regras: REGRAS_CMED,
      },
    },
  }
}


/** O link do arquivo mais recente na página (o nome muda a cada publicação). */
export function acharArquivo(html: string, base: string): { url: string; nome: string; publicadaEm: string } | null {
  const re = /href="([^"]*?(lista_pmc_(\d{4})(\d{2})(\d{2})_[^"/]*?\.xlsx)[^"]*)"/gi
  let melhor: { url: string; nome: string; publicadaEm: string } | null = null
  for (const m of html.matchAll(re)) {
    const publicadaEm = `${m[3]}-${m[4]}-${m[5]}`
    const achado = { url: new URL(m[1].replace(/&amp;/g, '&'), base).toString(), nome: m[2], publicadaEm }
    if (!melhor || publicadaEm > melhor.publicadaEm) melhor = achado
  }
  return melhor
}
