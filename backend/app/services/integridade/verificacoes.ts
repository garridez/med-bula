import { readdir } from 'node:fs/promises'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import env from '#start/env'
import { storage } from '#services/storage_service'
import { configMeta, metaConfigurada, motivoLegivel } from '#services/whatsapp/cloud_api'
import { iaConfig } from '#services/ia/cliente'
import { efiConfigurada, efiEscopos } from '#services/efi/cliente'
import { consultarWebhook } from '#services/dinheiro/webhook'
import { urlApiSncr, ambienteSncr } from '#services/sncr/sncr_client'
import { cfmConfigurado, consultarCfm } from '#services/crm/cfm_client'
import { mascararChave } from '#services/integridade/ambiente'
import { registrarFalha, limparMensagem, type ServicoExterno } from '#services/integridade/falhas'
import { FONTES_CEP } from '#services/cep/busca'

/**
 * Verificação ao vivo das conexões (tela /admin/integridade).
 *
 * Só leitura: nada aqui cria, muda ou apaga coisa nos serviços de fora.
 *  - Meta: lê o número e a lista de modelos.
 *  - OpenAI: lê o cadastro de cada modelo (não gera texto, não gasta).
 *  - Efí: pede token (mostra os escopos) e lê o webhook de cada chave.
 *  - VIDaaS: pede token da aplicação e lê o cadastro dela (endereços de retorno).
 *  - SNCR: só vê se o endereço responde.
 *  - CFM: uma consulta de CRM que não existe; só na verificação manual.
 *  - S3: pergunta se existe um arquivo que não existe.
 * Cada uma tem 8 s; a rodada inteira, 12 s. Uma rodada por vez por processo, e
 * o botão apertado de novo em menos de 5 s devolve a mesma rodada.
 */

export type Estado = 'ok' | 'aviso' | 'erro' | 'desligado'

export interface Verificacao {
  id: string
  servico: ServicoExterno
  nome: string
  estado: Estado
  ms: number | null
  mensagem: string
  detalhes: string[]
}

const TEMPO_MS = 8_000
const TEMPO_RODADA_MS = 12_000

async function chamar(url: string, init: RequestInit = {}): Promise<{ status: number; json: any; texto: string }> {
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(TEMPO_MS) })
  const texto = await r.text().catch(() => '')
  let json: any = null
  try {
    json = texto ? JSON.parse(texto) : null
  } catch {
    json = null
  }
  return { status: r.status, json, texto }
}

function erroDeRede(e: any): string {
  return e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'Não respondeu em 8 s.' : 'Falha de rede ao chamar.'
}

type Corpo = Omit<Verificacao, 'id' | 'servico' | 'nome' | 'ms'>

const res = (estado: Estado, mensagem: string, detalhes: string[] = []): Corpo => ({ estado, mensagem, detalhes })

// ------------------------------------------------------------------ banco
async function verBanco(): Promise<Corpo> {
  await db.rawQuery('SELECT 1')
  const nomes = new Set<string>(
    (await db.rawQuery('SELECT name FROM adonis_schema')).rows.map((r: any) => String(r.name).split('/').pop()!.replace(/\.(ts|js)$/, ''))
  )
  let arquivos: string[] = []
  try {
    arquivos = (await readdir(app.makePath('database/migrations')))
      .filter((f) => /^\d{4}_.+\.(ts|js)$/.test(f) && !f.endsWith('.d.ts'))
      .map((f) => f.replace(/\.(ts|js)$/, ''))
  } catch {
    /* sem pasta: só o banco */
  }
  const pendentes = arquivos.filter((f) => !nomes.has(f)).sort()
  const ultima = [...nomes].sort().pop() ?? null
  if (pendentes.length) {
    return res('erro', `${pendentes.length} migration(s) não rodaram.`, pendentes.slice(0, 10))
  }
  return res('ok', `Responde. ${nomes.size} migrations aplicadas.`, ultima ? [`Última: ${ultima}`] : [])
}

// ------------------------------------------------------------- arquivos
async function verArquivos(): Promise<Corpo> {
  const d = storage()
  await d.exists('integridade/conferencia-de-acesso.txt')
  return res('ok', `Lê o armazenamento (${d.name}).`)
}

