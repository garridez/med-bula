import type { HttpContext } from '@adonisjs/core/http'
import { buscarCep, cepGuardado } from '#services/cep/busca'
import { falhas, registrarFalha } from '#services/tentativas'
import { somenteDigitos } from '#utils/documentos'

/** Buscas que saem para o ViaCEP/BrasilAPI por pessoa e por hora (CEP já guardado não conta). */
const LIMITE_HORA = 150

export default class CepController {
  /**
   * GET /api/cep/:cep : rua, bairro, cidade e UF para preencher o formulário.
   * 404 = CEP não existe; 503 = as duas fontes fora (a tela pede o endereço à mão).
   */
  async show({ params, auth, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const cep = somenteDigitos(params.cep)
    if (!cepGuardado(cep)) {
      // O contador de tentativas serve aqui como contador de buscas.
      if (falhas('cep-busca', String(user.id)) >= LIMITE_HORA) {
        return response.tooManyRequests({ error: 'Muitas buscas de CEP seguidas. Preencha o endereço à mão ou tente daqui a pouco.', code: 'CEP_LIMITE' })
      }
      registrarFalha('cep-busca', String(user.id), 3600_000)
    }
    const r = await buscarCep(cep)
    if (r.ok) return { data: r.endereco }
    if (r.motivo === 'invalido') return response.unprocessableEntity({ error: 'CEP inválido. Use 8 números: 00000-000.', code: 'CEP_INVALIDO' })
    if (r.motivo === 'nao_encontrado')
      return response.notFound({ error: 'CEP não encontrado. Confira os números ou preencha o endereço à mão.', code: 'CEP_NAO_ENCONTRADO' })
    return response.serviceUnavailable({ error: 'Não deu para buscar o CEP agora. Preencha o endereço à mão.', code: 'CEP_FORA' })
  }
}
