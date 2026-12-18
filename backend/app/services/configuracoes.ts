import db from '@adonisjs/lucid/services/db'

/**
 * Interruptores da plataforma, guardados no banco para o dono mudar no admin
 * sem deploy. Cada chave tem um padrão no código: tabela vazia = tudo no padrão.
 *
 * A leitura fica alguns segundos em memória, porque a escuta consulta isto a
 * cada trecho de áudio. Gravar limpa a memória deste processo na hora.
 */
export interface ConfigEscuta {
  /** `vivo`: texto palavra a palavra (gpt-live-transcribe). `trechos`: a cada pausa (gpt-transcribe). */
  modo: 'vivo' | 'trechos'
  /** Organizar o SOAP durante a consulta, sem esperar o médico encerrar. */
  soapAoVivo: boolean
}

const PADROES = {
  'ia.escuta': { modo: 'vivo', soapAoVivo: true } as ConfigEscuta,
}
type Chave = keyof typeof PADROES

const VALIDADE_MS = 8000
const memoria = new Map<string, { valor: unknown; ate: number }>()

function normalizar<K extends Chave>(chave: K, bruto: any): (typeof PADROES)[K] {
  const padrao = PADROES[chave]
  if (chave === 'ia.escuta') {
    return {
      modo: bruto?.modo === 'trechos' ? 'trechos' : bruto?.modo === 'vivo' ? 'vivo' : padrao.modo,
      soapAoVivo: typeof bruto?.soapAoVivo === 'boolean' ? bruto.soapAoVivo : padrao.soapAoVivo,
    } as (typeof PADROES)[K]
  }
  return padrao
}

export async function lerConfiguracao<K extends Chave>(chave: K): Promise<(typeof PADROES)[K]> {
  const guardado = memoria.get(chave)
  if (guardado && guardado.ate > Date.now()) return guardado.valor as (typeof PADROES)[K]
  let valor = PADROES[chave]
  try {
    const linha = await db.from('configuracoes').where('chave', chave).first()
    if (linha) valor = normalizar(chave, typeof linha.valor === 'string' ? JSON.parse(linha.valor) : linha.valor)
  } catch {
    // Sem a tabela (migration ainda não rodou) vale o padrão do código.
  }
  memoria.set(chave, { valor, ate: Date.now() + VALIDADE_MS })
  return valor
}

export async function gravarConfiguracao<K extends Chave>(chave: K, novo: Partial<(typeof PADROES)[K]>, userId: number) {
  const atual = await lerConfiguracao(chave)
  const valor = normalizar(chave, { ...atual, ...novo })
  await db.rawQuery(
    `INSERT INTO configuracoes (chave, valor, updated_by, updated_at) VALUES (?, ?::jsonb, ?, now())
     ON CONFLICT (chave) DO UPDATE SET valor = EXCLUDED.valor, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [chave, JSON.stringify(valor), userId]
  )
  memoria.delete(chave)
  return valor
}