// -------------------------------------------------------------- whatsapp
/** Botões de URL do modelo, na ordem (o código manda o sufixo do índice 0). */
function botoesUrl(t: any): Array<{ text: string; url: string }> {
  const b = (Array.isArray(t?.components) ? t.components : []).find((c: any) => String(c?.type).toUpperCase() === 'BUTTONS')
  return (Array.isArray(b?.buttons) ? b.buttons : [])
    .filter((x: any) => String(x?.type).toUpperCase() === 'URL')
    .map((x: any) => ({ text: String(x?.text ?? ''), url: String(x?.url ?? '') }))
}

/**
 * O modelo da oferta: o 1º botão abre o pedido (link com o token) e o 2º leva
 * aos horários do médico (fixo). Devolve o problema ou null.
 */
export function conferirBotoesOferta(t: any): { nivel: 'erro' | 'aviso'; texto: string } | null {
  const b = botoesUrl(t)
  if (!b[0] || !b[0].url.includes('{{1}}')) return { nivel: 'erro', texto: 'o primeiro botão não é o link do pedido com {{1}}: a oferta não sai.' }
  if (!b.some((x, i) => i > 0 && x.url.includes('/rede/horarios'))) {
    return { nivel: 'aviso', texto: 'sem o botão "Definir meus horários".' }
  }
  return null
}

const MODELOS_WHATSAPP: { varNome: string; uso: string; padrao?: string; conferir?: (t: any) => { nivel: 'erro' | 'aviso'; texto: string } | null }[] = [
  { varNome: 'WHATSAPP_TEMPLATE_DOCUMENTO', uso: 'documento ao paciente', padrao: 'medbula_documento_paciente' },
  { varNome: 'WHATSAPP_TEMPLATE_CODIGO', uso: 'código de acesso do paciente', padrao: 'codigo_verificacao' },
  { varNome: 'WHATSAPP_TEMPLATE_SALA', uso: 'link da sala de vídeo' },
  { varNome: 'WHATSAPP_TEMPLATE_OFERTA', uso: 'oferta de consulta ao médico', conferir: conferirBotoesOferta },
  { varNome: 'WHATSAPP_TEMPLATE_CONVITE', uso: 'convite à rede' },
]

async function verWhatsapp(): Promise<Corpo> {
  if (!metaConfigurada()) {
    return res(env.get('NODE_ENV') === 'production' ? 'erro' : 'desligado', 'Modo de teste: nada sai pelo WhatsApp.')
  }
  const c = configMeta()
  const auth = { headers: { Authorization: `Bearer ${c.token}` } }
  const detalhes: string[] = []
  let estado: Estado = 'ok'

  const n = await chamar(`${c.base}/${c.versao}/${c.phoneNumberId}?fields=display_phone_number,verified_name,quality_rating`, auth)
  if (n.status !== 200) {
    const e = n.json?.error
    const codigo = Number.isFinite(Number(e?.code)) ? Number(e.code) : null
    return res('erro', motivoLegivel(codigo, e?.message ? limparMensagem(e.message, 160) : `HTTP ${n.status}`), [`HTTP ${n.status}`])
  }
  const q = String(n.json?.quality_rating ?? '').toUpperCase()
  detalhes.push(`Número ${n.json?.display_phone_number ?? '?'} (${n.json?.verified_name ?? 'sem nome'}), qualidade ${q || 'sem dado'}.`)
  if (q === 'RED') estado = 'aviso'

  const waba = (env.get('WHATSAPP_WABA_ID') ?? '').trim() || '947989881000710'
  const idioma = (env.get('WHATSAPP_TEMPLATE_IDIOMA') ?? '').trim() || 'pt_BR'
  const lista: any[] = []
  let url: string | null = `${c.base}/${c.versao}/${waba}/message_templates?fields=name,status,language,category,components&limit=200`
  for (let i = 0; url && i < 3; i++) {
    const t = await chamar(url, auth)
    if (t.status !== 200) {
      detalhes.push(`Não deu para ler os modelos da conta ${waba} (HTTP ${t.status}).`)
      return res('aviso', 'O número responde, mas a lista de modelos não abriu.', detalhes)
    }
    lista.push(...(t.json?.data ?? []))
    const prox = t.json?.paging?.next
    url = typeof prox === 'string' && prox.startsWith(c.base) ? prox : null
  }
  let faltando = 0
  let pendentes = 0
  for (const m of MODELOS_WHATSAPP) {
    const nome = (env.get(m.varNome as any) ?? '').toString().trim() || m.padrao || ''
    if (!nome) {
      detalhes.push(`Sem modelo de ${m.uso} (${m.varNome} vazia).`)
      continue
    }
    const achado = lista.find((t) => t?.name === nome && t?.language === idioma)
    const status = String(achado?.status ?? '').toUpperCase()
    if (!achado) {
      faltando++
      detalhes.push(`${nome} (${m.uso}): não existe na conta em ${idioma}.`)
    } else if (status === 'APPROVED' || status === 'PENDING' || status === 'IN_APPEAL') {
      const aprovado = status === 'APPROVED'
      const problema = m.conferir ? m.conferir(achado) : null
      // Erro de estrutura conta como faltando; botão a menos ou análise, como pendente.
      if (problema?.nivel === 'erro') faltando++
      else if (problema || !aprovado) pendentes++
      const situacao = aprovado ? 'aprovado' : 'em análise na Meta'
      detalhes.push(`${nome} (${m.uso}): ${situacao}${problema ? `, mas ${problema.texto}` : '.'}`)
    } else {
      faltando++
      detalhes.push(`${nome} (${m.uso}): ${status.toLowerCase() || 'sem status'}.`)
    }
  }
  if (faltando) return res('erro', `${faltando} modelo(s) em uso sem aprovação ou montado(s) errado.`, detalhes)
  if (pendentes || estado === 'aviso') return res('aviso', pendentes ? `${pendentes} modelo(s) em análise ou incompleto(s).` : 'Qualidade do número em vermelho na Meta.', detalhes)
  return res('ok', 'Número e modelos em uso aprovados.', detalhes)
}

