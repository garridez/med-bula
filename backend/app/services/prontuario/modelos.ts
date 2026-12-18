/**
 * Modelos de prontuário em blocos.
 *
 * Regra que não muda: todo bloco pertence a uma letra do SOAP. É isso que
 * mantém o registro no padrão, seja qual for o desenho da tela. Os quatro
 * blocos base (S, O, A, P) mudam de lugar, de tamanho e de nome, mas não
 * saem do modelo.
 *
 * A tela é uma pilha de linhas; cada linha divide 12 colunas entre os seus
 * blocos e tem um peso de altura. Assim a grade sempre ocupa a tela inteira,
 * sem buraco e sem rolagem de página.
 *
 * O modelo é só configuração. Nenhum dado clínico mora aqui.
 */

export type LetraSoap = 'S' | 'O' | 'A' | 'P'
export type TipoBloco = 'texto' | 'vitais' | 'lista' | 'sistemas'
export type CampoBase = 'subjective' | 'objective' | 'assessment' | 'plan' | 'notes'

export const CAMPOS_VITAIS = [
  'bp',
  'hr',
  'rr',
  'temp',
  'spo2',
  'weight',
  'height',
  'imc',
  'glucose',
  'waist',
  'headCirc',
] as const
export type CampoVital = (typeof CAMPOS_VITAIS)[number]

export interface BlocoDef {
  id: string
  tipo: TipoBloco
  soap: LetraSoap | null
  /** Coluna de medical_records onde o valor mora. null = medical_records.blocks[id]. */
  base: CampoBase | null
  titulo: string
  dica?: string
  /** Largura na linha, em colunas de 12. */
  w: number
  frases?: string[]
  opcoes?: string[]
  campos?: CampoVital[]
  /** Bloco de texto com CID-10 (só a avaliação). */
  cid?: boolean
  /** Bloco de texto com atalhos de receita, exames, atestado e retorno (só o plano). */
  atalhos?: boolean
}

export interface LinhaDef {
  peso: number
  blocos: BlocoDef[]
}

export interface Estrutura {
  linhas: LinhaDef[]
}

export interface ModeloPronto {
  chave: string
  nome: string
  descricao: string
  /** Códigos de app/utils/especialidades_cfm.ts. Vazio = serve a qualquer uma. */
  especialidades: string[]
  estrutura: Estrutura
}

const LETRA_DA_BASE: Record<Exclude<CampoBase, 'notes'>, LetraSoap> = {
  subjective: 'S',
  objective: 'O',
  assessment: 'A',
  plan: 'P',
}

// ---------------------------------------------------------------------------
// Blocos base e biblioteca
// ---------------------------------------------------------------------------
const VITAIS_PADRAO: CampoVital[] = ['bp', 'hr', 'rr', 'temp', 'spo2', 'weight', 'height', 'imc']

const S = (extra: Partial<BlocoDef> = {}): BlocoDef => ({
  id: 'subjetivo',
  tipo: 'texto',
  soap: 'S',
  base: 'subjective',
  titulo: 'Subjetivo',
  dica: 'queixas, sintomas relatados',
  w: 6,
  frases: ['Nega febre.', 'Nega alergias novas.', 'Sono preservado.', 'Sem queixas urinárias.'],
  ...extra,
})
const O = (extra: Partial<BlocoDef> = {}): BlocoDef => ({
  id: 'objetivo',
  tipo: 'texto',
  soap: 'O',
  base: 'objective',
  titulo: 'Objetivo',
  dica: 'exame físico, sinais clínicos',
  w: 6,
  frases: [
    'BEG, corado, hidratado, eupneico, acianótico, anictérico.',
    'ACV: RCR em 2T, BNF, sem sopros.',
    'AR: MV presente, sem RA.',
    'Abdome plano, flácido, indolor, RHA presentes.',
  ],
  ...extra,
})
const A = (extra: Partial<BlocoDef> = {}): BlocoDef => ({
  id: 'avaliacao',
  tipo: 'texto',
  soap: 'A',
  base: 'assessment',
  titulo: 'Avaliação',
  dica: 'hipótese diagnóstica',
  w: 4,
  cid: true,
  frases: [],
  ...extra,
})
const P = (extra: Partial<BlocoDef> = {}): BlocoDef => ({
  id: 'plano',
  tipo: 'texto',
  soap: 'P',
  base: 'plan',
  titulo: 'Plano',
  dica: 'conduta, tratamento, retorno',
  w: 5,
  atalhos: true,
  frases: ['Oriento sinais de alarme e retorno se piora.'],
  ...extra,
})
const OBS = (extra: Partial<BlocoDef> = {}): BlocoDef => ({
  id: 'observacoes',
  tipo: 'texto',
  soap: null,
  base: 'notes',
  titulo: 'Observações',
  dica: 'anotações fora do SOAP',
  w: 3,
  ...extra,
})
const VITAIS = (campos: CampoVital[] = VITAIS_PADRAO, extra: Partial<BlocoDef> = {}): BlocoDef => ({
  id: 'vitais',
  tipo: 'vitais',
  soap: 'O',
  base: null,
  titulo: 'Sinais vitais',
  w: 12,
  campos,
  ...extra,
})

