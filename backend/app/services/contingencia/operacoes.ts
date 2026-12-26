import crypto from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { DateTime } from 'luxon'
import Appointment from '#models/appointment'
import MedicalRecord from '#models/medical_record'
import type User from '#models/user'
import { canonico, blocoValido, valorDoBloco, type BlocoContingencia } from '#services/compartilhado/canonico'
import {
  aplicarPatchRegistro,
  travarConsulta,
  CONSULTA_ENCERRADA,
  VITAIS_REGISTRO,
  type PatchRegistro,
} from '#services/prontuario/patch_registro'
import { patchMedicalRecordValidator } from '#validators/medical_record'
import { createPatientValidator } from '#validators/patient'
import { pedidoVivoDaConsulta } from '#services/rede/atendimento'
import { iaConfig } from '#services/ia/cliente'
import { fecharVivo } from '#services/ia/vivo'

/**
 * Operações da contingência (claude/medbula-contingencia-modelo.md, seção 6).
 *
 * Cada operação vem do aparelho com um uuid, um `seq` crescente e a hora do
 * aparelho. Aqui ela é aplicada numa transação só, que também grava a linha
 * em `contingencia_operacoes`: aplicou, ficou gravada; falhou, nada fica.
 * Reenviar a mesma operação devolve o resultado gravado (idempotência).
 *
 * Ordem: nada passa na frente de uma operação anterior do mesmo aparelho. Um
 * buraco no `seq` faz o resto do lote esperar (`aguardando`).
 */
export const PROTOCOLO = 1

export const TIPOS = [
  'paciente.criar',
  'consulta.encaixe',
  'consulta.status',
  'prontuario.bloco',
  'documento.papel',
  'consulta.finalizar',
  'escuta.abrir',
  'acesso.ficha',
  'ia.local',
] as const
export type TipoOperacao = (typeof TIPOS)[number]

export interface OperacaoEntrada {
  id: string
  seq: number
  tipo: TipoOperacao
  alvo?: { tipo: 'consulta' | 'paciente'; id: string | number } | null
  dados?: Record<string, any> | null
  base?: string | null
  criadaEm: string
}

export type Situacao = 'aplicada' | 'conflito' | 'recusada'

export interface ResultadoOperacao {
  id: string
  seq: number
  resultado: Situacao | 'ja_aplicada' | 'aguardando'
  /** Para `ja_aplicada`: o que foi gravado da primeira vez. */
  gravado?: Situacao
  motivo?: string | null
  mensagem?: string
  retorno?: Record<string, unknown>
}

/** Desfecho de uma operação, antes de gravar a linha dela. */
interface Desfecho {
  resultado: Situacao
  motivo?: string
  mensagem?: string
  alvo?: { tipo: 'consulta' | 'paciente' | 'registro' | 'documento' | 'escuta'; id: string } | null
  retorno?: Record<string, unknown>
}

const LIMITE_RETORNO = 1500

export function sha256(texto: string | Buffer) {
  return crypto.createHash('sha256').update(texto).digest('hex')
}

export function hashDoValor(valor: unknown) {
  return sha256(canonico(valor ?? null))
}

class Recusa extends Error {
  constructor(
    public motivo: string,
    message: string
  ) {
    super(message)
  }
}

interface Contexto {
  trx: TransactionClientContract
  user: User
  aparelhoId: string
  op: OperacaoEntrada
  /** Hora do aparelho corrigida pelo desvio do relógio (e nunca no futuro). */
  hora: DateTime
  /** Desvio do relógio do aparelho, para corrigir outras horas que a operação traz. */
  desvioS: number
}

// ---------------------------------------------------------------------------
// Lote
// ---------------------------------------------------------------------------

export async function processarLote(
  user: User,
  aparelhoId: string,
  ops: OperacaoEntrada[],
  desvioRelogioS: number,
  versaoApp: string
): Promise<ResultadoOperacao[]> {
  const ordenadas = [...ops].sort((a, b) => a.seq - b.seq)
  const saida: ResultadoOperacao[] = []
  let esperando = false
  for (const op of ordenadas) {
    if (esperando) {
      saida.push({ id: op.id, seq: op.seq, resultado: 'aguardando' })
      continue
    }
    const r = await processarUma(user, aparelhoId, op, desvioRelogioS, versaoApp)
    if (r.resultado === 'aguardando') esperando = true
    saida.push(r)
  }
  return saida
}

