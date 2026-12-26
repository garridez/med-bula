import type { HttpContext } from '@adonisjs/core/http'
import { dosesDoTitulo, limparSugestoes, volumeDoSubtitulo } from '#services/catalogo/dose_aplicacao'
import db from '@adonisjs/lucid/services/db'
import Medication from '#models/medication'

/**
 * Drop C, Autocomplete de prescrição.
 *
 * Endpoints:
 *  - GET /api/medications/search?q=...&limit=10
 *  - GET /api/medications/:id
 *  - GET /api/medications/:id/posologies
 *
 * Permissão: bloqueia secretária (não prescreve). Médico, admin de
 * clínica e super_admin podem buscar.
 */
export default class MedicationsController {
  /**
   * Busca trigram em `search_text`. Ranking:
   *   1. similaridade
   *   2. prefere Referência
   *   3. prefere available=true
   *   4. ordem alfabética
   */
  async search({ request }: HttpContext) {
    const q = (request.input('q', '') as string).trim()
    const limit = Math.min(Number(request.input('limit', 10)), 30)
    // O catálogo deixa prescription_type vazio nos isentos de prescrição
    // (paracetamol, Tylenol, Dorflex), nos suplementos (vitamina D) e nos
    // dermocosméticos (protetor solar). O médico prescreve tudo isso: a busca
    // só os esconde se a tela pedir (prescribable=true).
    const prescribableOnly = request.input('prescribable', 'false') === 'true'

    if (q.length < 2) {
      return { data: [] }
    }

    // Normaliza (lower + unaccent) pra bater com a coluna gerada
    const normRows = await db.rawQuery(
      `SELECT lower(immutable_unaccent(?)) AS q`,
      [q]
    )
    const normQ = normRows.rows?.[0]?.q ?? q.toLowerCase()

    let queryBuilder = db
      .from('medications')
      .select(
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
        db.raw('similarity(search_text, ?) AS sim', [normQ])
      )
      .where((b) => {
        b.whereRaw('search_text % ?', [normQ]).orWhereRaw(
          "search_text ILIKE '%' || ? || '%'",
          [normQ]
        )
      })

    // Só os que têm tipo de receita no catálogo
    if (prescribableOnly) {
      queryBuilder = queryBuilder.whereNotNull('prescription_type')
    }

    const rows = await queryBuilder
      .orderByRaw('sim DESC')
      .orderByRaw(`(category = 'Referência') DESC`)
      .orderBy('available', 'desc')
      .orderBy('title', 'asc')
      .limit(limit)

    return {
      data: rows.map((r: any) => ({
        id: r.id,
        title: r.title,
        subtitle: r.subtitle,
        activeIngredient: r.description,
        laboratoryName: r.laboratory_name,
        category: r.category,
        prescriptionType: r.prescription_type,
        listType: r.list_type,
        unitSingular: r.unit_singular,
        unitPlural: r.unit_plural,
        available: r.available,
      })),
    }
  }

  async show({ params, response }: HttpContext) {
    const med = await Medication.find(params.id)
    if (!med) return response.notFound({ error: 'Medicamento não encontrado' })
    return { data: med }
  }

