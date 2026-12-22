import type { HttpContext } from '@adonisjs/core/http'
import { buscarCid } from '#services/cid/cid10'
import { buscaCidValidator } from '#validators/cid'

/** Busca na CID-10 oficial (DATASUS): prontuário, atestado e diagnósticos do paciente. */
export default class CidController {
  /** GET /api/cid?q=&limite= */
  async buscar({ request }: HttpContext) {
    const { q, limite } = await request.validateUsing(buscaCidValidator, { data: request.qs() })
    return { data: await buscarCid(q, limite ?? 10) }
  }
}
