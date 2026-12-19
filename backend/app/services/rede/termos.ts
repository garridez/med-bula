/**
 * Termos de participação do médico na rede que atende a demanda do bula.
 *
 * RASCUNHO PARA O PILOTO (19/12/2026), escrito a partir das decisões do
 * Diego. Falta a revisão do advogado de saúde (taxa de serviço discriminada,
 * preço da plataforma, atendimento por escrito, regra de ausência) e a do
 * contador (como o honorário passa pela plataforma). Mudou o texto, muda a
 * VERSÃO: quem aceitou a anterior aceita de novo antes de receber pedidos.
 *
 * Sem travessão, linguagem direta: o médico lê no celular.
 */
export const TERMOS_VERSAO = '2026-12-19'

export interface SecaoTermos {
  titulo: string
  itens: string[]
}

export const TERMOS_REDE: SecaoTermos[] = [
  {
    titulo: 'O que é a rede',
    itens: [
      'Pacientes que chegam pelo bula.com.br pedem consulta por vídeo ou atendimento por escrito. O pedido é oferecido aos médicos da rede que estão disponíveis, e o primeiro que aceita atende.',
      'A plataforma é da BULA S.A., inscrita no CRM, com o Dr. Gustavo Felipe de Matos Neto (CRM/MG 49967) como responsável técnico.',
    ],
  },
  {
    titulo: 'A decisão é sua',
    itens: [
      'Você só recebe pedidos quando marca que está disponível, e aceita ou deixa passar cada um.',
      'Aceitar é a sua decisão médica de atender a distância (Resolução CFM 2.314/2022). Durante o atendimento você pode concluir que o caso precisa de consulta presencial; isso é uma avaliação e conta como atendimento.',
      'Nesta fase não há receita de medicamento controlado pela rede.',
    ],
  },
  {
    titulo: 'Como o atendimento é registrado',
    itens: [
      'Todo atendimento é registrado em prontuário no med.bula, com data, hora, duração e a informação de que foi por telemedicina. Registro finalizado não é alterado; correção entra como adendo.',
      'Receitas, pedidos de exame e atestados saem com a sua assinatura digital ICP-Brasil (certificado em nuvem VIDaaS).',
      'O conteúdo clínico fica só no med.bula. O bula.com.br não vê o que foi conversado nem o que foi prescrito.',
    ],
  },
  {
    titulo: 'Honorário',
    itens: [
      'O valor do honorário aparece em cada oferta, antes de você aceitar, e é 100% seu.',
      'O paciente paga, além do honorário, uma taxa de serviço da plataforma, mostrada a ele separadamente. A taxa não sai do seu honorário.',
      'O valor do honorário é definido pela plataforma e pode mudar; a mudança vale só para pedidos novos e é avisada com antecedência.',
    ],
  },
  {
    titulo: 'Recebimento',
    itens: [
      'O honorário é pago por Pix na chave que você cadastrar. A chave precisa estar no seu CPF: para conferir, a plataforma manda um Pix de R$ 0,01 e o banco confirma o titular.',
      'Uma troca de chave passa a valer 24 horas depois de confirmada. Se você não pediu a troca, cancele no painel.',
      'Nesta fase o pagamento sai logo depois que o atendimento é concluído no prontuário. Se o modo de pagamento mudar (semanal ou mensal), você é avisado antes.',
    ],
  },
  {
    titulo: 'Faltas',
    itens: [
      'Se o paciente pagou e não entrou na sala de vídeo, o valor fica retido até a plataforma averiguar o que houve. Ela pode remarcar com você, liberar o honorário ou devolver o valor ao paciente, e a decisão fica registrada.',
      'Se você aceitou e não iniciou o atendimento no prazo, o paciente é reembolsado e a falta fica registrada. Faltas repetidas podem pausar a sua participação.',
    ],
  },
  {
    titulo: 'Participação',
    itens: [
      'A entrada na rede depende de aprovação, com o CRM conferido. A plataforma pode pausar ou encerrar a participação, sempre com o motivo registrado.',
      'Você pode pausar a sua participação a qualquer momento pelo painel.',
      'Os dados de saúde dos pacientes são tratados conforme a LGPD e o sigilo médico.',
    ],
  },
]
