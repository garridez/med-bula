/**
 * Área do paciente da consulta avulsa (/medico-online). Sessão própria
 * ('pc_…' em localStorage), separada do login do médico: os dois podem estar
 * no mesmo navegador sem um abrir a área do outro.
 */

const CHAVE_SESSAO = 'mb_paciente'
const CHAVE_ORIGEM = 'mb_paciente_origem'

export type Modalidade = 'video' | 'escrita'
export type StatusPedido =
  | 'rascunho'
  | 'aberto'
  | 'aceito'
  | 'pago'
  | 'em_atendimento'
  | 'paciente_ausente'
  | 'concluido'
  | 'alarme'
  | 'sem_medico'
  | 'sem_pagamento'
  | 'cancelado'
  | 'nao_atendido'

export interface Pessoa {
  id: number
  titular: boolean
  nome: string
  nascimento: string
  idade: number
  sexo: 'M' | 'F' | 'O' | null
  cpf: string | null
  parentesco: 'filho' | 'conjuge' | 'pai_mae' | 'outro' | null
}

export interface Preco {
  id: number
  honorarioCentavos: number
  taxaCentavos: number
  totalCentavos: number
}

export interface EuPaciente {
  conta: { id: number; celular: string }
  pessoas: Pessoa[]
  pedidoVivo: { codigo: string; status: StatusPedido } | null
  precos: { video: Preco | null; escrita: Preco | null }
  disponibilidade: { video: number; escrita: number }
  regras: { minutosOferta: number; minutosPagamento: number; maxFotos: number; maxFotoMb: number }
  alarmes: {
    versao: string
    itens: Array<{ codigo: string; texto: string }>
    orientacao: { titulo: string; texto: string; autolesao: string }
  }
  consentimentos: { versao: string; itens: Array<{ tipo: string; titulo: string; texto: string }> }
}

export interface Anexo {
  id: number
  mime: string
  bytes: number
  largura: number | null
  altura: number | null
}

export interface PedidoPaciente {
  codigo: string
  status: StatusPedido
  rotulo: string
  modalidade: Modalidade
  pessoa: { id: number; nome: string; titular: boolean } | null
  queixa: string | null
  anexos: Anexo[]
  valores: { honorarioCentavos: number; taxaCentavos: number; totalCentavos: number } | null
  ofertas: number | null
  ofertaExpiraEm: string | null
  pagamentoExpiraEm: string | null
  medico: { nome: string; crm: string; crmUf: string; especialidade: string | null } | null
  pix: { status: string; copiaCola: string | null; expiraEm: string | null } | null
  recibo: { pagoEm: string | null; valorCentavos: number; pagador: string | null; e2e: string | null } | null
  devolucao: { status: string; devolvidaEm: string | null } | null
  /** Link da sala de vídeo, quando o médico já abriu. */
  sala: string | null
  /** Orientação do médico ao encerrar a consulta. */
  desfecho?: 'resolvido' | 'presencial' | null
  alarme: { titulo: string; texto: string; autolesao: string | null; itens: string[] } | null
  criadoEm: string | null
  enviadoEm: string | null
  aceitoEm: string | null
  pagoEm: string | null
  encerradoEm: string | null
}

export interface PedidoResumo {
  codigo: string
  status: StatusPedido
  rotulo: string
  modalidade: Modalidade
  totalCentavos: number | null
  pessoa: string
  medico: string | null
  criadoEm: string | null
  pagoEm: string | null
  encerradoEm: string | null
}

export const PARENTESCOS: Array<{ valor: Pessoa['parentesco']; rotulo: string }> = [
  { valor: 'filho', rotulo: 'Filho ou filha' },
  { valor: 'conjuge', rotulo: 'Cônjuge' },
  { valor: 'pai_mae', rotulo: 'Pai ou mãe' },
  { valor: 'outro', rotulo: 'Outro' },
]

export const COR_PEDIDO: Record<string, string> = {
  aberto: 'bg-amber-50 text-amber-800',
  aceito: 'bg-amber-50 text-amber-800',
  pago: 'bg-emerald-50 text-emerald-700',
  em_atendimento: 'bg-emerald-50 text-emerald-700',
  concluido: 'bg-slate-100 text-slate-700',
  paciente_ausente: 'bg-orange-50 text-orange-800',
  alarme: 'bg-red-50 text-red-700',
  sem_medico: 'bg-slate-100 text-slate-600',
  sem_pagamento: 'bg-slate-100 text-slate-600',
  cancelado: 'bg-slate-100 text-slate-600',
  nao_atendido: 'bg-slate-100 text-slate-600',
}

export const ROTULO_MODALIDADE: Record<Modalidade, string> = { video: 'Vídeo agora', escrita: 'Por escrito' }