export const SISTEMAS_PADRAO = [
  'Estado geral',
  'Pele e mucosas',
  'Cabeça e pescoço',
  'Cardiovascular',
  'Respiratório',
  'Abdome',
  'Neurológico',
  'Osteomuscular',
]

/** O que o médico pode acrescentar em "Personalizar". O id é gerado na hora. */
export const BIBLIOTECA: Array<Omit<BlocoDef, 'id' | 'w'> & { chave: string; descricao: string; escolheLetra?: boolean }> = [
  { chave: 'queixa', tipo: 'texto', soap: 'S', base: null, titulo: 'Queixa principal', descricao: 'Texto curto' },
  { chave: 'hda', tipo: 'texto', soap: 'S', base: null, titulo: 'História da doença atual', descricao: 'Texto longo com frases' },
  {
    chave: 'habitos',
    tipo: 'lista',
    soap: 'S',
    base: null,
    titulo: 'Hábitos de vida',
    descricao: 'Lista de marcação',
    opcoes: ['Tabagismo', 'Etilismo', 'Atividade física regular', 'Sono preservado', 'Alimentação equilibrada'],
  },
  { chave: 'antecedentes', tipo: 'texto', soap: 'S', base: null, titulo: 'Antecedentes', descricao: 'Texto' },
  {
    chave: 'sistemas',
    tipo: 'sistemas',
    soap: 'O',
    base: null,
    titulo: 'Exame físico por sistemas',
    descricao: 'Normal ou alterado, por sistema',
    opcoes: SISTEMAS_PADRAO,
  },
  { chave: 'vitais', tipo: 'vitais', soap: 'O', base: null, titulo: 'Sinais vitais', descricao: 'Você escolhe os campos', campos: VITAIS_PADRAO },
  { chave: 'problemas', tipo: 'texto', soap: 'A', base: null, titulo: 'Lista de problemas', descricao: 'Itens ativos e resolvidos' },
  { chave: 'orientacoes', tipo: 'texto', soap: 'P', base: null, titulo: 'Orientações ao paciente', descricao: 'Texto em linguagem simples' },
  { chave: 'retorno', tipo: 'texto', soap: 'P', base: null, titulo: 'Retorno', descricao: 'Prazo e o que reavaliar' },
  { chave: 'observacoes', tipo: 'texto', soap: null, base: 'notes', titulo: 'Observações', descricao: 'Anotações fora do SOAP' },
  { chave: 'texto', tipo: 'texto', soap: 'S', base: null, titulo: 'Texto livre', descricao: 'Você escolhe a letra do SOAP', escolheLetra: true },
  {
    chave: 'lista',
    tipo: 'lista',
    soap: 'S',
    base: null,
    titulo: 'Lista de marcação',
    descricao: 'Você escolhe a letra do SOAP',
    opcoes: ['Item 1', 'Item 2', 'Item 3'],
    escolheLetra: true,
  },
]

