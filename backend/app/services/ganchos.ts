import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import { lerConfiguracao } from '#services/configuracoes'

/**
 * Ganchos de conversa: assunto pessoal, não clínico, que o PACIENTE contou e
 * que o médico quer lembrar na próxima consulta. Modelo e travas em
 * claude/medbula-ganchos-e-escuta-automatica.md e na migration 0050.
 *
 * Não é prontuário (pode ser editado e apagado), não é perfil do paciente
 * (nada deduzido) e não sai daqui: nenhum documento, exportação ou tela de
 * outra pessoa lê esta tabela.
 */

export const CATEGORIAS = ['time', 'hobby', 'trabalho', 'familia', 'pet', 'viagem', 'interesse'] as const
export type CategoriaGancho = (typeof CATEGORIAS)[number]
export const MAX_ACEITOS = 12
export const MAX_SUGESTOES_POR_CONSULTA = 5
/** Sugestão da IA que o médico não olhou some depois disso. */
const DIAS_SUGESTAO = 30

export class GanchoErro extends Error {
  constructor(
    public status: number,
    message: string,
    public codigo: string
  ) {
    super(message)
  }
}

const semAcento = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

/**
 * Assuntos que não entram, venham da IA ou do médico. A lista é larga de
 * propósito: barrar um gancho inocente custa pouco; guardar fora do prontuário
 * um dado sensível do paciente custa caro. O que importa ao cuidado tem lugar
 * no prontuário.
 */
const PROIBIDOS: Array<{ assunto: string; re: RegExp }> = [
  {
    assunto: 'saúde',
    re: /\b(doenc|doente|diagnost|sintoma|cancer|tumor|diabet|hipertens|pressao alta|hiv|aids|depress|ansios|ansiedade|panico|bipolar|esquizo|autis|tdah|psiqui|psicolog|terapia|remedio|medicament|cirurgi|internad|internacao|tratamento|gravid|gestante|aborto|alcoolatra|alcoolism|bebe muito|fuma|fumante|tabag|drogas?|maconha|cocaina|vicio|viciad|obes|sobrepeso|deficien|cadeirante|infart|avc|alzheimer|demencia|suicid|faleceu|falecid|morreu|luto|viuv)\w*/,
  },
  {
    assunto: 'religião',
    re: /\b(relig|igreja|evangel|catolic|espirit|umband|candombl|ateu|ateia|crente|pastor(?! (alemao|belga|australiano|suico|maremano|de shetland))|padre|missa|culto|testemunha de jeova|budis|muculman|islam|judeu|judia|judaic|macon|deus|jesus|biblia|orac|reza)\w*/,
  },
  {
    assunto: 'política',
    re: /\b(politic|partido|eleic|vota|votou|eleitor|lula|bolsonar|petista|esquerd|direita|comunis|conservador|sindicat|militan|vereador|deputad)\w*/,
  },
  {
    assunto: 'orientação ou vida sexual',
    re: /\b(sexual\w*|sexo|gay|lesbic\w*|homossex\w*|bissex\w*|trans|transex\w*|transgener\w*|travesti|hetero\w*|amante|traiu|traicao|trair|infiel|libido|prostitu\w*|porn\w*)\b/,
  },
  {
    assunto: 'dinheiro',
    re: /(r\$|\b\d+[\d.,]*\s*(mil|milh\w*|reais|dolares|bitcoins?|btc)\b|\b(divida|devendo|endividad|falid|falencia|salario|patrimonio|heranca|desempregad|ganha \d|emprestimo|agiota|serasa|spc|pensao aliment)\w*)/,
  },
  {
    assunto: 'Justiça e polícia',
    re: /\b(pres[oa]|prisao|cadeia|crime|criminos|processad|boletim de ocorrencia|condenad|tornozeleira|medida protetiva|agress|violencia|abus|assedi|estupr|trafic)\w*/,
  },
  {
    assunto: 'conflito familiar ou opinião sobre o paciente',
    re: /\b(divorci|separ|briga|brigou|brigad|nervos|agressiv|teimos|mentiros|hipocondr|caloteir|mal educad|chato|chata|resistente|nao adere|nao colabora)\w*/,
  },
]

/** Devolve o assunto proibido que o texto toca, ou null. */
export function assuntoProibido(texto: string): string | null {
  const t = semAcento(texto)
  for (const p of PROIBIDOS) if (p.re.test(t)) return p.assunto
  return null
}

