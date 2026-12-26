import db from '@adonisjs/lucid/services/db'
import env from '#start/env'
import logger from '@adonisjs/core/services/logger'
import { lerPlanilhaXlsx } from '#services/catalogo/xlsx'
import { anotarFalha } from '#services/integridade/falhas'
import { acharArquivo, decidirLinha, limparEspacos, montarReferencia, REGRAS_CMED, type LinhaBase, type LinhaNova } from '#services/catalogo/cmed_texto'
import { esquecerIndice } from '#services/sncr/classificacao'
import { esquecerCatalogo } from '#services/contingencia/catalogo'

/**
 * Catálogo de medicamentos completado pela lista de preços da CMED (Anvisa).
 * Desenho em claude/catalogo-cmed-e-fora-do-catalogo.md.
 *
 * O catálogo de sempre (Cliquerx) não acompanha marca nova: o Semavy,
 * registrado em julho de 2026, não estava nele em dezembro. A lista da CMED
 * traz toda apresentação com preço regulado. O servidor confere a página uma
 * vez por dia e, quando sai lista nova, acrescenta o que o Cliquerx não tem,
 * com o tipo de receita herdado da substância.
 */

export const PAGINA_CMED = 'https://www.gov.br/anvisa/pt-br/assuntos/medicamentos/cmed/precos'
const MAX_ARQUIVO = 60 * 1024 * 1024
const TEMPO_PAGINA_MS = 30_000
const TEMPO_ARQUIVO_MS = 5 * 60_000
const TRAVA = 726_410_259

export interface ResultadoCmed {
  status: 'ok' | 'sem_mudanca' | 'erro' | 'ocupado'
  arquivo?: string | null
  publicadaEm?: string | null
  linhas?: number
  novos?: number
  atualizados?: number
  desativados?: number
  ignorados?: number
  erro?: string
}

// ---------------------------------------------------------------------------
// A rotina
// ---------------------------------------------------------------------------

function paginaCmed(): string {
  return (env.get('CMED_PAGINA_URL') ?? '').trim() || PAGINA_CMED
}

/** Liga em produção; fora dela, só com CATALOGO_CMED_AUTO=1. */
export function rotinaCmedLigada(): boolean {
  const v = String(env.get('CATALOGO_CMED_AUTO') ?? '').trim()
  if (v === '0') return false
  if (v === '1') return true
  return env.get('NODE_ENV') === 'production'
}

async function baixar(url: string, limite: number, tempoMs: number): Promise<Buffer> {
  const r = await fetch(url, { signal: AbortSignal.timeout(tempoMs), redirect: 'follow', headers: { 'user-agent': 'med.bula catalogo' } })
  if (!r.ok || !r.body) throw Object.assign(new Error(`HTTP ${r.status}`), { http: r.status })
  const tamanho = Number(r.headers.get('content-length') ?? 0)
  if (tamanho > limite) throw new Error(`arquivo grande demais (${tamanho} bytes)`)
  const partes: Buffer[] = []
  let total = 0
  for await (const p of r.body as unknown as AsyncIterable<Uint8Array>) {
    total += p.length
    if (total > limite) throw new Error('arquivo grande demais')
    partes.push(Buffer.from(p))
  }
  return Buffer.concat(partes)
}

async function registrar(r: ResultadoCmed, ms: number) {
  await db.table('catalogo_atualizacoes').insert({
    fonte: 'cmed',
    arquivo: r.arquivo ?? null,
    publicada_em: r.publicadaEm ?? null,
    status: r.status,
    linhas: r.linhas ?? 0,
    novos: r.novos ?? 0,
    atualizados: r.atualizados ?? 0,
    desativados: r.desativados ?? 0,
    ignorados: r.ignorados ?? 0,
    ms: Math.max(0, Math.round(ms)),
    erro: r.status === 'erro' ? String(r.erro ?? 'erro').replace(/[\r\n\t]+/g, ' ').slice(0, 300) : null,
  })
}

/**
 * Confere a página da CMED e, se a lista mudou (ou com `forcar`), acrescenta
 * ao catálogo o que o Cliquerx não tem. Grava o resultado em
 * catalogo_atualizacoes; falha também vai para o registro de falhas.
 */
