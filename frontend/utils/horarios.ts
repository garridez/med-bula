import type { FaixaHorario, MotivoFora, Recebimento } from '~/composables/useRede'

/**
 * Horários em que o médico recebe pedido da rede. As faixas guardam minutos
 * desde a meia-noite (`ate` até 1440); a tela mostra "08:00".
 * O backend tem as mesmas regras em app/services/rede/horarios.ts.
 */

/** Ordem da tela: segunda primeiro. `dia` segue o banco (0 = domingo). */
export const DIAS_SEMANA = [
  { dia: 1, curto: 'Seg', nome: 'Segunda' },
  { dia: 2, curto: 'Ter', nome: 'Terça' },
  { dia: 3, curto: 'Qua', nome: 'Quarta' },
  { dia: 4, curto: 'Qui', nome: 'Quinta' },
  { dia: 5, curto: 'Sex', nome: 'Sexta' },
  { dia: 6, curto: 'Sáb', nome: 'Sábado' },
  { dia: 0, curto: 'Dom', nome: 'Domingo' },
] as const

const FUSOS_BR = [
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
]

/** Fuso do navegador, se for do Brasil; senão o de Brasília. */
export function fusoDoNavegador(): string {
  try {
    const f = Intl.DateTimeFormat().resolvedOptions().timeZone
    if (FUSOS_BR.includes(f)) return f
  } catch {}
  return 'America/Sao_Paulo'
}

/** Brasília, Manaus...: o nome curto do fuso para a tela. */
export function nomeDoFuso(f: string): string {
  const nomes: Record<string, string> = {
    America_Sao_Paulo: 'Brasília',
    America_Manaus: 'Manaus',
    America_Cuiaba: 'Cuiabá',
    America_Campo_Grande: 'Campo Grande',
    America_Porto_Velho: 'Porto Velho',
    America_Boa_Vista: 'Boa Vista',
    America_Rio_Branco: 'Rio Branco',
    America_Eirunepe: 'Eirunepé',
    America_Noronha: 'Fernando de Noronha',
  }
  return nomes[f.replace('/', '_')] ?? 'Brasília'
}

export function minutosParaHora(min: number): string {
  if (min >= 1440) return '24:00'
  const h = Math.floor(min / 60)
  const m = min % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

/** "08:30" -> 510. "24:00" é a meia-noite do fim do dia (1440); no fim de uma faixa, "00:00" também. */
export function horaParaMinutos(hora: string, fim = false): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hora ?? '').trim())
  if (!m) return null
  const h = Number(m[1])
  const mi = Number(m[2])
  if (h > 24 || mi > 59 || (h === 24 && mi > 0)) return null
  const total = h * 60 + mi
  if (fim && total === 0) return 1440
  return total
}

function faixasDoDia(faixas: FaixaHorario[], dia: number) {
  return faixas.filter((f) => f.dia === dia).sort((a, b) => a.de - b.de)
}

function textoDoDia(lista: FaixaHorario[]) {
  return lista.map((f) => `${minutosParaHora(f.de)} às ${minutosParaHora(f.ate)}`).join(' e ')
}

/**
 * "Seg a sex, 08:00 às 12:00 e 14:00 às 18:00 · Sáb, 08:00 às 12:00".
 * Dias seguidos com as mesmas faixas viram um intervalo.
 */
export function resumoHorarios(faixas: FaixaHorario[]): string {
  const grupos: Array<{ de: string; ate: string; texto: string }> = []
  for (const d of DIAS_SEMANA) {
    const lista = faixasDoDia(faixas, d.dia)
    if (!lista.length) {
      grupos.push({ de: '', ate: '', texto: '' })
      continue
    }
    const texto = textoDoDia(lista)
    const ult = grupos[grupos.length - 1]
    if (ult && ult.texto === texto) ult.ate = d.curto
    else grupos.push({ de: d.curto, ate: d.curto, texto })
  }
  const partes = grupos
    .filter((g) => g.texto)
    .map((g) => `${g.de === g.ate ? g.de : `${g.de} a ${g.ate.toLowerCase()}`}, ${g.texto}`)
  return partes.join(' · ')
}

/** "hoje às 08:00", "amanhã às 08:00", "segunda às 08:00". */
export function quandoCurto(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  const hoje = new Date()
  const zerar = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const dias = Math.round((zerar(d) - zerar(hoje)) / 86_400_000)
  const hora = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
  // Meia-noite que vira o dia: "à meia-noite", não "amanhã às 00:00".
  if (dias === 1 && hora === '00:00') return 'à meia-noite'
  if (dias === 0) return `hoje às ${hora}`
  if (dias === 1) return `amanhã às ${hora}`
  const nome = d.toLocaleDateString('pt-BR', { weekday: 'long' }).replace('-feira', '')
  return `${nome} às ${hora}`
}

/** Frase do topo do cartão: recebendo ou o motivo de não estar. */
export function situacaoRecebimento(r: Recebimento): { titulo: string; texto: string; ok: boolean } {
  if (r.recebendoAgora) {
    return {
      titulo: 'Você está recebendo pedidos',
      texto:
        r.modo === 'sempre'
          ? 'O dia todo, todos os dias. Quando chegar um pedido, toca um aviso nesta tela e a mensagem vai para o seu WhatsApp.'
          : r.fechaEm
            ? `Dentro do seu horário, até ${quandoCurto(r.fechaEm)}.`
            : 'Dentro do seu horário.',
      ok: true,
    }
  }
  const textos: Record<MotivoFora, string> = {
    nao_ativo: 'Você recebe pedidos quando a participação estiver ativa.',
    desligado:
      r.desligadoMotivo === 'faltou_video'
        ? 'Paramos de mandar pedidos porque você aceitou uma consulta por vídeo e não entrou na sala a tempo. Ligue de novo quando puder atender.'
        : 'Você desligou o recebimento. Ligue quando quiser voltar a receber.',
    fora_do_horario: r.abreEm ? `Fora do seu horário. Volta a receber ${quandoCurto(r.abreEm)}.` : 'Fora do seu horário.',
    termos: 'Os termos da rede mudaram. Aceite de novo, mais abaixo, para receber.',
    sem_chave: 'Falta uma chave Pix conferida para receber.',
    sem_modalidade: 'Escolha como quer atender, mais abaixo.',
    modalidade_fechada: 'A forma de atendimento que você marcou ainda não está aberta aos pacientes.',
    em_consulta: 'Você está numa consulta por vídeo. Os pedidos voltam quando ela terminar.',
  }
  return {
    titulo: r.motivo === 'em_consulta' ? 'Em consulta' : 'Você não está recebendo pedidos agora',
    texto: textos[r.motivo ?? 'nao_ativo'],
    ok: false,
  }
}

/** Para o admin: o motivo em poucas palavras, sem "você". */
export function motivoCurto(r: Recebimento): string {
  if (r.recebendoAgora) return 'recebendo agora'
  const m: Record<MotivoFora, string> = {
    nao_ativo: 'participação não ativa',
    desligado: r.desligadoMotivo === 'faltou_video' ? 'desligado porque não entrou no vídeo' : 'desligado',
    fora_do_horario: r.abreEm ? `fora do horário, volta ${quandoCurto(r.abreEm)}` : 'fora do horário',
    termos: 'termos antigos',
    sem_chave: 'sem chave Pix vigente',
    sem_modalidade: 'sem modalidade marcada',
    modalidade_fechada: 'atende só modalidade fechada',
    em_consulta: 'em consulta por vídeo',
  }
  return m[r.motivo ?? 'nao_ativo']
}
