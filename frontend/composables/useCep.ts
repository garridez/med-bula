import { useApi } from '~/composables/useApi'

/** Endereço que o backend acha pelo CEP (ViaCEP ou, se cair, BrasilAPI). */
export interface EnderecoCep {
  cep: string
  logradouro: string
  complemento: string
  bairro: string
  cidade: string
  uf: string
  fonte: 'viacep' | 'brasilapi'
}

export function useCep() {
  const api = useApi()
  return {
    buscar: (cep: string) => api.get<{ data: EnderecoCep }>(`/api/cep/${String(cep).replace(/\D/g, '')}`),
  }
}

export const cepFormatado = (cep: string) => {
  const d = String(cep ?? '').replace(/\D/g, '')
  return d.length === 8 ? `${d.slice(0, 5)}-${d.slice(5)}` : d
}

/**
 * Texto do endereço a partir do CEP, com o lugar do número vazio para a
 * pessoa digitar: "Avenida Afonso Pena, , Centro". `cursor` é onde o número
 * entra. `comCidade`: o endereço é um texto só (consultório, clínica), então
 * cidade/UF e CEP vão junto, no fim, como a receita lê.
 */
export function enderecoDoCep(d: EnderecoCep, comCidade: boolean): { texto: string; cursor: number } {
  const resto = [d.bairro, comCidade ? `${d.cidade}/${d.uf}` : '', comCidade ? `CEP ${cepFormatado(d.cep)}` : ''].filter(Boolean)
  if (!d.logradouro) {
    // CEP da cidade toda: sem rua; a pessoa escreve a rua antes do resto.
    const texto = resto.length ? `, ${resto.join(', ')}` : ''
    return { texto, cursor: 0 }
  }
  const inicio = `${d.logradouro}, `
  return { texto: `${inicio}${resto.length ? `, ${resto.join(', ')}` : ''}`, cursor: inicio.length }
}

/** Tira o lugar do número que ficou vazio e vírgulas soltas ("Rua X, , Centro" → "Rua X, Centro"). */
export function limparEndereco(t: string): string {
  return String(t ?? '')
    .replace(/\s*,\s*(?:,\s*)+/g, ', ')
    .replace(/^\s*,\s*/, '')
    .replace(/\s*,\s*$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

/** O endereço ainda está com o lugar do número vazio? */
export const faltaNumero = (t: string) => /,\s*,/.test(String(t ?? ''))

/** CEP escrito dentro do endereço ("..., CEP 30130-010"), para o campo já vir preenchido na edição. */
export function cepNoTexto(t: string | null | undefined): string {
  const m = /CEP\s*(\d{5})-?(\d{3})/i.exec(String(t ?? ''))
  return m ? `${m[1]}-${m[2]}` : ''
}