// ---------------------------------------------------------------------------
// Modelos prontos
// ---------------------------------------------------------------------------
export const MODELOS_PRONTOS: ModeloPronto[] = [
  {
    chave: 'soap',
    nome: 'SOAP padrão',
    descricao: 'Sinais vitais, S, O, A, P e observações.',
    especialidades: [],
    estrutura: {
      linhas: [
        { peso: 1, blocos: [VITAIS()] },
        { peso: 3, blocos: [S(), O()] },
        { peso: 3, blocos: [A(), P(), OBS()] },
      ],
    },
  },
  {
    chave: 'cronico',
    nome: 'Retorno de crônico',
    descricao: 'Adesão e hábitos, medidas com cintura e glicemia, lista de problemas.',
    especialidades: [
      'clinica_medica',
      'cardiologia',
      'endocrinologia_e_metabologia',
      'medicina_de_familia_e_comunidade',
      'geriatria',
      'nefrologia',
    ],
    estrutura: {
      linhas: [
        { peso: 1, blocos: [VITAIS(['bp', 'hr', 'weight', 'height', 'imc', 'waist', 'glucose', 'spo2'])] },
        {
          peso: 3,
          blocos: [
            S({ w: 5, frases: ['Refere uso regular das medicações.', 'Nega efeitos adversos.', 'Nega dor torácica ou dispneia.'] }),
            {
              id: 'adesao',
              tipo: 'lista',
              soap: 'S',
              base: null,
              titulo: 'Adesão e hábitos',
              w: 3,
              opcoes: ['Usa as medicações todo dia', 'Mede a pressão em casa', 'Atividade física regular', 'Dieta conforme orientado', 'Tabagismo', 'Etilismo'],
            },
            O({ w: 4 }),
          ],
        },
        {
          peso: 3,
          blocos: [
            { id: 'problemas', tipo: 'texto', soap: 'A', base: null, titulo: 'Lista de problemas', dica: 'ativos e resolvidos', w: 3 },
            A({ w: 4 }),
            P({ w: 5 }),
          ],
        },
      ],
    },
  },
  {
    chave: 'puericultura',
    nome: 'Puericultura',
    descricao: 'Crescimento, alimentação e sono, marcos do desenvolvimento, exame por sistemas.',
    especialidades: ['pediatria', 'medicina_de_familia_e_comunidade'],
    estrutura: {
      linhas: [
        { peso: 1, blocos: [VITAIS(['weight', 'height', 'headCirc', 'imc', 'temp', 'hr', 'rr', 'spo2'], { titulo: 'Crescimento e sinais vitais' })] },
        {
          peso: 3,
          blocos: [
            S({ titulo: 'Queixa e história', dica: 'relato do acompanhante', w: 6, frases: ['Acompanhante sem queixas.', 'Nega febre, vômitos ou internações desde a última consulta.', 'Vacinas em dia, conforme caderneta.'] }),
            {
              id: 'alimentacao_sono',
              tipo: 'lista',
              soap: 'S',
              base: null,
              titulo: 'Alimentação e sono',
              w: 3,
              opcoes: ['Aleitamento materno', 'Fórmula infantil', 'Alimentação complementar', 'Dorme a noite toda', 'Vitamina D em uso', 'Ferro em uso'],
            },
            {
              id: 'marcos',
              tipo: 'lista',
              soap: 'O',
              base: null,
              titulo: 'Marcos do desenvolvimento',
              dica: 'marque o que foi observado',
              w: 3,
              opcoes: ['Sustenta a cabeça', 'Senta sem apoio', 'Engatinha', 'Fica em pé com apoio', 'Anda sem apoio', 'Fala palavras', 'Forma frases'],
            },
          ],
        },
        {
          peso: 3,
          blocos: [
            {
              id: 'sistemas',
              tipo: 'sistemas',
              soap: 'O',
              base: null,
              titulo: 'Exame físico por sistemas',
              w: 4,
              opcoes: ['Estado geral', 'Pele e mucosas', 'Cabeça e fontanela', 'Cardiovascular', 'Respiratório', 'Abdome', 'Genitália', 'Quadris e membros'],
            },
            O({ titulo: 'Outros achados', dica: 'o que não coube nos sistemas', w: 2, frases: [] }),
            A({ w: 3 }),
            P({ w: 3, frases: ['Oriento prevenção de acidentes para a idade.', 'Mantenho aleitamento e alimentação complementar.'] }),
          ],
        },
      ],
    },
  },
  {
    chave: 'ginecologia',
    nome: 'Consulta ginecológica',
    descricao: 'História ginecológica e obstétrica e exame por sistemas.',
    especialidades: ['ginecologia_e_obstetricia', 'mastologia'],
    estrutura: {
      linhas: [
        { peso: 1, blocos: [VITAIS(['bp', 'hr', 'weight', 'height', 'imc'])] },
        {
          peso: 3,
          blocos: [
            S({ w: 6 }),
            {
              id: 'hgo',
              tipo: 'texto',
              soap: 'S',
              base: null,
              titulo: 'História ginecológica e obstétrica',
              dica: 'DUM, ciclos, G P A, método',
              w: 6,
              frases: ['DUM: ', 'Ciclos regulares.', 'G P A ', 'Método contraceptivo: ', 'Último preventivo: '],
            },
          ],
        },
        {
          peso: 3,
          blocos: [
            {
              id: 'sistemas',
              tipo: 'sistemas',
              soap: 'O',
              base: null,
              titulo: 'Exame físico',
              w: 4,
              opcoes: ['Estado geral', 'Mamas', 'Abdome', 'Genitália externa', 'Exame especular', 'Toque vaginal'],
            },
            O({ titulo: 'Outros achados', w: 2, frases: [] }),
            A({ w: 3 }),
            P({ w: 3 }),
          ],
        },
      ],
    },
  },
  {
    chave: 'psiquiatria',
    nome: 'Consulta psiquiátrica',
    descricao: 'História da doença atual e exame do estado mental.',
    especialidades: ['psiquiatria'],
    estrutura: {
      linhas: [
        {
          peso: 3,
          blocos: [
            S({ w: 4, frases: ['Refere melhora do humor.', 'Nega ideação suicida.', 'Refere uso regular das medicações.', 'Sono preservado.'] }),
            { id: 'hda', tipo: 'texto', soap: 'S', base: null, titulo: 'História da doença atual', w: 4 },
            {
              id: 'estado_mental',
              tipo: 'sistemas',
              soap: 'O',
              base: null,
              titulo: 'Exame do estado mental',
              w: 4,
              opcoes: ['Aparência e atitude', 'Consciência e orientação', 'Atenção e memória', 'Humor e afeto', 'Pensamento', 'Sensopercepção', 'Juízo e crítica'],
            },
          ],
        },
        { peso: 3, blocos: [O({ titulo: 'Outros achados', w: 3, frases: [] }), A({ w: 4 }), P({ w: 5 })] },
        { peso: 1, blocos: [VITAIS(['bp', 'hr', 'weight', 'height', 'imc'])] },
      ],
    },
  },
]

