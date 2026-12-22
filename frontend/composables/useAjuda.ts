import { useApi } from '~/composables/useApi'

/** Central de ajuda: artigos, vídeos e o chat (nada de paciente passa por aqui). */

export interface CategoriaAjuda {
  id: string
  nome: string
}

export interface ArtigoAjuda {
  slug: string
  titulo: string
  resumo: string
  categoria: string
  ordem: number
  temVideo: boolean
  /** Segundos do vídeo (null sem vídeo). */
  videoDuracao?: number | null
}

/** Uma frase do vídeo e o segundo em que começa (vem da legenda). */
export interface TrechoVideo {
  inicio: number
  fim: number
  texto: string
}

export interface ArtigoCompleto extends ArtigoAjuda {
  html: string
  texto: string
  atualizadoEm: string
  video: { duracao: number | null; legenda: boolean } | null
  relacionados: ArtigoAjuda[]
}

export interface VideoAjuda {
  url: string
  duracao: number | null
  legenda: string | null
  expiraEmS: number
  versao: string
  trechos?: TrechoVideo[]
}

/** O vídeo que a resposta mostra, já no momento do passo. */
export interface VideoDaResposta {
  slug: string
  titulo: string
  inicio: number
  duracao: number | null
  /** A frase que a narração diz nesse momento. */
  trecho: string | null
}

/** Um fato da conta (sem paciente, sem chave). */
export interface ItemContaAjuda {
  chave: string
  rotulo: string
  valor: string
  tom: 'ok' | 'atencao' | 'neutro'
}

export interface RespostaChat {
  id: number
  situacao: 'respondida' | 'sem_resposta' | 'fora_do_escopo'
  resposta: string
  artigos: ArtigoAjuda[]
  video: VideoDaResposta | null
  conta: ItemContaAjuda | null
  sugerirSuporte: boolean
  podeAvaliar: boolean
  restantesHoje: number
}

export interface MensagemChat {
  de: 'pessoa' | 'ajuda'
  texto: string
  resposta?: RespostaChat
  /** "Resolveu?": undefined (não respondeu), true ou false. */
  util?: boolean
  erro?: boolean
}

export interface EmailSuporte {
  email: string
  assunto: string
  corpo: string
}

export const EMAIL_SUPORTE = 'contato@bula.com.br'

export function mailtoSuporte(e?: Partial<EmailSuporte>): string {
  const assunto = encodeURIComponent(e?.assunto ?? 'Ajuda do med.bula')
  const corpo = e?.corpo ? `&body=${encodeURIComponent(e.corpo)}` : ''
  return `mailto:${e?.email ?? EMAIL_SUPORTE}?subject=${assunto}${corpo}`
}

/** Rota da tela sem número (o backend limpa de novo, isto só evita mandar id). */
export function telaAtual(path: string): string {
  return path.split('?')[0].replace(/\/\d+(?=\/|$)/g, '/:id')
}

/** 13.4 → "0:13". */
export function tempoCurto(s: number | null | undefined): string {
  const t = Math.max(0, Math.floor(Number(s) || 0))
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`
}

/** Capa do vídeo (quadro do tutorial, em public/capas-ajuda). */
export function capaDoVideo(slug: string): string {
  return `/capas-ajuda/${slug}.jpg`
}

/** Duração "1 min 20 s" para o selo do vídeo. */
export function duracaoCurta(s: number | null | undefined): string {
  if (!s) return 'vídeo'
  const t = Math.round(s)
  if (t < 60) return `${t} s`
  const m = Math.floor(t / 60)
  const r = t % 60
  return r ? `${m} min ${r} s` : `${m} min`
}

export function useAjuda() {
  const api = useApi()
  return {
    indice: () => api.get<{ data: { categorias: CategoriaAjuda[]; artigos: ArtigoAjuda[] } }>('/api/ajuda/artigos'),
    buscar: (q: string, registrar = false, tela?: string) =>
      api.get<{ data: { categorias: CategoriaAjuda[]; artigos: Array<ArtigoAjuda & { pontos: number }> } }>(
        `/api/ajuda/artigos?q=${encodeURIComponent(q)}${registrar ? '&registrar=true' : ''}${tela ? `&tela=${encodeURIComponent(tela)}` : ''}`
      ),
    artigo: (slug: string) => api.get<{ data: ArtigoCompleto }>(`/api/ajuda/artigos/${slug}`),
    video: (slug: string) => api.get<{ data: VideoAjuda }>(`/api/ajuda/artigos/${slug}/video`),
    avaliarArtigo: (slug: string, util: boolean, comentario?: string, tela?: string) =>
      api.post(`/api/ajuda/artigos/${slug}/avaliar`, { util, comentario: comentario || undefined, tela }),
    perguntar: (pergunta: string, tela: string, historico: Array<{ pergunta: string; resposta: string }>) =>
      api.post<{ data: RespostaChat }>('/api/ajuda/perguntar', { pergunta, tela, historico }),
    avaliarPergunta: (id: number, util: boolean) => api.post(`/api/ajuda/perguntas/${id}/avaliar`, { util }),
    suporte: (id: number, relato?: string) =>
      api.post<{ data: EmailSuporte }>(`/api/ajuda/perguntas/${id}/suporte`, relato ? { relato } : {}),
    conta: () => api.get<{ data: { itens: ItemContaAjuda[] } }>('/api/ajuda/conta'),
  }
}

/** Aba do suporte e as telas que abrem por cima dela (com "Voltar"). */
export type VistaAjuda = 'inicio' | 'conversa' | 'videos' | 'artigo' | 'video' | 'equipe'

/**
 * Estado do suporte, um só para o app inteiro (a janela fica aberta e a
 * conversa continua enquanto a pessoa navega).
 */
export function usePainelAjuda() {
  const aberto = useState<boolean>('ajuda-aberto', () => false)
  const vista = useState<VistaAjuda>('ajuda-vista', () => 'inicio')
  /** A aba de onde a pessoa saiu para o artigo, o vídeo ou a equipe. */
  const aba = useState<'inicio' | 'conversa' | 'videos'>('ajuda-aba', () => 'inicio')
  const artigoAberto = useState<string | null>('ajuda-artigo', () => null)
  const videoAberto = useState<{ slug: string; inicio: number } | null>('ajuda-video', () => null)
  /** Pergunta que vai junto no "Falar com a equipe" (null: sem pergunta). */
  const equipeDe = useState<number | null>('ajuda-equipe', () => null)
  const mensagens = useState<MensagemChat[]>('ajuda-mensagens', () => [])
  const rascunho = useState<string>('ajuda-rascunho', () => '')

  function irPara(v: VistaAjuda) {
    if (v === 'inicio' || v === 'conversa' || v === 'videos') aba.value = v
    vista.value = v
  }
  function abrir(opcoes?: { artigo?: string; pergunta?: string }) {
    aberto.value = true
    if (opcoes?.artigo) {
      artigoAberto.value = opcoes.artigo
      vista.value = 'artigo'
    } else if (opcoes?.pergunta) {
      rascunho.value = opcoes.pergunta
      irPara(mensagens.value.length ? 'conversa' : 'inicio')
    }
  }
  function fechar() {
    aberto.value = false
  }
  return { aberto, vista, aba, artigoAberto, videoAberto, equipeDe, mensagens, rascunho, abrir, fechar, irPara }
}
