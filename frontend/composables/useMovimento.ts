import type { Ref } from 'vue'

/**
 * Movimento da landing (pages/index.vue).
 *
 * - Entrada das seções ao rolar (IntersectionObserver).
 * - Paralaxe do hero pela rolagem e pelo mouse, e das ilustrações das seções.
 * - Rotina contada na rolagem (desktop): a seção de funcionalidades fica presa
 *   na tela, o item ativo avança com a rolagem e um aviso de vidro sobre a
 *   agenda mostra a ação daquele item.
 * - Brilho que segue o mouse nas áreas escuras (portal e contato).
 * - Cabeçalho translúcido com sombra depois que a página rola (vale também
 *   com "reduzir movimento": não é animação).
 *
 * A abertura do hero é só CSS (landing.css, "Movimento") e roda mesmo antes
 * deste código. Aqui só se mexe em classes e variáveis CSS; quem anima é o CSS,
 * sempre com transform/opacity.
 *
 * Sem JS a página fica inteira visível: o estado escondido só existe depois que
 * este código marca o elemento, e o que já está na tela nesse momento entra
 * marcado como visto, sem piscar. Com "reduzir movimento" ligado só o
 * cabeçalho reage à rolagem.
 */

/** Texto e blocos: sobem e aparecem. */
const REVELAR = [
  '.mb-routine-copy > .mb-label',
  '.mb-routine-copy > .mb-h2',
  '.mb-features > li',
  '.mb-ai-copy > *:not(.mb-checks)',
  '.mb-tele-copy > *:not(.mb-checks)',
  '.mb-checks-blue > li',
  '.mb-checks-red > li',
  '.mb-portal-copy > *',
  '.mb-alcance',
  '.mb-trust-list > li',
  '.mb-price-label',
  '.mb-price-title',
  '.mb-price-sub',
  '.mb-plan',
  '.mb-plans-card',
  '.mb-plans-empty',
  '.mb-faq-head > *',
  '.mb-faq-item',
  '.mb-contact-copy > *',
  '.mb-form-card',
].join(',')

/** Ilustrações: aparecem crescendo um pouco e depois seguem com paralaxe. */
const ILUSTRACOES: Array<[string, number]> = [
  ['.mb-routine-art', 0.045],
  ['.mb-ai-panel', 0.04],
  ['.mb-call', 0.035],
  ['.mb-portal-art', 0.05],
]

const PASSO_MS = 70 // atraso entre itens que entram juntos
const MAX_PASSOS = 6
const LIMITE_PX = 26 // deslocamento máximo da paralaxe das ilustrações