async function processarUma(
  user: User,
  aparelhoId: string,
  op: OperacaoEntrada,
  desvioRelogioS: number,
  versaoApp: string
): Promise<ResultadoOperacao> {
  const hashPayload = sha256(canonico({ tipo: op.tipo, alvo: op.alvo ?? null, dados: op.dados ?? null, base: op.base ?? null }))
  return db.transaction(async (trx) => {
    // Uma operação de cada vez por aparelho: duas abas sincronizando não se atropelam.
    await trx.rawQuery('SELECT pg_advisory_xact_lock(?, hashtext(?))', [7057, aparelhoId])

    const ja = await trx.from('contingencia_operacoes').where('id', op.id).first()
    if (ja) {
      if (ja.aparelho_id !== aparelhoId) {
        return { id: op.id, seq: op.seq, resultado: 'recusada', motivo: 'OPERACAO_DE_OUTRO', mensagem: 'Operação de outro aparelho.' }
      }
      if (ja.payload_sha256 !== hashPayload) {
        return { id: op.id, seq: op.seq, resultado: 'recusada', motivo: 'OPERACAO_ADULTERADA', mensagem: 'O conteúdo desta operação mudou depois de enviado.' }
      }
      return { id: op.id, seq: op.seq, resultado: 'ja_aplicada', gravado: ja.resultado, motivo: ja.motivo, retorno: ja.retorno ?? {} }
    }
    const mesmoSeq = await trx.from('contingencia_operacoes').where('aparelho_id', aparelhoId).where('seq', op.seq).first()
    if (mesmoSeq) {
      return { id: op.id, seq: op.seq, resultado: 'recusada', motivo: 'SEQ_REPETIDO', mensagem: 'Já existe outra operação com este número neste aparelho.' }
    }
    const ultimo = await trx.from('contingencia_operacoes').where('aparelho_id', aparelhoId).max('seq as m').first()
    const proximo = Number(ultimo?.m ?? 0) + 1
    if (op.seq > proximo) return { id: op.id, seq: op.seq, resultado: 'aguardando' }

    const hora = horaCorrigida(op.criadaEm, desvioRelogioS)
    const ctx: Contexto = { trx, user, aparelhoId, op, hora, desvioS: desvioRelogioS }
    let d: Desfecho
    await trx.rawQuery('SAVEPOINT contingencia_op')
    try {
      d = await aplicar(ctx)
    } catch (e: any) {
      await trx.rawQuery('ROLLBACK TO SAVEPOINT contingencia_op')
      if (e instanceof Recusa) d = { resultado: 'recusada', motivo: e.motivo, mensagem: e.message }
      else {
        // Erro inesperado: a operação fica recusada (o aparelho guarda o conteúdo
        // e mostra ao usuário) para não travar a fila inteira atrás dela.
        console.error('[contingencia] operação falhou', op.tipo, e?.message)
        d = { resultado: 'recusada', motivo: 'ERRO_SERVIDOR', mensagem: 'O servidor não conseguiu aplicar esta operação.' }
      }
    }
    await trx.rawQuery('RELEASE SAVEPOINT contingencia_op')

    let retorno = d.retorno ?? {}
    if (JSON.stringify(retorno).length > LIMITE_RETORNO) retorno = {}
    await trx.table('contingencia_operacoes').insert({
      id: op.id,
      aparelho_id: aparelhoId,
      clinic_id: user.clinicId,
      user_id: user.id,
      seq: op.seq,
      tipo: op.tipo,
      alvo_tipo: d.alvo?.tipo ?? null,
      alvo_id: d.alvo ? String(d.alvo.id) : null,
      // Nunca depois da chegada (o relógio do Node anda à frente do now() da transação).
      criada_no_aparelho_em: trx.raw('LEAST(?::timestamptz, now())', [hora.toJSDate()]),
      desvio_relogio_s: Math.round(desvioRelogioS),
      resultado: d.resultado,
      motivo: d.resultado === 'aplicada' ? null : (d.motivo ?? 'SEM_MOTIVO'),
      payload_sha256: hashPayload,
      versao_app: versaoApp.slice(0, 20),
      retorno: JSON.stringify(retorno),
    })
    return { id: op.id, seq: op.seq, resultado: d.resultado, motivo: d.motivo ?? null, mensagem: d.mensagem, retorno }
  })
}

/** Hora do aparelho menos o desvio medido; nunca depois de agora. */
export function horaCorrigida(criadaEm: string, desvioRelogioS: number): DateTime {
  const agora = DateTime.now()
  const dt = DateTime.fromISO(criadaEm)
  if (!dt.isValid) return agora
  const corrigida = dt.minus({ seconds: Number(desvioRelogioS) || 0 })
  return corrigida > agora ? agora : corrigida
}

async function aplicar(ctx: Contexto): Promise<Desfecho> {
  switch (ctx.op.tipo) {
    case 'paciente.criar':
      return pacienteCriar(ctx)
    case 'consulta.encaixe':
      return consultaEncaixe(ctx)
    case 'consulta.status':
      return consultaStatus(ctx)
    case 'prontuario.bloco':
      return prontuarioBloco(ctx)
    case 'documento.papel':
      return documentoPapel(ctx)
    case 'consulta.finalizar':
      return consultaFinalizar(ctx)
    case 'escuta.abrir':
      return escutaAbrir(ctx)
    case 'acesso.ficha':
      return acessoFicha(ctx)
    case 'ia.local':
      return iaLocal(ctx)
    default:
      throw new Recusa('TIPO_DESCONHECIDO', 'Tipo de operação desconhecido.')
  }
}

// ---------------------------------------------------------------------------
// Apoio
// ---------------------------------------------------------------------------

/** Id criado por outra operação deste aparelho ("p_..." ou "c_..."). */
async function idLocal(ctx: Contexto, local: string, campo: 'pacienteId' | 'consultaId' | 'escutaId'): Promise<number | null> {
  const r = await ctx.trx
    .from('contingencia_operacoes')
    .where('aparelho_id', ctx.aparelhoId)
    .whereRaw(`retorno->>'localId' = ?`, [local])
    .select('retorno')
    .first()
  const v = r?.retorno?.[campo]
  return typeof v === 'number' ? v : null
}

async function idDoAlvo(ctx: Contexto, valor: string | number | null | undefined, campo: 'pacienteId' | 'consultaId') {
  if (typeof valor === 'number' && Number.isInteger(valor) && valor > 0) return valor
  if (typeof valor === 'string' && /^\d{1,10}$/.test(valor)) return Number(valor)
  if (typeof valor === 'string' && /^[pc]_[0-9a-f-]{8,40}$/.test(valor)) {
    const id = await idLocal(ctx, valor, campo)
    if (id) return id
    throw new Recusa('ALVO_LOCAL_DESCONHECIDO', 'O cadastro feito sem conexão, de que esta operação depende, não chegou.')
  }
  throw new Recusa('ALVO_INVALIDO', 'Alvo inválido.')
}

async function consultaDaClinica(ctx: Contexto, alvo: OperacaoEntrada['alvo']) {
  if (!alvo || alvo.tipo !== 'consulta') throw new Recusa('ALVO_INVALIDO', 'A operação precisa de uma consulta.')
  const id = await idDoAlvo(ctx, alvo.id, 'consultaId')
  const consulta = await Appointment.query({ client: ctx.trx }).where('id', id).where('clinic_id', ctx.user.clinicId!).first()
  if (!consulta) throw new Recusa('CONSULTA_NAO_ENCONTRADA', 'Consulta não encontrada.')
  return consulta
}

/**
 * Versão da consulta: o `updated_at` em milissegundos. O aparelho tira a dele
 * do `updatedAt` que a API devolve (Date.parse), sem precisar de campo novo.
 */
export async function versaoDaConsulta(trx: TransactionClientContract, id: number): Promise<string> {
  const r = await trx.rawQuery(`SELECT floor(extract(epoch FROM updated_at) * 1000)::bigint::text AS v FROM appointments WHERE id = ?`, [id])
  return String(r.rows[0]?.v ?? '')
}

/** A base que o aparelho mandou, em milissegundos (aceita ISO ou o número). */
function baseEmMs(base: string | null | undefined): string {
  if (!base) return ''
  if (/^\d{10,16}$/.test(base)) return base
  const ms = Date.parse(base)
  return Number.isNaN(ms) ? '' : String(ms)
}

