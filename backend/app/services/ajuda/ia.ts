import { pedirJson, IaErro, type RespostaJson } from '#services/ia/cliente'
import { encostarNoTrecho, tempoCurto, type Trecho } from '#services/ajuda/legenda'

/**
 * Resposta do chat de ajuda. A IA só pode usar os artigos que recebe e o
 * contexto da conta; o que não estiver ali vira "sem_resposta" (e a pergunta
 * vai para a lista do admin virar artigo ou vídeo).
 */
export interface RespostaAjuda {
  situacao: 'respondida' | 'sem_resposta' | 'fora_do_escopo'
  resposta: string
  artigos: string[]
  sugerirSuporte: boolean
  /** Vídeo que mostra o passo e o segundo (começo de frase) em que ele aparece. */
  video: { slug: string; inicio: number } | null
}

export interface VideoParaIa {
  slug: string
  trechos: Trecho[]
}

export interface ArtigoParaIa {
  slug: string
  titulo: string
  texto: string
}

const SISTEMA = `Você é a ajuda do med.bula, o sistema de prontuário eletrônico, agenda, receitas e teleconsulta usado por médicos e secretárias no Brasil.

Sua única função é explicar como USAR o med.bula. Regras:
- Responda só com o que está nos ARTIGOS e no CONTEXTO DA CONTA abaixo. Não invente tela, botão, menu, prazo, valor ou regra que não esteja ali.
- Se os artigos não respondem à pergunta, devolva situacao "sem_resposta" e diga, em uma ou duas frases, que ainda não há instrução sobre isso e que a dúvida foi registrada para a equipe do med.bula. Pode indicar o artigo mais próximo, se houver.
- Pergunta clínica (diagnóstico, dose, conduta, interpretação de exame) ou sobre um paciente: devolva situacao "fora_do_escopo" e diga que esta ajuda é só sobre o uso do sistema, e que dúvidas clínicas podem ir ao painel da IA dentro da consulta.
- Pergunta sobre a própria conta (situação na rede, recebimentos, assinatura, senha): use o CONTEXTO DA CONTA. Se o contexto não tem o dado, diga que não aparece para você e indique o suporte.
- Escreva em português do Brasil, direto, para quem está com pressa: até 6 frases ou passos numerados curtos. Use os nomes de botão como aparecem nos artigos, entre aspas.
- Não use travessão. Não peça nem repita dado de paciente, CPF, senha ou chave Pix.
- Em "artigos", liste os slugs (só os da lista) que você usou ou que ajudam, do mais útil para o menos.
- Marque sugerirSuporte quando a pessoa relata erro, cobrança, algo que só a equipe resolve, ou quando a resposta é sem_resposta.
- Em "video", escolha o vídeo (só os da lista VÍDEOS) que mostra o passo que a pessoa perguntou, e em "inicio" o segundo em que a narração começa a falar desse passo, copiado de um dos tempos da lista. Se o passo é o começo do vídeo, use 0. Sem vídeo que mostre o passo, ou em sem_resposta e fora_do_escopo, devolva video null.`

const txt = (v: unknown, max: number) =>
  String(v ?? '')
    .replace(/\s*[\u2014\u2013]\s*/g, ', ')
    .replace(/\u0000/g, '')
    .trim()
    .slice(0, max)

export async function responderAjuda(opcoes: {
  pergunta: string
  artigos: ArtigoParaIa[]
  indice: Array<{ slug: string; titulo: string }>
  conta: string
  tela: string | null
  historico: Array<{ pergunta: string; resposta: string }>
  videos?: VideoParaIa[]
}): Promise<RespostaJson<RespostaAjuda>> {
  const blocos = opcoes.artigos.map((a) => `### ${a.titulo} (slug: ${a.slug})\n${a.texto.slice(0, 6000)}`).join('\n\n')
  const indice = opcoes.indice.map((a) => `- ${a.slug}: ${a.titulo}`).join('\n')
  const videos = (opcoes.videos ?? []).filter((v) => v.trechos.length)
  const blocoVideos = videos
    .map((v) => `### Vídeo de ${v.slug}\n${v.trechos.map((t) => `[${t.inicio}s, ${tempoCurto(t.inicio)}] ${t.texto}`).join('\n')}`)
    .join('\n\n')
  const historico = opcoes.historico.length
    ? `## CONVERSA ATÉ AQUI\n${opcoes.historico.map((h) => `Pergunta: ${h.pergunta}\nResposta: ${h.resposta}`).join('\n\n')}\n\n`
    : ''
  const r = await pedirJson<any>({
    nome: 'ajuda_med_bula',
    sistema: SISTEMA,
    usuario: `## CONTEXTO DA CONTA\n${opcoes.conta}\n${opcoes.tela ? `Tela aberta agora: ${opcoes.tela}\n` : ''}
## TODOS OS ARTIGOS (só título)
${indice || '(nenhum)'}

## ARTIGOS MAIS PRÓXIMOS DA PERGUNTA
${blocos || '(nenhum artigo encontrado)'}

## VÍDEOS (o que a narração diz e em que segundo)
${blocoVideos || '(nenhum vídeo)'}

${historico}## PERGUNTA
${opcoes.pergunta}`,
    esquema: {
      type: 'object',
      properties: {
        situacao: { type: 'string', enum: ['respondida', 'sem_resposta', 'fora_do_escopo'] },
        resposta: { type: 'string' },
        artigos: { type: 'array', maxItems: 3, items: { type: 'string' } },
        sugerirSuporte: { type: 'boolean' },
        video: {
          type: 'object',
          properties: { slug: { type: 'string' }, inicio: { type: 'number' } },
          required: ['slug', 'inicio'],
        },
      },
      required: ['situacao', 'resposta', 'artigos', 'sugerirSuporte'],
    },
  })
  const resposta = txt(r.dados?.resposta, 2500)
  const situacao = ['respondida', 'sem_resposta', 'fora_do_escopo'].includes(r.dados?.situacao) ? r.dados.situacao : null
  if (!resposta || !situacao) throw new IaErro('resposta_invalida', 'A ajuda não conseguiu montar a resposta. Tente de novo.')
  const validos = new Set(opcoes.indice.map((a) => a.slug))
  const artigos: string[] = [...new Set<string>((Array.isArray(r.dados?.artigos) ? r.dados.artigos : []).map((s: unknown) => String(s)))]
    .filter((s) => validos.has(s))
    .slice(0, 3)
  // Vídeo só da lista e o segundo encostado no começo de uma frase: a IA não
  // pode mandar a pessoa para um vídeo que não existe nem para o meio de uma fala.
  let video: RespostaAjuda['video'] = null
  const pedido = r.dados?.video
  const v = pedido && situacao === 'respondida' ? videos.find((x) => x.slug === String(pedido.slug)) : undefined
  if (v) video = { slug: v.slug, inicio: encostarNoTrecho(pedido.inicio, v.trechos) }
  return {
    ...r,
    dados: { situacao, resposta, artigos, sugerirSuporte: !!r.dados?.sugerirSuporte || situacao === 'sem_resposta', video },
  }
}
