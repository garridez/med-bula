/**
 * Mensagem legível para o usuário a partir de um erro do $fetch.
 *
 * Antes os formulários mostravam `e.message`, que é técnico:
 * `[POST] "https://api-med.bula.com.br/api/patients": 500`.
 */
export function mensagemErro(e: any, padrao = 'Não foi possível salvar. Tente de novo.'): string {
  const status: number | undefined = e?.status ?? e?.statusCode ?? e?.response?.status
  const d = e?.data
  const daApi = d?.errors?.[0]?.message || d?.error
  if (daApi && typeof daApi === 'string') return daApi
  if (status === 401) return 'Sua sessão expirou. Entre de novo.'
  if (status === 403) return 'Você não tem permissão para fazer isso.'
  if (status === 404) return 'Não encontrado. A página pode estar desatualizada: recarregue.'
  if (status === 429) return 'Muitas tentativas seguidas. Espere um pouco e tente de novo.'
  if (status && status >= 500) {
    return 'Erro no servidor. Tente de novo em instantes; se continuar, avise o suporte.'
  }
  if (!status) return 'Sem conexão com o servidor. Confira a internet e tente de novo.'
  if (typeof d?.message === 'string' && d.message) return d.message
  return padrao
}
