// GERADO de backend/app/services/compartilhado/ por scripts/copiar_compartilhado.mjs. Não edite aqui.
/**
 * O texto que a IA recebe sobre a consulta, montado a partir de dados já
 * lidos. Usado pelo servidor (services/ia/contexto.ts, que busca os dados no
 * banco) e pela IA do computador no modo contingência (o navegador monta com
 * o que está no cofre). Arquivo puro: nada de banco, data do sistema ou
 * biblioteca. O navegador recebe uma cópia (scripts/copiar_compartilhado.mjs).
 *
 * Minimização (LGPD, art. 6º, III): vão idade, sexo e o conteúdo clínico.
 * NÃO vão nome, CPF, RG, telefone, e-mail, endereço, convênio nem o nome do
 * médico. O nome do paciente é trocado por "[paciente]" quando aparece no
 * texto livre, e CPF, telefone e e-mail escritos no texto são removidos.
 * Texto livre pode citar terceiros; isso a máquina não garante.
 */

export function limpador(nomeCompleto: string | null | undefined) {
  const partes = String(nomeCompleto ?? '')
    .split(/\s+/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 3 && !/^(de|da|do|das|dos|e)$/i.test(p))
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const nomeRe = partes.length ? new RegExp(`(?<![\\p{L}])(${partes.map(esc).join('|')})(?![\\p{L}])`, 'giu') : null
  return (texto: unknown, max = 4000): string => {
    let t = String(texto ?? '')
    if (!t.trim()) return ''
    if (nomeRe) t = t.replace(nomeRe, '[paciente]').replace(/(\[paciente\]\s*)+/g, '[paciente] ')
    t = t
      .replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, '[removido]')
      .replace(/\(?\b\d{2}\)?\s?9?\d{4}-?\d{4}\b/g, '[removido]')
      .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[removido]')
    return t.trim().slice(0, max)
  }
}

export type Limpa = (texto: unknown, max?: number) => string

