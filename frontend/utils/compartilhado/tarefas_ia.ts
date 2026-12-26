// GERADO de backend/app/services/compartilhado/ por scripts/copiar_compartilhado.mjs. Não edite aqui.
/**
 * Os pedidos à IA no prontuário: a instrução, o formato da resposta e a
 * leitura do que volta. Usado pelo servidor (services/ia/tarefas.ts, que
 * manda para o provedor) e pela IA do computador no modo contingência (o
 * navegador manda para o med.bula Local). Arquivo puro: nada de rede, banco
 * ou biblioteca. O navegador recebe uma cópia (scripts/copiar_compartilhado.mjs).
 *
 * Em todas as tarefas a IA só propõe: nada do que ela devolve entra no
 * registro sem o médico aceitar (Resolução CFM 2.454/2026: a IA apoia, a
 * decisão é do médico, e ela não fala com o paciente).
 */
export interface PedidoIa {
  /** Nome curto da tarefa (vira o nome do formato de resposta). */
  nome: string
  sistema: string
  usuario: string
  /** JSON Schema do objeto esperado (campo opcional fica fora de `required`). */
  esquema: Record<string, unknown>
}

export const BASE = `Você apoia um médico brasileiro durante o atendimento, dentro do prontuário eletrônico dele.

Regras:
- Você apoia; quem decide é o médico. Escreva para o médico, nunca para o paciente (a exceção é o texto de orientação, que o médico revisa e envia em nome dele).
- Use somente o que está no contexto. Não invente achado, exame, resultado, dose ou diagnóstico. Se faltar dado, diga que falta.
- O sistema não registra resultado de exame: nunca afirme um resultado.
- Seja breve e direto, em português do Brasil, com os termos e as abreviações que médicos usam no prontuário.
- Não use travessão.
- O paciente aparece sem nome. Não tente identificá-lo nem peça identificação.`

export const txt = (v: unknown, max: number) =>
  String(v ?? '')
    .replace(/[\u2014\u2013]/g, ',')
    .replace(/\u0000/g, '')
    .trim()
    .slice(0, max)

// ---------------------------------------------------------------- resumo
export interface Resumo {
  resumo: string
  pontos: Array<{ texto: string; fonte: string }>
}

export function pedidoResumo(contexto: string): PedidoIa {
  return {
    nome: 'resumo_antes_de_comecar',
    sistema: `${BASE}

Tarefa: resumo "antes de começar". Em até 3 frases curtas, diga o que o médico precisa lembrar deste paciente antes de atender: o motivo das últimas consultas, o que mudou (por exemplo pressão ou peso entre consultas), o que ficou pendente (exame pedido, retorno combinado) e o que exige cuidado (alergia, medicamento em uso). Depois liste de 1 a 5 pontos, cada um com a fonte exata de onde saiu ("ficha do paciente" ou "consulta de DD/MM/AAAA"). Se não houver consulta anterior, diga isso e resuma só a ficha.`,
    usuario: contexto,
    esquema: {
      type: 'object',
      properties: {
        resumo: { type: 'string', description: 'Até 3 frases curtas.' },
        pontos: {
          type: 'array',
          maxItems: 5,
          items: {
            type: 'object',
            properties: { texto: { type: 'string' }, fonte: { type: 'string' } },
            required: ['texto', 'fonte'],
          },
        },
      },
      required: ['resumo', 'pontos'],
    },
  }
}

/** Nulo quando a IA não devolveu o resumo. */
export function lerResumo(dados: any): Resumo | null {
  const resumo = txt(dados?.resumo, 700)
  if (!resumo) return null
  const pontos = (Array.isArray(dados?.pontos) ? dados.pontos : [])
    .map((p: any) => ({ texto: txt(p?.texto, 240), fonte: txt(p?.fonte, 60) }))
    .filter((p: any) => p.texto)
    .slice(0, 5)
  return { resumo, pontos }
}

