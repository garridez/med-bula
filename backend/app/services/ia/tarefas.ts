import { pedirJson, IaErro, type RespostaJson } from '#services/ia/cliente'
import {
  pedidoResumo,
  lerResumo,
  pedidoSugestoes,
  lerRespostaSugestoes,
  pedidoOrganizar,
  lerOrganizacao,
  pedidoPergunta,
  lerPergunta,
  type Resumo,
  type SugestaoIa,
  type GanchoSugerido,
  type RespostaPergunta,
} from '#services/compartilhado/tarefas_ia'

/**
 * As quatro tarefas da IA no prontuário, mandadas ao provedor. O pedido
 * (instrução e formato) e a leitura da resposta ficam em
 * compartilhado/tarefas_ia.ts, que a IA do computador (med.bula Local) usa
 * igual no modo contingência. Em todas, a IA só propõe: nada do que ela
 * devolve entra no registro sem o médico aceitar (Resolução CFM 2.454/2026).
 */
export type { Resumo, SugestaoIa, GanchoSugerido, RespostaPergunta }

export async function gerarResumo(contexto: string): Promise<RespostaJson<Resumo>> {
  const r = await pedirJson<any>(pedidoResumo(contexto))
  const dados = lerResumo(r.dados)
  if (!dados) throw new IaErro('resposta_invalida', 'A IA não devolveu o resumo. Tente de novo.')
  return { ...r, dados }
}

export async function gerarSugestoes(contexto: string): Promise<RespostaJson<SugestaoIa[]>> {
  const r = await pedirJson<any>(pedidoSugestoes(contexto))
  return { ...r, dados: lerRespostaSugestoes(r.dados) }
}

export async function organizarTranscricao(
  contexto: string,
  transcricao: string,
  opcoes: { parcial?: boolean; ganchos?: { existentes: string[] } } = {}
): Promise<RespostaJson<SugestaoIa[]> & { ganchos: GanchoSugerido[] }> {
  const r = await pedirJson<any>(pedidoOrganizar(contexto, transcricao, opcoes))
  const lido = lerOrganizacao(r.dados, opcoes)
  return { ...r, dados: lido.sugestoes, ganchos: lido.ganchos }
}

export async function responderPergunta(contexto: string, pergunta: string): Promise<RespostaJson<RespostaPergunta>> {
  const r = await pedirJson<any>(pedidoPergunta(contexto, pergunta))
  const dados = lerPergunta(r.dados)
  if (!dados) throw new IaErro('resposta_invalida', 'A IA não devolveu a resposta. Tente de novo.')
  return { ...r, dados }
}
