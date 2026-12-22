import { DateTime } from 'luxon'

/**
 * Quando o médico recebe pedido: o dia todo ou só nas faixas da semana.
 * Funções puras (sem banco), para o painel e para os testes. A regra que vale
 * para mandar a oferta é a do banco, `tele_recebe_agora` (migration 0052); o
 * teste confere que as duas dão o mesmo resultado.
 */

/** Fusos do Brasil aceitos (o banco tem a mesma lista). */
export const FUSOS_BR = [
  'America/Sao_Paulo',
  'America/Bahia',
  'America/Fortaleza',
  'America/Recife',
  'America/Maceio',
  'America/Belem',
  'America/Araguaina',
  'America/Santarem',
  'America/Manaus',
  'America/Boa_Vista',
  'America/Porto_Velho',
  'America/Cuiaba',
  'America/Campo_Grande',
  'America/Rio_Branco',
  'America/Eirunepe',
  'America/Noronha',
] as const

export const FUSO_PADRAO = 'America/Sao_Paulo'

/** `dia` 0 = domingo; `de` e `ate` em minutos desde a meia-noite (`ate` até 1440). */
export type Faixa = { dia: number; de: number; ate: number }

export const MAX_FAIXAS = 70

export class HorarioInvalido extends Error {}

export function fusoValido(f: unknown): f is string {
  return typeof f === 'string' && (FUSOS_BR as readonly string[]).includes(f)
}

/**
 * Confere, ordena e junta as faixas. Faixas do mesmo dia que se encostam ou se
 * sobrepõem viram uma só (o banco recusa sobreposição).
 */
export function normalizarFaixas(entrada: unknown): Faixa[] {
  if (!Array.isArray(entrada)) throw new HorarioInvalido('Horários em formato inválido.')
  const lista: Faixa[] = []
  for (const f of entrada) {
    const dia = Number((f as any)?.dia)
    const de = Number((f as any)?.de)
    const ate = Number((f as any)?.ate)
    if (![dia, de, ate].every(Number.isInteger)) throw new HorarioInvalido('Horários em formato inválido.')
    if (dia < 0 || dia > 6) throw new HorarioInvalido('Dia da semana inválido.')
    if (de < 0 || de > 1439 || ate < 1 || ate > 1440) throw new HorarioInvalido('Hora inválida.')
    if (de >= ate) throw new HorarioInvalido('Em cada faixa, a hora de início tem de ser antes da hora de fim.')
    lista.push({ dia, de, ate })
  }
  lista.sort((a, b) => a.dia - b.dia || a.de - b.de || a.ate - b.ate)
  const saida: Faixa[] = []
  for (const f of lista) {
    const ult = saida[saida.length - 1]
    if (ult && ult.dia === f.dia && f.de <= ult.ate) ult.ate = Math.max(ult.ate, f.ate)
    else saida.push({ ...f })
  }
  if (saida.length > MAX_FAIXAS) throw new HorarioInvalido(`No máximo ${MAX_FAIXAS} faixas na semana.`)
  return saida
}

function local(quando: Date | DateTime, fuso: string) {
  const d = quando instanceof Date ? DateTime.fromJSDate(quando) : quando
  return d.setZone(fusoValido(fuso) ? fuso : FUSO_PADRAO)
}

/** 0 = domingo, como o `dow` do Postgres. */
function diaDaSemana(d: DateTime) {
  return d.weekday % 7
}

/** A mesma regra de `tele_recebe_agora`, só a parte do horário. */
export function dentroDoHorario(faixas: Faixa[], fuso: string, quando: Date | DateTime = new Date()) {
  const l = local(quando, fuso)
  const dia = diaDaSemana(l)
  const minuto = l.hour * 60 + l.minute
  return faixas.some((f) => f.dia === dia && f.de <= minuto && minuto < f.ate)
}

/** Faixas de um dia em ordem. */
function doDia(faixas: Faixa[], dia: number) {
  return faixas.filter((f) => f.dia === dia).sort((a, b) => a.de - b.de)
}

/**
 * Próxima vez que o horário abre (estando fechado agora) e quando fecha o que
 * está aberto (estando aberto). Faixa que termina à meia-noite e continua no
 * dia seguinte conta como uma só. Procura até 8 dias à frente.
 */
export function proximasMudancas(faixas: Faixa[], fuso: string, quando: Date | DateTime = new Date()) {
  const agora = local(quando, fuso)
  const inicioDoDia = agora.startOf('day')
  if (!faixas.length) return { abreEm: null as DateTime | null, fechaEm: null as DateTime | null }

  if (dentroDoHorario(faixas, fuso, agora)) {
    // Vai somando faixas encostadas até achar o fim.
    let dia = inicioDoDia
    let minuto = agora.hour * 60 + agora.minute
    for (let passo = 0; passo < 8; passo++) {
      const atual = doDia(faixas, diaDaSemana(dia)).find((f) => f.de <= minuto && minuto < f.ate)
      if (!atual) break
      if (atual.ate < 1440) return { abreEm: null, fechaEm: dia.plus({ minutes: atual.ate }) }
      dia = dia.plus({ days: 1 }).startOf('day')
      minuto = 0
      if (!doDia(faixas, diaDaSemana(dia)).some((f) => f.de === 0)) return { abreEm: null, fechaEm: dia }
    }
    return { abreEm: null, fechaEm: null }
  }

  const minutoAgora = agora.hour * 60 + agora.minute
  for (let d = 0; d < 8; d++) {
    const dia = inicioDoDia.plus({ days: d })
    for (const f of doDia(faixas, diaDaSemana(dia))) {
      if (d === 0 && f.de <= minutoAgora) continue
      return { abreEm: dia.plus({ minutes: f.de }), fechaEm: null }
    }
  }
  return { abreEm: null, fechaEm: null }
}