// -------------------------------------------------------------------- IA
async function verIa(): Promise<Corpo> {
  const cfg = iaConfig()
  if (!cfg.ativa) return res('desligado', 'IA desligada (sem chave).')
  const modelos: { id: string; uso: string; peso: Estado }[] = [
    { id: cfg.modelo, uso: 'textos (SOAP, ganchos, triagem)', peso: 'erro' },
    { id: cfg.modeloTranscricao, uso: 'escuta por trechos', peso: 'aviso' },
    { id: cfg.modeloVivo, uso: 'escuta ao vivo', peso: 'aviso' },
  ]
  const detalhes: string[] = []
  let pior: Estado = 'ok'
  for (const m of modelos) {
    const r = await chamar(`${cfg.base}/v1/models/${encodeURIComponent(m.id)}`, { headers: { authorization: `Bearer ${cfg.chave}` } })
    if (r.status === 401 || r.status === 403) return res('erro', 'A chave da IA foi recusada pelo provedor.', [`HTTP ${r.status}`])
    if (r.status === 200) detalhes.push(`${m.id} (${m.uso}): disponível.`)
    else {
      detalhes.push(`${m.id} (${m.uso}): ${r.status === 404 ? 'não existe ou a conta não tem acesso' : `HTTP ${r.status}`}.`)
      if (m.peso === 'erro' || pior === 'ok') pior = m.peso
    }
  }
  return res(pior, pior === 'ok' ? 'Chave aceita e modelos disponíveis.' : 'Algum modelo configurado não está disponível.', detalhes)
}

// ------------------------------------------------------------------- Efí
const ESCOPOS = ['pix.send', 'gn.pix.send.read', 'cob.write', 'cob.read', 'pix.read', 'pix.write', 'webhook.write', 'webhook.read', 'gn.balance.read']

