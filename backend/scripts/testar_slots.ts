/**
 * Teste da aritmética de agenda. Roda sem banco e sem subir a aplicação:
 *
 *   npx tsx scripts/testar_slots.ts
 *
 * Existe porque erro de agenda não aparece em log: aparece como paciente
 * marcando horário que não existe, ou como dois pacientes no mesmo horário.
 * O motor é puro de propósito para poder ser exercitado assim.
 */
import { gerarSlots, slotDisponivel, type RegraDisponibilidade } from '../app/services/availability/slot_engine.js'

let falhas = 0
function ck(nome: string, ok: boolean, extra = '') {
  console.log((ok ? '  OK   ' : '  FALHA ') + nome + (extra ? ` -> ${extra}` : ''))
  if (!ok) falhas++
}

const TERCA = '2026-09-15' // terça-feira
const AGORA = '2026-09-14T08:00:00-03:00'

const regraTerca: RegraDisponibilidade = {
  modality: 'presencial',
  weekday: 2,
  startTime: '14:00:00',
  endTime: '18:00:00',
  slotMinutes: 30,
  price: 250,
  locationLabel: 'Centro',
}

const base = {
  regras: [regraTerca],
  from: '2026-09-15T00:00:00-03:00',
  to: '2026-09-16T00:00:00-03:00',
  agora: AGORA,
  leadTimeMinutes: 0,
  horizonDays: 30,
}

console.log('\n[1] Regra simples')
let s = gerarSlots(base)
ck('14h-18h em blocos de 30min = 8 slots', s.length === 8, `${s.length}`)
ck('primeiro slot 14:00', s[0]?.startsAt.startsWith(`${TERCA}T14:00`), s[0]?.startsAt)
ck('ultimo slot 17:30', s[7]?.startsAt.startsWith(`${TERCA}T17:30`), s[7]?.startsAt)
ck('offset -03:00', s[0]?.startsAt.includes('-03:00'), s[0]?.startsAt)
ck('preco e local propagados', s[0]?.price === 250 && s[0]?.locationLabel === 'Centro')

console.log('\n[2] Dia sem regra')
s = gerarSlots({ ...base, from: '2026-09-16T00:00:00-03:00', to: '2026-09-17T00:00:00-03:00' })
ck('quarta sem regra = 0 slots', s.length === 0, `${s.length}`)

console.log('\n[3] Domingo e weekday 0')
s = gerarSlots({
  ...base,
  regras: [{ ...regraTerca, weekday: 0 }],
  agora: '2026-09-12T08:00:00-03:00',
  from: '2026-09-13T00:00:00-03:00',
  to: '2026-09-14T00:00:00-03:00',
})
ck('domingo 13/09 gera 8 slots', s.length === 8, `${s.length}`)

console.log('\n[4] Compromisso ocupa exatamente o seu slot')
s = gerarSlots({ ...base, ocupados: [{ startsAt: `${TERCA}T15:00:00-03:00`, endsAt: `${TERCA}T15:30:00-03:00` }] })
ck('sobra 7 slots', s.length === 7, `${s.length}`)
ck('15:00 sumiu', !s.some((x) => x.startsAt.includes('T15:00')))
ck('15:30 continua', s.some((x) => x.startsAt.includes('T15:30')))
ck('14:30 continua (encostar nao e sobrepor)', s.some((x) => x.startsAt.includes('T14:30')))

console.log('\n[5] Consulta de 60min derruba dois slots')
s = gerarSlots({ ...base, ocupados: [{ startsAt: `${TERCA}T16:00:00-03:00`, endsAt: `${TERCA}T17:00:00-03:00` }] })
ck('sobra 6 slots', s.length === 6, `${s.length}`)
ck('16:00 e 16:30 sumiram', !s.some((x) => x.startsAt.includes('T16:00') || x.startsAt.includes('T16:30')))

console.log('\n[6] Reserva pendente bloqueia igual a consulta')
s = gerarSlots({ ...base, ocupados: [{ startsAt: `${TERCA}T14:00:00-03:00`, endsAt: `${TERCA}T14:30:00-03:00` }] })
ck('pending_confirmation ocupa o slot', s.length === 7 && !s.some((x) => x.startsAt.includes('T14:00')))