// ------------------------------------------------------------- sugestões
export interface SugestaoIa {
  /** `null` só no tipo `duvida`, que não pertence a um bloco. */
  bloco: 'S' | 'O' | 'A' | 'P' | null
  tipo: 'texto' | 'cid' | 'orientacao' | 'vitais' | 'duvida'
  titulo: string
  texto: string
  dados?: Record<string, unknown> | null
}

const LETRAS = new Set(['S', 'O', 'A', 'P'])
const CID_RE = /^[A-Z][0-9]{2}(\.?[0-9A-Z]{1,2})?$/

export function lerSugestoes(lista: unknown, max: number, tipos: Set<string>): SugestaoIa[] {
  const saida: SugestaoIa[] = []
  for (const s of Array.isArray(lista) ? lista : []) {
    const bloco = String(s?.bloco ?? '').toUpperCase()
    const tipo = String(s?.tipo ?? 'texto')
    const titulo = txt(s?.titulo, 120)
    const texto = txt(s?.texto, 4000)
    if (!LETRAS.has(bloco) || !tipos.has(tipo) || !titulo || !texto) continue
    const item: SugestaoIa = { bloco: bloco as SugestaoIa['bloco'], tipo: tipo as SugestaoIa['tipo'], titulo, texto }
    if (tipo === 'cid') {
      const codigo = String(s?.cid_codigo ?? '').toUpperCase().trim()
      if (!CID_RE.test(codigo)) continue
      item.bloco = 'A'
      item.dados = { code: codigo, description: txt(s?.cid_descricao, 160) }
    }
    if (tipo === 'orientacao') item.bloco = 'P'
    saida.push(item)
    if (saida.length >= max) break
  }
  return saida
}

export function pedidoSugestoes(contexto: string): PedidoIa {
  return {
    nome: 'sugestoes_para_o_registro',
    sistema: `${BASE}

Tarefa: sugestões para o registro da consulta atual. Olhe o que já está escrito e proponha de 0 a 5 complementos úteis, cada um ligado a uma letra do SOAP (S, O, A ou P). Tipos:
- "texto": trecho pronto para o médico inserir no bloco, no estilo de prontuário. Não repita o que já está escrito.
- "cid": um CID-10 para o diagnóstico ou a hipótese que o médico escreveu na Avaliação (A). Escolha só um código da lista de CIDs da tabela oficial que vem no fim do contexto, com o código exato; sem essa lista, não sugira CID. Informe cid_codigo e cid_descricao e, em "texto", diga em uma frase por que ele cabe no que está escrito no A.
- "orientacao": texto curto para o paciente, em linguagem simples, sem jargão, que o médico vai revisar e enviar. Nunca comunique diagnóstico novo, prognóstico ou decisão de tratamento que o médico não escreveu.
Leve em conta a especialidade do médico e o tipo de consulta. Se o registro estiver vazio ou não houver nada útil a acrescentar, devolva a lista vazia. Não proponha medicamento nem dose que o médico não tenha citado.`,
    usuario: contexto,
    esquema: {
      type: 'object',
      properties: {
        sugestoes: {
          type: 'array',
          maxItems: 5,
          items: {
            type: 'object',
            properties: {
              bloco: { type: 'string', enum: ['S', 'O', 'A', 'P'] },
              tipo: { type: 'string', enum: ['texto', 'cid', 'orientacao'] },
              titulo: { type: 'string', description: 'Rótulo curto, até 8 palavras.' },
              texto: { type: 'string' },
              cid_codigo: { type: 'string' },
              cid_descricao: { type: 'string' },
            },
            required: ['bloco', 'tipo', 'titulo', 'texto'],
          },
        },
      },
      required: ['sugestoes'],
    },
  }
}

export function lerRespostaSugestoes(dados: any): SugestaoIa[] {
  return lerSugestoes(dados?.sugestoes, 5, new Set(['texto', 'cid', 'orientacao']))
}

