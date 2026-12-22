/**
 * Artigos sugeridos no painel de ajuda conforme a tela aberta. A primeira
 * regra que casar vale. Slug que o papel não enxerga é ignorado na tela.
 */
export const SUGESTOES_POR_TELA: Array<[RegExp, string[], string]> = [
  [/^\/consulta\//, ['iniciar-atendimento', 'ouvir-com-ia', 'cid10-na-avaliacao', 'receita', 'assinatura-digital', 'finalizar-atendimento'], 'consulta'],
  [/^\/pacientes\/\d+/, ['ficha-do-paciente', 'teleconsulta', 'atestado', 'enviar-documento-whatsapp'], 'ficha do paciente'],
  [/^\/pacientes/, ['cadastrar-paciente', 'ficha-do-paciente'], 'pacientes'],
  [/^\/agenda/, ['agendar-consulta', 'financeiro'], 'agenda'],
  [/^\/inicio/, ['primeiros-passos', 'agendar-consulta', 'iniciar-atendimento'], 'início'],
  [/^\/documentos/, ['documentos', 'assinatura-digital', 'enviar-documento-whatsapp'], 'documentos'],
  [/^\/sncr/, ['receita-controlada'], 'receita controlada'],
  [/^\/rede\/horarios/, ['horarios-da-rede'], 'horários da rede'],
  [/^\/rede/, ['entrar-na-rede', 'atender-pedido-do-bula', 'horarios-da-rede', 'recebimentos-da-rede'], 'pacientes do bula'],
  [/^\/secretarias/, ['secretarias'], 'secretárias'],
  [/^\/medicos/, ['medicos-da-clinica'], 'médicos'],
  [/^\/convenios/, ['convenios'], 'convênios'],
  [/^\/financeiro/, ['financeiro'], 'financeiro'],
  [/^\/configuracoes/, ['configuracoes', 'esqueci-a-senha'], 'configurações'],
]

export function sugestoesPara(path: string): string[] {
  for (const [re, slugs] of SUGESTOES_POR_TELA) if (re.test(path)) return slugs
  return []
}

/** Nome da tela para "Para esta tela: agenda" (vazio fora das telas da lista). */
export function nomeDaTela(path: string): string {
  for (const [re, , nome] of SUGESTOES_POR_TELA) if (re.test(path)) return nome
  return ''
}