/** A última versão que ESTE aparelho deixou num alvo (para não acusar conflito consigo mesmo). */
async function ultimoRetornoNosso(ctx: Contexto, tipos: TipoOperacao[], alvoId: number, filtro?: { chave: string; valor: string }) {
  const q = ctx.trx
    .from('contingencia_operacoes')
    .where('aparelho_id', ctx.aparelhoId)
    .whereIn('tipo', tipos)
    .where('alvo_tipo', 'consulta')
    .where('alvo_id', String(alvoId))
    .whereIn('resultado', ['aplicada', 'conflito'])
    .orderBy('seq', 'desc')
    .select('retorno')
  if (filtro) q.whereRaw(`retorno->>'${filtro.chave}' = ?`, [filtro.valor])
  const r = await q.first()
  return (r?.retorno ?? null) as Record<string, any> | null
}

async function pendencia(
  ctx: Contexto,
  p: {
    para: 'medico' | 'secretaria'
    userId?: number | null
    tipo: string
    alvoTipo: 'consulta' | 'paciente' | 'documento'
    alvoId: string | number
    detalhe?: Record<string, unknown>
  }
) {
  const [linha] = await ctx.trx
    .table('contingencia_pendencias')
    .insert({
      clinic_id: ctx.user.clinicId,
      operacao_id: ctx.op.id,
      para: p.para,
      user_id: p.userId ?? null,
      tipo: p.tipo,
      alvo_tipo: p.alvoTipo,
      alvo_id: String(p.alvoId),
      detalhe: JSON.stringify(p.detalhe ?? {}),
    })
    .returning('id')
  return Number(linha.id ?? linha)
}

function exigirMedico(ctx: Contexto) {
  if (ctx.user.role !== 'doctor') throw new Recusa('SO_MEDICO', 'Só o médico faz isto.')
}

function localIdValido(v: unknown, prefixo: 'p' | 'c'): string | null {
  return typeof v === 'string' && new RegExp(`^${prefixo}_[0-9a-f-]{8,40}$`).test(v) ? v : null
}

// ---------------------------------------------------------------------------
// paciente.criar
// ---------------------------------------------------------------------------

const CAMPOS_PACIENTE = ['fullName', 'cpf', 'birthDate', 'gender', 'phone', 'email', 'zipcode', 'address', 'city', 'state'] as const

async function pacienteCriar(ctx: Contexto): Promise<Desfecho> {
  const dados = ctx.op.dados ?? {}
  const localId = localIdValido(dados.localId, 'p')
  if (!localId) throw new Recusa('DADOS_INVALIDOS', 'Paciente sem identificador local.')
  const entrada: Record<string, unknown> = {}
  for (const c of CAMPOS_PACIENTE) if (dados[c] !== undefined && dados[c] !== null && dados[c] !== '') entrada[c] = dados[c]
  let valido: any
  try {
    valido = await createPatientValidator.validate(entrada)
  } catch (e: any) {
    throw new Recusa('DADOS_INVALIDOS', e?.messages?.[0]?.message ?? 'Cadastro do paciente inválido.')
  }
  let nascimento: DateTime | null = null
  if (valido.birthDate instanceof Date) {
    const v = valido.birthDate as Date
    nascimento = DateTime.fromObject({ year: v.getFullYear(), month: v.getMonth() + 1, day: v.getDate() })
    if (!nascimento.isValid || nascimento.year < 1900 || nascimento > DateTime.now().endOf('day')) nascimento = null
  }
  const clinicId = ctx.user.clinicId!

  if (valido.cpf) {
    const existente = await ctx.trx.from('patients').where('clinic_id', clinicId).where('cpf', valido.cpf).first()
    if (existente) {
      if (!existente.is_active) await ctx.trx.from('patients').where('id', existente.id).update({ is_active: true, updated_at: new Date() })
      const diferentes = diferencasDoCadastro(existente, valido, nascimento)
      await pendencia(ctx, {
        para: 'secretaria',
        tipo: 'paciente_cpf_existe',
        alvoTipo: 'paciente',
        alvoId: existente.id,
        detalhe: { campos: diferentes },
      })
      return {
        resultado: 'conflito',
        motivo: 'PACIENTE_CPF_EXISTE',
        mensagem: 'O CPF já tinha cadastro: as consultas vão para o cadastro que existia.',
        alvo: { tipo: 'paciente', id: String(existente.id) },
        retorno: { localId, pacienteId: Number(existente.id) },
      }
    }
  }

  const [linha] = await ctx.trx
    .table('patients')
    .insert({
      clinic_id: clinicId,
      full_name: valido.fullName,
      cpf: valido.cpf ?? null,
      birth_date: nascimento ? nascimento.toISODate() : null,
      gender: valido.gender ?? null,
      phone: valido.phone ?? null,
      email: valido.email ?? null,
      zipcode: valido.zipcode ?? null,
      address: valido.address ?? null,
      city: valido.city ?? null,
      state: valido.state ?? null,
      is_active: true,
      contingencia_operacao_id: ctx.op.id,
      created_at: new Date(),
      updated_at: new Date(),
    })
    .returning('id')
  const pacienteId = Number(linha.id ?? linha)

  if (!valido.cpf && nascimento) {
    const parecido = await ctx.trx
      .from('patients')
      .where('clinic_id', clinicId)
      .whereNot('id', pacienteId)
      .where('birth_date', nascimento.toISODate()!)
      .whereRaw('lower(immutable_unaccent(full_name)) = lower(immutable_unaccent(?))', [valido.fullName])
      .select('id')
      .first()
    if (parecido) {
      await pendencia(ctx, {
        para: 'secretaria',
        tipo: 'paciente_possivel_duplicado',
        alvoTipo: 'paciente',
        alvoId: pacienteId,
        detalhe: { parecidoComId: Number(parecido.id) },
      })
      return {
        resultado: 'conflito',
        motivo: 'PACIENTE_POSSIVEL_DUPLICADO',
        mensagem: 'Já havia paciente com o mesmo nome e nascimento. A secretária confere.',
        alvo: { tipo: 'paciente', id: String(pacienteId) },
        retorno: { localId, pacienteId },
      }
    }
  }
  return { resultado: 'aplicada', alvo: { tipo: 'paciente', id: String(pacienteId) }, retorno: { localId, pacienteId } }
}