/** Fim do contexto do pedido de sugestões: os CIDs oficiais que combinam com o texto da Avaliação. */
export function textoDosCandidatosCid(candidatos: Array<{ codigo: string; descricao: string }>): string {
  return candidatos.length
    ? `\n\nCIDs da tabela oficial (DATASUS) que combinam com o texto da Avaliação. Para sugestão do tipo "cid", use somente um destes, com o código exato:\n${candidatos.map((c) => `${c.codigo} ${c.descricao}`).join('\n')}`
    : '\n\nA Avaliação ainda não tem diagnóstico escrito: não sugira CID.'
}

// ------------------------------------------------------------ transcrição
/**
 * Texto da consulta (ditado, colado ou ouvido pelo microfone) distribuído
 * pelos blocos do SOAP. Vira sugestão: o médico aceita bloco a bloco. O texto
 * de entrada não é gravado.
 *
 * A conversa ouvida chega sem marcar quem fala. O modelo deduz pelo conteúdo
 * e, quando um dado clínico importante fica sem dono claro, devolve em
 * "duvidas" em vez de escrever como fato.
 *
 * `parcial`: a consulta ainda está acontecendo (SOAP se formando ao vivo).
 */
export interface GanchoSugerido {
  categoria: string
  texto: string
}

/**
 * Parte do pedido que só entra quando os ganchos de conversa estão permitidos
 * para a consulta (app/services/ganchos.ts → permitidoNaConsulta). É o oposto
 * do SOAP: assunto pessoal, não clínico. O servidor filtra de novo o que vier.
 */
export const INSTRUCAO_GANCHOS = `

Além do SOAP, devolva em "ganchos" até 5 assuntos pessoais, NÃO clínicos, que o PACIENTE contou sobre si mesmo durante a conversa e que servem para o médico retomar a conversa numa próxima consulta. Formato (os colchetes mostram só a forma; nunca devolva algo que o paciente não tenha dito): "Torce para [time]", "Se interessa por [assunto]", "A filha [nome] [acontecimento]", "Tem um [animal] chamado [nome]".
- Só o que o paciente disse de forma explícita sobre a própria vida. Nada deduzido, nada que o médico disse sobre ele.
- Frase curta, em terceira pessoa, sem o nome do paciente.
- Categorias: time (esporte e time), hobby, trabalho (profissão, sem valores), familia (parentes e eventos felizes), pet, viagem, interesse (assuntos de que gosta).
- NUNCA devolva: saúde ou hábito de saúde (dele ou de qualquer pessoa), morte ou luto, religião, política, orientação ou vida sexual, dinheiro (valores, renda, dívida, patrimônio), Justiça ou polícia, conflito familiar, separação, traço de personalidade, humor, comportamento ou opinião sobre o paciente.
- Na dúvida, não devolva. Sem assunto pessoal na conversa, devolva a lista vazia. Isso é o normal em consulta curta.`

export interface OpcoesOrganizar {
  parcial?: boolean
  ganchos?: { existentes: string[] }
}

const comGanchosDe = (opcoes: OpcoesOrganizar) => !!opcoes.ganchos && !opcoes.parcial