console.log('\n[7] Bloqueio (ferias / tarde de folga)')
s = gerarSlots({ ...base, bloqueios: [{ startsAt: `${TERCA}T16:00:00-03:00`, endsAt: `${TERCA}T18:00:00-03:00` }] })
ck('tarde bloqueada tira 4 slots', s.length === 4, `${s.length}`)

console.log('\n[8] Antecedencia minima')
s = gerarSlots({ ...base, agora: `${TERCA}T13:00:00-03:00`, leadTimeMinutes: 120 })
ck('lead de 2h corta ate 15:00', s.length === 6 && s[0].startsAt.includes('T15:00'), `${s.length} / ${s[0]?.startsAt}`)

console.log('\n[9] Horizonte publicado')
s = gerarSlots({ ...base, to: '2026-12-31T00:00:00-03:00', horizonDays: 7 })
const dias = new Set(s.map((x) => x.startsAt.slice(0, 10)))
ck('horizonte de 7 dias limita a 1 terca', dias.size === 1, [...dias].join(','))

console.log('\n[10] Vigencia da regra')
ck('validFrom no futuro = 0', gerarSlots({ ...base, regras: [{ ...regraTerca, validFrom: '2026-10-01' }] }).length === 0)
ck('validUntil no passado = 0', gerarSlots({ ...base, regras: [{ ...regraTerca, validUntil: '2026-09-01' }] }).length === 0)
ck('vigencia inclusiva no dia exato', gerarSlots({ ...base, regras: [{ ...regraTerca, validFrom: TERCA, validUntil: TERCA }] }).length === 8)

console.log('\n[11] Filtro por modalidade')
const regraTele = { ...regraTerca, modality: 'tele_agendada', startTime: '19:00:00', endTime: '20:00:00' }
ck('sem filtro traz as duas', gerarSlots({ ...base, regras: [regraTerca, regraTele] }).length === 10)
s = gerarSlots({ ...base, regras: [regraTerca, regraTele], modality: 'tele_agendada' })
ck('filtrando tele traz 2', s.length === 2 && s.every((x) => x.modality === 'tele_agendada'), `${s.length}`)

console.log('\n[12] Ordenacao')
s = gerarSlots({ ...base, regras: [regraTele, regraTerca] })
ck('slots vem em ordem cronologica', s.every((x, i) => i === 0 || s[i - 1].startsAt <= x.startsAt))

console.log('\n[13] slotDisponivel')
ck('livre = true', slotDisponivel({ ...base, startsAt: `${TERCA}T15:00:00-03:00` }))
ck('ocupado = false', !slotDisponivel({ ...base, startsAt: `${TERCA}T15:00:00-03:00`, ocupados: [{ startsAt: `${TERCA}T15:00:00-03:00`, endsAt: `${TERCA}T15:30:00-03:00` }] }))
ck('fora da grade = false', !slotDisponivel({ ...base, startsAt: `${TERCA}T15:07:00-03:00` }))
ck('fora do expediente = false', !slotDisponivel({ ...base, startsAt: `${TERCA}T09:00:00-03:00` }))

console.log('\n[14] Degenerados')
ck('sem regra = 0', gerarSlots({ ...base, regras: [] }).length === 0)
ck('janela invertida = 0', gerarSlots({ ...base, from: '2026-09-16T00:00:00-03:00', to: '2026-09-15T00:00:00-03:00' }).length === 0)
ck('slot maior que a janela = 0', gerarSlots({ ...base, regras: [{ ...regraTerca, slotMinutes: 300 }] }).length === 0)
ck('passado nao aparece', gerarSlots({ ...base, agora: '2026-09-20T00:00:00-03:00' }).length === 0)
ck('janela toda no passado = 0', gerarSlots({ ...base, from: '2026-09-13T00:00:00-03:00', to: '2026-09-14T00:00:00-03:00' }).length === 0)

console.log('\n' + (falhas === 0 ? 'TODOS OS TESTES PASSARAM' : `${falhas} FALHA(S)`))
process.exit(falhas === 0 ? 0 : 1)