/** Nomes dos campos que vieram diferentes do cadastro do servidor (sem os valores). */
function diferencasDoCadastro(existente: any, valido: any, nascimento: DateTime | null): string[] {
  const mapa: Record<string, string> = {
    fullName: 'full_name',
    phone: 'phone',
    email: 'email',
    zipcode: 'zipcode',
    address: 'address',
    city: 'city',
    state: 'state',
    gender: 'gender',
  }
  const saida: string[] = []
  for (const [c, col] of Object.entries(mapa)) {
    const v = valido[c]
    if (v === undefined || v === null || v === '') continue
    if (String(existente[col] ?? '').trim().toLowerCase() !== String(v).trim().toLowerCase()) saida.push(c)
  }
  if (nascimento && existente.birth_date) {
    const atual = DateTime.fromJSDate(new Date(existente.birth_date)).toISODate()
    if (atual !== nascimento.toISODate()) saida.push('birthDate')
  }
  return saida
}

// ---------------------------------------------------------------------------
// consulta.encaixe
// ---------------------------------------------------------------------------

async function consultaEncaixe(ctx: Contexto): Promise<Desfecho> {
  const dados = ctx.op.dados ?? {}
  const localId = localIdValido(dados.localId, 'c')
  if (!localId) throw new Recusa('DADOS_INVALIDOS', 'Consulta sem identificador local.')
  const clinicId = ctx.user.clinicId!
  const portal = await ctx.trx.rawQuery('SELECT clinica_e_portal(?) AS p', [clinicId])
  if (portal.rows[0]?.p) throw new Recusa('PLANO_PORTAL', 'Esta clínica só atende consulta vinda do bula.')

  const pacienteId = await idDoAlvo(ctx, dados.pacienteId, 'pacienteId')
  const paciente = await ctx.trx.from('patients').where('id', pacienteId).where('clinic_id', clinicId).first()
  if (!paciente) throw new Recusa('PACIENTE_NAO_ENCONTRADO', 'Paciente não encontrado nesta clínica.')

  let doctorId: number
  if (ctx.user.role === 'doctor') doctorId = ctx.user.id
  else {
    doctorId = Number(dados.doctorId) || 0
    const medico = await ctx.trx.from('users').where('id', doctorId).where('clinic_id', clinicId).where('role', 'doctor').first()
    if (!medico) throw new Recusa('MEDICO_NAO_ENCONTRADO', 'Médico não encontrado nesta clínica.')
  }
  const quando = DateTime.fromISO(String(dados.scheduledAt ?? ''))
  if (!quando.isValid) throw new Recusa('DADOS_INVALIDOS', 'Horário do encaixe inválido.')
  const duracao = Math.max(5, Math.min(240, Math.round(Number(dados.durationMinutes) || 30)))
  const status = dados.status === 'in_progress' && ctx.user.role === 'doctor' ? 'in_progress' : 'confirmed'
  const medico = await ctx.trx.from('users').where('id', doctorId).select('consultation_price').first()
  const preco = medico?.consultation_price != null ? Number(medico.consultation_price) : null

  const ocupado = await ctx.trx
    .from('appointments')
    .where('doctor_id', doctorId)
    .where('scheduled_at', quando.toJSDate())
    .whereNotIn('status', ['cancelled', 'expired', 'no_show'])
    .whereNot('origin', 'contingencia')
    .select('id')
    .first()

  const [linha] = await ctx.trx
    .table('appointments')
    .insert({
      clinic_id: clinicId,
      doctor_id: doctorId,
      patient_id: pacienteId,
      scheduled_at: quando.toJSDate(),
      duration_minutes: duracao,
      reason: typeof dados.reason === 'string' ? dados.reason.slice(0, 300) : null,
      price: preco,
      copay_amount: preco,
      status,
      payment_status: 'none',
      reminder_sent: false,
      modality: 'presencial',
      origin: 'contingencia',
      contingencia_operacao_id: ctx.op.id,
      atendimento_iniciado_em: status === 'in_progress' ? ctx.hora.toJSDate() : null,
      created_at: new Date(),
      updated_at: new Date(),
    })
    .returning('id')
  const consultaId = Number(linha.id ?? linha)
  const versao = await versaoDaConsulta(ctx.trx, consultaId)
  if (ocupado) {
    await pendencia(ctx, {
      para: 'secretaria',
      tipo: 'horario_ocupado',
      alvoTipo: 'consulta',
      alvoId: consultaId,
      detalhe: { outraConsultaId: Number(ocupado.id) },
    })
    return {
      resultado: 'conflito',
      motivo: 'HORARIO_OCUPADO',
      mensagem: 'O horário já estava marcado no servidor. As duas consultas ficaram; a secretária confere.',
      alvo: { tipo: 'consulta', id: String(consultaId) },
      retorno: { localId, consultaId, versao },
    }
  }
  return { resultado: 'aplicada', alvo: { tipo: 'consulta', id: String(consultaId) }, retorno: { localId, consultaId, versao } }
}

// ---------------------------------------------------------------------------
// consulta.status
// ---------------------------------------------------------------------------

async function consultaStatus(ctx: Contexto): Promise<Desfecho> {
  const consulta = await consultaDaClinica(ctx, ctx.op.alvo)
  const alvo = { tipo: 'consulta' as const, id: String(consulta.id) }
  const status = String(ctx.op.dados?.status ?? '')
  if (!['in_progress', 'no_show', 'cancelled'].includes(status)) throw new Recusa('DADOS_INVALIDOS', 'Situação de consulta inválida.')
  if (status === 'in_progress' && (ctx.user.role !== 'doctor' || consulta.doctorId !== ctx.user.id)) {
    throw new Recusa('SO_MEDICO', 'Só o médico da consulta inicia o atendimento.')
  }
  const modalidade = (await ctx.trx.from('appointments').where('id', consulta.id).select('modality').first())?.modality
  if (modalidade !== 'presencial') throw new Recusa('SO_PRESENCIAL', 'Sem conexão, só consulta presencial.')
  if (await pedidoVivoDaConsulta(consulta.id, ctx.trx)) throw new Recusa('PEDIDO_BULA', 'Consulta de pedido do bula segue o fluxo do pedido.')

  const atual = await versaoDaConsulta(ctx.trx, consulta.id)
  if (consulta.status === status) return { resultado: 'aplicada', alvo, retorno: { versao: atual } }
  const nosso = await ultimoRetornoNosso(ctx, ['consulta.status', 'consulta.encaixe'], consulta.id)
  const base = baseEmMs(ctx.op.base)
  if (atual !== base && atual !== nosso?.versao) {
    await pendencia(ctx, {
      para: status === 'in_progress' ? 'medico' : 'secretaria',
      userId: status === 'in_progress' ? consulta.doctorId : null,
      tipo: 'consulta_mudou',
      alvoTipo: 'consulta',
      alvoId: consulta.id,
      detalhe: { noServidor: consulta.status, noAparelho: status },
    })
    return {
      resultado: 'conflito',
      motivo: 'CONSULTA_MUDOU',
      mensagem: 'A consulta mudou no servidor enquanto este computador estava sem conexão.',
      alvo,
      retorno: { versao: atual },
    }
  }
  if (CONSULTA_ENCERRADA.includes(consulta.status) && consulta.status !== 'cancelled' && consulta.status !== 'no_show') {
    throw new Recusa('CONSULTA_ENCERRADA', 'A consulta já foi encerrada.')
  }
  await ctx.trx.rawQuery(
    `UPDATE appointments
        SET status = ?,
            atendimento_iniciado_em = CASE WHEN ? = 'in_progress' THEN COALESCE(atendimento_iniciado_em, ?) ELSE atendimento_iniciado_em END,
            updated_at = now()
      WHERE id = ?`,
    [status, status, ctx.hora.toJSDate(), consulta.id]
  )
  return { resultado: 'aplicada', alvo, retorno: { versao: await versaoDaConsulta(ctx.trx, consulta.id) } }
}

