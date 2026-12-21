/**
 * Contador de tentativas em memória (o backend roda com uma réplica só).
 * Serve para frear força bruta no login: conta só as falhas, por janela.
 * Reiniciar o processo zera a contagem, o que é aceitável para este fim.
 */
type Janela = { n: number; ate: number }
const mapas = new Map<string, Map<string, Janela>>()

function mapa(nome: string) {
  let m = mapas.get(nome)
  if (!m) mapas.set(nome, (m = new Map()))
  return m
}

/** Quantas falhas a chave tem na janela atual. */
export function falhas(nome: string, chave: string): number {
  const j = mapa(nome).get(chave)
  if (!j || j.ate < Date.now()) return 0
  return j.n
}

/** Soma uma falha; a janela começa na primeira. */
export function registrarFalha(nome: string, chave: string, janelaMs: number) {
  const m = mapa(nome)
  const agora = Date.now()
  const j = m.get(chave)
  if (!j || j.ate < agora) m.set(chave, { n: 1, ate: agora + janelaMs })
  else j.n++
  // Limpeza de tempos em tempos, para o mapa não crescer sem fim.
  if (m.size > 5000) for (const [k, v] of m) if (v.ate < agora) m.delete(k)
}

export function limpar(nome: string, chave: string) {
  mapa(nome).delete(chave)
}
