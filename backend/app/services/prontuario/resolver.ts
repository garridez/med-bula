import RecordTemplate from '#models/record_template'
import type User from '#models/user'
import { especialidadePrincipal } from '#utils/especialidades_cfm'
import { modeloPronto, refPadraoParaEspecialidade, type Estrutura } from '#services/prontuario/modelos'

export interface ModeloResolvido {
  ref: string
  nome: string
  estrutura: Estrutura
}

async function porRef(user: User, ref: string | null | undefined): Promise<ModeloResolvido | null> {
  if (!ref) return null
  if (ref.startsWith('p:')) {
    const m = modeloPronto(ref.slice(2))
    return m ? { ref, nome: m.nome, estrutura: m.estrutura } : null
  }
  if (ref.startsWith('m:')) {
    const id = Number(ref.slice(2))
    if (!Number.isInteger(id) || id <= 0) return null
    // O modelo é do médico: o de um colega não resolve.
    const m = await RecordTemplate.query().where('id', id).where('doctor_id', user.id).first()
    return m ? { ref, nome: m.nome, estrutura: m.estrutura } : null
  }
  return null
}

/** Referência do modelo padrão do médico (o escolhido ou o da especialidade). */
export function refPadraoDe(user: User): string {
  return user.modeloProntuario || refPadraoParaEspecialidade(especialidadePrincipal(user).codigo)
}

/**
 * Resolve o modelo pedido; se ele não existir mais, cai no padrão do médico
 * e, por fim, no SOAP padrão. Nunca devolve vazio.
 */
export async function resolverModelo(user: User, ref?: string | null): Promise<ModeloResolvido> {
  return (
    (await porRef(user, ref)) ??
    (await porRef(user, user.modeloProntuario)) ??
    (await porRef(user, refPadraoParaEspecialidade(especialidadePrincipal(user).codigo))) ??
    (await porRef(user, 'p:soap'))!
  )
}
