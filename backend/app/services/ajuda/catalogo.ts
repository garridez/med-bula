import crypto from 'node:crypto'
import { mdParaHtml, MarkdownInvalido } from '#services/ajuda/markdown'

/** Categorias da central, na ordem em que aparecem. */
export const CATEGORIAS = [
  { id: 'primeiros-passos', nome: 'Primeiros passos' },
  { id: 'agenda-e-pacientes', nome: 'Agenda e pacientes' },
  { id: 'atendimento', nome: 'Atendimento e prontuário' },
  { id: 'documentos', nome: 'Receitas, exames e atestados' },
  { id: 'teleconsulta', nome: 'Teleconsulta' },
  { id: 'pacientes-do-bula', nome: 'Pacientes do bula' },
  { id: 'clinica', nome: 'Clínica, equipe e financeiro' },
  { id: 'conta', nome: 'Sua conta' },
] as const

export type CategoriaAjuda = (typeof CATEGORIAS)[number]['id']
export type Papel = 'doctor' | 'secretary' | 'admin' | 'super_admin'
export const PAPEIS: Papel[] = ['doctor', 'secretary', 'admin', 'super_admin']

export interface ArtigoArquivo {
  slug: string
  titulo: string
  resumo: string
  categoria: CategoriaAjuda
  ordem: number
  papeis: Papel[]
  palavras: string
  corpoMd: string
  corpoHtml: string
  narracao: string | null
  hash: string
}

export class ArtigoInvalido extends Error {}

/** Marca, no corpo, onde começa o roteiro falado do vídeo (não aparece na tela). */
const MARCA_ROTEIRO = /^##\s+Roteiro do vídeo\s*$/m

/**
 * Lê um arquivo de artigo:
 *
 *   ---
 *   slug: cid10-na-avaliacao
 *   titulo: Colocar e trocar o CID-10 na Avaliação
 *   resumo: Busca na tabela oficial, troca e remoção do CID.
 *   categoria: atendimento
 *   ordem: 40
 *   papeis: doctor
 *   palavras: cid, diagnóstico, código da doença
 *   ---
 *   Corpo em markdown...
 *
 *   ## Roteiro do vídeo
 *   Texto que a narração fala (opcional).
 */
export function lerArtigo(nomeArquivo: string, conteudo: string): ArtigoArquivo {
  const texto = conteudo.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const m = texto.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/)
  if (!m) throw new ArtigoInvalido(`${nomeArquivo}: falta o cabeçalho entre --- e ---.`)
  const cab: Record<string, string> = {}
  for (const linha of m[1].split('\n')) {
    if (!linha.trim()) continue
    const i = linha.indexOf(':')
    if (i < 1) throw new ArtigoInvalido(`${nomeArquivo}: linha do cabeçalho sem "chave: valor": ${linha}`)
    cab[linha.slice(0, i).trim()] = linha.slice(i + 1).trim()
  }
  const slug = cab.slug ?? ''
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) || slug.length > 80) throw new ArtigoInvalido(`${nomeArquivo}: slug inválido.`)
  if (`${slug}.md` !== nomeArquivo) throw new ArtigoInvalido(`${nomeArquivo}: o nome do arquivo tem que ser ${slug}.md.`)
  const titulo = (cab.titulo ?? '').trim()
  if (titulo.length < 3 || titulo.length > 120) throw new ArtigoInvalido(`${nomeArquivo}: título com tamanho inválido.`)
  const resumo = (cab.resumo ?? '').trim()
  if (resumo.length < 10 || resumo.length > 300) throw new ArtigoInvalido(`${nomeArquivo}: resumo com tamanho inválido.`)
  const categoria = (cab.categoria ?? '').trim() as CategoriaAjuda
  if (!CATEGORIAS.some((c) => c.id === categoria)) throw new ArtigoInvalido(`${nomeArquivo}: categoria "${categoria}" não existe.`)
  const ordem = Number(cab.ordem ?? 100)
  if (!Number.isInteger(ordem) || ordem < 0 || ordem > 999) throw new ArtigoInvalido(`${nomeArquivo}: ordem inválida.`)
  const papeis = [...new Set((cab.papeis ?? '').split(',').map((p) => p.trim()).filter(Boolean))] as Papel[]
  if (!papeis.length || papeis.some((p) => !PAPEIS.includes(p))) throw new ArtigoInvalido(`${nomeArquivo}: papeis inválidos.`)
  const palavras = (cab.palavras ?? '').trim().slice(0, 1000)
  if (/[\u2014]/.test(titulo + resumo + m[2])) throw new ArtigoInvalido(`${nomeArquivo}: tem travessão (—). Use vírgula ou ponto.`)

  const partes = m[2].split(MARCA_ROTEIRO)
  if (partes.length > 2) throw new ArtigoInvalido(`${nomeArquivo}: mais de um "## Roteiro do vídeo".`)
  const corpoMd = partes[0].trim()
  const narracao = partes[1]?.trim() || null
  if (corpoMd.length < 20) throw new ArtigoInvalido(`${nomeArquivo}: corpo curto demais.`)
  if (narracao && (narracao.length < 20 || narracao.length > 4000)) throw new ArtigoInvalido(`${nomeArquivo}: roteiro com tamanho inválido.`)
  let corpoHtml: string
  try {
    corpoHtml = mdParaHtml(corpoMd)
  } catch (e) {
    if (e instanceof MarkdownInvalido) throw new ArtigoInvalido(`${nomeArquivo}: ${e.message}`)
    throw e
  }
  return {
    slug,
    titulo,
    resumo,
    categoria,
    ordem,
    papeis,
    palavras,
    corpoMd,
    corpoHtml,
    narracao,
    hash: crypto.createHash('sha256').update(texto).digest('hex'),
  }
}
