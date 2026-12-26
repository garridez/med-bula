import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import type { Infer } from '@vinejs/vine/types'
import { conferirCids, normalizarCodigo } from '#services/cid/cid10'
import MedicalRecord from '#models/medical_record'
import type Appointment from '#models/appointment'
import type User from '#models/user'
import type { patchMedicalRecordValidator } from '#validators/medical_record'
import { resolverModelo } from '#services/prontuario/resolver'
import {
  fotografar,
  juntarSnapshot,
  normalizarValorBloco,
  type BlocoSnapshot,
} from '#services/prontuario/modelos'

/**
 * O PATCH do registro de uma consulta, dentro de uma transação que já segura
 * a trava da consulta (pg_advisory_xact_lock(7036, id)). Usado pela tela
 * (medical_records_controller.patchConsulta) e pela contingência
 * (services/contingencia/operacoes.ts), para as duas gravarem igual.
 *
 * Devolve null quando gravou, ou o erro com status e corpo.
 */
export type PatchRegistro = Infer<typeof patchMedicalRecordValidator>

export const CAMPOS_REGISTRO = ['subjective', 'objective', 'assessment', 'plan', 'notes'] as const
export const VITAIS_REGISTRO = ['bp', 'hr', 'rr', 'temp', 'spo2', 'weight', 'height', 'glucose', 'waist', 'headCirc'] as const
export const CONSULTA_ENCERRADA = ['completed', 'cancelled', 'no_show', 'expired']

export const FINALIZADO = {
  code: 'PRONTUARIO_FINALIZADO',
  error: 'Este prontuário foi finalizado e não aceita alteração. Para corrigir ou completar, registre um adendo.',
}

/** Texto em branco vira null; o resto fica como o médico escreveu. */
const textoOuNull = (v: string | null | undefined) => (typeof v === 'string' && v.trim() ? v.replace(/\u0000/g, '') : null)

export async function travarConsulta(trx: TransactionClientContract, consultaId: number) {
  // Duas abas (ou a tela e a contingência) salvando ao mesmo tempo não criam dois registros.
  await trx.rawQuery('SELECT pg_advisory_xact_lock(?, ?)', [7036, consultaId])
}

export async function aplicarPatchRegistro(
  trx: TransactionClientContract,
  consulta: Appointment,
  user: User,
  data: PatchRegistro
): Promise<{ status: number; body: Record<string, unknown> } | null> {
  const CAMPOS = CAMPOS_REGISTRO
  const VITAIS = VITAIS_REGISTRO
  const ENCERRADA = CONSULTA_ENCERRADA
  let record = await MedicalRecord.query({ client: trx })
    .where('appointment_id', consulta.id)
    .where('clinic_id', consulta.clinicId)
    .orderBy('id', 'asc')
    .first()
  if (record?.finalizadoEm) return { status: 409, body: FINALIZADO }
  if (!record && ENCERRADA.includes(consulta.status)) return { status: 409, body: FINALIZADO }

  const modelo = await resolverModelo(user, data.modelo ?? record?.templateRef)
  const foto = fotografar(modelo.ref, modelo.nome, modelo.estrutura)

  // Blocos que este registro conhece: os do modelo em uso e os que ele já
  // tinha de um modelo anterior.
  const defs = new Map<string, BlocoSnapshot>()
  for (const b of record?.layoutSnapshot?.blocos ?? []) defs.set(b.id, b)
  for (const b of foto.blocos) defs.set(b.id, b)

  const blocks: Record<string, unknown> = { ...(record?.blocks ?? {}) }
  for (const [id, valor] of Object.entries(data.blocks ?? {})) {
    const def = defs.get(id)
    if (!def || def.base !== null || def.tipo === 'vitais') {
      return { status: 422, body: { error: 'Bloco desconhecido neste modelo de prontuário.' } }
    }
    const v = normalizarValorBloco(def.tipo, valor)
    if (v === undefined) return { status: 422, body: { error: `Valor inválido no bloco "${def.titulo}".` } }
    if (v === null) delete blocks[id]
    else blocks[id] = v
  }

  const mudancas: Record<string, unknown> = {}
  for (const c of CAMPOS) {
    const v = data.campos?.[c]
    if (v !== undefined) mudancas[c] = textoOuNull(v)
  }
  if (data.vitals !== undefined) {
    const vitais: Record<string, unknown> = { ...((record?.vitals as any) ?? {}) }
    for (const k of VITAIS) {
      const v = (data.vitals as any)?.[k]
      if (v === undefined) continue
      if (v === null || v === '') delete vitais[k]
      else vitais[k] = v
    }
    mudancas.vitals = Object.keys(vitais).length ? vitais : null
  }
  if (data.cids !== undefined) {
    const vistos = new Set<string>()
    // "G470" vira "G47.0"; sem descrição, entra a da tabela oficial. Código
    // fora da tabela continua aceito (não perde o que o médico escreveu).
    const brutos = (data.cids ?? []).map((c) => ({ code: normalizarCodigo(c.code) ?? c.code, description: (c.description ?? '').trim() }))
    const oficiais = await conferirCids(brutos.map((c) => c.code))
    const cids = brutos
      .map((c) => ({ code: c.code, description: c.description || oficiais.get(c.code)?.descricao || '' }))
      .filter((c) => (vistos.has(c.code) ? false : (vistos.add(c.code), true)))
    mudancas.cids = cids.length ? cids : null
  }
  mudancas.blocks = Object.keys(blocks).length ? blocks : null
  mudancas.layoutSnapshot = juntarSnapshot(foto, record?.layoutSnapshot, new Set(Object.keys(blocks)))
  mudancas.templateRef = modelo.ref

  if (record) {
    record.useTransaction(trx)
    record.merge(mudancas as any)
    await record.save()
  } else {
    record = await MedicalRecord.create(
      {
        clinicId: consulta.clinicId,
        patientId: consulta.patientId,
        doctorId: user.role === 'doctor' ? user.id : consulta.doctorId,
        appointmentId: consulta.id,
        ...mudancas,
      } as any,
      { client: trx }
    )
  }
  return null
}