async function verEfi(): Promise<Corpo> {
  if (!efiConfigurada()) return res('desligado', 'Efí não configurada (credencial, certificado ou chave pagadora).')
  const escopos = await efiEscopos(true)
  const detalhes: string[] = []
  let estado: Estado = 'ok'
  const faltam = escopos ? ESCOPOS.filter((e) => !escopos.includes(e)) : ESCOPOS
  if (!escopos) {
    estado = 'aviso'
    detalhes.push('Autenticou, mas a Efí não informou os escopos.')
  } else if (faltam.length) {
    estado = 'erro'
    detalhes.push(`Faltam escopos na aplicação: ${faltam.join(', ')}.`)
  } else detalhes.push('Autenticou com todos os escopos.')
  for (const w of await consultarWebhook()) {
    const chave = mascararChave(w.chave)
    if (w.nossa) detalhes.push(`Webhook da chave ${chave}: cadastrado neste servidor.`)
    else if (w.url) {
      estado = 'erro'
      detalhes.push(`Webhook da chave ${chave} aponta para OUTRO endereço (${limparMensagem(w.url, 120)}). Chave errada ou de outro sistema.`)
    } else {
      if (estado === 'ok') estado = 'aviso'
      detalhes.push(`Chave ${chave}: ${w.erro ?? 'sem webhook'}`)
    }
  }
  const msg = estado === 'ok' ? 'Autenticação, escopos e webhook certos.' : estado === 'erro' ? 'A Efí responde, mas algo está errado.' : 'A Efí responde; falta cadastrar o webhook.'
  return res(estado, msg, detalhes)
}

// ---------------------------------------------------------------- VIDaaS
async function verVidaas(): Promise<Corpo> {
  const id = (env.get('VIDAAS_CLIENT_ID') ?? '').trim()
  const segredo = (env.get('VIDAAS_CLIENT_SECRET') ?? '').trim()
  if (!id || !segredo) {
    return res(env.get('NODE_ENV') === 'production' ? 'erro' : 'desligado', 'Sem credencial do VIDaaS: nada é assinado.')
  }
  const base = String(env.get('VIDAAS_BASE_URL', 'https://certificado.vidaas.com.br')).replace(/\/+$/, '')
  const corpo = new URLSearchParams({ grant_type: 'client_credentials', client_id: id, client_secret: segredo })
  const t = await chamar(`${base}/v0/oauth/client_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Accept': 'application/json' },
    body: corpo.toString(),
  })
  const token = t.json?.access_token
  if (t.status !== 200 || !token) {
    return res('erro', 'O VIDaaS recusou a credencial da aplicação.', [`HTTP ${t.status}${t.json?.error ? ` (${limparMensagem(t.json.error, 60)})` : ''}`])
  }
  const retorno = (env.get('VIDAAS_REDIRECT_URI') ?? '').trim()
  const a = await chamar(`${base}/v0/oauth/application/${encodeURIComponent(id)}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
  })
  if (a.status !== 200) {
    return res('aviso', 'Credencial aceita; não deu para conferir os endereços de retorno.', [`HTTP ${a.status} ao ler a aplicação.`])
  }
  if (retorno && a.texto.includes(retorno)) {
    return res('ok', 'Credencial aceita e endereço de retorno cadastrado.', [retorno])
  }
  return res('erro', 'Credencial aceita, mas o endereço de retorno deste servidor não está no app do VIDaaS.', [
    `Esperado: ${retorno || '(VIDAAS_REDIRECT_URI vazia)'}`,
    'Sem ele, o médico autoriza no celular e a assinatura não volta para o med.bula.',
  ])
}

// ------------------------------------------------------------------ SNCR
async function verSncr(): Promise<Corpo> {
  const url = urlApiSncr()
  const r = await chamar(`${url}/`, { method: 'GET', redirect: 'manual' })
  return res('ok', `O endereço da Anvisa responde (HTTP ${r.status}).`, [`Ambiente ${ambienteSncr()}. O login de cada médico é pelo gov.br, na hora de pedir números.`])
}

// ------------------------------------------------------------------- CFM
async function verCfm(): Promise<Corpo> {
  if (!cfmConfigurado()) return res('desligado', 'Sem chave do web service do CFM.')
  // CRM que não existe: o CFM responde "não encontrado" se a chave vale.
  const r = await consultarCfm('9999999', 'AC')
  if (r.ok || r.codigo === '8101') return res('ok', 'Chave aceita pelo CFM.')
  if (r.codigo === '3010') return res('erro', 'O CFM recusou a chave.', [r.mensagem])
  return res(r.transitorio ? 'aviso' : 'erro', limparMensagem(r.mensagem, 160), [`Código ${r.codigo}`])
}