const PRONTO_POR_CHAVE = new Map(MODELOS_PRONTOS.map((m) => [m.chave, m]))

export function modeloPronto(chave: string): ModeloPronto | null {
  return PRONTO_POR_CHAVE.get(chave) ?? null
}

/** Modelos prontos com os da especialidade do médico primeiro. */
export function prontosParaEspecialidades(
  codigos: string[],
  principal: string | null = null
): Array<ModeloPronto & { daEspecialidade: boolean }> {
  const meus = new Set(codigos)
  const lista = MODELOS_PRONTOS.map((m) => ({ ...m, daEspecialidade: m.especialidades.some((c) => meus.has(c)) }))
  // Primeiro os da especialidade principal, depois os das outras, depois o resto.
  const peso = (m: (typeof lista)[number]) =>
    principal && m.especialidades.includes(principal) ? 0 : m.daEspecialidade ? 1 : 2
  return lista
    .map((m, i) => ({ m, i }))
    .sort((a, b) => peso(a.m) - peso(b.m) || a.i - b.i)
    .map((x) => x.m)
}

/** Referência do modelo que o médico usa sem ter escolhido nenhum. */
export function refPadraoParaEspecialidade(codigoPrincipal: string | null): string {
  if (codigoPrincipal) {
    const m = MODELOS_PRONTOS.find((x) => x.especialidades[0] === codigoPrincipal)
    if (m) return `p:${m.chave}`
  }
  return 'p:soap'
}

// ---------------------------------------------------------------------------
// Validação: o que vem da tela nunca é gravado sem passar por aqui.
// ---------------------------------------------------------------------------
export const LIMITES = {
  linhas: 5,
  blocosPorLinha: 4,
  blocos: 14,
  frases: 24,
  opcoes: 20,
  modelosPorMedico: 30,
} as const

export class ModeloInvalido extends Error {}

const texto = (v: unknown, max: number): string =>
  String(v ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)

function listaDeTextos(v: unknown, maxItens: number, maxTexto: number, manterEspacoFinal = false): string[] {
  if (!Array.isArray(v)) return []
  const vistos = new Set<string>()
  const saida: string[] = []
  for (const item of v) {
    let t = texto(item, maxTexto)
    // "DUM: " é frase que termina em espaço de propósito.
    if (manterEspacoFinal && typeof item === 'string' && /[:=]\s$/.test(item) && t.length < maxTexto) t += ' '
    if (!t.trim() || vistos.has(t)) continue
    vistos.add(t)
    saida.push(t)
    if (saida.length >= maxItens) break
  }
  return saida
}

/**
 * Confere e normaliza a estrutura de um modelo. Lança ModeloInvalido com
 * mensagem para o médico.
 */
