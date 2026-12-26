import { DateTime } from 'luxon'
import Appointment from '#models/appointment'
import MedicalRecord from '#models/medical_record'
import Document from '#models/document'
import type Patient from '#models/patient'
import type User from '#models/user'
import { especialidadePrincipal } from '#utils/especialidades_cfm'
import type { ItemDeReceita } from '#services/ia/alertas'
import {
  limpador,
  textoDoContexto,
  itensDeReceita as itensDasReceitas,
  type ContextoIa,
  type DadosDoContexto,
  type RegistroDoContexto,
} from '#services/compartilhado/contexto_ia'

export { limpador, type ContextoIa }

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

export function itensDeReceita(docs: Document[]): ItemDeReceita[] {
  return itensDasReceitas(docs as any)
}

function registroDoContexto(r: MedicalRecord): RegistroDoContexto {
  return {
    subjective: r.subjective,
    objective: r.objective,
    assessment: r.assessment,
    plan: r.plan,
    notes: r.notes,
    blocks: r.blocks as any,
    layoutSnapshot: r.layoutSnapshot as any,
    vitals: r.vitals as any,
    cids: r.cids as any,
  }
}

/**
 * Os dados do contexto da consulta (o texto sai de textoDoContexto, em
 * compartilhado/, que o navegador também usa na IA do computador).
 */
export async function dadosDoContexto(consulta: Appointment, medico: User, paciente: Patient): Promise<DadosDoContexto> {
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

  return {
    hoje: agora.toFormat('dd/MM/yyyy'),
    medico: { especialidade: esp.nome ?? null, outras: esp.outras },
    consulta: { data: consulta.scheduledAt.setZone(ZONA).toFormat('dd/MM/yyyy'), motivo: consulta.reason ?? null },
    paciente: {
      nomeCompleto: paciente.fullName,
      idade: idadeDe(paciente.birthDate, agora),
      sexo: paciente.gender ?? null,
      alergias: paciente.allergies ?? null,
      medicamentos: paciente.medicationsInUse ?? null,
      diagnosticos: (paciente.diagnoses ?? null) as any,
      clinicos: paciente.clinicalHistory ?? null,
      cirurgicos: paciente.surgicalHistory ?? null,
      familiares: paciente.familyHistory ?? null,
      habitos: paciente.habits ?? null,
    },
    registroAtual: atual ? registroDoContexto(atual) : null,
    receitaAtual: itensDeReceita(docsAtuais).map((i) => i.texto),
    anteriores: anteriores.map((a) => {
      const r = porConsulta.get(a.id)
      return {
        data: a.scheduledAt.setZone(ZONA).toFormat('dd/MM/yyyy'),
        especialidade: a.doctor ? especialidadePrincipal(a.doctor).nome : null,
        motivo: a.reason ?? null,
        registro: r ? registroDoContexto(r) : null,
        exames: docs
          .filter((d) => d.appointmentId === a.id && d.type === 'exam_request')
          .flatMap((d) => (((d.payload as any)?.items ?? []) as any[]).map((i) => i?.name)),
        receita: itensDeReceita(docs.filter((d) => d.appointmentId === a.id)).map((i) => i.texto),
      }
    }),
  }
}

/** Monta o contexto clínico da consulta, já sem identificação. */
export async function montarContexto(consulta: Appointment, medico: User, paciente: Patient): Promise<ContextoIa> {
  return textoDoContexto(await dadosDoContexto(consulta, medico, paciente))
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
