import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import { buscarTuss, termosDosCodigos } from '#services/exames/tuss'
import { buscaTussValidator, exameModeloValidator } from '#validators/exames'

/** Limite de baterias por médico. */
export const MODELOS_POR_MEDICO = 50

type Item = { name: string; tuss?: string | null; notes?: string | null }

const visao = (m: any) => ({
  id: m.id,
  nome: m.nome,
  itens: m.itens as Item[],
  atualizadoEm: m.atualizado_em,
})

/**
 * Exames: busca na TUSS 22 e as baterias do médico ("Rotina do diabético").
 * A bateria é do médico que a criou: ninguém mais lê, usa ou altera.
 */
export default class ExamesController {
  /** GET /api/exames/tuss?q=&limite= */
  async tuss({ request }: HttpContext) {
    const { q, limite } = await request.validateUsing(buscaTussValidator, { data: request.qs() })
    return { data: await buscarTuss(q, limite ?? 12) }
  }

  /** GET /api/exames/modelos */
  async index({ auth }: HttpContext) {
    const user = auth.getUserOrFail()
    const r = await db.rawQuery(`SELECT * FROM exame_modelos WHERE doctor_id = ? ORDER BY lower(nome)`, [user.id])
    return { data: r.rows.map(visao), limite: MODELOS_POR_MEDICO }
  }

  /** POST /api/exames/modelos { nome, itens } */
  async store({ auth, request, response }: HttpContext) {
    const user = auth.getUserOrFail()
    if (!user.clinicId) return response.badRequest({ error: 'Usuário sem clínica' })
    const dados = await request.validateUsing(exameModeloValidator)
    const itens = await this.conferirItens(dados.itens)
    if (typeof itens === 'string') return response.unprocessableEntity({ error: itens })
    try {
      const r = await db.transaction(async (trx) => {
        // Trava por médico: duas abas salvando ao mesmo tempo não passam do limite.
        await trx.rawQuery('SELECT pg_advisory_xact_lock(?, ?)', [47_001, user.id])
        const n = (await trx.rawQuery(`SELECT count(*)::int AS n FROM exame_modelos WHERE doctor_id = ?`, [user.id])).rows[0].n
        if (n >= MODELOS_POR_MEDICO) return null
        return (
          await trx.rawQuery(
            `INSERT INTO exame_modelos (clinic_id, doctor_id, nome, itens) VALUES (?, ?, ?, ?::jsonb) RETURNING *`,
            [user.clinicId, user.id, dados.nome, JSON.stringify(itens)] as any[]
          )
        ).rows[0]
      })
      if (!r) return response.unprocessableEntity({ error: `Você já tem ${MODELOS_POR_MEDICO} modelos de exames. Apague um para criar outro.` })
      return response.created({ data: visao(r) })
    } catch (e: any) {
      if (e?.code === '23505') return response.conflict({ code: 'NOME_REPETIDO', error: 'Você já tem um modelo com esse nome.' })
      throw e
    }
  }

  /** PUT /api/exames/modelos/:id { nome, itens } */
  async update({ auth, request, response, params }: HttpContext) {
    const user = auth.getUserOrFail()
    const dados = await request.validateUsing(exameModeloValidator)
    const itens = await this.conferirItens(dados.itens)
    if (typeof itens === 'string') return response.unprocessableEntity({ error: itens })
    try {
      const r = await db.rawQuery(
        `UPDATE exame_modelos SET nome = ?, itens = ?::jsonb, atualizado_em = now()
          WHERE id = ? AND doctor_id = ? RETURNING *`,
        [dados.nome, JSON.stringify(itens), Number(params.id), user.id]
      )
      if (!r.rows[0]) return response.notFound({ error: 'Modelo não encontrado' })
      return { data: visao(r.rows[0]) }
    } catch (e: any) {
      if (e?.code === '23505') return response.conflict({ code: 'NOME_REPETIDO', error: 'Você já tem um modelo com esse nome.' })
      throw e
    }
  }

  /** DELETE /api/exames/modelos/:id */
  async destroy({ auth, response, params }: HttpContext) {
    const user = auth.getUserOrFail()
    const r = await db.rawQuery(`DELETE FROM exame_modelos WHERE id = ? AND doctor_id = ?`, [Number(params.id), user.id])
    if (!r.rowCount) return response.notFound({ error: 'Modelo não encontrado' })
    return response.noContent()
  }

  /** Código que não existe na TUSS é recusado; repetido no mesmo modelo, também. */
  private async conferirItens(itens: Item[]): Promise<Item[] | string> {
    const mapa = await termosDosCodigos(itens.map((i) => i.tuss ?? '').filter(Boolean))
    const vistos = new Set<string>()
    const saida: Item[] = []
    for (const i of itens) {
      const tuss = i.tuss || null
      if (tuss && !mapa.has(tuss)) return `O código TUSS ${tuss} não existe na tabela.`
      const chave = tuss ?? i.name.trim().toLowerCase()
      if (vistos.has(chave)) continue
      vistos.add(chave)
      saida.push({ name: i.name.trim(), tuss, notes: i.notes?.trim() || null })
    }
    return saida
  }
}
