import { DateTime } from 'luxon'
import Appointment from '#models/appointment'
import MedicalRecord from '#models/medical_record'
import Document from '#models/document'
import type Patient from '#models/patient'
import type User from '#models/user'
import { especialidadePrincipal } from '#utils/especialidades_cfm'
import { valorEmTexto, type BlocoSnapshot } from '#services/prontuario/modelos'
import type { ItemDeReceita } from '#services/ia/alertas'

/**
 * O que a IA recebe sobre a consulta.
 *
 * Minimização (LGPD, art. 6º, III): vão idade, sexo e o conteúdo clínico.
 * NÃO vão nome, CPF, RG, telefone, e-mail, endereço, convênio nem o nome do
 * médico. O nome do paciente é trocado por "[paciente]" quando aparece no
 * texto livre, e CPF, telefone e e-mail escritos no texto são removidos.
 * Texto livre pode citar terceiros; isso a máquina não garante.
 */
const ZONA = 'America/Sao_Paulo'

export function idadeDe(nascimento: DateTime | null | undefined, em: DateTime = DateTime.now()): string | null {
  if (!nascimento || !DateTime.isDateTime(nascimento) || !nascimento.isValid) return null
  const d = em.diff(nascimento, ['years', 'months']).toObject()
  const anos = Math.floor(d.years ?? 0)
  const meses = Math.floor(d.months ?? 0)
  if (anos < 0) return null
  if (anos >= 2) return `${anos} anos`
  const total = anos * 12 + meses
  return total === 1 ? '1 mês' : `${total} meses`
}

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

