import { useApi } from './useApi'

/**
 * Rede que atende a demanda do bula.com.br (consulta avulsa, etapa 2):
 * convite, cadastro do médico, chave Pix conferida por um Pix de R$ 0,01,
 * análise no admin e disponibilidade.
 */

export type StatusRede = 'convidado' | 'cadastro' | 'em_analise' | 'ativo' | 'pausado' | 'removido'
export type TipoChave = 'cpf' | 'cnpj' | 'email' | 'celular' | 'aleatoria'
export type StatusValidacao =
  | 'enviando'
  | 'em_processamento'
  | 'incerto'
  | 'recusado'
  | 'nao_encontrado'
  | 'nao_realizado'
  | 'realizado'

export interface Preco {
  id: number
  honorarioCentavos: number
  taxaCentavos: number
  totalCentavos: number
  vigenteDesde: string | null
}
export type Precos = { video: Preco | null; escrita: Preco | null }

export interface Validacao {
  id: number
  chaveId: number
  status: StatusValidacao
  erro: string | null
  recebedorNome: string | null
  recebedorDoc: string | null
  nomeConfere: boolean | null
  enviadoEm: string | null
  concluidoEm: string | null
  tentativas: number
}

export interface ChavePix {
  id: number
  tipo: TipoChave
  tipoRotulo: string
  chave: string
  chaveMascarada: string
  validadaEm: string | null
  vigenteDesde: string | null
  titularDoc: string | null
  criadaEm: string | null
  validacao: Validacao | null
  validacoesFeitas: number
}
export interface Chaves {
  vigente: ChavePix | null
  proxima: ChavePix | null
  pendente: ChavePix | null
}

export interface Pendencia {
  codigo: 'cpf' | 'especialidade' | 'termos' | 'modalidade' | 'chave'
  texto: string
}

export interface SecaoTermos {
  titulo: string
  itens: string[]
}

/** Faixa da semana: `dia` 0 = domingo; `de` e `ate` em minutos desde a meia-noite (`ate` até 1440). */
export interface FaixaHorario {
  dia: number
  de: number
  ate: number
}
export type ModoRecebimento = 'sempre' | 'horarios'
export type MotivoFora =
  | 'nao_ativo'
  | 'desligado'
  | 'fora_do_horario'
  | 'termos'
  | 'sem_chave'
  | 'sem_modalidade'
  | 'modalidade_fechada'
  | 'em_consulta'

/** Quando o médico recebe pedido e se está recebendo agora. */
export interface Recebimento {
  ligado: boolean
  modo: ModoRecebimento
  horarios: FaixaHorario[]
  fuso: string
  desligadoEm: string | null
  desligadoMotivo: null | 'medico' | 'faltou_video' | 'admin'
  recebendoAgora: boolean
  motivo: MotivoFora | null
  /** Fora do horário: quando abre. Dentro: quando fecha. */
  abreEm: string | null
  fechaEm: string | null
}

export interface EstadoRede {
  podeEntrar: boolean
  motivoNaoPode: string | null
  usuario: {
    nome: string
    email: string
    cpfMascarado: string | null
    temCpf: boolean
    crm: string | null
    crmUf: string | null
    crmVerificado: boolean
    especialidades: Array<{ codigo: string; principal: boolean; nome: string }>
    generalista: boolean
    plano: 'consultorio' | 'clinica' | 'portal' | null
  }
  medico: null | {
    id: number
    status: StatusRede
    aceitaVideo: boolean
    aceitaEscrita: boolean
    /** Áreas em que recebe pedido (códigos do CFM). */
    areas: string[]
    areasEscolhidas: boolean
    atendeGeral: boolean
    termosVersao: string | null
    termosAceitosEm: string | null
    termosAtuais: boolean
    recebimento: Recebimento
    aprovadoEm: string | null
    pausaOrigem: 'medico' | 'admin' | 'sistema' | null
    pausaMotivo: string | null
    removidoMotivo: string | null
    devolucao: { motivo: string | null; em: string | null } | null
    criadoEm: string | null
  }
  pendencias: Pendencia[]
  chaves: Chaves
  chaveEmConferencia: boolean
  vidaas: { usou: boolean }
  precos: Precos
  termos: { versao: string; secoes: SecaoTermos[] }
  regras: {
    /** Modalidades abertas ao paciente agora. */
    videoAberto?: boolean
    escritaAberta?: boolean
    escritasAbertasMax: number
    modoRepasse: 'imediato' | 'semanal' | 'mensal'
    conferenciaPixLigada: boolean
  }
}

