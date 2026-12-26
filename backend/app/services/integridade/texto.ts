/**
 * Partes puras do registro de falhas (sem banco), para poderem ser testadas
 * soltas: nomes dos serviços e o filtro que tira dado pessoal do texto.
 */

export type ServicoExterno =
  | 'whatsapp'
  | 'efi'
  | 'ia'
  | 'vidaas'
  | 'sncr'
  | 'cfm'
  | 'armazenamento'
  | 'bula'
  | 'turn'
  | 'banco'
  | 'cep'
  | 'cmed'

export const SERVICOS: Record<ServicoExterno, string> = {
  whatsapp: 'WhatsApp (Meta)',
  efi: 'Efí (Pix)',
  ia: 'IA (OpenAI)',
  vidaas: 'Assinatura (VIDaaS)',
  sncr: 'SNCR (Anvisa)',
  cfm: 'CFM',
  armazenamento: 'Arquivos (S3)',
  bula: 'bula.com.br',
  turn: 'Vídeo (TURN)',
  banco: 'Banco de dados',
  cep: 'Busca de CEP',
  cmed: 'Lista de preços da CMED (catálogo)',
}


/** Tira do texto o que pode ser dado pessoal ou segredo, e corta o tamanho. */
export function limparMensagem(bruto: unknown, max = 300): string {
  let t = String(bruto ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    // Endereço com query string: a query pode levar token ou documento.
    .replace(/(https?:\/\/[^\s?#]+)[?#]\S*/gi, '$1')
    // E-mail.
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '•••@•••')
    // Bearer, token, chave longa, JWT.
    .replace(/\bBearer\s+\S+/gi, 'Bearer •••')
    .replace(/\b[A-Za-z0-9_-]{24,}(\.[A-Za-z0-9_-]{8,}){0,2}\b/g, '•••')
    // Telefone, CPF, CNPJ, conta: 7 ou mais dígitos seguidos (com ou sem pontuação).
    .replace(/\+?\d[\d .\-/()]{5,}\d/g, (m) => (m.replace(/\D/g, '').length >= 7 ? '•••' : m))
    .replace(/ {2,}/g, ' ')
    .trim()
  if (!t) t = 'Falha sem descrição'
  return t.length > max ? t.slice(0, max - 1).trimEnd() + '…' : t
}

/** Operação: texto curto, sem id no meio do caminho. */
export function limparOperacao(bruto: string): string {
  const t = String(bruto ?? '')
    .split('?')[0]
    .split('/')
    .map((parte, i) =>
      i > 0 && ((parte.match(/\d/g) ?? []).length >= 4 || parte.includes('@') || parte.includes('%') || parte.length > 24) ? ':id' : parte
    )
    .join('/')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
  return (t || 'chamada').slice(0, 80)
}
