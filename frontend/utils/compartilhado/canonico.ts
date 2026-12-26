// GERADO de backend/app/services/compartilhado/ por scripts/copiar_compartilhado.mjs. Não edite aqui.
/**
 * COMPARTILHADO COM O NAVEGADOR. A cópia em frontend/utils/compartilhado/ é
 * gerada por scripts/copiar_compartilhado.ts; edite só esta.
 * Sem import de Node: roda igual no servidor e no navegador.
 *
 * JSON canônico: chaves de objeto em ordem, sem espaço, `undefined` some.
 * É a base do hash de um bloco do prontuário na contingência: o servidor e o
 * aparelho precisam chegar no mesmo texto para o mesmo valor.
 */
export function canonico(valor: unknown): string {
  if (valor === undefined || valor === null) return 'null'
  if (typeof valor === 'number') return Number.isFinite(valor) ? JSON.stringify(valor) : 'null'
  if (typeof valor === 'string' || typeof valor === 'boolean') return JSON.stringify(valor)
  if (Array.isArray(valor)) return `[${valor.map((v) => (v === undefined ? 'null' : canonico(v))).join(',')}]`
  if (valor instanceof Date) return JSON.stringify(valor.toISOString())
  if (typeof valor === 'object') {
    const obj = valor as Record<string, unknown>
    const chaves = Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort()
    return `{${chaves.map((k) => `${JSON.stringify(k)}:${canonico(obj[k])}`).join(',')}}`
  }
  return 'null'
}

/**
 * Identificador de um "bloco" do registro para a contingência:
 * `b:<id do bloco do modelo>`, `campo:<subjective|objective|assessment|plan|notes>`,
 * `vitais` ou `cids`.
 */
export type BlocoContingencia = `b:${string}` | `campo:${string}` | 'vitais' | 'cids'

const CAMPOS = ['subjective', 'objective', 'assessment', 'plan', 'notes']

export function blocoValido(b: string): b is BlocoContingencia {
  if (b === 'vitais' || b === 'cids') return true
  if (b.startsWith('campo:')) return CAMPOS.includes(b.slice(6))
  return /^b:[A-Za-z0-9_.-]{1,58}$/.test(b)
}

/** O valor de um bloco, lido do registro como a API o devolve (camelCase). */
export function valorDoBloco(registro: any, bloco: BlocoContingencia): unknown {
  if (!registro) return null
  if (bloco === 'vitais') {
    const v = registro.vitals
    return v && typeof v === 'object' && Object.keys(v).length ? v : null
  }
  if (bloco === 'cids') {
    const c = registro.cids
    return Array.isArray(c) && c.length ? c : null
  }
  if (bloco.startsWith('campo:')) {
    const v = registro[bloco.slice(6)]
    return typeof v === 'string' && v.trim() ? v : null
  }
  const blocos = registro.blocks
  if (!blocos || typeof blocos !== 'object') return null
  const v = blocos[bloco.slice(2)]
  return v === undefined ? null : v
}