export function pedidoOrganizar(contexto: string, transcricao: string, opcoes: OpcoesOrganizar = {}): PedidoIa {
  // Ganchos só na organização final: no meio da consulta o assunto ainda pode mudar.
  const comGanchos = comGanchosDe(opcoes)
  return {
    nome: 'organizar_consulta_em_soap',
    sistema: `${BASE}

Tarefa: você recebe o texto de uma consulta (ditado pelo médico ou transcrito da conversa com o paciente) e o contexto do paciente. Organize o conteúdo do texto nos blocos do SOAP, em estilo de prontuário:
- S: o que o paciente relata. O: o que o médico examinou ou mediu. A: hipótese ou avaliação que o médico disse. P: conduta que o médico disse.
- Use só o que está no texto da consulta. O contexto serve para entender, não para completar. Bloco sem conteúdo no texto fica de fora.
- Não registre conversa social nem dado de terceiros que não importe ao caso.
- Se o texto trouxer medidas (pressão, frequência, temperatura, saturação, peso, altura), devolva em "vitais" só as que foram ditas, em números.
- Se a hipótese não foi dita, não crie uma.
- O registro atual desta consulta está no contexto. Não repita o que já está escrito nele: devolva só o que falta acrescentar.

Quem está falando: quando o texto vem de uma conversa ouvida, ele chega sem marcar quem fala e cada linha é um trecho de fala. Deduza pelo conteúdo e pela sequência:
- O médico pergunta, examina, explica, formula hipótese e orienta. O paciente responde, relata sintomas, hábitos e o que usa. Acompanhante fala do paciente em terceira pessoa.
- Pergunta do médico não é achado: "tem febre?" só vira dado com a resposta. Resposta negativa também é dado ("nega febre").
- Remédio que o paciente diz usar vai para S (em uso). Remédio que o médico decide prescrever, manter, ajustar ou suspender vai para P.
- Se algo foi corrigido durante a conversa, vale a última versão. Hipótese que o médico levantou e descartou não entra em A.
- Queixa ou doença de outra pessoa (do acompanhante, de um familiar) não é do paciente; antecedente familiar só entra quando dito como tal.
- A transcrição pode errar nomes parecidos. Se um termo não faz sentido e o contexto da ficha traz um nome compatível (remédio, alergia, diagnóstico), use o da ficha.
- Quando um dado clinicamente importante (alergia, remédio, dose, sintoma de alarme, medida) aparece mas não dá para saber com segurança quem disse, de quem é ou qual o valor, não escreva como fato: descreva em "duvidas", em uma frase curta que o médico possa conferir com o paciente. No máximo 3, só o que muda conduta.${
      opcoes.parcial
        ? `

A consulta ainda está em andamento: o texto pode acabar no meio de uma fala. Organize o que já está claro e não conclua o que ainda não foi dito. É normal A e P ficarem de fora no começo.`
        : ''
    }${
      comGanchos
        ? `${INSTRUCAO_GANCHOS}${
            opcoes.ganchos!.existentes.length
              ? `\n- Já anotados (não repita nem reescreva): ${opcoes.ganchos!.existentes.map((t) => `"${t}"`).join('; ')}.`
              : ''
          }`
        : ''
    }`,
    usuario: `${contexto}\n\n## Texto da consulta\n${transcricao}`,
    esquema: {
      type: 'object',
      properties: {
        blocos: {
          type: 'array',
          maxItems: 4,
          items: {
            type: 'object',
            properties: { bloco: { type: 'string', enum: ['S', 'O', 'A', 'P'] }, texto: { type: 'string' } },
            required: ['bloco', 'texto'],
          },
        },
        vitais: {
          type: 'object',
          properties: {
            bp: { type: 'string', description: 'Pressão arterial no formato 120/80' },
            hr: { type: 'number' },
            rr: { type: 'number' },
            temp: { type: 'number' },
            spo2: { type: 'number' },
            weight: { type: 'number', description: 'kg' },
            height: { type: 'number', description: 'cm' },
          },
        },
        duvidas: {
          type: 'array',
          maxItems: 3,
          description: 'Pontos clinicamente importantes que não deu para atribuir com segurança',
          items: { type: 'string' },
        },
        ...(comGanchos
          ? {
              ganchos: {
                type: 'array',
                maxItems: 5,
                description: 'Assuntos pessoais, não clínicos, que o paciente contou sobre si',
                items: {
                  type: 'object',
                  properties: {
                    categoria: { type: 'string', enum: ['time', 'hobby', 'trabalho', 'familia', 'pet', 'viagem', 'interesse'] },
                    texto: { type: 'string' },
                  },
                  required: ['categoria', 'texto'],
                },
              },
            }
          : {}),
      },
      required: ['blocos'],
    },
  }
}

