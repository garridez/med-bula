/**
 * Diretiva v-mask: <input v-model="form.cpf" v-mask="'cpf'" />
 *
 * Formata o campo a cada tecla e descarta o que passa do formato (o 12º
 * número do CPF não entra). Roda na fase de captura do evento `input`, antes
 * do v-model ler o valor, então o modelo recebe o texto já formatado. O
 * backend aceita com ou sem máscara e grava normalizado.
 *
 * Tipos: cpf, cnpj (inclui o alfanumérico), telefone, cep, crm, uf, cid, pa,
 * tuss, inteiro:N.
 */
import type { Directive } from 'vue'
import { aplicarMascara, regexSignificativo, modoTeclado } from '~/utils/mascaras'

type Estado = {
  tipo: string
  anterior: string
  aoDigitar: (e: Event) => void
  aoCompor: () => void
}
type Campo = HTMLInputElement & { _mascara?: Estado }

function contar(texto: string, re: RegExp) {
  let n = 0
  for (const ch of texto) if (re.test(ch)) n++
  return n
}

/** Índice logo depois do n-ésimo caractere significativo. */
function posicaoDepois(texto: string, re: RegExp, n: number) {
  if (n <= 0) return 0
  let vistos = 0
  for (let i = 0; i < texto.length; i++) {
    if (re.test(texto[i])) vistos++
    if (vistos === n) return i + 1
  }
  return texto.length
}

function formatar(el: Campo, evento?: Event) {
  const estado = el._mascara
  if (!estado) return
  const { tipo } = estado
  const re = regexSignificativo(tipo)
  const bruto = el.value
  const cursor = el.selectionStart ?? bruto.length
  let antes = contar(bruto.slice(0, cursor), re)
  let novo = aplicarMascara(tipo, bruto)

  // Backspace em cima de um separador ("083.|") não mudaria nada: apaga o
  // caractere de verdade que está antes dele.
  const tipoEntrada = (evento as InputEvent | undefined)?.inputType
  if (tipoEntrada === 'deleteContentBackward' && novo === estado.anterior && antes > 0) {
    const idx = posicaoDepois(bruto, re, antes) - 1
    novo = aplicarMascara(tipo, bruto.slice(0, idx) + bruto.slice(idx + 1))
    antes -= 1
  }

  if (novo !== bruto) {
    el.value = novo
    if (document.activeElement === el) {
      // Digitando no fim (o normal), o cursor vai para o fim: a máscara pode
      // ter acabado de pôr um separador ("120/8"). No meio, mantém a posição
      // contando só os caracteres de verdade.
      const noFim = cursor >= bruto.length && tipoEntrada !== 'deleteContentBackward'
      const pos = noFim ? novo.length : posicaoDepois(novo, re, antes)
      el.setSelectionRange(pos, pos)
    }
  }
  estado.anterior = novo
}

// Sem maxlength de propósito: ele cortaria um texto colado com pontuação
// ("CPF: 083.899.026-64") antes da máscara limpar. A máscara já descarta o
// que passa do formato.
function configurar(el: Campo, tipo: string) {
  if (!el.getAttribute('inputmode')) el.setAttribute('inputmode', modoTeclado(tipo))
  el.setAttribute('autocomplete', el.getAttribute('autocomplete') || 'off')
}

export const vMask: Directive<Campo, string> = {
  mounted(el, binding) {
    const estado: Estado = {
      tipo: binding.value,
      anterior: '',
      aoDigitar: (e: Event) => {
        // Durante a composição do teclado (Android) o texto ainda não fechou.
        if ((e as InputEvent).isComposing) return
        formatar(el, e)
      },
      aoCompor: () => formatar(el),
    }
    el._mascara = estado
    configurar(el, binding.value)
    el.addEventListener('input', estado.aoDigitar, true)
    el.addEventListener('compositionend', estado.aoCompor, true)
    formatar(el)
  },
  updated(el, binding) {
    const estado = el._mascara
    if (!estado) return
    if (binding.value !== estado.tipo) {
      estado.tipo = binding.value
      configurar(el, binding.value)
    }
    // Valor trocado pelo código (ex.: abrir o formulário com dados do banco
    // em dígitos puros): mostra formatado.
    const formatado = aplicarMascara(estado.tipo, el.value)
    if (formatado !== el.value && document.activeElement !== el) el.value = formatado
    estado.anterior = el.value
  },
  beforeUnmount(el) {
    const estado = el._mascara
    if (!estado) return
    el.removeEventListener('input', estado.aoDigitar, true)
    el.removeEventListener('compositionend', estado.aoCompor, true)
    delete el._mascara
  },
  // SSR: nada a acrescentar no HTML do servidor.
  getSSRProps() {
    return {}
  },
}

export default defineNuxtPlugin((nuxtApp) => {
  nuxtApp.vueApp.directive('mask', vMask)
})

declare module 'vue' {
  interface GlobalDirectives {
    vMask: Directive<HTMLInputElement, string>
  }
}
