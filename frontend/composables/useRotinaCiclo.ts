import type { Ref } from 'vue'

/**
 * Rotina do consultório passando sozinha (desktop, a partir de 1200 px).
 *
 * Cada item da lista de funcionalidades fica alguns segundos em destaque, com
 * o aviso de vidro dele sobre a agenda. Embaixo da lista, uma barra de
 * progresso líquida: a gota cresce do ponto atual até o próximo (é o
 * "carregando"), encosta e se funde com ele, e a cauda é puxada para dentro.
 * No último item a gota volta escorrendo até o primeiro ponto.
 *
 * O efeito de gota é um filtro SVG (desfoque + limiar de alfa, o "goo"); aqui
 * só se calcula a posição das formas a cada quadro.
 *
 * Pausa com o mouse sobre a seção, fora da tela e com a aba escondida;
 * começa do primeiro item quando a seção aparece pela primeira vez; clicar num
 * item ou num ponto vai direto para ele. Com "reduzir movimento" ou abaixo de
 * 1200 px nada disso roda e a lista fica parada, como no desenho original.
 */

const CARGA_MS = 4200 // tempo de cada item
const PUXA_MS = 480 // cauda sendo puxada até o próximo ponto
const VOLTA_MS = 900 // do último item de volta ao primeiro

// geometria da barra, nas unidades do viewBox (0 0 300 24)
const X0 = 12
const PASSO_X = 76
const CY = 12
const R_PONTO = 4.5
const R_GOTA = 5.6
const R_PONTE = 3.4

const suave = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2)
const saida = (t: number) => {
  // sai rápido e passa um pouquinho do ponto antes de assentar (gota quicando)
  const c1 = 1.4
  const c3 = c1 + 1
  return 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2
}