  /**
   * Posologias com fallback automático: se o medicamento alvo não tem
   * posologias diretas (bug conhecido da Cliquerx, só armazena pra UMA
   * apresentação por princípio ativo; e os itens da lista da CMED não têm
   * nenhuma), busca posologias de OUTRO med com mesmo `description`
   * (princípio ativo e concentração).
   *
   * 26/12/2026: sem repetição (o mesmo texto vinha de várias apresentações,
   * "1 vez" e "uma vez" contam igual) e, quando a apresentação tem dose por
   * aplicação conhecida (caneta "(0,25 e 0,5 mg/dose)"), só as doses que ela
   * aplica. No fallback, usa uma apresentação de origem só: a de mesmo
   * volume e, entre elas, a Referência. claude/catalogo-cmed-e-fora-do-catalogo.md, seção 10.
   *
   * Retorna `source: 'direct' | 'fallback'` pra UI poder mostrar aviso.
   */
  async posologies({ params, response }: HttpContext) {
    const med = await Medication.find(params.id)
    if (!med) return response.notFound({ error: 'Medicamento não encontrado' })

    // 1. Tenta diretas
    const direct = await db
      .from('medication_posologies')
      .where('medication_id', med.id)
      .orderBy('id', 'asc')

    const dosesProprias = dosesDoTitulo(med.title)?.doses ?? null
    if (direct.length > 0) {
      return {
        source: 'direct' as const,
        data: limparSugestoes(direct, dosesProprias, 50).map((p: any) => this.mapPosology(p)),
      }
    }

    // 2. Fallback por princípio ativo (description)
    if (!med.description) {
      return { source: 'direct' as const, data: [] }
    }

    const candidatas: any[] = await db
      .from('medication_posologies as p')
      .join('medications as m', 'm.id', 'p.medication_id')
      .where('m.description', med.description)
      .whereNot('m.id', med.id)
      .select(
        'p.id',
        'p.medication_id',
        'p.posology_id',
        'p.content',
        'p.usage_quantity',
        'p.indication',
        'p.population',
        'p.age_range',
        'p.type',
        'm.title as source_title',
        'm.subtitle as source_subtitle',
        'm.category as source_category'
      )
      .orderByRaw(`(m.category = 'Referência') DESC`)
      .orderBy('m.title', 'asc')
      .orderBy('p.id', 'asc')
      .limit(300)

    // Mesmo volume primeiro (a caneta de 1,5 mL não é a de 3 mL). Sem dose no
    // próprio título, vale a das apresentações de mesmo volume, se concordarem.
    const volume = volumeDoSubtitulo(med.subtitle)
    const mesmoVolume = volume ? candidatas.filter((p) => volumeDoSubtitulo(p.source_subtitle) === volume) : []
    const ordenadas = mesmoVolume.length ? [...mesmoVolume, ...candidatas.filter((p) => !mesmoVolume.includes(p))] : candidatas
    let doses = dosesProprias
    if (!doses && mesmoVolume.length) {
      const textos = new Set(mesmoVolume.map((p) => dosesDoTitulo(p.source_title)?.texto ?? ''))
      if (textos.size === 1 && !textos.has('')) doses = dosesDoTitulo(mesmoVolume[0].source_title)!.doses
    }
    // Uma apresentação de origem só (a primeira na ordem acima), para o aviso
    // "Posologia da apresentação de referência (X)" dizer a verdade e não
    // misturar indicação de outra marca (a de obesidade com a de diabetes).
    const porOrigem = new Map<string, any[]>()
    for (const p of ordenadas) {
      const lista = porOrigem.get(p.medication_id) ?? []
      lista.push(p)
      porOrigem.set(p.medication_id, lista)
    }
    // Entre as de mesmo volume (ou todas, sem volume), a mais completa; no
    // empate vale a ordem (Referência primeiro). O Extensior só traz a dose de
    // manutenção; o Ozempic traz o escalonamento.
    const grupos = [...porOrigem.values()].map((lista) => ({ lista, limpa: limparSugestoes(lista, doses, 8) }))
    const doVolume = volume ? grupos.filter((g) => volumeDoSubtitulo(g.lista[0].source_subtitle) === volume && g.limpa.length) : []
    const elegiveis = doVolume.length ? doVolume : grupos.filter((g) => g.limpa.length)
    let melhor = elegiveis[0]
    for (const g of elegiveis) if (g.limpa.length > melhor.limpa.length) melhor = g
    const fallback: any[] = melhor?.limpa ?? []

    return {
      source: 'fallback' as const,
      sourceMedicationTitle: fallback[0]?.source_title ?? null,
      data: fallback.map((p: any) => this.mapPosology(p)),
    }
  }

  private mapPosology(p: any) {
    return {
      id: p.id,
      content: p.content,
      usageQuantity: p.usage_quantity,
      indication: p.indication,
      population: p.population,
      ageRange: p.age_range,
      type: p.type,
    }
  }
}
