import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

/**
 * Registro do que o super admin faz com usuários (migration 0030). A tabela
 * não aceita UPDATE nem DELETE. Nunca grave senha, token ou chave aqui.
 */
export type AcaoAuditoria =
  | 'editar_usuario'
  | 'redefinir_senha'
  | 'verificar_crm'
  | 'remover_verificacao_crm'
  | 'personificar'

export async function registrarAuditoria(
  registro: {
    adminId: number
    alvoUserId: number | null
    acao: AcaoAuditoria
    detalhes?: Record<string, unknown>
    ip?: string | null
  },
  client?: TransactionClientContract
) {
  await (client ?? db).table('admin_auditoria').insert({
    admin_id: registro.adminId,
    alvo_user_id: registro.alvoUserId,
    acao: registro.acao,
    detalhes: JSON.stringify(registro.detalhes ?? {}),
    ip: registro.ip ? registro.ip.slice(0, 45) : null,
  })
}

export async function auditoriaDoUsuario(userId: number, limite = 50) {
  const linhas = await db
    .from('admin_auditoria as a')
    .leftJoin('users as u', 'u.id', 'a.admin_id')
    .where('a.alvo_user_id', userId)
    .orderBy('a.created_at', 'desc')
    .orderBy('a.id', 'desc')
    .limit(limite)
    .select('a.id', 'a.acao', 'a.detalhes', 'a.created_at', 'u.full_name as admin_nome')
  return linhas.map((l: any) => ({
    id: Number(l.id),
    acao: l.acao,
    detalhes: typeof l.detalhes === 'string' ? JSON.parse(l.detalhes) : l.detalhes,
    adminNome: l.admin_nome,
    createdAt: l.created_at instanceof Date ? l.created_at.toISOString() : l.created_at,
  }))
}