export function limparTexto(bruto: unknown): string {
  return String(bruto ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .replace(/[.;,\s]+$/, '')
    .slice(0, 140)
}

function serializar(g: any) {
  return {
    id: Number(g.id),
    texto: g.texto as string,
    categoria: g.categoria as CategoriaGancho,
    origem: g.origem as 'ia' | 'medico',
    status: g.status as 'sugerido' | 'aceito',
    consultaId: g.appointment_id ? Number(g.appointment_id) : null,
    criadoEm: new Date(g.criado_em).toISOString(),
  }
}

/** Ganchos do médico para o paciente: os aceitos e as sugestões da IA à espera. */
export async function listar(doctorId: number, patientId: number) {
  const r = await db.rawQuery(
    `SELECT * FROM patient_ganchos WHERE doctor_id = ? AND patient_id = ? ORDER BY (status = 'aceito') DESC, coalesce(aceito_em, criado_em), id`,
    [doctorId, patientId]
  )
  const todos = r.rows.map(serializar)
  return { aceitos: todos.filter((g: any) => g.status === 'aceito'), sugeridos: todos.filter((g: any) => g.status === 'sugerido'), maximo: MAX_ACEITOS }
}

async function contarAceitos(doctorId: number, patientId: number, client: any = db): Promise<number> {
  const r = await client.rawQuery(`SELECT count(*)::int AS n FROM patient_ganchos WHERE doctor_id = ? AND patient_id = ? AND status = 'aceito'`, [doctorId, patientId])
  return r.rows[0].n
}

function validar(textoBruto: unknown, categoria: unknown) {
  const texto = limparTexto(textoBruto)
  if (texto.length < 3) throw new GanchoErro(422, 'Escreva o assunto em uma frase curta.', 'TEXTO')
  if (!CATEGORIAS.includes(categoria as CategoriaGancho)) throw new GanchoErro(422, 'Escolha o tipo do assunto.', 'CATEGORIA')
  const proibido = assuntoProibido(texto)
  if (proibido) {
    throw new GanchoErro(
      422,
      `Este espaço não guarda assunto de ${proibido}. Se importa para o cuidado do paciente, registre no prontuário.`,
      'ASSUNTO_PROIBIDO'
    )
  }
  return { texto, categoria: categoria as CategoriaGancho }
}

const repetido = (e: any) => e?.code === '23505'

/** O médico escreve um gancho: já nasce aceito. */
export async function criar(doctor: { id: number; clinicId: number }, patientId: number, dados: { texto: unknown; categoria: unknown }) {
  const v = validar(dados.texto, dados.categoria)
  if ((await contarAceitos(doctor.id, patientId)) >= MAX_ACEITOS) {
    throw new GanchoErro(409, `São até ${MAX_ACEITOS} assuntos por paciente. Apague um para anotar outro.`, 'LIMITE')
  }
  try {
    const r = await db.rawQuery(
      `INSERT INTO patient_ganchos (clinic_id, patient_id, doctor_id, texto, categoria, origem, status, aceito_em)
       VALUES (?, ?, ?, ?, ?, 'medico', 'aceito', now()) RETURNING *`,
      [doctor.clinicId, patientId, doctor.id, v.texto, v.categoria]
    )
    return serializar(r.rows[0])
  } catch (e) {
    if (repetido(e)) throw new GanchoErro(409, 'Este assunto já está anotado.', 'REPETIDO')
    throw e
  }
}

async function doMedico(doctorId: number, id: number, client: any = db, travar = false) {
  const r = await client.rawQuery(`SELECT * FROM patient_ganchos WHERE id = ? AND doctor_id = ?${travar ? ' FOR UPDATE' : ''}`, [id, doctorId])
  return r.rows[0] ?? null
}

/** Aceita a sugestão da IA (o médico pode ajustar o texto ao aceitar). */
export async function aceitar(doctorId: number, id: number, ajuste: { texto?: unknown; categoria?: unknown } = {}) {
  return db.transaction(async (trx) => {
    const g = await doMedico(doctorId, id, trx, true)
    if (!g) throw new GanchoErro(404, 'Assunto não encontrado.', 'NAO_ENCONTRADO')
    if (g.status === 'aceito') return serializar(g)
    const v = validar(ajuste.texto ?? g.texto, ajuste.categoria ?? g.categoria)
    if ((await contarAceitos(doctorId, Number(g.patient_id), trx)) >= MAX_ACEITOS) {
      throw new GanchoErro(409, `São até ${MAX_ACEITOS} assuntos por paciente. Apague um para aceitar este.`, 'LIMITE')
    }
    const r = await trx.rawQuery(`UPDATE patient_ganchos SET status = 'aceito', aceito_em = now(), texto = ?, categoria = ? WHERE id = ? RETURNING *`, [
      v.texto,
      v.categoria,
      id,
    ])
    return serializar(r.rows[0])
  })
}

export async function editar(doctorId: number, id: number, dados: { texto?: unknown; categoria?: unknown }) {
  const g = await doMedico(doctorId, id)
  if (!g) throw new GanchoErro(404, 'Assunto não encontrado.', 'NAO_ENCONTRADO')
  const v = validar(dados.texto ?? g.texto, dados.categoria ?? g.categoria)
  try {
    const r = await db.rawQuery(`UPDATE patient_ganchos SET texto = ?, categoria = ? WHERE id = ? AND doctor_id = ? RETURNING *`, [v.texto, v.categoria, id, doctorId])
    return serializar(r.rows[0])
  } catch (e) {
    if (repetido(e)) throw new GanchoErro(409, 'Este assunto já está anotado.', 'REPETIDO')
    throw e
  }
}

/** Recusar a sugestão e apagar um gancho são a mesma coisa: a linha some. */
export async function apagar(doctorId: number, id: number): Promise<boolean> {
  const r = await db.rawQuery(`DELETE FROM patient_ganchos WHERE id = ? AND doctor_id = ? RETURNING id`, [id, doctorId])
  return r.rows.length > 0
}

/** Apaga tudo o que o médico anotou do paciente (pedido do paciente). */
export async function apagarTodos(doctorId: number, patientId: number): Promise<number> {
  const r = await db.rawQuery(`DELETE FROM patient_ganchos WHERE doctor_id = ? AND patient_id = ? RETURNING id`, [doctorId, patientId])
  return r.rows.length
}

/**
 * A escuta desta consulta pode gerar sugestão de gancho?
 * Dono ligou (admin), médico não desligou e, na teleconsulta, o paciente
 * aceitou o termo que fala dos assuntos pessoais.
 */
export async function permitidoNaConsulta(user: { id: number; preferencias?: any }, appointmentId: number): Promise<boolean> {
  const cfg = await lerConfiguracao('ia.escuta')
  if (!cfg.ganchos) return false
  if (user.preferencias?.ganchos === false) return false
  const sala = (
    await db
      .rawQuery(`SELECT consentimento_versao FROM tele_salas WHERE appointment_id = ? AND paciente_consentiu_em IS NOT NULL ORDER BY id DESC LIMIT 1`, [appointmentId])
      .catch(() => ({ rows: [] }))
  ).rows[0]
  if (sala && String(sala.consentimento_versao ?? '') < TERMO_COM_GANCHOS) return false
  return true
}
/** Primeira versão do termo da sala que informa a anotação de assuntos pessoais. */
export const TERMO_COM_GANCHOS = '2026-12-21b'

/** Textos já anotados (aceitos ou sugeridos), para o modelo não repetir. */
export async function existentes(doctorId: number, patientId: number): Promise<string[]> {
  const r = await db.rawQuery(`SELECT texto FROM patient_ganchos WHERE doctor_id = ? AND patient_id = ? ORDER BY id`, [doctorId, patientId])
  return r.rows.map((x: any) => x.texto as string)
}

/**
 * Guarda o que a IA sugeriu ao organizar a escuta. Passa pelo mesmo filtro do
 * que o médico escreve; o que não passa é descartado em silêncio (não é erro
 * do médico). Devolve quantas ficaram à espera dele.
 */
export async function guardarSugestoes(
  consulta: { id: number; clinicId: number; patientId: number },
  doctorId: number,
  sugestoes: Array<{ texto?: unknown; categoria?: unknown }>,
  modelo: string | null
): Promise<number> {
  let guardadas = 0
  const jaNaConsulta = (
    await db.rawQuery(`SELECT count(*)::int AS n FROM patient_ganchos WHERE doctor_id = ? AND appointment_id = ? AND origem = 'ia'`, [doctorId, consulta.id])
  ).rows[0].n
  for (const s of sugestoes) {
    if (jaNaConsulta + guardadas >= MAX_SUGESTOES_POR_CONSULTA) break
    const texto = limparTexto(s?.texto)
    if (texto.length < 3 || !CATEGORIAS.includes(s?.categoria as CategoriaGancho) || assuntoProibido(texto)) continue
    const r = await db.rawQuery(
      `INSERT INTO patient_ganchos (clinic_id, patient_id, doctor_id, texto, categoria, origem, status, appointment_id, modelo)
       VALUES (?, ?, ?, ?, ?, 'ia', 'sugerido', ?, ?) ON CONFLICT DO NOTHING RETURNING id`,
      [consulta.clinicId, consulta.patientId, doctorId, texto, s.categoria as string, consulta.id, modelo]
    )
    guardadas += r.rows.length
  }
  return guardadas
}

/** Sugestão que o médico não olhou em 30 dias some: saída de IA sem revisão não fica guardada. */
export async function limparSugestoesVelhas() {
  const r = await db.rawQuery(`DELETE FROM patient_ganchos WHERE status = 'sugerido' AND criado_em < now() - make_interval(days => ?) RETURNING id`, [DIAS_SUGESTAO])
  if (r.rows.length) logger.info({ apagadas: r.rows.length }, '[ganchos] sugestões sem resposta apagadas')
}