/** Centavos em "R$ 39,90". */
export function reaisPaciente(centavos: number | null | undefined): string {
  if (centavos == null) return ''
  return (centavos / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
}

/** "09:41" restantes até a data (ou "00:00"). */
export function contagem(iso: string | null | undefined, agora: number): string {
  if (!iso) return ''
  const s = Math.max(0, Math.floor((new Date(iso).getTime() - agora) / 1000))
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}

function lerSessao(): string | null {
  if (!import.meta.client) return null
  try {
    return localStorage.getItem(CHAVE_SESSAO)
  } catch {
    return null
  }
}

export function usePaciente() {
  const { apiBase } = useRuntimeConfig().public
  const token = useState<string | null>('paciente-token', () => lerSessao())

  async function call<T>(path: string, opts: Record<string, any> = {}): Promise<T> {
    const headers: Record<string, string> = { ...(opts.headers ?? {}) }
    if (token.value) headers.Authorization = `Bearer ${token.value}`
    try {
      return await $fetch<T>(`${apiBase}${path}`, { ...opts, headers })
    } catch (e: any) {
      if (e?.status === 401 && token.value) sairLocal()
      throw e
    }
  }

  function guardar(t: string) {
    token.value = t
    try {
      localStorage.setItem(CHAVE_SESSAO, t)
    } catch {}
  }
  function sairLocal() {
    token.value = null
    try {
      localStorage.removeItem(CHAVE_SESSAO)
    } catch {}
  }

  /** De onde veio (?origem=bula&ref=amoxicilina&url=...), guardado até o pedido. */
  function guardarOrigem(q: Record<string, any>) {
    if (!q.origem && !q.ref && !q.url) return
    try {
      sessionStorage.setItem(
        CHAVE_ORIGEM,
        JSON.stringify({ tipo: String(q.origem ?? '').slice(0, 10), ref: String(q.ref ?? '').slice(0, 120), url: String(q.url ?? '').slice(0, 500) })
      )
    } catch {}
  }
  function origem(): { tipo?: string; ref?: string; url?: string } | null {
    try {
      const o = sessionStorage.getItem(CHAVE_ORIGEM)
      return o ? JSON.parse(o) : null
    } catch {
      return null
    }
  }

  return {
    token,
    logado: computed(() => !!token.value),
    guardarOrigem,
    origem,
    pedirCodigo: (celular: string) =>
      call<{ data: { celular: string; expiraEm: string; enviado: boolean; codigoDev?: string } }>('/api/paciente/codigo', { method: 'POST', body: { celular } }),
    async entrar(celular: string, codigo: string) {
      const o = origem()
      const r = await call<{ data: { token: string } }>('/api/paciente/entrar', {
        method: 'POST',
        body: { celular, codigo, origem: o ? [o.tipo, o.ref].filter(Boolean).join(':').slice(0, 120) || null : null },
      })
      guardar(r.data.token)
    },
    async sair() {
      try {
        await call('/api/paciente/sair', { method: 'POST', body: {} })
      } finally {
        sairLocal()
      }
    },
    eu: () => call<{ data: EuPaciente }>('/api/paciente/eu'),
    criarPessoa: (p: Partial<Pessoa>) => call<{ data: Pessoa }>('/api/paciente/pessoas', { method: 'POST', body: p }),
    editarPessoa: (id: number, p: Partial<Pessoa>) => call<{ data: Pessoa }>(`/api/paciente/pessoas/${id}`, { method: 'PUT', body: p }),
    removerPessoa: (id: number) => call(`/api/paciente/pessoas/${id}`, { method: 'DELETE' }),
    pedidos: () => call<{ data: PedidoResumo[] }>('/api/paciente/pedidos'),
    comecar: (pessoaId: number, modalidade: Modalidade, alarmes: string[]) =>
      call<{ data: PedidoPaciente }>('/api/paciente/pedidos', { method: 'POST', body: { pessoaId, modalidade, alarmes, origem: origem() } }),
    pedido: (codigo: string) => call<{ data: PedidoPaciente }>(`/api/paciente/pedidos/${codigo}`),
    queixa: (codigo: string, queixa: string) => call(`/api/paciente/pedidos/${codigo}/queixa`, { method: 'PUT', body: { queixa } }),
    foto(codigo: string, arquivo: File) {
      const f = new FormData()
      f.append('foto', arquivo)
      return call<{ data: Anexo }>(`/api/paciente/pedidos/${codigo}/fotos`, { method: 'POST', body: f })
    },
    apagarFoto: (codigo: string, id: number) => call(`/api/paciente/pedidos/${codigo}/fotos/${id}`, { method: 'DELETE' }),
    /** A foto vem com a sessão no cabeçalho, então a tela monta um blob. */
    async verFoto(id: number): Promise<string> {
      const b = await call<Blob>(`/api/paciente/fotos/${id}`, { responseType: 'blob' })
      return URL.createObjectURL(b)
    },
    enviar: (codigo: string, consentimentos: string[], versao: string) =>
      call<{ data: PedidoPaciente }>(`/api/paciente/pedidos/${codigo}/enviar`, { method: 'POST', body: { consentimentos, versao } }),
    cancelar: (codigo: string) => call<{ data: PedidoPaciente }>(`/api/paciente/pedidos/${codigo}/cancelar`, { method: 'POST', body: {} }),
    qrcode: (codigo: string) => call<{ data: { imagem: string } }>(`/api/paciente/pedidos/${codigo}/qrcode`),
  }
}