// ---------------------------------------------------------------------------
// prontuario.bloco
// ---------------------------------------------------------------------------

async function prontuarioBloco(ctx: Contexto): Promise<Desfecho> {
  if (ctx.user.role !== 'doctor' && ctx.user.role !== 'admin') throw new Recusa('SO_MEDICO', 'Só médico escreve no prontuário.')
  const consulta = await consultaDaClinica(ctx, ctx.op.alvo)
  const alvo = { tipo: 'consulta' as const, id: String(consulta.id) }
  const bloco = String(ctx.op.dados?.bloco ?? '')
  if (!blocoValido(bloco)) throw new Recusa('DADOS_INVALIDOS', 'Bloco do prontuário inválido.')
  const valor = ctx.op.dados?.valor === undefined ? null : ctx.op.dados.valor

  await travarConsulta(ctx.trx, consulta.id)
  const registro = await MedicalRecord.query({ client: ctx.trx })
    .where('appointment_id', consulta.id)
    .where('clinic_id', consulta.clinicId)
    .orderBy('id', 'asc')
    .first()
  const atual = valorDoBloco(registro?.serialize(), bloco)
  const hashAtual = hashDoValor(atual)

  const guardarVersao = async (tipo: 'bloco_editado_nos_dois' | 'prontuario_finalizado') => {
    const [v] = await ctx.trx
      .table('prontuario_versoes_contingencia')
      .insert({
        medical_record_id: registro?.id ?? null,
        appointment_id: consulta.id,
        clinic_id: consulta.clinicId,
        doctor_id: ctx.user.role === 'doctor' ? ctx.user.id : consulta.doctorId,
        operacao_id: ctx.op.id,
        bloco_id: bloco,
        valor: JSON.stringify(valor),
        escrito_no_aparelho_em: ctx.hora.toJSDate(),
      })
      .returning('id')
    await pendencia(ctx, {
      para: 'medico',
      userId: consulta.doctorId,
      tipo,
      alvoTipo: 'consulta',
      alvoId: consulta.id,
      detalhe: { bloco, versaoId: Number(v.id ?? v) },
    })
  }

  const finalizado = !!registro?.finalizadoEm || (!registro && CONSULTA_ENCERRADA.includes(consulta.status))
  if (finalizado) {
    await guardarVersao('prontuario_finalizado')
    return {
      resultado: 'conflito',
      motivo: 'PRONTUARIO_FINALIZADO',
      mensagem: 'O prontuário foi finalizado antes de este texto chegar. Ele ficou guardado: você escolhe se vira adendo.',
      alvo,
      retorno: { bloco, hash: hashAtual },
    }
  }
  const nosso = await ultimoRetornoNosso(ctx, ['prontuario.bloco'], consulta.id, { chave: 'bloco', valor: bloco })
  const base = ctx.op.base ?? ''
  if (hashAtual !== base && hashAtual !== nosso?.hash) {
    await guardarVersao('bloco_editado_nos_dois')
    return {
      resultado: 'conflito',
      motivo: 'BLOCO_EDITADO_NOS_DOIS',
      mensagem: 'Outro computador mexeu neste trecho do prontuário. O seu texto ficou guardado para você escolher.',
      alvo,
      retorno: { bloco, hash: hashAtual },
    }
  }

  const patch: Record<string, unknown> = {}
  if (typeof ctx.op.dados?.modelo === 'string') patch.modelo = ctx.op.dados.modelo
  if (bloco === 'vitais') {
    const v = valor && typeof valor === 'object' ? (valor as Record<string, unknown>) : {}
    patch.vitals = Object.fromEntries(VITAIS_REGISTRO.map((k) => [k, v[k] ?? null]))
  } else if (bloco === 'cids') patch.cids = Array.isArray(valor) ? valor : []
  else if (bloco.startsWith('campo:')) patch.campos = { [bloco.slice(6)]: typeof valor === 'string' ? valor : null }
  else patch.blocks = { [bloco.slice(2)]: valor }

  let validado: PatchRegistro
  try {
    validado = await patchMedicalRecordValidator.validate(patch)
  } catch (e: any) {
    throw new Recusa('VALOR_INVALIDO', e?.messages?.[0]?.message ?? 'Valor inválido no prontuário.')
  }
  const erro = await aplicarPatchRegistro(ctx.trx, consulta, ctx.user, validado)
  if (erro) {
    if (erro.status === 409) {
      await guardarVersao('prontuario_finalizado')
      return { resultado: 'conflito', motivo: 'PRONTUARIO_FINALIZADO', mensagem: String(erro.body.error ?? ''), alvo, retorno: { bloco, hash: hashAtual } }
    }
    throw new Recusa('VALOR_INVALIDO', String(erro.body.error ?? 'Valor inválido no prontuário.'))
  }
  const depois = await MedicalRecord.query({ client: ctx.trx }).where('appointment_id', consulta.id).orderBy('id', 'asc').first()
  return { resultado: 'aplicada', alvo, retorno: { bloco, hash: hashDoValor(valorDoBloco(depois?.serialize(), bloco as BlocoContingencia)) } }
}

