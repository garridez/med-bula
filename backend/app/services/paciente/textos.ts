/**
 * Textos que o paciente lê e aceita no pedido de consulta (etapa 4).
 *
 * RASCUNHO PARA O PILOTO (19/12/2026; 21/12: o relato passa por IA para a triagem). Falta a revisão médica da lista de
 * sinais de alarme (Dr. Gustavo, RT) e a do advogado de saúde nos
 * consentimentos (telemedicina, dado de saúde, regra de ausência). Mudou o
 * texto, muda a VERSÃO: o consentimento gravado no pedido guarda a versão.
 *
 * Linguagem de paciente, sem travessão, lida no celular.
 */

export const ALARMES_VERSAO = '2026-12-19'

/**
 * Sinais de alarme: qualquer um marcado encerra o pedido na hora, sem
 * cobrança, com a orientação de procurar atendimento presencial.
 */
export const ALARMES: Array<{ codigo: string; texto: string }> = [
  { codigo: 'peito', texto: 'Dor, aperto ou queimação forte no peito' },
  { codigo: 'ar', texto: 'Falta de ar forte, lábios ou dedos arroxeados' },
  { codigo: 'neuro', texto: 'Desmaio, convulsão, confusão de repente, boca torta, fraqueza ou dormência de um lado do corpo, fala enrolada' },
  { codigo: 'sangue', texto: 'Sangramento que não para, vômito ou fezes com sangue' },
  { codigo: 'dor_subita', texto: 'Dor muito forte que começou de repente (cabeça, barriga)' },
  { codigo: 'febre_manchas', texto: 'Febre com manchas roxas na pele ou nuca dura' },
  { codigo: 'alergia', texto: 'Inchaço no rosto, na língua ou na garganta, ou dificuldade para engolir' },
  { codigo: 'acidente', texto: 'Acidente, queda forte, queimadura grande ou ferimento fundo' },
  { codigo: 'gestante', texto: 'Gestante com sangramento, perda de líquido ou bebê que parou de mexer' },
  { codigo: 'crianca', texto: 'Bebê ou criança muito mole, sem conseguir mamar ou beber, ou respirando com esforço' },
  { codigo: 'autolesao', texto: 'Pensamentos de se machucar ou de tirar a própria vida' },
]
export const CODIGOS_ALARME = new Set(ALARMES.map((a) => a.codigo))

export const ORIENTACAO_ALARME = {
  titulo: 'Procure atendimento agora',
  texto:
    'O que você marcou precisa de avaliação presencial com urgência. Vá ao pronto-socorro mais próximo ou ligue 192 (SAMU). Esta consulta não foi aberta e nada foi cobrado.',
  autolesao:
    'Se você está pensando em se machucar, ligue 188 (CVV, 24 horas, gratuito) ou 192 (SAMU). Você não precisa passar por isso sozinho.',
}

export const CONSENTIMENTOS_VERSAO = '2026-12-21'

export const CONSENTIMENTOS: Array<{ tipo: 'telemedicina' | 'dados_saude' | 'ausencia'; titulo: string; texto: string }> = [
  {
    tipo: 'telemedicina',
    titulo: 'Atendimento a distância',
    texto:
      'Entendo que é uma consulta a distância, por vídeo ou por escrito, feita por médico com CRM ativo, conforme a Resolução CFM 2.314/2022. O médico pode concluir que o meu caso precisa de avaliação presencial; isso também é parte do atendimento. Não é atendimento de urgência.',
  },
  {
    tipo: 'dados_saude',
    titulo: 'Meus dados de saúde',
    texto:
      'Autorizo o uso do que eu contar, das fotos e do registro da consulta para este atendimento. Só o médico que aceitar o pedido vê o que eu escrevi. Antes disso, o meu relato é lido por um sistema de inteligência artificial, sem o meu nome nem os meus contatos, só para encaminhar o pedido à área médica certa. O registro fica no prontuário eletrônico do med.bula, guardado como a lei exige (LGPD e Lei 13.787/2018).',
  },
  {
    tipo: 'ausencia',
    titulo: 'Se eu não aparecer no vídeo',
    texto:
      'Se o médico entrar na sala e eu não entrar no prazo, o valor fica retido enquanto a equipe confere o que houve e tenta remarcar com o mesmo médico. Se não der para remarcar, a equipe decide entre liberar o honorário ao médico ou devolver o Pix.',
  },
]
