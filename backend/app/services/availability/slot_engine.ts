import { DateTime } from 'luxon'

/**
 * Motor de geração de slots — função pura, sem banco.
 *
 * Separado do service de propósito: toda a aritmética de agenda (recorrência,
 * fuso, vigência, colisão) é testável sem subir Postgres. Erro de agenda não
 * aparece em log, aparece como paciente marcando horário que não existe.
 */

/** Toda hora local do sistema é neste fuso. */
export const TZ = 'America/Sao_Paulo'

export interface RegraDisponibilidade {
  modality: string
  /** 0 = domingo … 6 = sábado. */
  weekday: number
  /** Hora local, 'HH:mm' ou 'HH:mm:ss'. */
  startTime: string
  endTime: string
  slotMinutes: number
  price?: number | null
  locationLabel?: string | null
  /** 'YYYY-MM-DD' — nulo = sem limite. */
  validFrom?: string | null
  validUntil?: string | null
}

/** Qualquer coisa que bloqueia horário: block ou appointment. */
export interface Intervalo {
  startsAt: string
  endsAt: string
}

export interface Slot {
  startsAt: string
  endsAt: string
  modality: string
  price: number | null
  locationLabel: string | null
}

export interface ParamsGeracao {
  regras: RegraDisponibilidade[]
  bloqueios?: Intervalo[]
  /** Appointments que ocupam o horário, incluindo reservas pendentes. */
  ocupados?: Intervalo[]
  /** Janela pedida pelo cliente, ISO. */
  from: string
  to: string
  /** "Agora" — injetado para o teste não depender do relógio. */
  agora?: string
  leadTimeMinutes?: number
  horizonDays?: number
  /** Filtra por modalidade quando informado. */
  modality?: string
  /** Teto defensivo de slots devolvidos numa requisição. */
  maxSlots?: number
}

function sobrepoe(aIni: DateTime, aFim: DateTime, bIni: DateTime, bFim: DateTime): boolean {
  // Intervalos meio-abertos [ini, fim): encostar não é sobrepor.
  return aIni < bFim && bIni < aFim
}

function paraDateTime(iso: string): DateTime {
  return DateTime.fromISO(iso, { setZone: true }).setZone(TZ)
}

function minutosDoDia(hora: string): number {
  const [h, m] = hora.split(':').map((n) => Number.parseInt(n, 10))
  return h * 60 + (m || 0)
}

export function gerarSlots(params: ParamsGeracao): Slot[] {
  const {
    regras,
    bloqueios = [],
    ocupados = [],
    modality,
    maxSlots = 2000,
  } = params

  const agora = params.agora ? paraDateTime(params.agora) : DateTime.now().setZone(TZ)
  const leadTime = Math.max(0, params.leadTimeMinutes ?? 0)
  const horizonDays = Math.max(1, params.horizonDays ?? 30)

  // Piso: o maior entre o início pedido e agora + antecedência mínima.
  const piso = DateTime.max(paraDateTime(params.from), agora.plus({ minutes: leadTime }))

  // Teto: o menor entre o fim pedido e o horizonte publicado.
  const teto = DateTime.min(paraDateTime(params.to), agora.plus({ days: horizonDays }))

  if (!piso.isValid || !teto.isValid || teto <= piso) {
    return []
  }

  const janelasBloqueadas = [...bloqueios, ...ocupados].map((i) => ({
    ini: paraDateTime(i.startsAt),
    fim: paraDateTime(i.endsAt),
  }))

  const aplicaveis = modality ? regras.filter((r) => r.modality === modality) : regras

  const slots: Slot[] = []

  let dia = piso.startOf('day')
  const ultimoDia = teto.startOf('day')

  while (dia <= ultimoDia) {
    // Luxon: 1 = segunda … 7 = domingo. O módulo 7 leva domingo a 0,
    // que é a convenção gravada em doctor_availability_rules.weekday.
    const weekday = dia.weekday % 7

    for (const regra of aplicaveis) {
      if (regra.weekday !== weekday) continue
      if (regra.slotMinutes <= 0) continue

      const dataIso = dia.toISODate()!
      if (regra.validFrom && dataIso < regra.validFrom) continue
      if (regra.validUntil && dataIso > regra.validUntil) continue

      const inicioMin = minutosDoDia(regra.startTime)
      const fimMin = minutosDoDia(regra.endTime)
      if (fimMin <= inicioMin) continue

      for (let m = inicioMin; m + regra.slotMinutes <= fimMin; m += regra.slotMinutes) {
        const ini = dia.plus({ minutes: m })
        const fim = ini.plus({ minutes: regra.slotMinutes })

        // Fora da janela pedida ou antes da antecedência mínima.
        if (ini < piso || fim > teto) continue

        // Colide com bloqueio, compromisso ou reserva pendente.
        const ocupado = janelasBloqueadas.some((b) => sobrepoe(ini, fim, b.ini, b.fim))
        if (ocupado) continue

        slots.push({
          startsAt: ini.toISO()!,
          endsAt: fim.toISO()!,
          modality: regra.modality,
          price: regra.price ?? null,
          locationLabel: regra.locationLabel ?? null,
        })
      }
    }

    dia = dia.plus({ days: 1 })
  }

  slots.sort((a, b) => (a.startsAt < b.startsAt ? -1 : a.startsAt > b.startsAt ? 1 : 0))

  return slots.slice(0, maxSlots)
}

/**
 * O slot pedido ainda está livre?
 *
 * Chamado DENTRO da transação de criação do appointment. A checagem no GET
 * /slots não vale nada no momento do POST: a secretária pode ter marcado no
 * intervalo. O índice único parcial em appointments é a última linha de
 * defesa; esta função é a primeira, e é ela que devolve um 409 limpo em vez
 * de um erro de constraint.
 */
export function slotDisponivel(params: ParamsGeracao & { startsAt: string }): boolean {
  const alvo = paraDateTime(params.startsAt)

  const slots = gerarSlots({
    ...params,
    from: alvo.toISO()!,
    to: alvo.plus({ days: 1 }).toISO()!,
  })

  return slots.some((s) => paraDateTime(s.startsAt).equals(alvo))
}