/** Valor de um bloco do modelo de prontuário em texto corrido. */
export function valorEmTexto(tipo: string, valor: unknown): string {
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

const VITAIS_ROTULO: Record<string, string> = {
  bp: 'PA (mmHg)',
  hr: 'FC (bpm)',
  rr: 'FR (irpm)',
  temp: 'Temperatura (°C)',
  spo2: 'SpO2 (%)',
  weight: 'Peso (kg)',
  height: 'Altura (cm)',
  glucose: 'Glicemia (mg/dL)',
  waist: 'Circunferência abdominal (cm)',
  headCirc: 'Perímetro cefálico (cm)',
}

function vitaisEmTexto(v: Record<string, unknown> | null | undefined): string {
  if (!v) return ''
  return Object.entries(v)
    .filter(([k, x]) => VITAIS_ROTULO[k] && x !== null && x !== undefined && x !== '')
    .map(([k, x]) => `${VITAIS_ROTULO[k]}: ${x}`)
    .join('; ')
}

/** O registro de uma consulta, só com o que o texto do contexto usa. */
export interface RegistroDoContexto {
  subjective?: string | null
  objective?: string | null
  assessment?: string | null
  plan?: string | null
  notes?: string | null
  blocks?: Record<string, unknown> | null
  layoutSnapshot?: { blocos?: Array<{ id: string; tipo: string; titulo: string; soap?: string | null }>; modelo?: { nome?: string | null } | null } | null
  vitals?: Record<string, unknown> | null
  cids?: Array<{ code?: string | null; description?: string | null }> | null
}

function registroEmTexto(r: RegistroDoContexto, limpa: Limpa, max: number): Record<string, string> {
  const saida: Record<string, string> = {}
  const por = (rotulo: string, valor: string) => {
    const t = limpa(valor, max)
    if (t) saida[rotulo] = saida[rotulo] ? `${saida[rotulo]}\n${t}` : t
  }
  por('S', r.subjective ?? '')
  por('O', r.objective ?? '')
  por('A', r.assessment ?? '')
  por('P', r.plan ?? '')
  por('Observações', r.notes ?? '')
  const defs = new Map((r.layoutSnapshot?.blocos ?? []).map((b) => [b.id, b]))
  for (const [id, valor] of Object.entries(r.blocks ?? {})) {
    const def = defs.get(id)
    if (!def) continue
    const t = valorEmTexto(def.tipo, valor)
    if (t) por(def.soap ?? 'Observações', `${def.titulo}: ${t}`)
  }
  const vit = vitaisEmTexto(r.vitals as any)
  if (vit) saida['Sinais vitais'] = vit
  if (r.cids?.length) saida['CID-10'] = r.cids.map((c) => [c.code, c.description].filter(Boolean).join(' ')).join('; ')
  return saida
}

export interface ItemDeReceita {
  texto: string
  origem: 'rascunho' | 'emitida'
}

/** Itens das receitas (não canceladas) de uma lista de documentos. */
export function itensDeReceita(docs: Array<{ type: string; status: string; payload: unknown }>): ItemDeReceita[] {
  const itens: ItemDeReceita[] = []
  for (const d of docs) {
    if (d.type !== 'prescription' || d.status === 'cancelled') continue
    for (const i of ((d.payload as any)?.items ?? []) as any[]) {
      const texto = [i?.medicationTitle, i?.activeIngredient, i?.freeText, i?.name].filter(Boolean).join('\n')
      if (texto.trim()) itens.push({ texto, origem: 'emitida' })
    }
  }
  return itens
}

export interface DadosDoContexto {
  /** dd/MM/yyyy, no fuso de São Paulo. */
  hoje: string
  medico: { especialidade: string | null; outras: string[] }
  consulta: { data: string; motivo: string | null }
  paciente: {
    nomeCompleto: string | null
    /** "38 anos", "12 meses"; nulo se a ficha não tem nascimento. */
    idade: string | null
    sexo: string | null
    alergias: string | null
    medicamentos: string | null
    diagnosticos: Array<{ code?: string | null; description?: string | null }> | null
    clinicos: string | null
    cirurgicos: string | null
    familiares: string | null
    habitos: string | null
  }
  registroAtual: RegistroDoContexto | null
  /** Texto de cada item das receitas desta consulta (itensDeReceita). */
  receitaAtual: string[]
  /** Da mais recente para a mais antiga, até 5. */
  anteriores: Array<{
    data: string
    especialidade: string | null
    motivo: string | null
    registro: RegistroDoContexto | null
    /** Nome de cada exame pedido. */
    exames: string[]
    /** Texto de cada item das receitas (itensDeReceita). */
    receita: string[]
  }>
}

export interface ContextoIa {
  texto: string
  /** Para "ver de onde veio cada dado". */
  fontes: string[]
}

/** Monta o texto do contexto clínico, já sem identificação. */
export function textoDoContexto(d: DadosDoContexto): ContextoIa {
  const limpa = limpador(d.paciente.nomeCompleto)
  const L: string[] = []
  const fontes: string[] = ['ficha do paciente']
  L.push(`Data de hoje: ${d.hoje}`)
  L.push(`Médico: especialidade ${d.medico.especialidade ?? 'não informada'}${d.medico.outras.length ? ` (também ${d.medico.outras.join(', ')})` : ''}`)
  const modelo = d.registroAtual?.layoutSnapshot?.modelo?.nome
  L.push(
    `Consulta atual: ${d.consulta.data}` +
      (d.consulta.motivo ? `, motivo informado: ${limpa(d.consulta.motivo, 200)}` : '') +
      (modelo ? `, modelo de prontuário: ${modelo}` : '')
  )

  L.push('', '## Paciente (ficha)')
  const p = d.paciente
  L.push(`Idade: ${p.idade ?? 'não informada'}`)
  L.push(`Sexo: ${p.sexo === 'M' ? 'masculino' : p.sexo === 'F' ? 'feminino' : 'não informado'}`)
  const ficha: Array<[string, unknown]> = [
    ['Alergias', p.alergias],
    ['Medicamentos em uso', p.medicamentos],
    ['Diagnósticos (CID-10)', (p.diagnosticos ?? []).map((x) => [x.code, x.description].filter(Boolean).join(' ')).join('; ')],
    ['Antecedentes clínicos', p.clinicos],
    ['Antecedentes cirúrgicos', p.cirurgicos],
    ['Antecedentes familiares', p.familiares],
    ['Hábitos', p.habitos],
  ]
  for (const [rotulo, valor] of ficha) {
    const t = limpa(valor, 1500)
    L.push(`${rotulo}: ${t || 'nada registrado'}`)
  }

  L.push('', '## Registro da consulta atual (em andamento)')
  const reg = d.registroAtual ? registroEmTexto(d.registroAtual, limpa, 6000) : {}
  if (Object.keys(reg).length) for (const [k, v] of Object.entries(reg)) L.push(`${k}: ${v}`)
  else L.push('Nada escrito ainda.')
  const receitaAtual = d.receitaAtual.map((t) => limpa(t.split('\n')[0], 120))
  if (receitaAtual.length) L.push(`Receita emitida nesta consulta: ${receitaAtual.join('; ')}`)

  L.push('', '## Consultas anteriores (da mais recente para a mais antiga)')
  if (!d.anteriores.length) L.push('Nenhuma consulta anterior nesta clínica.')
  for (const a of d.anteriores) {
    L.push(`### Consulta de ${a.data}${a.especialidade ? ` (${a.especialidade})` : ''}${a.motivo ? `, motivo: ${limpa(a.motivo, 120)}` : ''}`)
    const t = a.registro ? registroEmTexto(a.registro, limpa, 1500) : {}
    if (Object.keys(t).length) {
      for (const [k, v] of Object.entries(t)) L.push(`${k}: ${v}`)
      fontes.push(`consulta de ${a.data}`)
    } else L.push('Sem registro escrito.')
    const exames = a.exames.map((nome) => limpa(nome, 80)).filter(Boolean)
    if (exames.length) L.push(`Exames pedidos: ${exames.join('; ')} (o sistema não registra resultado de exame)`)
    const receita = a.receita.map((t) => limpa(t.split('\n')[0], 120))
    if (receita.length) L.push(`Receita: ${receita.join('; ')}`)
  }

  return { texto: L.join('\n').slice(0, 40000), fontes }
}

/**
 * Dica da transcrição: o cenário e os termos da ficha (remédios, alergias,
 * diagnósticos) que podem ser ditos, para acertar nomes difíceis.
 */
export function textoDaDica(dicas?: { contexto?: string; palavras?: string[] } | null): string {
  const termos = (dicas?.palavras ?? []).map((p) => p.replace(/[<>\r\n]/g, ' ').trim()).filter(Boolean).slice(0, 40)
  return `${dicas?.contexto || 'Consulta médica em português do Brasil, conversa entre médico e paciente.'}${termos.length ? ` Termos que podem aparecer: ${termos.join(', ')}.` : ''}`.slice(0, 900)
}