// ---------------------------------------------------------------------------
// documento.papel
// ---------------------------------------------------------------------------

const PDF_MAX_BYTES = 2 * 1024 * 1024

async function documentoPapel(ctx: Contexto): Promise<Desfecho> {
  exigirMedico(ctx)
  const d = ctx.op.dados ?? {}
  const documentoId = String(d.documentoId ?? '')
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(documentoId)) {
    throw new Recusa('DADOS_INVALIDOS', 'Documento sem identificador.')
  }
  const tipo = d.tipo
  if (tipo !== 'prescription' && tipo !== 'medical_certificate') throw new Recusa('DADOS_INVALIDOS', 'Só receita simples e atestado saem em papel.')
  if (!d.payload || typeof d.payload !== 'object') throw new Recusa('DADOS_INVALIDOS', 'Documento sem conteúdo.')
  const pdf = typeof d.pdfBase64 === 'string' ? Buffer.from(d.pdfBase64, 'base64') : null
  if (!pdf || pdf.length < 100 || pdf.length > PDF_MAX_BYTES || pdf.subarray(0, 5).toString() !== '%PDF-') {
    throw new Recusa('DADOS_INVALIDOS', 'PDF do documento inválido.')
  }
  const hashPdf = sha256(pdf)
  if (hashPdf !== String(d.pdfSha256 ?? '')) throw new Recusa('OPERACAO_ADULTERADA', 'O PDF não confere com o impresso.')

  const clinicId = ctx.user.clinicId!
  let consulta: Appointment | null = null
  if (ctx.op.alvo?.tipo === 'consulta') consulta = await consultaDaClinica(ctx, ctx.op.alvo)
  const pacienteId = consulta ? consulta.patientId : await idDoAlvo(ctx, d.pacienteId, 'pacienteId')
  const paciente = await ctx.trx.from('patients').where('id', pacienteId).where('clinic_id', clinicId).first()
  if (!paciente) throw new Recusa('PACIENTE_NAO_ENCONTRADO', 'Paciente não encontrado nesta clínica.')
  const registro = consulta
    ? await ctx.trx.from('medical_records').where('appointment_id', consulta.id).orderBy('id', 'asc').select('id').first()
    : null
  const impresso = d.impressoEm ? horaCorrigida(String(d.impressoEm), 0) : ctx.hora

  const existente = await ctx.trx.from('documents').where('id', documentoId).first()
  if (existente) throw new Recusa('DOCUMENTO_JA_EXISTE', 'Já existe um documento com este identificador.')
  await ctx.trx.table('documents').insert({
    id: documentoId,
    clinic_id: clinicId,
    patient_id: pacienteId,
    doctor_id: ctx.user.id,
    appointment_id: consulta?.id ?? null,
    medical_record_id: registro?.id ?? null,
    type: tipo,
    title: typeof d.titulo === 'string' ? d.titulo.slice(0, 200) : null,
    payload: JSON.stringify(d.payload),
    status: 'papel',
    pdf_unsigned_base64: pdf.toString('base64'),
    pdf_unsigned_sha256: hashPdf,
    contingencia_operacao_id: ctx.op.id,
    impresso_no_aparelho_em: impresso.toJSDate(),
    created_at: impresso.toJSDate(),
    updated_at: new Date(),
  })
  return { resultado: 'aplicada', alvo: { tipo: 'documento', id: documentoId }, retorno: { documentoId } }
}

// ---------------------------------------------------------------------------
// consulta.finalizar
// ---------------------------------------------------------------------------

async function consultaFinalizar(ctx: Contexto): Promise<Desfecho> {
  exigirMedico(ctx)
  const consulta = await consultaDaClinica(ctx, ctx.op.alvo)
  const alvo = { tipo: 'consulta' as const, id: String(consulta.id) }
  if (consulta.doctorId !== ctx.user.id) throw new Recusa('SO_MEDICO', 'Só o médico da consulta finaliza.')
  if (await pedidoVivoDaConsulta(consulta.id, ctx.trx)) throw new Recusa('PEDIDO_BULA', 'Consulta de pedido do bula segue o fluxo do pedido.')
  if (consulta.status === 'completed') return { resultado: 'aplicada', alvo, retorno: { jaFinalizada: true } }

  if (['cancelled', 'no_show', 'expired'].includes(consulta.status)) {
    await pendencia(ctx, {
      para: 'medico',
      userId: consulta.doctorId,
      tipo: 'consulta_mudou',
      alvoTipo: 'consulta',
      alvoId: consulta.id,
      detalhe: { noServidor: consulta.status, noAparelho: 'completed' },
    })
    return { resultado: 'conflito', motivo: 'CONSULTA_MUDOU', mensagem: 'A consulta foi cancelada ou marcada como falta no servidor.', alvo }
  }

  // Finalizar fecha o registro para sempre: só sem nada do prontuário pendente.
  const naoAplicadas = await ctx.trx
    .from('contingencia_operacoes')
    .where('tipo', 'prontuario.bloco')
    .where('alvo_tipo', 'consulta')
    .where('alvo_id', String(consulta.id))
    .whereNot('resultado', 'aplicada')
    .count('* as n')
    .first()
  const abertas = await ctx.trx
    .from('contingencia_pendencias')
    .where('alvo_tipo', 'consulta')
    .where('alvo_id', String(consulta.id))
    .whereIn('tipo', ['bloco_editado_nos_dois', 'prontuario_finalizado'])
    .whereNull('resolvida_em')
    .count('* as n')
    .first()
  if (Number(naoAplicadas?.n ?? 0) > 0 || Number(abertas?.n ?? 0) > 0) {
    await pendencia(ctx, {
      para: 'medico',
      userId: consulta.doctorId,
      tipo: 'finalizar_pendente',
      alvoTipo: 'consulta',
      alvoId: consulta.id,
      detalhe: { pedidoEm: ctx.hora.toISO() },
    })
    return {
      resultado: 'conflito',
      motivo: 'FINALIZAR_PENDENTE',
      mensagem: 'A consulta não foi finalizada: há texto do prontuário para você conferir antes.',
      alvo,
    }
  }
  const inicio = consulta.atendimentoIniciadoEm ?? null
  const fim = inicio && ctx.hora < inicio ? inicio : ctx.hora
  await ctx.trx.rawQuery(
    `UPDATE appointments
        SET status = 'completed',
            atendimento_iniciado_em = COALESCE(atendimento_iniciado_em, ?),
            atendimento_encerrado_em = ?,
            atendimento_encerramento = 'medico',
            updated_at = now()
      WHERE id = ?`,
    [fim.toJSDate(), fim.toJSDate(), consulta.id]
  )
  return { resultado: 'aplicada', alvo, retorno: { versao: await versaoDaConsulta(ctx.trx, consulta.id) } }
}