// ------------------------------------------------------------------- CEP
// Só leitura: o CEP da Praça da Sé nas duas fontes. Fora não trava nada (o
// endereço continua sendo digitado à mão), por isso o pior caso é aviso.
async function verCep(): Promise<Corpo> {
  const fontes = [
    { nome: 'ViaCEP', url: `${FONTES_CEP.viacep()}/ws/01001000/json/`, cidade: (j: any) => j?.localidade },
    { nome: 'BrasilAPI', url: `${FONTES_CEP.brasilapi()}/api/cep/v2/01001000`, cidade: (j: any) => j?.city },
  ]
  // As duas ao mesmo tempo: cada uma tem 8 s, a verificação inteira tem 12.
  const r = await Promise.all(
    fontes.map(async (f) => {
      try {
        const x = await chamar(f.url)
        if (x.status === 200 && String(f.cidade(x.json) ?? '').toLowerCase() === 'são paulo') return { f, ok: true, d: `${f.nome}: ok` }
        return { f, ok: false, d: `${f.nome}: HTTP ${x.status}${x.status === 200 ? ', sem a cidade esperada' : ''}` }
      } catch (e: any) {
        return { f, ok: false, d: `${f.nome}: ${erroDeRede(e)}` }
      }
    })
  )
  const detalhes = r.map((x) => x.d)
  const fora = r.filter((x) => !x.ok).map((x) => x.f.nome)
  if (!fora.length) return res('ok', 'ViaCEP e BrasilAPI respondem.', detalhes)
  if (fora.length === 1)
    return res('aviso', fora[0] === 'ViaCEP' ? 'ViaCEP fora: a busca de CEP usa a BrasilAPI.' : 'BrasilAPI fora: sem reserva se o ViaCEP cair.', detalhes)
  return res('aviso', 'Busca de CEP fora: os formulários pedem o endereço digitado.', detalhes)
}

// ------------------------------------------------------------------ TURN
async function verTurn(): Promise<Corpo> {
  const base = String(env.get('TURN_WORKER_URL') ?? '').trim().replace(/\/+$/, '')
  if (!base) return res('aviso', 'Sem Worker do TURN: o vídeo usa só STUN.')
  const r = await chamar(`${base}/saude`)
  if (r.status !== 200) return res('erro', `O Worker do TURN respondeu HTTP ${r.status}.`)
  if (r.json?.turn !== true) return res('erro', 'O Worker responde, mas está sem a chave do TURN da Cloudflare.')
  return res('ok', 'O Worker do TURN responde e tem a chave.')
}

const VERIFICACOES: { id: string; servico: ServicoExterno; nome: string; fn: () => Promise<Corpo>; soManual?: boolean }[] = [
  { id: 'banco', servico: 'banco', nome: 'Banco de dados', fn: verBanco },
  { id: 'arquivos', servico: 'armazenamento', nome: 'Arquivos', fn: verArquivos },
  { id: 'whatsapp', servico: 'whatsapp', nome: 'WhatsApp (Meta)', fn: verWhatsapp },
  { id: 'efi', servico: 'efi', nome: 'Efí (Pix)', fn: verEfi },
  { id: 'vidaas', servico: 'vidaas', nome: 'Assinatura (VIDaaS)', fn: verVidaas },
  { id: 'ia', servico: 'ia', nome: 'IA (OpenAI)', fn: verIa },
  { id: 'sncr', servico: 'sncr', nome: 'SNCR (Anvisa)', fn: verSncr },
  { id: 'cfm', servico: 'cfm', nome: 'CFM', fn: verCfm, soManual: true },
  { id: 'turn', servico: 'turn', nome: 'Vídeo (TURN)', fn: verTurn },
  { id: 'cep', servico: 'cep', nome: 'Busca de CEP', fn: verCep },
]

async function rodarUma(v: (typeof VERIFICACOES)[number]): Promise<Verificacao> {
  const inicio = Date.now()
  let corpo: Corpo
  try {
    corpo = await Promise.race([
      v.fn(),
      new Promise<Corpo>((resolve) => setTimeout(() => resolve(res('erro', 'Não terminou em 12 s.')), TEMPO_RODADA_MS)),
    ])
  } catch (e: any) {
    const rede = e?.name === 'TimeoutError' || e?.name === 'AbortError' || e?.cause || e?.code === 'ECONNREFUSED'
    corpo = res('erro', rede ? erroDeRede(e) : limparMensagem(e?.message ?? e, 200))
  }
  return { id: v.id, servico: v.servico, nome: v.nome, ms: Date.now() - inicio, ...corpo }
}

