/**
 * Trechos do vídeo a partir da legenda WebVTT.
 *
 * A legenda do tutorial é cortada por tamanho de linha, não por frase
 * ("...pelo aplicativo" / "VIDaaS."). Para a IA escolher o momento certo e
 * para a transcrição clicável, junta as falas até fechar a frase: cada
 * trecho começa onde a frase começa.
 */

export interface Trecho {
  /** Segundos, uma casa decimal. */
  inicio: number
  fim: number
  texto: string
}

const MAX_TRECHOS = 80
const MAX_TEXTO = 400

function segundos(t: string): number | null {
  const m = /^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/.exec(t.trim())
  if (!m) return null
  const h = Number(m[1] ?? 0)
  const min = Number(m[2])
  const s = Number(m[3])
  const ms = Number((m[4] ?? '0').padEnd(3, '0'))
  if (min > 59 || s > 59) return null
  return h * 3600 + min * 60 + s + ms / 1000
}

const umaCasa = (n: number) => Math.round(n * 10) / 10

/** Falas da legenda, na ordem, sem marcação. */
export function falasDaLegenda(vtt: string | null | undefined): Trecho[] {
  if (!vtt || !/^\uFEFF?WEBVTT/.test(vtt)) return []
  const falas: Trecho[] = []
  for (const bloco of vtt.replace(/\r\n?/g, '\n').split(/\n{2,}/)) {
    const linhas = bloco.split('\n')
    const i = linhas.findIndex((l) => l.includes('-->'))
    if (i < 0) continue
    const [a, b] = linhas[i].split('-->')
    const inicio = segundos(a)
    const fim = segundos(String(b ?? '').trim().split(/\s+/)[0] ?? '')
    if (inicio === null || fim === null || fim < inicio) continue
    const texto = linhas
      .slice(i + 1)
      .join(' ')
      .replace(/<[^>]*>/g, '')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/\s+/g, ' ')
      .trim()
    if (texto) falas.push({ inicio, fim, texto })
  }
  return falas.sort((x, y) => x.inicio - y.inicio)
}

/** Frases do vídeo com o segundo em que cada uma começa. */
export function trechosDaLegenda(vtt: string | null | undefined): Trecho[] {
  const trechos: Trecho[] = []
  let atual: Trecho | null = null
  for (const f of falasDaLegenda(vtt)) {
    if (!atual) atual = { ...f }
    else {
      atual.texto = `${atual.texto} ${f.texto}`
      atual.fim = Math.max(atual.fim, f.fim)
    }
    if (/[.!?…]["'”)»]*$/.test(atual.texto) || atual.texto.length >= MAX_TEXTO) {
      trechos.push(atual)
      atual = null
    }
  }
  if (atual) trechos.push(atual)
  return trechos.slice(0, MAX_TRECHOS).map((t) => ({ inicio: umaCasa(t.inicio), fim: umaCasa(t.fim), texto: t.texto.slice(0, MAX_TEXTO) }))
}

/** 13.4 → "0:13". */
export function tempoCurto(s: number): string {
  const t = Math.max(0, Math.floor(s))
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`
}

/**
 * O momento que a IA pediu, encostado no começo de uma frase. Fora do vídeo
 * ou sem trechos: começa do zero. Começo nos primeiros 2 segundos também vira
 * zero (é a vinheta, não tem por que pular).
 */
export function encostarNoTrecho(pedido: unknown, trechos: Trecho[]): number {
  const n = Number(pedido)
  if (!trechos.length || !Number.isFinite(n) || n <= 0) return 0
  const ultimo = trechos[trechos.length - 1]
  if (n > ultimo.fim + 1) return 0
  let melhor = trechos[0]
  for (const t of trechos) {
    if (t.inicio <= n + 0.6) melhor = t
    else break
  }
  return melhor.inicio <= 2.5 ? 0 : melhor.inicio
}

/** Texto da frase que está tocando no segundo `s`. */
export function trechoEm(trechos: Trecho[], s: number): Trecho | null {
  let achado: Trecho | null = null
  for (const t of trechos) {
    if (t.inicio <= s + 0.05) achado = t
    else break
  }
  return achado ?? trechos[0] ?? null
}