export function useRotinaCiclo(raiz: Ref<HTMLElement | null>) {
  let desligar: (() => void) | null = null

  onMounted(() => {
    const el = raiz.value
    if (!el || typeof window === 'undefined') return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return

    const secao = el.querySelector<HTMLElement>('.mb-routine')
    const grade = secao?.querySelector<HTMLElement>('.mb-routine-grid')
    const itens = secao ? Array.from(secao.querySelectorAll<HTMLElement>('.mb-features > li')) : []
    const barra = secao?.querySelector<SVGSVGElement>('.mb-roteiro-barra svg')
    if (!secao || !grade || !barra || !itens.length) return

    const pontos = Array.from(barra.querySelectorAll<SVGCircleElement>('.mb-gota-ponto'))
    const cauda = barra.querySelector<SVGCircleElement>('.mb-gota-cauda')!
    const ponte = barra.querySelector<SVGRectElement>('.mb-gota-ponte')!
    const cabeca = barra.querySelector<SVGCircleElement>('.mb-gota-cabeca')!
    const atrai = barra.querySelector<SVGCircleElement>('.mb-gota-atrai')!
    const n = itens.length
    const xs = itens.map((_, i) => X0 + i * PASSO_X)
    const xFim = xs[n - 1] + PASSO_X * 0.63
    pontos.forEach((p, i) => {
      p.setAttribute('cx', String(xs[i]))
      p.setAttribute('cy', String(CY))
      p.setAttribute('r', String(R_PONTO))
    })

    const mq = window.matchMedia('(min-width: 1200px)')
    let ligado = false
    let passo = 0
    let fase: 'carga' | 'puxa' | 'volta' = 'carga'
    let inicio = 0
    let pausaEm = 0 // instante em que pausou (0 = rodando)
    let sobre = false
    let naTela = false
    let jaComecou = false
    let quadro = 0

    function marcar(i: number) {
      secao!.dataset.passo = String(i)
      itens.forEach((li, k) => li.classList.toggle('is-ativo', k === i))
    }

    // o próximo ponto estende um bracinho na direção da gota quando ela chega a menos de ALCANCE
    const ALCANCE = 28
    function desenharAtracao(xCabeca: number, alvo: number | null) {
      const d = alvo === null ? Infinity : alvo - xCabeca
      if (d > ALCANCE || d < 0) {
        atrai.setAttribute('r', '0')
        return
      }
      const f = 1 - d / ALCANCE
      atrai.setAttribute('cx', (alvo! - f * 9).toFixed(2))
      atrai.setAttribute('r', (2.2 + 1.4 * f).toFixed(2))
    }

    function desenharGota(xCauda: number, rCauda: number, xCabeca: number, rCabeca: number) {
      cauda.setAttribute('cx', xCauda.toFixed(2))
      cauda.setAttribute('r', rCauda.toFixed(2))
      cabeca.setAttribute('cx', xCabeca.toFixed(2))
      cabeca.setAttribute('r', rCabeca.toFixed(2))
      const a = Math.min(xCauda, xCabeca)
      const b = Math.max(xCauda, xCabeca)
      ponte.setAttribute('x', a.toFixed(2))
      ponte.setAttribute('width', Math.max(0, b - a).toFixed(2))
    }

    function irPara(i: number, agora = performance.now()) {
      passo = i
      fase = 'carga'
      inicio = agora
      if (pausaEm) pausaEm = agora
      marcar(i)
      desenharGota(xs[i], R_GOTA, xs[i], R_GOTA)
      desenharAtracao(xs[i], null)
    }

    function quadroGota(agora: number) {
      quadro = 0
      if (!ligado || pausaEm) return
      const dt = agora - inicio
      const destino = passo < n - 1 ? xs[passo + 1] : xFim

      if (fase === 'carga') {
        const t = Math.min(1, dt / CARGA_MS)
        const e = suave(t)
        // a cabeça avança e engorda; a cauda esvazia um pouco: o líquido está passando
        const xc = xs[passo] + (destino - xs[passo]) * e
        desenharGota(xs[passo], R_GOTA - 1.1 * e, xc, R_GOTA + 0.6 * e)
        desenharAtracao(xc, passo < n - 1 ? destino : null)
        if (t >= 1) {
          fase = 'puxa'
          inicio = agora
          if (passo < n - 1) marcar(passo + 1) // encostou no próximo ponto
        }
      } else if (fase === 'puxa') {
        const t = Math.min(1, dt / PUXA_MS)
        const x = xs[passo] + (destino - xs[passo]) * saida(t)
        desenharGota(Math.min(x, destino + 3), R_GOTA - 1.1 + 1.1 * t, destino, R_GOTA + 0.6 - 0.6 * t)
        desenharAtracao(destino, null)
        if (t >= 1) {
          if (passo < n - 1) irPara(passo + 1, agora)
          else {
            fase = 'volta'
            inicio = agora
          }
        }
      } else {
        // volta escorrendo para o primeiro ponto, com a cauda arrastando atrás
        const t = Math.min(1, dt / VOLTA_MS)
        const x = xFim + (xs[0] - xFim) * suave(t)
        desenharGota(x + 30 * Math.sin(Math.PI * t), R_GOTA - 1.2 * Math.sin(Math.PI * t), x, R_GOTA)
        desenharAtracao(x, null)
        if (t >= 1) irPara(0, agora)
      }
      quadro = requestAnimationFrame(quadroGota)
    }

    function atualizarPausa() {
      const deveRodar = ligado && naTela && !sobre && !document.hidden
      const agora = performance.now()
      if (deveRodar && pausaEm) {
        inicio += agora - pausaEm // retoma de onde parou
        pausaEm = 0
      } else if (!deveRodar && !pausaEm) {
        pausaEm = agora
      }
      if (deveRodar && !quadro) quadro = requestAnimationFrame(quadroGota)
    }

    function ajustar() {
      const antes = ligado
      ligado = mq.matches
      secao!.classList.toggle('is-roteiro', ligado)
      if (!ligado) {
        secao!.removeAttribute('data-passo')
        itens.forEach((li) => li.classList.remove('is-ativo'))
        if (quadro) cancelAnimationFrame(quadro)
        quadro = 0
        return
      }
      if (!antes) {
        pausaEm = performance.now()
        irPara(passo)
      }
      atualizarPausa()
    }

    const observador = new IntersectionObserver(
      ([e]) => {
        naTela = e.isIntersecting
        // na primeira vez que a seção aparece, começa do primeiro item
        if (naTela && !jaComecou && ligado) {
          jaComecou = true
          irPara(0)
        }
        atualizarPausa()
      },
      { threshold: 0.35 },
    )
    observador.observe(grade)

    const aoEntrar = () => {
      sobre = true
      atualizarPausa()
    }
    const aoSair = () => {
      sobre = false
      atualizarPausa()
    }
    const aoClicarItem = (e: Event) => {
      if (!ligado) return
      const i = itens.indexOf(e.currentTarget as HTMLElement)
      if (i >= 0) irPara(i)
    }
    const aoClicarPonto = (e: Event) => {
      if (!ligado) return
      const i = pontos.indexOf(e.currentTarget as SVGCircleElement)
      if (i >= 0) irPara(i)
    }

    grade.addEventListener('pointerenter', aoEntrar)
    grade.addEventListener('pointerleave', aoSair)
    itens.forEach((li) => li.addEventListener('click', aoClicarItem))
    pontos.forEach((p) => p.addEventListener('click', aoClicarPonto))
    document.addEventListener('visibilitychange', atualizarPausa)
    mq.addEventListener('change', ajustar)
    ajustar()

    desligar = () => {
      if (quadro) cancelAnimationFrame(quadro)
      observador.disconnect()
      grade.removeEventListener('pointerenter', aoEntrar)
      grade.removeEventListener('pointerleave', aoSair)
      itens.forEach((li) => li.removeEventListener('click', aoClicarItem))
      pontos.forEach((p) => p.removeEventListener('click', aoClicarPonto))
      document.removeEventListener('visibilitychange', atualizarPausa)
      mq.removeEventListener('change', ajustar)
      secao.classList.remove('is-roteiro')
    }
  })

  onBeforeUnmount(() => desligar?.())
}
