import { semAcento } from '#utils/especialidades_cfm'

/**
 * Alertas por regra fixa, sem modelo de linguagem. Segurança não pode
 * depender de a IA acertar: estes funcionam com a IA desligada.
 *
 * O cruzamento é de texto (a ficha guarda alergia em texto livre), então
 * ele avisa o que é claro e pode deixar passar o que foi escrito de forma
 * incomum. É um apoio à conferência do médico, não um substituto.
 */
export interface Alerta {
  tipo: 'alergia' | 'exames'
  gravidade: 'alta' | 'info'
  titulo: string
  texto: string
  /** Para a tela levar o médico ao lugar certo. */
  acao?: 'receita' | 'exames'
  chave: string
}

export interface ItemDeReceita {
  texto: string
  origem: 'rascunho' | 'emitida'
}

/**
 * Nome que o paciente costuma dar à alergia -> o que procurar na receita.
 * Só o mesmo princípio ativo ou a mesma classe declarada. Reação cruzada
 * entre classes (penicilina e cefalosporina, por exemplo) é julgamento
 * clínico e fica com o médico.
 */
const GRUPOS: Array<{ nomes: string[]; procura: string[]; rotulo: string }> = [
  {
    nomes: ['dipirona', 'metamizol', 'novalgina'],
    procura: ['dipirona', 'metamizol', 'novalgina', 'anador', 'neosaldina', 'lisador', 'dorflex', 'buscopan composto', 'magnopyrol'],
    rotulo: 'dipirona',
  },
  {
    nomes: ['penicilina', 'penicilinas', 'benzetacil', 'amoxicilina'],
    procura: ['penicilina', 'amoxicilina', 'ampicilina', 'oxacilina', 'piperacilina', 'benzetacil'],
    rotulo: 'penicilinas',
  },
  {
    nomes: ['sulfa', 'sulfas', 'sulfonamida', 'sulfonamidas', 'bactrim'],
    procura: ['sulfametoxazol', 'sulfadiazina', 'sulfassalazina', 'bactrim'],
    rotulo: 'sulfas',
  },
  {
    nomes: ['aas', 'aspirina', 'acido acetilsalicilico'],
    procura: ['acido acetilsalicilico', 'aspirina', 'aas'],
    rotulo: 'ácido acetilsalicílico',
  },
  {
    nomes: ['aine', 'aines', 'anti-inflamatorio', 'anti-inflamatorios', 'antiinflamatorio', 'antiinflamatorios', 'anti inflamatorio', 'anti inflamatorios'],
    procura: ['ibuprofeno', 'diclofenaco', 'nimesulida', 'cetoprofeno', 'naproxeno', 'piroxicam', 'meloxicam', 'cetorolaco', 'acido acetilsalicilico', 'aspirina'],
    rotulo: 'anti-inflamatórios',
  },
  {
    nomes: ['cefalosporina', 'cefalosporinas', 'cefalexina'],
    procura: ['cefalexina', 'cefadroxila', 'cefuroxima', 'ceftriaxona', 'cefazolina', 'cefaclor'],
    rotulo: 'cefalosporinas',
  },
  {
    nomes: ['paracetamol', 'acetaminofeno', 'tylenol'],
    procura: ['paracetamol', 'acetaminofeno', 'tylenol'],
    rotulo: 'paracetamol',
  },
]

const SEM_ALERGIA = /^(nega|negou|sem|nenhuma|nenhum|nao|desconhece|nkda|ndn|n\.d\.n|-+)\b/
const RUIDO = new Set([
  'alergia', 'alergias', 'alergico', 'alergica', 'intolerancia', 'reacao', 'reacoes', 'medicamento', 'medicamentos',
  'remedio', 'remedios', 'para', 'com', 'tipo', 'como', 'leve', 'grave', 'refere', 'relata', 'historia', 'edema',
  'glote', 'urticaria', 'anafilaxia', 'rash', 'coceira', 'prurido', 'alimento', 'alimentos', 'poeira', 'acaro',
  'acaros', 'polen', 'gato', 'cachorro', 'pelo', 'pelos', 'mofo', 'picada', 'inseto', 'insetos',
])

const palavraInteira = (texto: string, termo: string) =>
  new RegExp(`(^|[^a-z0-9])${termo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`).test(texto)

/** Separa o texto livre de alergias em termos, com o que procurar para cada um. */
export function termosDeAlergia(alergias: string | null | undefined): Array<{ original: string; procura: string[]; rotulo?: string }> {
  const bruto = String(alergias ?? '').trim()
  if (!bruto) return []
  const termos: Array<{ original: string; procura: string[]; rotulo?: string }> = []
  for (const parte of bruto.split(/[,;\n/+]|\s+e\s+/i)) {
    const original = parte.replace(/\(.*?\)/g, ' ').trim()
    const t = semAcento(original).replace(/\s+/g, ' ').trim()
    if (!t || SEM_ALERGIA.test(t)) continue

    const grupo = GRUPOS.find((g) => g.nomes.some((n) => palavraInteira(t, n)))
    if (grupo) {
      termos.push({ original, procura: grupo.procura, rotulo: grupo.rotulo })
      continue
    }
    const palavras = t.split(/[^a-z0-9]+/).filter((p) => p.length >= 5 && !RUIDO.has(p))
    if (palavras.length) termos.push({ original, procura: palavras })
  }
  return termos
}

export function alertasDeAlergia(alergias: string | null | undefined, itens: ItemDeReceita[]): Alerta[] {
  const termos = termosDeAlergia(alergias)
  if (!termos.length || !itens.length) return []
  const alertas: Alerta[] = []
  const vistos = new Set<string>()
  for (const item of itens) {
    const alvo = semAcento(item.texto).replace(/\s+/g, ' ')
    if (!alvo.trim()) continue
    for (const termo of termos) {
      const achou = termo.procura.find((p) => (p.length >= 5 ? alvo.includes(p) : palavraInteira(alvo, p)))
      if (!achou) continue
      const nomeItem = item.texto.trim().split('\n')[0].slice(0, 80)
      const chave = `alergia:${semAcento(termo.original)}:${semAcento(nomeItem)}:${item.origem}`
      if (vistos.has(chave)) continue
      vistos.add(chave)
      alertas.push({
        tipo: 'alergia',
        gravidade: 'alta',
        titulo: 'Atenção na receita',
        texto:
          `A ficha registra alergia a ${termo.original} e ` +
          `${item.origem === 'rascunho' ? 'o rascunho da receita' : 'a receita emitida nesta consulta'} tem ${nomeItem}.` +
          (termo.rotulo && !semAcento(nomeItem).includes(semAcento(termo.original)) ? ` Mesmo grupo: ${termo.rotulo}.` : ''),
        acao: 'receita',
        chave,
      })
    }
  }
  return alertas
}