export interface Rodada {
  id: number | null
  origem: 'manual' | 'automatica'
  iniciadaEm: string
  terminadaEm: string
  erros: number
  avisos: number
  resultado: Verificacao[]
}

let emAndamento: { origem: 'manual' | 'automatica'; promessa: Promise<Rodada> } | null = null
let ultimaManual: Rodada | null = null

export async function rodarVerificacoes(origem: 'manual' | 'automatica', userId: number | null = null): Promise<Rodada> {
  if (emAndamento) {
    // Automática pega carona em qualquer rodada; o botão só na outra manual.
    if (origem === 'automatica' || emAndamento.origem === 'manual') return emAndamento.promessa
    await emAndamento.promessa.catch(() => null)
  }
  // Botão apertado de novo em seguida: devolve a rodada manual que acabou de terminar.
  if (origem === 'manual' && ultimaManual && Date.now() - new Date(ultimaManual.terminadaEm).getTime() < 5_000) return ultimaManual
  const promessa = (async () => {
    const iniciada = new Date()
    const lista = VERIFICACOES.filter((v) => origem === 'manual' || !v.soManual)
    const resultado = await Promise.all(lista.map(rodarUma))
    const terminada = new Date()
    const rodada: Rodada = {
      id: null,
      origem,
      iniciadaEm: iniciada.toISOString(),
      terminadaEm: terminada.toISOString(),
      erros: resultado.filter((r) => r.estado === 'erro').length,
      avisos: resultado.filter((r) => r.estado === 'aviso').length,
      resultado,
    }
    try {
      const l = await db.rawQuery(
        `INSERT INTO integridade_verificacoes (origem, rodada_por, iniciada_em, terminada_em, erros, avisos, resultado)
         VALUES (?, ?, ?, ?, ?, ?, ?::jsonb) RETURNING id`,
        [origem, origem === 'manual' ? userId : null, iniciada, terminada, rodada.erros, rodada.avisos, JSON.stringify(resultado)]
      )
      rodada.id = Number(l.rows[0].id)
    } catch (e: any) {
      logger.warn({ erro: e?.message }, '[integridade] rodada não gravada')
    }
    // A automática é quem avisa quando ninguém está olhando: o que falhou vai
    // para o registro de falhas, com o mesmo agrupamento por minuto.
    if (origem === 'automatica') {
      for (const r of resultado.filter((x) => x.estado === 'erro')) {
        await registrarFalha({ servico: r.servico, operacao: 'verificação automática', mensagem: r.mensagem })
      }
    }
    if (origem === 'manual') ultimaManual = rodada
    return rodada
  })().finally(() => {
    if (emAndamento?.promessa === promessa) emAndamento = null
  })
  emAndamento = { origem, promessa }
  return promessa
}

export async function ultimaRodada(): Promise<{ ultima: Rodada | null; ultimaAutomatica: string | null }> {
  const linha = (
    await db.rawQuery(`SELECT * FROM integridade_verificacoes ORDER BY terminada_em DESC, id DESC LIMIT 1`)
  ).rows[0]
  const auto = (
    await db.rawQuery(`SELECT terminada_em FROM integridade_verificacoes WHERE origem = 'automatica' ORDER BY terminada_em DESC LIMIT 1`)
  ).rows[0]
  return {
    ultima: linha
      ? {
          id: Number(linha.id),
          origem: linha.origem,
          iniciadaEm: new Date(linha.iniciada_em).toISOString(),
          terminadaEm: new Date(linha.terminada_em).toISOString(),
          erros: Number(linha.erros),
          avisos: Number(linha.avisos),
          resultado: linha.resultado,
        }
      : null,
    ultimaAutomatica: auto ? new Date(auto.terminada_em).toISOString() : null,
  }
}

/** Minutos entre verificações automáticas; 0 = desligada. */
export function intervaloAutomatico(): number {
  const v = env.get('INTEGRIDADE_AUTO_MIN')
  if (v !== undefined && v !== null && Number.isFinite(Number(v))) return Math.max(0, Number(v))
  return env.get('NODE_ENV') === 'production' ? 30 : 0
}