export function useMovimento(raiz: Ref<HTMLElement | null>) {
  let desligar: (() => void) | null = null
  let desligarCabecalho: (() => void) | null = null

  onMounted(() => {
    const el = raiz.value
    if (!el || typeof window === 'undefined') return

    // ---------- Cabeçalho (sempre) ----------
    const cabecalho = el.querySelector<HTMLElement>('.mb-header')
    let quadroCab = 0
    const atualizarCabecalho = () => {
      quadroCab = 0
      cabecalho?.classList.toggle('is-scrolled', window.scrollY > 4)
    }
    const aoRolarCab = () => {
      if (!quadroCab) quadroCab = requestAnimationFrame(atualizarCabecalho)
    }
    window.addEventListener('scroll', aoRolarCab, { passive: true })
    atualizarCabecalho()
    desligarCabecalho = () => {
      if (quadroCab) cancelAnimationFrame(quadroCab)
      window.removeEventListener('scroll', aoRolarCab)
    }

    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return

    const hero = el.querySelector<HTMLElement>('.mb-hero')
    // seções em duas colunas a partir de 1200 px: só aí as ilustrações têm paralaxe
    const mqLargo = window.matchMedia('(min-width: 1200px)')
    // a rotina só fica em duas colunas (e pode ser contada na rolagem) a partir de 1200 px
    const mqRoteiro = window.matchMedia('(min-width: 1200px)')
    const mqMouse = window.matchMedia('(hover: hover) and (pointer: fine)')
    let largo = mqLargo.matches

    // ---------- Entrada ao rolar ----------
    const alturaTela = () => window.innerHeight || document.documentElement.clientHeight
    const naTela = (n: Element) => {
      const r = n.getBoundingClientRect()
      return r.top < alturaTela() && r.bottom > 0
    }

    const observador = new IntersectionObserver(
      (entradas) => {
        const chegando = entradas
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top || a.boundingClientRect.left - b.boundingClientRect.left)
        chegando.forEach((e, i) => {
          const n = e.target as HTMLElement
          n.style.setProperty('--rv-d', `${Math.min(i, MAX_PASSOS) * PASSO_MS}ms`)
          n.classList.add('is-in')
          observador.unobserve(n)
        })
      },
      { rootMargin: '0px 0px -8% 0px', threshold: 0.12 },
    )

    const marcar = (n: HTMLElement, classe: string) => {
      if (naTela(n)) {
        // já visível: entra pronto, sem transição e sem piscar
        n.classList.add(classe, 'is-in')
      } else {
        n.classList.add(classe)
        observador.observe(n)
      }
    }
    el.querySelectorAll<HTMLElement>(REVELAR).forEach((n) => marcar(n, 'mb-rv'))

    const paralaxe: Array<{ n: HTMLElement; secao: HTMLElement; f: number }> = []
    for (const [seletor, f] of ILUSTRACOES) {
      const n = el.querySelector<HTMLElement>(seletor)
      if (!n) continue
      marcar(n, 'mb-rv-img')
      paralaxe.push({ n, secao: (n.closest('section') as HTMLElement) ?? n, f })
    }

    // ---------- Rotina contada na rolagem ----------
    const rotina = el.querySelector<HTMLElement>('.mb-routine')
    const gradeRotina = rotina?.querySelector<HTMLElement>('.mb-routine-grid') ?? null
    const itensRotina = rotina ? Array.from(rotina.querySelectorAll<HTMLElement>('.mb-features > li')) : []
    let roteiro = false
    let topoRoteiro = 0
    let extraRoteiro = 1
    let passo = -1

    function ajustarRoteiro() {
      if (!rotina || !gradeRotina) return
      const cab = cabecalho?.offsetHeight ?? 0
      const alt = gradeRotina.offsetHeight
      // só prende se a grade couber na tela com folga
      roteiro = mqRoteiro.matches && alturaTela() >= alt + cab * 0.6
      rotina.classList.toggle('is-roteiro', roteiro)
      if (!roteiro) {
        rotina.style.removeProperty('--roteiro-topo')
        rotina.style.removeProperty('--roteiro-extra')
        rotina.removeAttribute('data-passo')
        itensRotina.forEach((li) => li.classList.remove('is-ativo'))
        passo = -1
        return
      }
      topoRoteiro = Math.max(cab + 12, Math.round((alturaTela() - alt) / 2 + cab / 2))
      extraRoteiro = Math.round(alturaTela())
      rotina.style.setProperty('--roteiro-topo', `${topoRoteiro}px`)
      rotina.style.setProperty('--roteiro-extra', `${extraRoteiro}px`)
    }

    function passoRoteiro() {
      if (!roteiro || !rotina) return
      const r = rotina.getBoundingClientRect()
      if (r.bottom < 0 || r.top > alturaTela()) return
      const p = Math.max(0, Math.min(1, (topoRoteiro - r.top) / extraRoteiro))
      const novo = Math.min(itensRotina.length - 1, Math.floor(p * itensRotina.length))
      if (novo === passo) return
      passo = novo
      rotina.dataset.passo = String(passo)
      itensRotina.forEach((li, i) => li.classList.toggle('is-ativo', i === passo))
    }

    // ---------- Paralaxe e cabeçalho ----------
    let alvoX = 0
    let alvoY = 0
    let mx = 0
    let my = 0
    let quadro = 0

    const agendar = () => {
      if (!quadro) quadro = requestAnimationFrame(desenhar)
    }

    function desenhar() {
      quadro = 0
      const y = window.scrollY
      const meio = alturaTela() / 2

      if (hero) {
        const h = hero.offsetHeight
        if (y <= h + 200) hero.style.setProperty('--mb-sy', Math.min(y, h).toFixed(1))
        // o mouse chega suave: 8% do caminho por quadro
        mx += (alvoX - mx) * 0.08
        my += (alvoY - my) * 0.08
        if (Math.abs(alvoX - mx) < 0.001) mx = alvoX
        if (Math.abs(alvoY - my) < 0.001) my = alvoY
        hero.style.setProperty('--mb-mx', mx.toFixed(4))
        hero.style.setProperty('--mb-my', my.toFixed(4))
      }

      passoRoteiro()

      for (const p of paralaxe) {
        // presa na tela durante o roteiro: sem paralaxe
        if (roteiro && p.n.classList.contains('mb-routine-art')) {
          p.n.style.removeProperty('--mb-py')
          continue
        }
        if (!largo) {
          p.n.style.removeProperty('--mb-py')
          continue
        }
        // mede a seção (sem transform), não a imagem, para não medir o próprio deslocamento
        const r = p.secao.getBoundingClientRect()
        if (r.bottom < -100 || r.top > alturaTela() + 100) continue
        const d = r.top + r.height / 2 - meio
        const v = Math.max(-LIMITE_PX, Math.min(LIMITE_PX, -d * p.f))
        p.n.style.setProperty('--mb-py', v.toFixed(1))
      }

      if (mx !== alvoX || my !== alvoY) agendar()
    }

    const aoRolar = () => agendar()
    const aoRedimensionar = () => {
      ajustarRoteiro()
      agendar()
    }
    const aoMudarLargura = () => {
      largo = mqLargo.matches
      ajustarRoteiro()
      agendar()
    }
    const aoMoverMouse = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' || !hero || !mqMouse.matches) return
      const r = hero.getBoundingClientRect()
      alvoX = Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width - 0.5) * 2))
      alvoY = Math.max(-1, Math.min(1, ((e.clientY - r.top) / r.height - 0.5) * 2))
      agendar()
    }
    const aoSairMouse = () => {
      alvoX = 0
      alvoY = 0
      agendar()
    }

    // ---------- Brilho que segue o mouse nas áreas escuras ----------
    const escuras = Array.from(el.querySelectorAll<HTMLElement>('.mb-portal, .mb-contact-box'))
    const aoMoverLuz = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' || !mqMouse.matches) return
      const alvo = e.currentTarget as HTMLElement
      const r = alvo.getBoundingClientRect()
      alvo.style.setProperty('--gx', `${Math.round(e.clientX - r.left)}px`)
      alvo.style.setProperty('--gy', `${Math.round(e.clientY - r.top)}px`)
      alvo.classList.add('is-luz')
    }
    const aoSairLuz = (e: PointerEvent) => (e.currentTarget as HTMLElement).classList.remove('is-luz')
    escuras.forEach((n) => {
      n.addEventListener('pointermove', aoMoverLuz, { passive: true })
      n.addEventListener('pointerleave', aoSairLuz, { passive: true })
    })

    window.addEventListener('scroll', aoRolar, { passive: true })
    window.addEventListener('resize', aoRedimensionar, { passive: true })
    mqLargo.addEventListener('change', aoMudarLargura)
    mqRoteiro.addEventListener('change', aoMudarLargura)
    hero?.addEventListener('pointermove', aoMoverMouse, { passive: true })
    hero?.addEventListener('pointerleave', aoSairMouse, { passive: true })
    ajustarRoteiro()
    agendar()

    desligar = () => {
      observador.disconnect()
      if (quadro) cancelAnimationFrame(quadro)
      window.removeEventListener('scroll', aoRolar)
      window.removeEventListener('resize', aoRedimensionar)
      rotina?.classList.remove('is-roteiro')
      escuras.forEach((n) => {
        n.removeEventListener('pointermove', aoMoverLuz)
        n.removeEventListener('pointerleave', aoSairLuz)
      })
      mqLargo.removeEventListener('change', aoMudarLargura)
      mqRoteiro.removeEventListener('change', aoMudarLargura)
      hero?.removeEventListener('pointermove', aoMoverMouse)
      hero?.removeEventListener('pointerleave', aoSairMouse)
    }
  })

  onBeforeUnmount(() => {
    desligar?.()
    desligarCabecalho?.()
  })
}