export function normalizarEstrutura(entrada: unknown): Estrutura {
  const linhasIn = (entrada as any)?.linhas
  if (!Array.isArray(linhasIn) || linhasIn.length === 0) {
    throw new ModeloInvalido('O modelo precisa ter pelo menos uma linha de blocos.')
  }
  if (linhasIn.length > LIMITES.linhas) {
    throw new ModeloInvalido(`O modelo aceita até ${LIMITES.linhas} linhas, para caber na tela sem rolagem.`)
  }

  const ids = new Set<string>()
  const bases = new Map<CampoBase, number>()
  let vitais = 0
  let total = 0

  const linhas: LinhaDef[] = linhasIn.map((l: any) => {
    const blocosIn = l?.blocos
    if (!Array.isArray(blocosIn) || blocosIn.length === 0) {
      throw new ModeloInvalido('Há uma linha sem bloco. Remova a linha ou coloque um bloco nela.')
    }
    if (blocosIn.length > LIMITES.blocosPorLinha) {
      throw new ModeloInvalido(`Cada linha aceita até ${LIMITES.blocosPorLinha} blocos.`)
    }
    const peso = Math.min(6, Math.max(1, Math.round(Number(l?.peso) || 1)))

    const blocos: BlocoDef[] = blocosIn.map((b: any) => {
      total++
      const tipo = b?.tipo as TipoBloco
      if (!['texto', 'vitais', 'lista', 'sistemas'].includes(tipo)) {
        throw new ModeloInvalido('Tipo de bloco desconhecido.')
      }
      const id = String(b?.id ?? '')
      if (!/^[a-z][a-z0-9_]{1,31}$/.test(id)) throw new ModeloInvalido('Identificador de bloco inválido.')
      if (ids.has(id)) throw new ModeloInvalido('Há dois blocos com o mesmo identificador.')
      ids.add(id)

      const base = (b?.base ?? null) as CampoBase | null
      if (base !== null && !['subjective', 'objective', 'assessment', 'plan', 'notes'].includes(base)) {
        throw new ModeloInvalido('Campo base inválido.')
      }
      if (base) {
        if (tipo !== 'texto') throw new ModeloInvalido('Os blocos S, O, A, P e Observações são de texto.')
        bases.set(base, (bases.get(base) ?? 0) + 1)
      }

      // A letra do bloco base é fixa; a do bloco extra é obrigatória.
      let soap = (b?.soap ?? null) as LetraSoap | null
      if (base && base !== 'notes') soap = LETRA_DA_BASE[base]
      else if (base === 'notes') soap = null
      else if (!soap || !['S', 'O', 'A', 'P'].includes(soap)) {
        throw new ModeloInvalido('Todo bloco precisa pertencer a uma letra do SOAP (S, O, A ou P).')
      }

      const w = Math.round(Number(b?.w))
      if (!(w >= 1 && w <= 12)) throw new ModeloInvalido('Largura de bloco inválida.')

      const titulo = texto(b?.titulo, 40)
      if (!titulo) throw new ModeloInvalido('Todo bloco precisa de um nome.')

      const def: BlocoDef = { id, tipo, soap, base, titulo, w }
      const dica = texto(b?.dica, 60)
      if (dica) def.dica = dica

      if (tipo === 'texto') {
        def.frases = listaDeTextos(b?.frases, LIMITES.frases, 240, true)
        if (base === 'assessment') def.cid = b?.cid !== false
        if (base === 'plan') def.atalhos = b?.atalhos !== false
      } else if (tipo === 'vitais') {
        vitais++
        const campos = (Array.isArray(b?.campos) ? b.campos : []).filter((c: unknown) =>
          (CAMPOS_VITAIS as readonly string[]).includes(String(c))
        ) as CampoVital[]
        def.campos = [...new Set(campos)]
        if (def.campos.length === 0) throw new ModeloInvalido('O bloco de sinais vitais precisa de pelo menos um campo.')
      } else {
        def.opcoes = listaDeTextos(b?.opcoes, LIMITES.opcoes, 60)
        if (def.opcoes.length === 0) throw new ModeloInvalido(`O bloco "${titulo}" precisa de pelo menos um item.`)
      }
      return def
    })

    const soma = blocos.reduce((s, b) => s + b.w, 0)
    if (soma !== 12) throw new ModeloInvalido('As larguras dos blocos de cada linha precisam somar 12 colunas.')
    return { peso, blocos }
  })

  if (total > LIMITES.blocos) throw new ModeloInvalido(`O modelo aceita até ${LIMITES.blocos} blocos.`)
  for (const base of ['subjective', 'objective', 'assessment', 'plan'] as const) {
    const n = bases.get(base) ?? 0
    if (n !== 1) {
      throw new ModeloInvalido(
        `O modelo precisa ter exatamente um bloco base de cada letra do SOAP. Confira o ${LETRA_DA_BASE[base]}.`
      )
    }
  }
  if ((bases.get('notes') ?? 0) > 1) throw new ModeloInvalido('Só cabe um bloco de Observações.')
  if (vitais > 1) throw new ModeloInvalido('Só cabe um bloco de sinais vitais.')

  return { linhas }
}