function registroEmTexto(r: MedicalRecord, limpa: (t: unknown, max?: number) => string, max: number): Record<string, string> {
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
  const defs = new Map<string, BlocoSnapshot>((r.layoutSnapshot?.blocos ?? []).map((b) => [b.id, b]))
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

export function itensDeReceita(docs: Document[]): ItemDeReceita[] {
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

export interface ContextoIa {
  texto: string
  /** Para "ver de onde veio cada dado". */
  fontes: string[]
}

/** Monta o contexto clínico da consulta, já sem identificação. */
export async function montarContexto(consulta: Appointment, medico: User, paciente: Patient): Promise<ContextoIa> {
  const limpa = limpador(paciente.fullName)
  const agora = DateTime.now().setZone(ZONA)
  const esp = especialidadePrincipal(medico)

  const atual = await MedicalRecord.query().where('appointment_id', consulta.id).orderBy('id', 'asc').first()

  const anteriores = await Appointment.query()
    .where('patient_id', paciente.id)
    .where('clinic_id', consulta.clinicId)
    .whereNot('id', consulta.id)
    .whereNot('status', 'cancelled')
    .where('scheduled_at', '<', consulta.scheduledAt.toSQL()!)
    .orderBy('scheduled_at', 'desc')
    .limit(5)
    .preload('doctor', (q) => q.select('id', 'specialty', 'especialidades', 'generalista'))
  const ids = anteriores.map((a) => a.id)
  const registros = ids.length ? await MedicalRecord.query().whereIn('appointment_id', ids).orderBy('id', 'desc') : []
  const porConsulta = new Map(registros.map((r) => [r.appointmentId, r]))
  const docs = ids.length
    ? await Document.semPdf().whereIn('appointment_id', ids).whereNot('status', 'cancelled').orderBy('created_at', 'asc')
    : []
  const docsAtuais = await Document.semPdf().where('appointment_id', consulta.id).whereNot('status', 'cancelled')

  const L: string[] = []
  const fontes: string[] = ['ficha do paciente']
  L.push(`Data de hoje: ${agora.toFormat('dd/MM/yyyy')}`)
  L.push(`Médico: especialidade ${esp.nome ?? 'não informada'}${esp.outras.length ? ` (também ${esp.outras.join(', ')})` : ''}`)
  L.push(
    `Consulta atual: ${consulta.scheduledAt.setZone(ZONA).toFormat('dd/MM/yyyy')}` +
      (consulta.reason ? `, motivo informado: ${limpa(consulta.reason, 200)}` : '') +
      (atual?.layoutSnapshot?.modelo?.nome ? `, modelo de prontuário: ${atual.layoutSnapshot.modelo.nome}` : '')
  )

  L.push('', '## Paciente (ficha)')
  const idade = idadeDe(paciente.birthDate, agora)
  L.push(`Idade: ${idade ?? 'não informada'}`)
  L.push(`Sexo: ${paciente.gender === 'M' ? 'masculino' : paciente.gender === 'F' ? 'feminino' : 'não informado'}`)
  const ficha: Array<[string, unknown]> = [
    ['Alergias', paciente.allergies],
    ['Medicamentos em uso', paciente.medicationsInUse],
    ['Diagnósticos (CID-10)', (paciente.diagnoses ?? []).map((d) => [d.code, d.description].filter(Boolean).join(' ')).join('; ')],
    ['Antecedentes clínicos', paciente.clinicalHistory],
    ['Antecedentes cirúrgicos', paciente.surgicalHistory],
    ['Antecedentes familiares', paciente.familyHistory],
    ['Hábitos', paciente.habits],
  ]
  for (const [rotulo, valor] of ficha) {
    const t = limpa(valor, 1500)
    L.push(`${rotulo}: ${t || 'nada registrado'}`)
  }

  L.push('', '## Registro da consulta atual (em andamento)')
  const reg = atual ? registroEmTexto(atual, limpa, 6000) : {}
  if (Object.keys(reg).length) for (const [k, v] of Object.entries(reg)) L.push(`${k}: ${v}`)
  else L.push('Nada escrito ainda.')
  const receitaAtual = itensDeReceita(docsAtuais).map((i) => limpa(i.texto.split('\n')[0], 120))
  if (receitaAtual.length) L.push(`Receita emitida nesta consulta: ${receitaAtual.join('; ')}`)

  L.push('', '## Consultas anteriores (da mais recente para a mais antiga)')
  if (!anteriores.length) L.push('Nenhuma consulta anterior nesta clínica.')
  for (const a of anteriores) {
    const data = a.scheduledAt.setZone(ZONA).toFormat('dd/MM/yyyy')
    const r = porConsulta.get(a.id)
    const espA = a.doctor ? especialidadePrincipal(a.doctor).nome : null
    L.push(`### Consulta de ${data}${espA ? ` (${espA})` : ''}${a.reason ? `, motivo: ${limpa(a.reason, 120)}` : ''}`)
    const t = r ? registroEmTexto(r, limpa, 1500) : {}
    if (Object.keys(t).length) {
      for (const [k, v] of Object.entries(t)) L.push(`${k}: ${v}`)
      fontes.push(`consulta de ${data}`)
    } else L.push('Sem registro escrito.')
    const exames = docs
      .filter((d) => d.appointmentId === a.id && d.type === 'exam_request')
      .flatMap((d) => (((d.payload as any)?.items ?? []) as any[]).map((i) => limpa(i?.name, 80)))
      .filter(Boolean)
    if (exames.length) L.push(`Exames pedidos: ${exames.join('; ')} (o sistema não registra resultado de exame)`)
    const receita = itensDeReceita(docs.filter((d) => d.appointmentId === a.id)).map((i) => limpa(i.texto.split('\n')[0], 120))
    if (receita.length) L.push(`Receita: ${receita.join('; ')}`)
  }

  return { texto: L.join('\n').slice(0, 40000), fontes }
}

// ------------------------------------------------------------------ escuta
export interface DicasDeEscuta {
  /** Uma frase sobre o cenário, sem dado que identifique o paciente. */
  contexto: string
  /** Termos que podem ser ditos na consulta (remédios, alergias, diagnósticos). */
  palavras: string[]
}

/**
 * Dicas para a transcrição acertar os nomes difíceis: os remédios, alergias e
 * diagnósticos que já estão na ficha e nas receitas deste paciente. São só
 * termos clínicos soltos; nome, CPF, telefone e e-mail não entram.
 */
export async function dicasParaEscuta(medico: User, paciente: Patient): Promise<DicasDeEscuta> {
  const limpa = limpador(paciente.fullName)
  const esp = especialidadePrincipal(medico)
  const palavras = new Set<string>()
  const colher = (texto: unknown) => {
    for (const parte of String(texto ?? '').split(/[,;\n\/]+| e /)) {
      // Fica o nome, sem dose nem posologia: "Losartana 50 mg 1x ao dia" vira "Losartana".
      const termo = limpa(parte, 80)
        .replace(/\[(paciente|removido)\]/g, ' ')
        .replace(/\(.*?\)/g, ' ')
        .split(/\s+\d/)[0]
        .replace(/[^\p{L}\p{N} .+-]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim()
      if (termo.length >= 3 && termo.length <= 40 && termo.split(' ').length <= 4 && !/^(nega|sem|nenhum|não|nao)\b/i.test(termo)) {
        palavras.add(termo)
      }
    }
  }
  colher(paciente.medicationsInUse)
  colher(paciente.allergies)
  for (const d of paciente.diagnoses ?? []) colher(d.description)

  const receitas = await Document.semPdf()
    .where('patient_id', paciente.id)
    .where('type', 'prescription')
    .whereNot('status', 'cancelled')
    .orderBy('created_at', 'desc')
    .limit(8)
  for (const item of itensDeReceita(receitas)) colher(item.texto.split('\n')[0])

  return {
    contexto: `Consulta médica em português do Brasil${esp.nome ? `, ${esp.nome}` : ''}. Conversa entre médico e paciente, às vezes com acompanhante.`,
    palavras: [...palavras].slice(0, 60),
  }
}