export function lerOrganizacao(dados: any, opcoes: OpcoesOrganizar = {}): { sugestoes: SugestaoIa[]; ganchos: GanchoSugerido[] } {
  const comGanchos = comGanchosDe(opcoes)
  const ganchos: GanchoSugerido[] = comGanchos
    ? (Array.isArray(dados?.ganchos) ? dados.ganchos : [])
        .slice(0, 5)
        .map((g: any) => ({ categoria: String(g?.categoria ?? ''), texto: txt(g?.texto, 140) }))
        .filter((g: GanchoSugerido) => g.texto)
    : []
  const nomes: Record<string, string> = { S: 'Subjetivo', O: 'Objetivo', A: 'Avaliação', P: 'Plano' }
  const sugestoes = lerSugestoes(
    (Array.isArray(dados?.blocos) ? dados.blocos : []).map((b: any) => ({
      ...b,
      tipo: 'texto',
      titulo: `${nomes[String(b?.bloco ?? '').toUpperCase()] ?? 'Bloco'}, a partir do texto da consulta`,
    })),
    4,
    new Set(['texto'])
  )

  const limites: Record<string, [number, number]> = {
    hr: [20, 300], rr: [4, 80], temp: [30, 45], spo2: [50, 100], weight: [0.3, 500], height: [20, 250],
  }
  const vitais: Record<string, unknown> = {}
  const v = dados?.vitais ?? {}
  if (typeof v.bp === 'string' && /^\d{2,3}\/\d{2,3}$/.test(v.bp.trim())) vitais.bp = v.bp.trim()
  for (const [k, [min, max]] of Object.entries(limites)) {
    const n = Number(v[k])
    if (v[k] !== undefined && v[k] !== null && Number.isFinite(n) && n >= min && n <= max) vitais[k] = n
  }
  if (Object.keys(vitais).length) {
    sugestoes.push({
      bloco: 'O',
      tipo: 'vitais',
      titulo: 'Sinais vitais citados no texto',
      texto: Object.entries(vitais).map(([k, x]) => `${k}: ${x}`).join('; '),
      dados: vitais,
    })
  }
  for (const d of (Array.isArray(dados?.duvidas) ? dados.duvidas : []).slice(0, 3)) {
    const texto = txt(d, 300)
    if (texto) sugestoes.push({ bloco: null, tipo: 'duvida', titulo: 'Conferir com o paciente', texto })
  }
  return { sugestoes, ganchos }
}

// --------------------------------------------------------------- pergunta
export interface RespostaPergunta {
  resposta: string
  fontes: string[]
}

export function pedidoPergunta(contexto: string, pergunta: string): PedidoIa {
  return {
    nome: 'responder_ao_medico',
    sistema: `${BASE}

Tarefa: responda à pergunta do médico. Se a resposta está no prontuário, responda com o dado e cite a fonte ("ficha do paciente" ou "consulta de DD/MM/AAAA"). Se o prontuário não tem a resposta, diga isso em uma frase. Pergunta de conhecimento médico geral pode ser respondida de forma breve, deixando claro que não vem do prontuário e que a conduta é decisão do médico. Até 6 frases.`,
    usuario: `${contexto}\n\n## Pergunta do médico\n${pergunta}`,
    esquema: {
      type: 'object',
      properties: {
        resposta: { type: 'string' },
        fontes: { type: 'array', maxItems: 5, items: { type: 'string' } },
      },
      required: ['resposta'],
    },
  }
}

/** Nula quando a IA não devolveu a resposta. */
export function lerPergunta(dados: any): RespostaPergunta | null {
  const resposta = txt(dados?.resposta, 2500)
  if (!resposta) return null
  return {
    resposta,
    fontes: (Array.isArray(dados?.fontes) ? dados.fontes : []).map((f: unknown) => txt(f, 60)).filter(Boolean).slice(0, 5),
  }
}