export interface ConvitePublico {
  situacao: 'pendente' | 'usado' | 'expirado'
  /** Pediu para não receber mais convites (o link ainda serve para o cadastro). */
  recusado?: boolean
  nome: string
  crm: string
  crmUf: string
  email: string | null
  celular: string | null
  jaTemConta: boolean
  expiraEm: string
}

export const PENDENTES: StatusValidacao[] = ['enviando', 'em_processamento', 'incerto']

export const ROTULO_STATUS: Record<StatusRede, string> = {
  convidado: 'Convidado',
  cadastro: 'Cadastro',
  em_analise: 'Em análise',
  ativo: 'Ativo',
  pausado: 'Pausado',
  removido: 'Removido',
}
export const COR_STATUS: Record<StatusRede, string> = {
  convidado: 'bg-slate-100 text-slate-700',
  cadastro: 'bg-slate-100 text-slate-700',
  em_analise: 'bg-amber-50 text-amber-800',
  ativo: 'bg-emerald-50 text-emerald-700',
  pausado: 'bg-orange-50 text-orange-800',
  removido: 'bg-red-50 text-red-700',
}

/** Centavos em "R$ 32,00". */
export function reais(centavos: number | null | undefined): string {
  if (centavos == null) return ''
  return (centavos / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
}

/** Onde o médico guarda o link do convite até entrar (assinante que já tem conta). */
export const CHAVE_CONVITE_GUARDADO = 'mb_rede_convite'

export function useRede() {
  const api = useApi()
  return {
    eu: () => api.get<{ data: EstadoRede }>('/api/rede/eu'),
    entrar: (convite?: string | null) => api.post<{ data: EstadoRede }>('/api/rede/entrar', { convite: convite || null }),
    aceitarTermos: (versao: string) => api.post<{ data: EstadoRede }>('/api/rede/termos', { versao }),
    modalidades: (body: { aceitaVideo: boolean; aceitaEscrita: boolean }) =>
      api.patch<{ data: EstadoRede }>('/api/rede/modalidades', body),
    novaChave: (tipo: TipoChave, chave: string) => api.post<{ data: EstadoRede }>('/api/rede/chaves', { tipo, chave }),
    validarChave: (id: number) =>
      api.post<{ data: { validacao: Validacao; estado: EstadoRede } }>(`/api/rede/chaves/${id}/validar`, {}),
    validacao: (id: number) =>
      api.get<{ data: { validacao: Validacao; estado: EstadoRede } }>(`/api/rede/validacoes/${id}`),
    descartarChave: (id: number) => api.delete<{ data: EstadoRede }>(`/api/rede/chaves/${id}`),
    areas: (body: { areas: string[]; atendeGeral: boolean }) => api.patch<{ data: EstadoRede }>('/api/rede/areas', body),
    enviarAnalise: () => api.post<{ data: EstadoRede }>('/api/rede/analise', {}),
    /** Manda só o que mudou: ligar/desligar, o dia todo ou horários, as faixas da semana. */
    recebimento: (body: { ligado?: boolean; modo?: ModoRecebimento; horarios?: FaixaHorario[]; fuso?: string }) =>
      api.put<{ data: EstadoRede }>('/api/rede/recebimento', body),
    pausar: () => api.post<{ data: EstadoRede }>('/api/rede/pausa', {}),
    retomar: () => api.delete<{ data: EstadoRede }>('/api/rede/pausa'),
    /** `ativo: false`: o médico não está atendendo pela rede (a tela consulta bem menos). */
    ofertas: () => api.get<{ data: OfertaMedico[]; ativo?: boolean }>('/api/rede/ofertas'),
    aceitarOferta: (id: number) => api.post<{ data: PedidoAceito }>(`/api/rede/ofertas/${id}/aceitar`, {}),
    recusarOferta: (id: number) => api.post(`/api/rede/ofertas/${id}/recusar`, {}),
    meusPedidos: () => api.get<{ data: PedidoDoMedico[] }>('/api/rede/pedidos'),
  }
}

// ------------------------------------------------------- oferta de pedido

/** O que o médico vê de um pedido antes de aceitar (nunca a queixa). */
export interface OfertaMedico {
  ofertaId: number
  pedidoCodigo: string
  modalidade: 'video' | 'escrita'
  idade: number | null
  sexo: 'M' | 'F' | 'O' | null
  dependente: boolean
  honorarioCentavos: number
  expiraEm: string | null
  resposta: string | null
  pedidoStatus: string
}
export interface PedidoAceito {
  pedidoCodigo: string
  status: string
  modalidade: 'video' | 'escrita'
  pagamentoExpiraEm: string | null
}
export interface PedidoDoMedico {
  pedidoCodigo: string
  status: string
  modalidade: 'video' | 'escrita'
  idade: number | null
  sexo: 'M' | 'F' | 'O' | null
  honorarioCentavos: number
  aceitoEm: string | null
  pagoEm: string | null
  pagamentoExpiraEm: string | null
  consultaId: number | null
}
export const ROTULO_MODALIDADE_REDE: Record<string, string> = { video: 'Vídeo agora', escrita: 'Por escrito' }
export const ROTULO_PEDIDO_MEDICO: Record<string, string> = {
  aceito: 'Aguardando o Pix',
  pago: 'Pago, atender',
  em_atendimento: 'Em atendimento',
  paciente_ausente: 'Em averiguação',
  concluido: 'Concluído',
  sem_pagamento: 'Pix não pago',
  cancelado: 'Cancelado pelo paciente',
  nao_atendido: 'Não atendido',
}
export const SEXO_CURTO: Record<string, string> = { M: 'masculino', F: 'feminino', O: 'outro' }

/** "Paciente de 34 anos, feminino" (ou só a idade). */
export function quemDaOferta(o: { idade: number | null; sexo: string | null; dependente?: boolean }): string {
  const partes = [o.idade == null ? 'idade não informada' : `${o.idade} ${o.idade === 1 ? 'ano' : 'anos'}`]
  if (o.sexo && SEXO_CURTO[o.sexo]) partes.push(SEXO_CURTO[o.sexo])
  return `Paciente de ${partes.join(', ')}`
}

/** Link do WhatsApp (público): o token é o médico e o pedido. */
export function useOfertaLink() {
  const { apiBase } = useRuntimeConfig().public
  return {
    mostrar: (token: string) => $fetch<{ data: { medicoNome: string; oferta: OfertaMedico } }>(`${apiBase}/api/public/rede/ofertas/${token}`),
    aceitar: (token: string) => $fetch<{ data: PedidoAceito }>(`${apiBase}/api/public/rede/ofertas/${token}/aceitar`, { method: 'POST', body: {} }),
    recusar: (token: string) => $fetch(`${apiBase}/api/public/rede/ofertas/${token}/recusar`, { method: 'POST', body: {} }),
  }
}

// ------------------------------------------------------------------ admin

export interface MedicoRedeLinha {
  id: number
  userId: number
  status: StatusRede
  nome: string
  email: string
  celular: string | null
  crm: string | null
  crmUf: string | null
  crmVerificado: boolean
  especialidade: string | null
  plano: string | null
  aceitaVideo: boolean
  aceitaEscrita: boolean
  termosAtuais: boolean
  chaveVigente: string | null
  nomeDivergente: boolean
  /** Recebendo pedido agora (ativo, ligado e no horário). */
  disponivel: boolean
  recebe: { ligado: boolean; modo: ModoRecebimento; desligadoMotivo: Recebimento['desligadoMotivo'] }
  pausaOrigem: string | null
  ultimaMudanca: string | null
  criadoEm: string | null
}

export interface ConviteAdmin {
  id: number
  nome: string
  crm: string
  crmUf: string
  celular: string | null
  email: string | null
  onda: number
  situacao: 'pendente' | 'usado' | 'expirado'
  enviadoEm: string | null
  abertoEm: string | null
  expiraEm: string | null
  criadoEm: string | null
  userId: number | null
  medicoStatus: StatusRede | null
  link: string | null
  whatsapp: string | null
}

export interface MedicoRedeDetalhe extends Omit<MedicoRedeLinha, 'especialidade' | 'chaveVigente' | 'nomeDivergente' | 'disponivel' | 'recebe' | 'ultimaMudanca'> {
  cpfMascarado: string | null
  crmVerificadoEm: string | null
  crmVerificacaoFonte: string | null
  crmVerificacaoObs: string | null
  cfmConfigurado: boolean
  usuarioAtivo: boolean
  especialidades: Array<{ codigo: string; principal: boolean; rqe: string | null; nome: string }>
  generalista: boolean
  clinicaNome: string | null
  termosVersao: string | null
  termosAceitosEm: string | null
  aprovadoEm: string | null
  pausaMotivo: string | null
  removidoMotivo: string | null
  recebimento: Recebimento
  presencaEm: string | null
  usouVidaas: boolean
  pendencias: Pendencia[]
  chaves: Chaves
  historicoChaves: Array<{
    id: number
    tipo: string
    chave: string
    validadaEm: string | null
    vigenteDesde: string | null
    substituidaEm: string | null
    titularDoc: string | null
  }>
  validacoes: Array<Validacao & { idEnvio: string; e2e: string | null }>
  eventos: Array<{ id: number; de: StatusRede | null; para: StatusRede; atorTipo: string; atorNome: string | null; motivo: string | null; em: string | null }>
  convite: ConviteAdmin | null
}

export interface ConfigRede {
  pixValidacaoAtiva: boolean
  disponibilidadeMaxHoras: number
  escritasAbertasMax: number
  modoRepassePadrao: 'imediato' | 'semanal' | 'mensal'
  minutosOferta: number
  minutosPagamento: number
  prazoEscritaHoras: number
  toleranciaFaltaMin: number
  remarcacoesMax: number
  averiguacaoDiasAlerta: number
  /** Minutos em que o pedido fica só com os médicos da área antes de abrir para todos. */
  minutosOfertaArea: number
  /** Prazo, depois do Pix, para o médico entrar na sala de vídeo. */
  medicoEntraEmMin: number
  videoAberto: boolean
  escritaAberta: boolean
}

export interface LoteConvite {
  lote: number
  criadoEm: string
  convites: number
  aEnviar: number
  enviados: number
  entregues: number
  lidos: number
  falhas: number
  abriram: number
  cadastraram: number
  recusaram: number
  rodando: boolean
  /** O envio parou sozinho (erros seguidos ou fim do horário). */
  parouPor?: string | null
  erros: Array<{ codigo: number | null; titulo: string | null; total: number }>
}
export interface ImportacaoConvites {
  lote: number | null
  linhas: number
  criados: number
  fora: Record<string, number>
}
export const ROTULO_FORA_DO_LOTE: Record<string, string> = {
  dados_incompletos: 'sem nome, CRM ou UF',
  celular_invalido: 'celular inválido',
  repetido_no_arquivo: 'repetidos no arquivo',
  recusou_antes: 'pediram para não receber',
  ja_tem_conta: 'já têm conta no med.bula',
  ja_convidado: 'já têm convite aberto',
}

/** O pedido do bula visto pelo médico que aceitou, dentro da consulta. */
export interface PedidoNaConsulta {
  codigo: string
  status: string
  modalidade: string
  especialidade: string | null
  queixa: string | null
  fotos: Array<{ id: number; mime: string; largura: number | null; altura: number | null }>
  pagoEm: string | null
  medicoEntrouEm: string | null
  pacienteEntrouEm: string | null
  toleranciaFaltaMin: number
  ausenciaAPartirDe: string | null
  honorarioCentavos: number
}
export function usePedidoNaConsulta() {
  const api = useApi()
  return {
    ver: (consultaId: number) => api.get<{ data: PedidoNaConsulta | null }>(`/api/rede/consultas/${consultaId}/pedido`),
    foto: (consultaId: number, fotoId: number) => api.get<Blob>(`/api/rede/consultas/${consultaId}/pedido/fotos/${fotoId}`, { responseType: 'blob' }),
    concluir: (consultaId: number, desfecho: 'resolvido' | 'presencial') =>
      api.post(`/api/rede/consultas/${consultaId}/concluir`, { desfecho }),
    ausente: (consultaId: number) => api.post(`/api/rede/consultas/${consultaId}/ausente`, {}),
  }
}

export interface EfiResumo {
  configurada: boolean
  ambiente: string
  temCredencial: boolean
  temCertificado: boolean
  chavePagadora: string | null
  teste?: null | { ok: boolean; escopos: string[] | null; faltam: string[]; mensagem: string }
}

export interface ResumoRede {
  medicos: Record<StatusRede, number>
  disponiveisAgora: number
  convites: { pendentes: number; usados: number; total: number }
  precos: Precos
  config: ConfigRede
  efi: EfiResumo
  termosVersao: string
}

export interface PrecoHistorico extends Preco {
  modalidade: 'video' | 'escrita'
  criadoEm: string | null
  criadoPor: string | null
  futuro: boolean
}

export type AcaoAdmin = 'aprovar' | 'devolver' | 'pausar' | 'reativar' | 'remover' | 'reanalisar'

export function useRedeAdmin() {
  const api = useApi()
  return {
    resumo: () => api.get<{ data: ResumoRede }>('/api/admin/rede'),
    medicos: (status?: string) =>
      api.get<{ data: MedicoRedeLinha[] }>(`/api/admin/rede/medicos${status ? `?status=${encodeURIComponent(status)}` : ''}`),
    medico: (id: number) => api.get<{ data: MedicoRedeDetalhe }>(`/api/admin/rede/medicos/${id}`),
    decidir: (id: number, acao: AcaoAdmin, motivo?: string) =>
      api.post<{ data: MedicoRedeDetalhe }>(`/api/admin/rede/medicos/${id}/decisao`, { acao, motivo: motivo || null }),
    verificarCrm: (userId: number, body: { fonte: 'manual' | 'cfm'; observacao?: string }) =>
      api.post(`/api/admin/users/${userId}/crm/verificacao`, body),
    convites: () => api.get<{ data: ConviteAdmin[] }>('/api/admin/rede/convites'),
    convidar: (body: { nome: string; crm: string; crmUf: string; celular: string; email?: string | null; onda?: number; validadeDias?: number }) =>
      api.post<{ data: ConviteAdmin }>('/api/admin/rede/convites', body),
    novoLink: (id: number) => api.post<{ data: ConviteAdmin }>(`/api/admin/rede/convites/${id}/link`, {}),
    precos: () => api.get<{ data: { vigentes: Precos; historico: PrecoHistorico[] } }>('/api/admin/rede/precos'),
    novoPreco: (body: { modalidade: 'video' | 'escrita'; honorarioCentavos: number; taxaCentavos: number; vigenteDesde?: string | null }) =>
      api.post<{ data: { vigentes: Precos; historico: PrecoHistorico[] } }>('/api/admin/rede/precos', body),
    config: () => api.get<{ data: { config: ConfigRede; limites: Record<string, [number, number]> } }>('/api/admin/rede/config'),
    salvarConfig: (body: Partial<ConfigRede>) =>
      api.patch<{ data: { config: ConfigRede; limites: Record<string, [number, number]> } }>('/api/admin/rede/config', body),
    efi: (testar = false) => api.get<{ data: EfiResumo }>(`/api/admin/rede/efi${testar ? '?testar=1' : ''}`),
    pedidos: (status?: string, pagina = 1) =>
      api.get<{ data: PedidoAdmin[]; ultimos30Dias: Record<string, number> }>(
        `/api/admin/rede/pedidos?pagina=${pagina}${status ? `&status=${encodeURIComponent(status)}` : ''}`
      ),
    pedido: (codigo: string) => api.get<{ data: PedidoAdminDetalhe }>(`/api/admin/rede/pedidos/${encodeURIComponent(codigo)}`),
    decidirAusencia: (codigo: string, body: { decisao: 'liberar' | 'devolver' | 'remarcar'; motivo: string; quando?: string | null }) =>
      api.post(`/api/admin/rede/pedidos/${encodeURIComponent(codigo)}/decidir`, body),
    lotesDeConvite: () => api.get<{ data: { disponivel: boolean; template: string | null; lotes: LoteConvite[] } }>('/api/admin/rede/convites/lotes'),
    importarConvites: (csv: string) => api.post<{ data: ImportacaoConvites }>('/api/admin/rede/convites/importar', { csv }),
    dispararConvites: (lote: number) => api.post<{ data: { naFila: number } }>(`/api/admin/rede/convites/lotes/${lote}/disparar`, {}),
    pararConvites: (lote: number) => api.post<{ data: { parado: boolean } }>(`/api/admin/rede/convites/lotes/${lote}/parar`, {}),
  }
}

/** Pedido no admin: estado, valores e horários. Sem queixa, fotos ou contato. */
export interface PedidoAdmin {
  id: number
  codigo: string
  status: string
  rotulo: string
  modalidade: 'video' | 'escrita'
  idade: number | null
  dependente: boolean
  totalCentavos: number | null
  honorarioCentavos: number | null
  taxaCentavos: number | null
  origem: string | null
  medico: string | null
  ofertas: number
  fotos: number
  alarme: string[] | null
  criadoEm: string | null
  enviadoEm: string | null
  aceitoEm: string | null
  pagoEm: string | null
  encerradoEm: string | null
}
export interface PedidoAdminDetalhe {
  codigo: string
  status: string
  modalidade: 'video' | 'escrita'
  eventos: Array<{ de: string | null; para: string; ator: string; atorId: number | null; motivo: string | null; em: string | null }>
  ofertas: Array<{ id: number; medico: string; envio: string | null; painelEm: string | null; vistaEm: string | null; resposta: string | null; respondidaEm: string | null; criadaEm: string | null }>
  cobrancas: Array<{ id: number; status: string; valorCentavos: number; criadaEm: string | null; pagaEm: string | null }>
}
export const ROTULO_ENVIO_OFERTA: Record<string, string> = {
  criado: 'enviando',
  incerto: 'incerto',
  aceito: 'aceito pela Meta',
  enviado: 'enviado',
  entregue: 'entregue',
  lido: 'lido',
  erro_envio: 'erro no envio',
  falhou: 'falhou',
}
export const ROTULO_RESPOSTA_OFERTA: Record<string, string> = {
  aceitou: 'aceitou',
  recusou: 'recusou',
  perdeu: 'outro aceitou antes',
  expirou: 'fechou sem resposta',
}

// ------------------------------------------------------- dinheiro (etapa 3)

export interface Recebimentos {
  modo: 'imediato' | 'semanal' | 'mensal'
  retidoCentavos: number
  aReceberCentavos: number
  pagoMesCentavos: number
  creditos: Array<{
    id: number
    pedido: string
    modalidade: 'video' | 'escrita'
    valorCentavos: number
    status: 'previsto' | 'liberado' | 'em_pagamento' | 'pago' | 'cancelado'
    criadoEm: string | null
    liberadoEm: string | null
    pagoEm: string | null
  }>
  envios: Array<{ id: number; valorCentavos: number; status: string; chave: string; e2e: string | null; criadoEm: string | null; concluidoEm: string | null }>
}

export function useRecebimentos() {
  const api = useApi()
  return { carregar: () => api.get<{ data: Recebimentos | null }>('/api/rede/recebimentos') }
}

export interface CobrancaAdmin {
  id: number
  pedidoId: number | null
  pedidoCodigo?: string | null
  pedidoStatus?: string | null
  teste: boolean
  txid: string
  status: 'criando' | 'ativa' | 'paga' | 'removida' | 'falhou'
  valorCentavos: number
  honorarioCentavos: number
  taxaCentavos: number
  expiraEm: string | null
  copiaCola: string | null
  e2e: string | null
  pagoValorCentavos: number | null
  pagaEm: string | null
  pagadorNome: string | null
  pagadorDoc: string | null
  erro: string | null
  criadaEm: string | null
  qr?: string | null
  devolucoes?: DevolucaoAdmin[]
}
export interface DevolucaoAdmin {
  id: number
  cobrancaId: number
  pedidoId: number | null
  pedidoCodigo?: string | null
  idDevolucao: string
  valorCentavos: number
  motivo: string
  detalhe: string | null
  status: string
  rtrId: string | null
  erro: string | null
  tentativas: number
  criadaEm: string | null
  concluidaEm: string | null
}
export interface EnvioAdmin {
  id: number
  medicoId: number
  medicoNome?: string
  chaveTipo: string
  chave: string
  valorCentavos: number
  idEnvio: string
  status: string
  origem: 'automatico' | 'admin'
  motivo: string | null
  e2e: string | null
  erro: string | null
  recebedorNome: string | null
  recebedorDoc: string | null
  nomeConfere: boolean | null
  tentativas: number
  criadoEm: string | null
  concluidoEm: string | null
}
export interface CreditoMedico {
  medicoId: number
  nome: string
  status: StatusRede
  modo: 'imediato' | 'semanal' | 'mensal' | null
  modoEfetivo: 'imediato' | 'semanal' | 'mensal'
  chave: string | null
  retidoCentavos: number
  liberadoCentavos: number
  emEnvioCentavos: number
  pagoCentavos: number
  ajustesCentavos: number
  ultimoEnvio: EnvioAdmin | null
}
export interface AjusteAdmin {
  id: number
  medicoId: number
  medicoNome: string | null
  valorCentavos: number
  motivo: string
  teste: boolean
  status: string
  pagamentoId: number | null
  criadoPor: string | null
  criadoEm: string | null
  pagoEm: string | null
}
export interface ConciliacaoAdmin {
  id: number
  rodadaEm: string | null
  automatica: boolean
  saldoCentavos: number | null
  aRepassarCentavos: number
  retidoCentavos: number
  devolucoesCentavos: number
  ok: boolean
  detalhe: Record<string, any> | null
}
export interface ConfigDinheiro {
  envioAutomatico: boolean
  tetoEnvioCentavos: number
  tetoMedicoDiaCentavos: number
  tetoDiaCentavos: number
  diaSemana: number
  diaMes: number
  horaEnvio: number
  horaConferencia: number
}
export interface ResumoDinheiro {
  obrigacoes: { aRepassar: number; retido: number; devolucoes: number; nRetidos: number; nAveriguacao: number; nDivergentes: number }
  hoje: { recebidoCentavos: number; devolvidoCentavos: number; enviadoCentavos: number; taxaCentavos: number }
  ultimaConciliacao: ConciliacaoAdmin | null
  config: ConfigDinheiro
  limites: Record<string, [number, number]>
  alertas: Array<{ tipo: string; texto: string }>
  efi: { configurada: boolean; chaveRecebedora: string | null; chavePagadoraIgual: boolean; webhookConfigurado: boolean }
}
export interface WebhookChave {
  chave: string
  url: string | null
  nossa: boolean
  erro: string | null
}

export const ROTULO_COBRANCA: Record<string, string> = {
  criando: 'Criando',
  ativa: 'Aguardando Pix',
  paga: 'Paga',
  removida: 'Vencida',
  falhou: 'Não gerada',
}
export const ROTULO_ENVIO: Record<string, string> = {
  criado: 'Na fila',
  enviando: 'Enviando',
  em_processamento: 'No banco',
  incerto: 'Conferindo',
  recusado: 'Recusado',
  nao_encontrado: 'Não saiu',
  nao_realizado: 'Não concluído',
  realizado: 'Pago',
  pendente: 'Na fila',
  devolvido: 'Devolvido',
}
export const ROTULO_CREDITO: Record<string, string> = {
  previsto: 'Retido até o atendimento',
  liberado: 'A receber',
  em_pagamento: 'Enviando',
  pago: 'Pago',
  cancelado: 'Cancelado',
}
export const COR_DINHEIRO: Record<string, string> = {
  paga: 'bg-emerald-50 text-emerald-700',
  realizado: 'bg-emerald-50 text-emerald-700',
  devolvido: 'bg-emerald-50 text-emerald-700',
  pago: 'bg-emerald-50 text-emerald-700',
  ativa: 'bg-amber-50 text-amber-800',
  liberado: 'bg-amber-50 text-amber-800',
  previsto: 'bg-slate-100 text-slate-700',
  criando: 'bg-slate-100 text-slate-700',
  criado: 'bg-slate-100 text-slate-700',
  pendente: 'bg-slate-100 text-slate-700',
  enviando: 'bg-bula-50 text-bula-700',
  em_pagamento: 'bg-bula-50 text-bula-700',
  em_processamento: 'bg-bula-50 text-bula-700',
  incerto: 'bg-orange-50 text-orange-800',
  nao_encontrado: 'bg-orange-50 text-orange-800',
  removida: 'bg-slate-100 text-slate-600',
  cancelado: 'bg-slate-100 text-slate-600',
  falhou: 'bg-red-50 text-red-700',
  recusado: 'bg-red-50 text-red-700',
  nao_realizado: 'bg-red-50 text-red-700',
}

export function useDinheiroAdmin() {
  const api = useApi()
  const b = '/api/admin/rede/dinheiro'
  return {
    resumo: () => api.get<{ data: ResumoDinheiro }>(b),
    cobrancas: (teste?: boolean) => api.get<{ data: CobrancaAdmin[] }>(`${b}/cobrancas${teste === undefined ? '' : `?teste=${teste}`}`),
    cobranca: (id: number) => api.get<{ data: CobrancaAdmin }>(`${b}/cobrancas/${id}`),
    conferirCobranca: (id: number) => api.post<{ data: CobrancaAdmin }>(`${b}/cobrancas/${id}/conferir`, {}),
    devolver: (id: number, detalhe: string) => api.post<{ data: DevolucaoAdmin }>(`${b}/cobrancas/${id}/devolver`, { detalhe }),
    devolucoes: () => api.get<{ data: DevolucaoAdmin[] }>(`${b}/devolucoes`),
    conferirDevolucao: (id: number) => api.post<{ data: DevolucaoAdmin }>(`${b}/devolucoes/${id}/conferir`, {}),
    creditos: () => api.get<{ data: CreditoMedico[] }>(`${b}/creditos`),
    modo: (medicoId: number, modo: string | null) => api.patch<{ data: CreditoMedico[] }>(`${b}/medicos/${medicoId}/modo`, { modo }),
    envios: () => api.get<{ data: EnvioAdmin[] }>(`${b}/pagamentos`),
    enviar: (medicoId: number, motivo: string) => api.post<{ data: EnvioAdmin }>(`${b}/pagamentos`, { medicoId, motivo }),
    conferirEnvio: (id: number) => api.post<{ data: EnvioAdmin }>(`${b}/pagamentos/${id}/conferir`, {}),
    ajustes: () => api.get<{ data: AjusteAdmin[] }>(`${b}/ajustes`),
    novoAjuste: (medicoId: number, valorCentavos: number, motivo: string) =>
      api.post<{ data: AjusteAdmin[] }>(`${b}/ajustes`, { medicoId, valorCentavos, motivo }),
    cancelarAjuste: (id: number) => api.post<{ data: AjusteAdmin[] }>(`${b}/ajustes/${id}/cancelar`, {}),
    conciliacoes: () => api.get<{ data: ConciliacaoAdmin[] }>(`${b}/conciliacoes`),
    conciliar: () => api.post<{ data: ConciliacaoAdmin }>(`${b}/conciliacoes`, {}),
    salvarConfig: (body: Partial<ConfigDinheiro>) =>
      api.patch<{ data: { config: ConfigDinheiro; limites: Record<string, [number, number]> } }>(`${b}/config`, body),
    testeCobranca: () => api.post<{ data: CobrancaAdmin }>(`${b}/teste/cobranca`, {}),
    testeCredito: (medicoId: number) => api.post<{ data: EnvioAdmin }>(`${b}/teste/credito`, { medicoId }),
    webhook: () => api.get<{ data: { urlConfigurada: boolean; chaves: WebhookChave[] } }>(`${b}/webhook`),
    cadastrarWebhook: () =>
      api.post<{ data: { resultado: Array<{ chave: string; ok: boolean; mensagem: string }>; chaves: WebhookChave[] } }>(`${b}/webhook`, {}),
  }
}
