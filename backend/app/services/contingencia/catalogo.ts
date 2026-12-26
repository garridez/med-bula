import crypto from 'node:crypto'
import zlib from 'node:zlib'
import db from '@adonisjs/lucid/services/db'

/**
 * Catálogos que o navegador guarda para buscar sem conexão (não clínicos):
 * medicamentos (com o que a classificação de controlados usa), CID-10 e TUSS.
 *
 * Vão em colunas e linhas (sem repetir o nome do campo em cada linha) e
 * comprimidos. A versão é o hash do conteúdo: o aparelho manda a que tem e só
 * baixa de novo quando mudou. Fica 1 h na memória.
 */
export const CATALOGOS = ['medicamentos', 'cid', 'tuss'] as const
export type NomeCatalogo = (typeof CATALOGOS)[number]

interface Pronto {
  versao: string
  gzip: Buffer
  linhas: number
  feitoEm: number
}

const VALIDADE_MS = 60 * 60 * 1000
const prontos = new Map<NomeCatalogo, Pronto>()
const montando = new Map<NomeCatalogo, Promise<Pronto>>()

async function linhasDo(nome: NomeCatalogo): Promise<{ colunas: string[]; linhas: unknown[][] }> {
  if (nome === 'medicamentos') {
    const colunas = [
      'id',
      'title',
      'subtitle',
      'description',
      'laboratory_name',
      'category',
      'prescription_type',
      'list_type',
      'unit_singular',
      'unit_plural',
      'available',
    ]
    const r = await db.rawQuery(`SELECT ${colunas.join(', ')} FROM medications ORDER BY id`)
    return { colunas, linhas: r.rows.map((l: any) => colunas.map((c) => l[c] ?? null)) }
  }
  if (nome === 'cid') {
    const colunas = ['codigo', 'descricao', 'nivel', 'ativo']
    const r = await db.rawQuery(`SELECT ${colunas.join(', ')} FROM cid10 ORDER BY codigo`)
    return { colunas, linhas: r.rows.map((l: any) => colunas.map((c) => l[c] ?? null)) }
  }
  const colunas = ['codigo', 'termo', 'ativo']
  const r = await db.rawQuery(`SELECT ${colunas.join(', ')} FROM tuss_procedimentos ORDER BY codigo`)
  return { colunas, linhas: r.rows.map((l: any) => colunas.map((c) => l[c] ?? null)) }
}

async function montar(nome: NomeCatalogo): Promise<Pronto> {
  const { colunas, linhas } = await linhasDo(nome)
  const json = JSON.stringify({ nome, colunas, linhas })
  const versao = crypto.createHash('sha256').update(json).digest('hex').slice(0, 16)
  const gzip = zlib.gzipSync(Buffer.from(JSON.stringify({ nome, versao, colunas, linhas })), { level: 6 })
  return { versao, gzip, linhas: linhas.length, feitoEm: Date.now() }
}

export async function catalogo(nome: NomeCatalogo): Promise<Pronto> {
  const p = prontos.get(nome)
  if (p && Date.now() - p.feitoEm < VALIDADE_MS) return p
  let m = montando.get(nome)
  if (!m) {
    m = montar(nome).finally(() => montando.delete(nome))
    montando.set(nome, m)
  }
  const pronto = await m
  prontos.set(nome, pronto)
  return pronto
}

/** O catálogo mudou (lista da CMED): o próximo pedido monta de novo. */
export function esquecerCatalogo(nome: NomeCatalogo) {
  prontos.delete(nome)
}

/** As versões atuais, para o aparelho saber o que baixar. */
export async function versoesDosCatalogos() {
  const saida: Record<string, { versao: string; linhas: number; bytes: number }> = {}
  for (const n of CATALOGOS) {
    const c = await catalogo(n)
    saida[n] = { versao: c.versao, linhas: c.linhas, bytes: c.gzip.length }
  }
  return saida
}