// ---------------------------------------------------------------------------
// Fotografia gravada no registro
// ---------------------------------------------------------------------------
export interface BlocoSnapshot {
  id: string
  tipo: TipoBloco
  soap: LetraSoap | null
  base: CampoBase | null
  titulo: string
  opcoes?: string[]
  campos?: CampoVital[]
}

export interface LayoutSnapshot {
  modelo: { ref: string; nome: string }
  blocos: BlocoSnapshot[]
}

export function fotografar(ref: string, nome: string, estrutura: Estrutura): LayoutSnapshot {
  const blocos: BlocoSnapshot[] = []
  for (const linha of estrutura.linhas) {
    for (const b of linha.blocos) {
      const s: BlocoSnapshot = { id: b.id, tipo: b.tipo, soap: b.soap, base: b.base, titulo: b.titulo }
      if (b.opcoes) s.opcoes = b.opcoes
      if (b.campos) s.campos = b.campos
      blocos.push(s)
    }
  }
  return { modelo: { ref, nome }, blocos }
}

/**
 * Junta a fotografia nova com a que o registro já tinha: bloco que saiu do
 * modelo mas tem valor gravado continua descrito no registro (com o nome e
 * a letra de quando foi escrito).
 */
export function juntarSnapshot(
  novo: LayoutSnapshot,
  antigo: LayoutSnapshot | null | undefined,
  blocosComValor: Set<string>
): LayoutSnapshot {
  if (!antigo?.blocos?.length) return novo
  const presentes = new Set(novo.blocos.map((b) => b.id))
  const orfaos = antigo.blocos.filter((b) => !presentes.has(b.id) && b.base === null && blocosComValor.has(b.id))
  return orfaos.length ? { modelo: novo.modelo, blocos: [...novo.blocos, ...orfaos] } : novo
}

/** Valor de bloco extra, conferido pelo tipo. Devolve undefined se inválido, null para limpar. */
export function normalizarValorBloco(tipo: TipoBloco, valor: unknown): unknown {
  if (valor === null || valor === undefined) return null
  if (tipo === 'texto') {
    if (typeof valor !== 'string') return undefined
    const t = valor.replace(/\u0000/g, '').slice(0, 20000)
    return t.trim() ? t : null
  }
  if (tipo === 'lista') {
    if (!Array.isArray(valor)) return undefined
    const itens = listaDeTextos(valor, 40, 60)
    return itens.length ? itens : null
  }
  if (tipo === 'sistemas') {
    if (typeof valor !== 'object' || Array.isArray(valor)) return undefined
    const saida: Record<string, { e: 'n' | 'a'; nota?: string }> = {}
    let n = 0
    for (const [nome, v] of Object.entries(valor as Record<string, any>)) {
      const chave = texto(nome, 60)
      if (!chave || (v?.e !== 'n' && v?.e !== 'a')) continue
      const nota = v.e === 'a' ? String(v?.nota ?? '').replace(/\u0000/g, '').trim().slice(0, 300) : ''
      saida[chave] = nota ? { e: v.e, nota } : { e: v.e }
      if (++n >= 40) break
    }
    return n ? saida : null
  }
  return undefined
}

/** Texto corrido de um valor de bloco extra (para o SOAP corrido e para a IA). */
export function valorEmTexto(tipo: TipoBloco, valor: unknown): string {
  if (valor === null || valor === undefined) return ''
  if (tipo === 'texto') return String(valor)
  if (tipo === 'lista' && Array.isArray(valor)) return valor.join('; ')
  if (tipo === 'sistemas' && typeof valor === 'object') {
    return Object.entries(valor as Record<string, { e: string; nota?: string }>)
      .map(([nome, v]) => `${nome}: ${v.e === 'n' ? 'normal' : `alterado${v.nota ? ` (${v.nota})` : ''}`}`)
      .join('; ')
  }
  return ''
}