// ---------------------------------------------------------------------------
// escuta.abrir
// ---------------------------------------------------------------------------

export const TERMO_ESCUTA_CONTINGENCIA = 'v2-contingencia'
/** Escuta sem conexão transcrita pela IA do computador: o áudio não sai dele (claude/medbula-local-windows.md, seção 8). */
export const TERMO_ESCUTA_LOCAL = 'v3-local'

async function escutaAbrir(ctx: Contexto): Promise<Desfecho> {
  exigirMedico(ctx)
  const d = ctx.op.dados ?? {}
  if (d.termo !== undefined && d.termo !== null && d.termo !== TERMO_ESCUTA_CONTINGENCIA && d.termo !== TERMO_ESCUTA_LOCAL) {
    throw new Recusa('DADOS_INVALIDOS', 'Termo da escuta desconhecido.')
  }
  const termo = d.termo === TERMO_ESCUTA_LOCAL ? TERMO_ESCUTA_LOCAL : TERMO_ESCUTA_CONTINGENCIA
  // Transcrita no computador, a escuta não depende da IA do servidor.
  if (termo !== TERMO_ESCUTA_LOCAL && !iaConfig().ativa) throw new Recusa('IA_DESLIGADA', 'A IA não está ligada neste servidor.')
  const consulta = await consultaDaClinica(ctx, ctx.op.alvo)
  if (consulta.doctorId !== ctx.user.id) throw new Recusa('SO_MEDICO', 'Só o médico da consulta ouve com a IA.')
  if (CONSULTA_ENCERRADA.includes(consulta.status)) throw new Recusa('PRONTUARIO_FINALIZADO', 'A consulta já foi encerrada.')
  if (d.consentimento !== true) throw new Recusa('ESCUTA_SEM_CONSENTIMENTO', 'A escuta precisa do aviso ao paciente.')
  const consentimento = d.consentimentoEm ? horaCorrigida(String(d.consentimentoEm), 0) : ctx.hora
  const iniciada = consentimento > ctx.hora ? consentimento : ctx.hora

  const abertas = await ctx.trx.from('ia_escutas').where('appointment_id', consulta.id).whereNull('encerrada_em').select('id')
  for (const a of abertas) await fecharVivo(Number(a.id), 0).catch(() => null)
  await ctx.trx.from('ia_escutas').where('appointment_id', consulta.id).whereNull('encerrada_em').update({ encerrada_em: new Date() })

  const [linha] = await ctx.trx
    .table('ia_escutas')
    .insert({
      clinic_id: consulta.clinicId,
      doctor_id: ctx.user.id,
      appointment_id: consulta.id,
      patient_id: consulta.patientId,
      consentimento_em: consentimento.toJSDate(),
      consentimento_termo: termo,
      iniciada_em: iniciada.toJSDate(),
      automatica: false,
      contingencia_operacao_id: ctx.op.id,
      aberta_no_servidor_em: new Date(),
    })
    .returning('id')
  const escutaId = Number(linha.id ?? linha)
  return { resultado: 'aplicada', alvo: { tipo: 'escuta', id: String(escutaId) }, retorno: { escutaId, localId: typeof d.localId === 'string' ? d.localId.slice(0, 50) : null } }
}

// ---------------------------------------------------------------------------
// acesso.ficha
// ---------------------------------------------------------------------------

async function acessoFicha(ctx: Contexto): Promise<Desfecho> {
  const alvo = ctx.op.alvo
  if (!alvo || alvo.tipo !== 'paciente') throw new Recusa('ALVO_INVALIDO', 'O acesso precisa de um paciente.')
  const pacienteId = await idDoAlvo(ctx, alvo.id, 'pacienteId')
  const p = await ctx.trx.from('patients').where('id', pacienteId).where('clinic_id', ctx.user.clinicId!).select('id').first()
  if (!p) throw new Recusa('PACIENTE_NAO_ENCONTRADO', 'Paciente não encontrado nesta clínica.')
  return { resultado: 'aplicada', alvo: { tipo: 'paciente', id: String(pacienteId) } }
}

// ---------------------------------------------------------------------------
// ia.local: trilha do que a IA do computador fez sem conexão
// (claude/medbula-local-windows.md, seção 7)
// ---------------------------------------------------------------------------

const MODELO_RE = /^[\w .:/+-]{1,80}$/
const TIPOS_SUGESTAO = new Set(['texto', 'cid', 'orientacao', 'vitais', 'duvida'])
const STATUS_SUGESTAO = new Set(['pendente', 'aceita', 'ignorada'])
const LETRAS_SOAP = new Set(['S', 'O', 'A', 'P'])

function inteiro(v: unknown, max: number): number {
  const n = Number(v)
  if (!Number.isInteger(n) || n < 0 || n > max) throw new Recusa('DADOS_INVALIDOS', 'Número fora do limite na trilha da IA do computador.')
  return n
}

function modeloValido(v: unknown): string {
  if (typeof v !== 'string' || !MODELO_RE.test(v)) throw new Recusa('DADOS_INVALIDOS', 'Modelo da IA do computador inválido.')
  return v
}

function textoValido(v: unknown, max: number, vazio = false): string {
  if (typeof v !== 'string') throw new Recusa('DADOS_INVALIDOS', 'Texto inválido na trilha da IA do computador.')
  const t = v.replace(/\u0000/g, '').trim()
  if ((!vazio && !t) || t.length > max) throw new Recusa('DADOS_INVALIDOS', 'Texto inválido na trilha da IA do computador.')
  return t
}

