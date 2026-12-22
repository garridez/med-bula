/**
 * Artigos sugeridos no painel de ajuda conforme a tela aberta. A primeira
 * regra que casar vale. Slug que o papel não enxerga é ignorado na tela.
 */
export const SUGESTOES_POR_TELA: Array<[RegExp, string[]]> = [
  [/^\/consulta\//, ['iniciar-atendimento', 'ouvir-com-ia', 'cid10-na-avaliacao', 'receita', 'assinatura-digital', 'finalizar-atendimento']],
  [/^\/pacientes\/\d+/, ['ficha-do-paciente', 'teleconsulta', 'atestado', 'enviar-documento-whatsapp']],
  [/^\/pacientes/, ['cadastrar-paciente', 'ficha-do-paciente']],
  [/^\/agenda/, ['agendar-consulta', 'financeiro']],
  [/^\/inicio/, ['primeiros-passos', 'agendar-consulta', 'iniciar-atendimento']],
  [/^\/documentos/, ['documentos', 'assinatura-digital', 'enviar-documento-whatsapp']],
  [/^\/sncr/, ['receita-controlada']],
  [/^\/rede\/horarios/, ['horarios-da-rede']],
  [/^\/rede/, ['entrar-na-rede', 'atender-pedido-do-bula', 'horarios-da-rede', 'recebimentos-da-rede']],
  [/^\/secretarias/, ['secretarias']],
  [/^\/medicos/, ['medicos-da-clinica']],
  [/^\/convenios/, ['convenios']],
  [/^\/financeiro/, ['financeiro']],
  [/^\/configuracoes/, ['configuracoes', 'esqueci-a-senha']],
]

export function sugestoesPara(path: string): string[] {
  for (const [re, slugs] of SUGESTOES_POR_TELA) if (re.test(path)) return slugs
  return []
}
