import type { Ref } from 'vue'

/**
 * Lente nas bordas dos cartões de vidro do hero (o "líquido" do Liquid Glass).
 *
 * Gera, para cada elemento com [data-lente], um mapa de deslocamento do tamanho
 * do elemento (canvas) e um filtro SVG com feDisplacementMap; o CSS aplica com
 * `backdrop-filter: var(--mb-lente) blur(...)`. Perto da borda o que está atrás
 * é puxado de dentro, como numa lente; no miolo nada se mexe.
 *
 * Só Chromium aplica filtro SVG em backdrop-filter, então só roda lá, e só em
 * tela larga com mouse (computador). Nos outros fica o vidro fosco do CSS.
 */
export function useVidroLiquido(raiz: Ref<HTMLElement | null>) {
  let desligar: (() => void) | null = null

  onMounted(() => {
    const el = raiz.value
    if (!el || typeof window === 'undefined') return
    const marcas = (navigator as Navigator & { userAgentData?: { brands?: Array<{ brand: string }> } }).userAgentData?.brands ?? []
    if (!marcas.some((m) => m.brand === 'Chromium')) return
    const mq = window.matchMedia('(min-width: 1024px) and (hover: hover) and (pointer: fine)')

    const alvos = Array.from(el.querySelectorAll<HTMLElement>('[data-lente]'))
    if (!alvos.length) return

    const NS = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(NS, 'svg')
    svg.setAttribute('width', '0')
    svg.setAttribute('height', '0')
    svg.setAttribute('aria-hidden', 'true')
    svg.style.position = 'absolute'
    document.body.appendChild(svg)

    function mapa(w: number, h: number, raio: number, faixa: number): string {
      const c = document.createElement('canvas')
      c.width = w
      c.height = h
      const ctx = c.getContext('2d')!
      const img = ctx.createImageData(w, h)
      const cx = w / 2
      const cy = h / 2
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const px = x + 0.5 - cx
          const py = y + 0.5 - cy
          const qx = Math.abs(px) - (w / 2 - raio)
          const qy = Math.abs(py) - (h / 2 - raio)
          // distância até a borda do retângulo arredondado (positiva para dentro)
          const fora = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - raio
          const d = -fora
          let nx = 0
          let ny = 0
          if (qx > 0 && qy > 0) {
            const n = Math.hypot(qx, qy) || 1
            nx = (qx / n) * Math.sign(px)
            ny = (qy / n) * Math.sign(py)
          } else if (qx > qy) {
            nx = Math.sign(px)
          } else {
            ny = Math.sign(py)
          }
          const t = d >= 0 ? Math.max(0, 1 - d / faixa) ** 2 : 0
          const i = (y * w + x) * 4
          img.data[i] = 128 - nx * t * 127
          img.data[i + 1] = 128 - ny * t * 127
          img.data[i + 2] = 128
          img.data[i + 3] = 255
        }
      }
      ctx.putImageData(img, 0, 0)
      return c.toDataURL('image/png')
    }

    function montar() {
      svg.replaceChildren()
      alvos.forEach((alvo, i) => {
        if (!mq.matches) {
          alvo.style.removeProperty('--mb-lente')
          return
        }
        // offsetWidth/Height: tamanho de layout, sem o flutuar e a paralaxe
        const w = Math.max(1, Math.round(alvo.offsetWidth))
        const h = Math.max(1, Math.round(alvo.offsetHeight))
        const rad = getComputedStyle(alvo).borderTopLeftRadius.split(' ')
        const rx = rad[0].endsWith('%') ? (parseFloat(rad[0]) / 100) * w : parseFloat(rad[0])
        const ry = (rad[1] ?? rad[0]).endsWith('%') ? (parseFloat(rad[1] ?? rad[0]) / 100) * h : parseFloat(rad[1] ?? rad[0])
        const raio = Math.min(rx || 0, ry || 0, w / 2, h / 2)
        const faixa = Math.max(8, Math.min(w, h) * 0.22)
        const escala = Number(alvo.dataset.lente) || 28
        const id = `mb-lente-${i}`
        const f = document.createElementNS(NS, 'filter')
        f.setAttribute('id', id)
        f.setAttribute('color-interpolation-filters', 'sRGB')
        const fi = document.createElementNS(NS, 'feImage')
        fi.setAttribute('href', mapa(w, h, raio, faixa))
        fi.setAttribute('x', '0')
        fi.setAttribute('y', '0')
        fi.setAttribute('width', String(w))
        fi.setAttribute('height', String(h))
        fi.setAttribute('preserveAspectRatio', 'none')
        fi.setAttribute('result', 'mapa')
        const fd = document.createElementNS(NS, 'feDisplacementMap')
        fd.setAttribute('in', 'SourceGraphic')
        fd.setAttribute('in2', 'mapa')
        fd.setAttribute('scale', String(escala))
        fd.setAttribute('xChannelSelector', 'R')
        fd.setAttribute('yChannelSelector', 'G')
        f.append(fi, fd)
        svg.appendChild(f)
        alvo.style.setProperty('--mb-lente', `url(#${id})`)
      })
    }

    let espera = 0
    const aoRedimensionar = () => {
      clearTimeout(espera)
      espera = window.setTimeout(montar, 150)
    }
    montar()
    window.addEventListener('resize', aoRedimensionar, { passive: true })
    mq.addEventListener('change', montar)

    desligar = () => {
      clearTimeout(espera)
      window.removeEventListener('resize', aoRedimensionar)
      mq.removeEventListener('change', montar)
      alvos.forEach((a) => a.style.removeProperty('--mb-lente'))
      svg.remove()
    }
  })

  onBeforeUnmount(() => desligar?.())
}