async function iaLocal(ctx: Contexto): Promise<Desfecho> {
  exigirMedico(ctx)
  const consulta = await consultaDaClinica(ctx, ctx.op.alvo)
  if (consulta.doctorId !== ctx.user.id) throw new Recusa('SO_MEDICO', 'Só o médico da consulta usa a IA dela.')
  const d = ctx.op.dados ?? {}
  const retorno: Record<string, unknown> = {}

  // Escuta: só os números. O texto da conversa não vem.
  if (d.escuta !== undefined && d.escuta !== null) {
    const e = d.escuta
    if (typeof e !== 'object' || Array.isArray(e)) throw new Recusa('DADOS_INVALIDOS', 'Escuta inválida.')
    let escutaId: number | null = null
    if (typeof e.id === 'number' && Number.isInteger(e.id) && e.id > 0) escutaId = e.id
    else if (typeof e.id === 'string' && /^e_[0-9a-f-]{8,40}$/.test(e.id)) {
      escutaId = await idLocal(ctx, e.id, 'escutaId')
      if (!escutaId) throw new Recusa('ALVO_LOCAL_DESCONHECIDO', 'A escuta aberta sem conexão, de que esta operação depende, não chegou.')
    } else throw new Recusa('DADOS_INVALIDOS', 'Escuta inválida.')
    if (!escutaId) throw new Recusa('DADOS_INVALIDOS', 'Escuta inválida.')
    const linha = await ctx.trx.from('ia_escutas').where('id', escutaId).where('appointment_id', consulta.id).where('doctor_id', ctx.user.id).forUpdate().first()
    if (!linha) throw new Recusa('ESCUTA_NAO_ENCONTRADA', 'Escuta não encontrada nesta consulta.')
    const segundos = inteiro(e.segundos ?? 0, 6 * 3600)
    const trechos = inteiro(e.trechos ?? 0, 5000)
    const caracteres = inteiro(e.caracteres ?? 0, 2_000_000)
    const falhas = inteiro(e.falhas ?? 0, 5000)
    const modelo = e.modelo === undefined || e.modelo === null ? null : modeloValido(e.modelo)
    await ctx.trx.rawQuery(
      `UPDATE ia_escutas SET local_segundos = local_segundos + ?, local_trechos = local_trechos + ?,
              local_caracteres = local_caracteres + ?, local_falhas = local_falhas + ?,
              local_modelo = coalesce(?, local_modelo)
        WHERE id = ?`,
      [segundos, trechos, caracteres, falhas, modelo as any, escutaId]
    )
    retorno.escutaId = escutaId
  }

  // Sugestões: cada uma com a decisão que o médico tomou no computador.
  if (d.sugestoes !== undefined && d.sugestoes !== null) {
    if (!Array.isArray(d.sugestoes) || d.sugestoes.length > 40) throw new Recusa('DADOS_INVALIDOS', 'Lista de sugestões inválida.')
    const modelo = modeloValido(d.modelo)
    const encerrada = CONSULTA_ENCERRADA.includes(consulta.status)
    const registro = await ctx.trx.from('medical_records').where('appointment_id', consulta.id).orderBy('id', 'asc').select('id').first()
    const vistos = new Set<string>()
    let novas = 0
    for (const s of d.sugestoes) {
      if (!s || typeof s !== 'object' || Array.isArray(s)) throw new Recusa('DADOS_INVALIDOS', 'Sugestão inválida.')
      const localId = typeof s.localId === 'string' && /^s_[0-9a-f-]{8,40}$/.test(s.localId) ? s.localId : null
      if (!localId || vistos.has(localId)) throw new Recusa('DADOS_INVALIDOS', 'Sugestão sem identificação ou repetida.')
      vistos.add(localId)
      const origem = s.origem === 'registro' || s.origem === 'transcricao' ? s.origem : null
      const tipo = TIPOS_SUGESTAO.has(s.tipo) ? (s.tipo as string) : null
      const bloco = s.bloco === null || s.bloco === undefined ? null : LETRAS_SOAP.has(s.bloco) ? (s.bloco as string) : 'x'
      if (!origem || !tipo || bloco === 'x' || (bloco === null) !== (tipo === 'duvida')) throw new Recusa('DADOS_INVALIDOS', 'Sugestão inválida.')
      const status = STATUS_SUGESTAO.has(s.status) ? (s.status as string) : null
      if (!status) throw new Recusa('DADOS_INVALIDOS', 'Situação da sugestão inválida.')
      const dados = s.dados === undefined || s.dados === null ? null : s.dados
      if (dados !== null && (typeof dados !== 'object' || Array.isArray(dados) || JSON.stringify(dados).length > 2000)) {
        throw new Recusa('DADOS_INVALIDOS', 'Dados da sugestão inválidos.')
      }
      const criadaEm = typeof s.criadaEm === 'string' ? horaCorrigida(s.criadaEm, ctx.desvioS) : ctx.hora
      const decididaEm = status === 'pendente' ? null : typeof s.decididaEm === 'string' ? horaCorrigida(s.decididaEm, ctx.desvioS) : ctx.hora
      // Pendente numa consulta já finalizada não tem mais quem decida.
      const final = status === 'pendente' && encerrada ? 'substituida' : status
      const quando = final === 'substituida' ? ctx.hora : decididaEm
      const r = await ctx.trx.rawQuery(
        `INSERT INTO ia_sugestoes (clinic_id, doctor_id, appointment_id, medical_record_id, origem, bloco, tipo, titulo, texto, dados,
                                   status, modelo_ia, created_at, decidida_em, onde, aparelho_id, contingencia_operacao_id, local_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?, LEAST(?::timestamptz, now()),
                 CASE WHEN ?::timestamptz IS NULL THEN NULL ELSE LEAST(?::timestamptz, now()) END, 'computador', ?, ?, ?)
         ON CONFLICT (appointment_id, local_id) WHERE local_id IS NOT NULL
         DO UPDATE SET status = EXCLUDED.status, decidida_em = EXCLUDED.decidida_em
           WHERE ia_sugestoes.status = 'pendente' AND EXCLUDED.status <> 'pendente'
         RETURNING (xmax = 0) AS nova`,
        [
          consulta.clinicId, ctx.user.id, consulta.id, registro?.id ?? null, origem, bloco, tipo,
          textoValido(s.titulo, 120), textoValido(s.texto, 4000), dados === null ? null : JSON.stringify(dados),
          final, modelo, criadaEm.toJSDate(), quando ? quando.toJSDate() : null, quando ? quando.toJSDate() : null, ctx.aparelhoId, ctx.op.id, localId,
        ]
      )
      if (r.rows[0]?.nova) novas++
    }
    retorno.sugestoes = novas
  }
  if (retorno.escutaId === undefined && retorno.sugestoes === undefined) throw new Recusa('DADOS_INVALIDOS', 'Nada para registrar.')
  return { resultado: 'aplicada', alvo: { tipo: 'consulta', id: String(consulta.id) }, retorno }
}
