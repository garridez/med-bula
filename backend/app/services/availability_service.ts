import { DateTime } from 'luxon'
import Appointment from '#models/appointment'
import DoctorAvailabilityBlock from '#models/doctor_availability_block'
import DoctorAvailabilityRule from '#models/doctor_availability_rule'
import DoctorPublicProfile from '#models/doctor_public_profile'
import { gerarSlots, slotDisponivel, TZ, type Intervalo, type Slot } from '#services/availability/slot_engine'

/**
 * Disponibilidade pública do médico.
 *
 * Lê a agenda REAL do consultório e devolve o que sobra dela. A secretária
 * continua dona da agenda: tudo que ela marcar desaparece da oferta sozinho,
 * porque os appointments entram aqui como intervalo ocupado.
 *
 * A aritmética de recorrência, fuso e colisão vive em ./availability/slot_engine,
 * que é puro e testado sem banco. Este arquivo só busca e traduz.
 */

/**
 * Status que TOMAM o horário.
 *
 * `pending_confirmation` está aqui de propósito: a reserva feita pelo portal
 * ocupa o slot enquanto aguarda a confirmação do paciente no WhatsApp. É isso
 * que impede dois pacientes de verem o mesmo horário livre. Ao expirar, o job
 * vira o status para `expired` e o horário volta a aparecer.
 */
const STATUS_QUE_OCUPAM = [
  'pending_confirmation',
  'scheduled',
  'confirmed',
  'in_progress',
  'completed',
] as const

/** Folga na busca: pega compromisso que começou antes da janela e invade ela. */
const MARGEM_HORAS = 6

export interface OpcoesSlots {
  from: DateTime
  to: DateTime
  modality?: string
  agora?: DateTime
}

export default class AvailabilityService {
  /** Slots livres do médico na janela pedida. */
  static async slotsDoMedico(doctorId: number, opcoes: OpcoesSlots): Promise<Slot[]> {
    const perfil = await DoctorPublicProfile.findBy('doctorId', doctorId)

    return this.montar(doctorId, perfil, opcoes)
  }

  /** Mesma coisa, entrando pelo token público da URL. */
  static async slotsPorToken(publicToken: string, opcoes: OpcoesSlots): Promise<Slot[]> {
    const perfil = await DoctorPublicProfile.findBy('publicToken', publicToken)

    if (!perfil || perfil.displayMode !== 'agenda') {
      return []
    }

    return this.montar(perfil.doctorId, perfil, opcoes)
  }

  /**
   * O horário ainda está livre? Chamar DENTRO da transação de criação.
   *
   * A resposta do GET /slots não vale no instante do POST — a secretária pode
   * ter marcado no meio. Esta checagem é a primeira linha de defesa e devolve
   * um 409 limpo; o índice único parcial em appointments é a segunda.
   */
  static async horarioDisponivel(
    doctorId: number,
    startsAt: DateTime,
    modality: string
  ): Promise<boolean> {
    const perfil = await DoctorPublicProfile.findBy('doctorId', doctorId)

    const [regras, bloqueios, ocupados] = await this.carregar(
      doctorId,
      startsAt.startOf('day'),
      startsAt.endOf('day')
    )

    return slotDisponivel({
      regras,
      bloqueios,
      ocupados,
      startsAt: startsAt.toISO()!,
      from: startsAt.toISO()!,
      to: startsAt.plus({ days: 1 }).toISO()!,
      modality,
      leadTimeMinutes: perfil?.leadTimeMinutes ?? 0,
      horizonDays: perfil?.horizonDays ?? 30,
    })
  }

  // ------------------------------------------------------------------

  private static async montar(
    doctorId: number,
    perfil: DoctorPublicProfile | null,
    opcoes: OpcoesSlots
  ): Promise<Slot[]> {
    const [regras, bloqueios, ocupados] = await this.carregar(doctorId, opcoes.from, opcoes.to)

    if (!regras.length) {
      return []
    }

    return gerarSlots({
      regras,
      bloqueios,
      ocupados,
      from: opcoes.from.toISO()!,
      to: opcoes.to.toISO()!,
      agora: (opcoes.agora ?? DateTime.now().setZone(TZ)).toISO()!,
      modality: opcoes.modality,
      leadTimeMinutes: perfil?.leadTimeMinutes ?? 120,
      horizonDays: perfil?.horizonDays ?? 30,
    })
  }

  private static async carregar(doctorId: number, from: DateTime, to: DateTime) {
    const inicioBusca = from.minus({ hours: MARGEM_HORAS })

    const regras = await DoctorAvailabilityRule.query()
      .where('doctorId', doctorId)
      .where('isActive', true)

    const bloqueios = await DoctorAvailabilityBlock.query()
      .where('doctorId', doctorId)
      .where('endsAt', '>', inicioBusca.toSQL()!)
      .where('startsAt', '<', to.toSQL()!)

    const compromissos = await Appointment.query()
      .where('doctorId', doctorId)
      .whereIn('status', [...STATUS_QUE_OCUPAM])
      .where('scheduledAt', '>=', inicioBusca.toSQL()!)
      .where('scheduledAt', '<', to.toSQL()!)

    const regrasSimples = regras.map((r) => ({
      modality: r.modality,
      weekday: r.weekday,
      startTime: r.startTime,
      endTime: r.endTime,
      slotMinutes: r.slotMinutes,
      price: r.price,
      locationLabel: r.locationLabel,
      validFrom: r.validFrom ? r.validFrom.toISODate() : null,
      validUntil: r.validUntil ? r.validUntil.toISODate() : null,
    }))

    const bloqueiosSimples: Intervalo[] = bloqueios.map((b) => ({
      startsAt: b.startsAt.toISO()!,
      endsAt: b.endsAt.toISO()!,
    }))

    const ocupadosSimples: Intervalo[] = compromissos.map((a) => ({
      startsAt: a.scheduledAt.toISO()!,
      endsAt: a.scheduledAt.plus({ minutes: a.durationMinutes || 30 }).toISO()!,
    }))

    return [regrasSimples, bloqueiosSimples, ocupadosSimples] as const
  }
}