export async function atualizarCatalogoCmed(opcoes: { forcar?: boolean; arquivo?: Buffer; nomeArquivo?: string } = {}): Promise<ResultadoCmed> {
  const t0 = Date.now()
  let etapa = 'pagina'
  let arquivoInfo: { nome: string; publicadaEm: string } | null = null
  try {
    let buf: Buffer
    if (opcoes.arquivo) {
      const m = /(\d{4})(\d{2})(\d{2})/.exec(opcoes.nomeArquivo ?? '')
      arquivoInfo = { nome: opcoes.nomeArquivo ?? 'manual.xlsx', publicadaEm: m ? `${m[1]}-${m[2]}-${m[3]}` : new Date().toISOString().slice(0, 10) }
      buf = opcoes.arquivo
    } else {
      const pagina = paginaCmed()
      const r = await fetch(pagina, { signal: AbortSignal.timeout(TEMPO_PAGINA_MS), headers: { 'user-agent': 'med.bula catalogo' } })
      if (!r.ok) throw Object.assign(new Error(`página da CMED respondeu HTTP ${r.status}`), { http: r.status })
      const achado = acharArquivo(await r.text(), pagina)
      if (!achado) throw new Error('página da CMED sem o link da lista de preços (o leiaute da página mudou?)')
      arquivoInfo = achado
      if (!opcoes.forcar) {
        const ultimo = await db
          .from('catalogo_atualizacoes')
          .where({ fonte: 'cmed', status: 'ok' })
          .orderBy('id', 'desc')
          .first()
        // Mesma lista, mas o Cliquerx foi reimportado depois: refaz a comparação
        // (item da CMED que agora duplica o Cliquerx sai da busca).
        const reimportado = ultimo
          ? await db
              .from('medication_imports')
              .where('imported_at', '>', ultimo.criado_em)
              .first()
          : null
        // Mesma lista, mas a regra de montagem mudou num deploy: refaz também.
        const regraAntiga = ultimo
          ? await db
              .from('medications')
              .where('origem', 'cmed')
              .where('available', true)
              .whereRaw(`coalesce(cmed->>'regras', '') <> ?`, [REGRAS_CMED])
              .first()
          : null
        if (ultimo?.arquivo === achado.nome && !reimportado && !regraAntiga) {
          const res: ResultadoCmed = { status: 'sem_mudanca', arquivo: achado.nome, publicadaEm: achado.publicadaEm }
          await registrar(res, Date.now() - t0)
          return res
        }
      }
      etapa = 'download'
      buf = await baixar(achado.url, MAX_ARQUIVO, TEMPO_ARQUIVO_MS)
    }

    etapa = 'leitura'
    const base: LinhaBase[] = await db
      .from('medications')
      .where('origem', 'cliquerx')
      .select('title', 'subtitle', 'description', 'list_type', 'prescription_type', 'ean1')
    const ref = montarReferencia(base)
    let cabecalho: string[] | null = null
    const novas = new Map<string, LinhaNova>()
    let linhas = 0
    let ignorados = 0
    await lerPlanilhaXlsx(buf, 'Lista PMC', (cel) => {
      if (!cabecalho) {
        const nomes = cel.map((x) => limparEspacos(x).toUpperCase())
        if (nomes.includes('SUBSTÂNCIA') && nomes.includes('APRESENTAÇÃO') && nomes.includes('CÓDIGO GGREM')) cabecalho = nomes
        return
      }
      if (!cel.some((x) => x && x.trim())) return
      linhas++
      const c: Record<string, string> = {}
      cabecalho.forEach((n, i) => (c[n] = cel[i] ?? ''))
      const d = decidirLinha(c, ref, arquivoInfo!.publicadaEm)
      if (d.entra) novas.set(d.linha.id, d.linha)
      else if (d.motivo === 'seguranca') ignorados++
    })
    if (!cabecalho) throw new Error('planilha sem o cabeçalho esperado (SUBSTÂNCIA, APRESENTAÇÃO, CÓDIGO GGREM)')
    if (linhas < 1000) throw new Error(`planilha com só ${linhas} linhas: não parece a lista completa`)

    etapa = 'gravacao'
    const r = await db.transaction(async (trx) => {
      const trava = await trx.rawQuery('SELECT pg_try_advisory_xact_lock(?) AS ok', [TRAVA])
      if (!trava.rows?.[0]?.ok) return null
      const existentes = new Set<string>(
        (await trx.from('medications').where('origem', 'cmed').select('id')).map((x: { id: string }) => x.id)
      )
      const lista = [...novas.values()]
      let novos = 0
      for (let i = 0; i < lista.length; i += 500) {
        const lote = lista.slice(i, i + 500)
        novos += lote.filter((l) => !existentes.has(l.id)).length
        await trx.rawQuery(
          `INSERT INTO medications
             (id, title, subtitle, description, laboratory_name, category, available, list_type, prescription_type,
              ean1, requires_cpf, unit_singular, unit_plural, origem, cmed, created_at, updated_at)
           SELECT x.id, x.title, x.subtitle, x.description, x.laboratory_name, x.category, true, x.list_type,
                  x.prescription_type, x.ean1, false, x.unit_singular, x.unit_plural, 'cmed', x.cmed, now(), now()
             FROM jsonb_to_recordset(?::jsonb) AS x(
               id uuid, title text, subtitle text, description text, laboratory_name text, category text,
               list_type text, prescription_type text, ean1 text, unit_singular text, unit_plural text, cmed jsonb)
           ON CONFLICT (id) DO UPDATE SET
             title = EXCLUDED.title, subtitle = EXCLUDED.subtitle, description = EXCLUDED.description,
             laboratory_name = EXCLUDED.laboratory_name, category = EXCLUDED.category, available = true,
             list_type = EXCLUDED.list_type, prescription_type = EXCLUDED.prescription_type, ean1 = EXCLUDED.ean1,
             unit_singular = EXCLUDED.unit_singular, unit_plural = EXCLUDED.unit_plural, cmed = EXCLUDED.cmed,
             updated_at = now()
           WHERE medications.origem = 'cmed'`,
          [JSON.stringify(lote)]
        )
      }
      const ids = lista.map((l) => l.id)
      const desat = await trx.rawQuery(
        `UPDATE medications SET available = false, updated_at = now()
          WHERE origem = 'cmed' AND available AND NOT (id = ANY(?::uuid[]))`,
        [ids]
      )
      return { novos, atualizados: lista.length - novos, desativados: desat.rowCount ?? 0 }
    })
    if (!r) return { status: 'ocupado' }

    esquecerIndice()
    esquecerCatalogo('medicamentos')
    const res: ResultadoCmed = {
      status: 'ok',
      arquivo: arquivoInfo.nome,
      publicadaEm: arquivoInfo.publicadaEm,
      linhas,
      ignorados,
      ...r,
    }
    await registrar(res, Date.now() - t0)
    logger.info({ ...res }, '[catalogo] lista da CMED aplicada')
    return res
  } catch (e: any) {
    const res: ResultadoCmed = {
      status: 'erro',
      arquivo: arquivoInfo?.nome ?? null,
      publicadaEm: arquivoInfo?.publicadaEm ?? null,
      erro: `${etapa}: ${String(e?.message ?? e)}`,
    }
    await registrar(res, Date.now() - t0).catch(() => {})
    anotarFalha({ servico: 'cmed', operacao: etapa, httpStatus: e?.http ?? null, mensagem: res.erro ?? 'erro' })
    logger.warn({ erro: res.erro }, '[catalogo] lista da CMED falhou')
    return res
  }
}

/**
 * Chamada pelo laço do líder a cada 6 h: roda se ainda não houve checagem que
 * deu certo hoje (horário de Brasília). Também apaga o histórico velho.
 */
export async function cmedDoDia(): Promise<ResultadoCmed | null> {
  if (!rotinaCmedLigada()) return null
  const hoje = await db.rawQuery(
    `SELECT 1 FROM catalogo_atualizacoes
      WHERE fonte = 'cmed' AND status IN ('ok', 'sem_mudanca')
        AND (criado_em AT TIME ZONE 'America/Sao_Paulo')::date = (now() AT TIME ZONE 'America/Sao_Paulo')::date
      LIMIT 1`
  )
  if (hoje.rows?.length) return null
  await db.from('catalogo_atualizacoes').where('criado_em', '<', db.raw(`now() - interval '180 days'`)).delete()
  return atualizarCatalogoCmed()
}
