import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'
import type User from '#models/user'
import { limparMensagem } from '#services/integridade/texto'
import { mdParaTexto } from '#services/ajuda/markdown'
import { CATEGORIAS, type Papel } from '#services/ajuda/catalogo'
import { trechosDaLegenda, type Trecho } from '#services/ajuda/legenda'

/**
 * Busca, contexto da conta e registro de perguntas da central de ajuda.
 *
 * Regra que vale para tudo aqui: a ajuda é sobre USAR o med.bula. Nada de
 * paciente entra no contexto da IA (nem nome, nem consulta, nem documento).
 * O que vai da conta é só do próprio usuário: papel, plano, situação na rede,
 * se a assinatura do dia está ativa, se tem chave Pix, quanto tem a receber.
 */

export const LIMITE_HORA = 30
export const LIMITE_DIA = 100
/** Dias que o texto de uma pergunta respondida (e que ninguém reclamou) fica guardado. */
export const DIAS_TEXTO = 7
/** Tudo some depois disso. */
export const DIAS_TUDO = 365

export interface ArtigoResumo {
  slug: string
  titulo: string
  resumo: string
  categoria: string
  ordem: number
  temVideo: boolean
  /** Segundos do vídeo ativo (null sem vídeo ou sem duração). */
  videoDuracao: number | null
}

function papelDe(user: User): Papel {
  return (['doctor', 'secretary', 'admin', 'super_admin'].includes(user.role) ? user.role : 'doctor') as Papel
}

export { papelDe }

/** Limpa a pergunta antes de guardar ou mandar à IA (CPF, telefone, e-mail, chave longa). */
export function limparPergunta(bruto: string): string {
  return limparMensagem(String(bruto ?? '').replace(/\s*[\u2014\u2013]\s*/g, ', '), 600)
}

/** Rota da tela sem número nem query (ex.: /consulta/123?x=1 vira /consulta/:id). */
export function limparTela(bruto: string | null | undefined): string | null {
  if (!bruto) return null
  const t = String(bruto)
    .split(/[?#]/)[0]
    .toLowerCase()
    .split('/')
    .map((p, i) => (i > 0 && (/\d/.test(p) || p.length > 30) ? ':id' : p))
    .join('/')
    .replace(/[^a-z0-9/:_-]/g, '')
    .slice(0, 80)
  return t.startsWith('/') ? t : null
}

function linhaArtigo(r: any): ArtigoResumo {
  return {
    slug: r.slug,
    titulo: r.titulo,
    resumo: r.resumo,
    categoria: r.categoria,
    ordem: Number(r.ordem),
    temVideo: !!r.tem_video,
    videoDuracao: r.video_duracao == null ? null : Number(r.video_duracao),
  }
}

const SELECT_ARTIGO = `a.slug, a.titulo, a.resumo, a.categoria, a.ordem,
  EXISTS (SELECT 1 FROM ajuda_videos v WHERE v.artigo_slug = a.slug AND v.ativo) AS tem_video,
  (SELECT v.duracao_s FROM ajuda_videos v WHERE v.artigo_slug = a.slug AND v.ativo) AS video_duracao`

/** Todos os artigos que o papel enxerga, por categoria e ordem. */
export async function listarArtigos(papel: Papel): Promise<ArtigoResumo[]> {
  const r = await db.rawQuery(
    `SELECT ${SELECT_ARTIGO} FROM ajuda_artigos a WHERE a.ativo AND ? = ANY(a.papeis) ORDER BY a.ordem, a.titulo`,
    [papel]
  )
  const ordemCat = new Map<string, number>(CATEGORIAS.map((c, i) => [c.id, i]))
  return r.rows.map(linhaArtigo).sort((x: ArtigoResumo, y: ArtigoResumo) => (ordemCat.get(x.categoria)! - ordemCat.get(y.categoria)!) || x.ordem - y.ordem)
}

/**
 * Busca por texto: palavras do português com raiz (troca, trocar, trocando)
 * em qualquer parte do artigo, OU parecido com título/resumo/sinônimos (erro
 * de digitação). Qualquer palavra da pergunta conta (OU), o ranking decide.
 */
export async function buscarArtigos(q: string, papel: Papel, limite = 8): Promise<Array<ArtigoResumo & { pontos: number }>> {
  const termo = String(q ?? '').trim().slice(0, 200)
  if (termo.length < 2) return []
  const r = await db.rawQuery(
    `WITH c AS (
       SELECT t,
              CASE WHEN numnode(q) = 0 THEN NULL ELSE replace(q::text, ' & ', ' | ')::tsquery END AS tsq
         FROM (SELECT lower(immutable_unaccent(?)) AS t) x,
              LATERAL plainto_tsquery('portuguese', x.t) q
     )
     SELECT ${SELECT_ARTIGO},
            coalesce(ts_rank_cd(a.documento, c.tsq, 32), 0) + word_similarity(c.t, a.busca) AS pontos
       FROM ajuda_artigos a, c
      WHERE a.ativo AND ? = ANY(a.papeis)
        AND ((c.tsq IS NOT NULL AND a.documento @@ c.tsq) OR c.t <% a.busca)
      ORDER BY pontos DESC, a.ordem
      LIMIT ?`,
    [termo, papel, Math.min(Math.max(limite, 1), 20)]
  )
  return r.rows.map((x: any) => ({ ...linhaArtigo(x), pontos: Number(x.pontos) }))
}

/** Artigo completo, se o papel enxerga. */
export async function lerArtigoPublicado(slug: string, papel: Papel) {
  const r = await db.rawQuery(
    `SELECT ${SELECT_ARTIGO}, a.corpo_html, a.corpo_md, a.atualizado_em
       FROM ajuda_artigos a WHERE a.slug = ? AND a.ativo AND ? = ANY(a.papeis)`,
    [slug, papel]
  )
  const a = r.rows[0]
  if (!a) return null
  const video = (
    await db.rawQuery(`SELECT duracao_s, (legenda_vtt IS NOT NULL) AS tem_legenda FROM ajuda_videos WHERE artigo_slug = ? AND ativo`, [slug])
  ).rows[0]
  return {
    ...linhaArtigo(a),
    html: a.corpo_html as string,
    texto: mdParaTexto(a.corpo_md),
    atualizadoEm: a.atualizado_em,
    video: video ? { duracao: video.duracao_s == null ? null : Number(video.duracao_s), legenda: !!video.tem_legenda } : null,
  }
}

// --------------------------------------------------------- contexto da conta

const PLANO: Record<string, string> = { consultorio: 'Consultório', clinica: 'Clínica', portal: 'Pacientes do bula (só a rede)' }
const ASSINATURA: Record<string, string> = { active: 'em dia', past_due: 'com pagamento atrasado', cancelled: 'cancelada', trial: 'em período de teste' }
const PAPEL: Record<string, string> = { doctor: 'médico', secretary: 'secretária', admin: 'administrador da clínica', super_admin: 'suporte do med.bula' }
const STATUS_REDE: Record<string, string> = {
  convidado: 'convidado, ainda não começou o cadastro',
  cadastro: 'cadastro em preenchimento',
  em_analise: 'cadastro enviado, aguardando a análise do med.bula',
  ativo: 'ativo na rede',
  pausado: 'pausado na rede',
  removido: 'fora da rede',
}
const MOTIVO_FORA: Record<string, string> = {
  nao_ativo: 'ainda não está ativo na rede',
  desligado: 'desligou o recebimento de pedidos',
  fora_do_horario: 'está fora dos horários que escolheu',
  termos: 'precisa aceitar a versão nova dos termos',
  sem_chave: 'falta a chave Pix conferida',
  sem_modalidade: 'não escolheu vídeo nem escrita',
  modalidade_fechada: 'a modalidade que escolheu está fechada pelo med.bula no momento',
  em_consulta: 'está em consulta agora',
}
/** Situação curta de cada item para o cartão "Sua conta agora". */
const REDE_CURTO: Record<string, string> = {
  convidado: 'convite aberto',
  cadastro: 'cadastro incompleto',
  em_analise: 'em análise',
  pausado: 'pausado',
  removido: 'fora da rede',
}
const FORA_CURTO: Record<string, string> = {
  nao_ativo: 'ainda não ativo',
  desligado: 'recebimento desligado',
  fora_do_horario: 'fora do horário',
  termos: 'termos novos para aceitar',
  sem_chave: 'falta a chave Pix',
  sem_modalidade: 'falta escolher vídeo ou escrita',
  modalidade_fechada: 'modalidade fechada',
  em_consulta: 'em consulta agora',
}

/**
 * Um fato da conta, para a tela (aba Início do suporte e a linha "Na sua
 * conta" da resposta). `artigos` diz em quais respostas o fato aparece.
 */
export interface ItemConta {
  chave: 'senha' | 'crm' | 'documentos' | 'assinatura_dia' | 'rede' | 'pix' | 'plano'
  rotulo: string
  valor: string
  tom: 'ok' | 'atencao' | 'neutro'
  artigos: string[]
}

const ARTIGOS_DO_ITEM: Record<ItemConta['chave'], string[]> = {
  senha: ['esqueci-a-senha', 'configuracoes', 'primeiros-passos'],
  crm: ['configuracoes', 'entrar-na-rede', 'primeiros-passos'],
  documentos: ['documentos', 'finalizar-atendimento', 'assinatura-digital'],
  assinatura_dia: ['assinatura-digital', 'receita', 'receita-controlada', 'atestado', 'pedido-de-exames', 'enviar-documento-whatsapp', 'documentos', 'finalizar-atendimento'],
  rede: ['entrar-na-rede', 'horarios-da-rede', 'atender-pedido-do-bula', 'teleconsulta', 'recebimentos-da-rede'],
  pix: ['recebimentos-da-rede', 'entrar-na-rede'],
  plano: ['configuracoes', 'financeiro', 'primeiros-passos'],
}

const horaOuData = (v: any) => {
  if (!v) return ''
  const d = DateTime.fromJSDate(new Date(v)).setZone('America/Sao_Paulo')
  return d.hasSame(DateTime.now().setZone('America/Sao_Paulo'), 'day') ? d.toFormat('HH:mm') : d.toFormat("dd/MM 'às' HH:mm")
}

const reais = (c: number) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const dataBr = (v: any) => (v ? DateTime.fromJSDate(new Date(v)).setZone('America/Sao_Paulo').toFormat("dd/MM/yyyy 'às' HH:mm") : null)

/**
 * O que a IA pode saber da conta de quem pergunta, em linhas de texto. Sem
 * paciente, sem chave Pix por extenso, sem CPF.
 */
export async function contextoDaConta(user: User, tokenDeAcesso: any): Promise<string> {
  return (await contaDoUsuario(user, tokenDeAcesso)).linhas.join('\n')
}

/** As linhas para a IA e os itens para a tela, na mesma leitura. */
export async function contaDoUsuario(user: User, tokenDeAcesso: any): Promise<{ linhas: string[]; itens: ItemConta[] }> {
  await user.load('clinic')
  const c: any = user.clinic
  const linhas: string[] = [`Papel: ${PAPEL[user.role] ?? user.role}.`]
  const itens: ItemConta[] = []
  const item = (chave: ItemConta['chave'], rotulo: string, valor: string, tom: ItemConta['tom']) =>
    itens.push({ chave, rotulo, valor, tom, artigos: ARTIGOS_DO_ITEM[chave] })
  let plano: ItemConta | null = null
  if (c) {
    linhas.push(`Plano da clínica: ${PLANO[c.plan] ?? c.plan}.`)
    const sit = ASSINATURA[c.subscriptionStatus] ?? c.subscriptionStatus
    linhas.push(
      `Assinatura do med.bula: ${sit}${c.subscriptionStatus === 'trial' && c.trialEndsAt ? ` (teste até ${c.trialEndsAt.toFormat('dd/MM/yyyy')})` : ''}${
        c.nextBillingAt && c.subscriptionStatus !== 'cancelled' ? `, próxima cobrança em ${c.nextBillingAt.toFormat('dd/MM/yyyy')}` : ''
      }.`
    )
    plano = {
      chave: 'plano',
      rotulo: 'Assinatura do med.bula',
      valor: c.subscriptionStatus === 'trial' && c.trialEndsAt ? `em teste até ${c.trialEndsAt.toFormat('dd/MM')}` : sit,
      tom: c.subscriptionStatus === 'active' || c.subscriptionStatus === 'trial' ? 'ok' : 'atencao',
      artigos: ARTIGOS_DO_ITEM.plano,
    }
  }
  if (user.senhaTemporariaAte) {
    linhas.push('Ainda está com a senha provisória: precisa trocar a senha.')
    item('senha', 'Senha', 'provisória, troque a senha', 'atencao')
  }

  if (user.role === 'doctor') {
    linhas.push(`CRM conferido: ${user.crmVerificadoEm ? 'sim' : 'não'}.`)
    item('crm', user.crm ? `CRM ${user.crm}${user.crmUf ? `/${user.crmUf}` : ''}` : 'CRM', user.crmVerificadoEm ? 'conferido' : 'não conferido', user.crmVerificadoEm ? 'ok' : 'atencao')
    const esp = (user.especialidades ?? []).length > 0 || !!user.generalista
    linhas.push(`Especialidade informada no perfil: ${esp ? 'sim' : 'não'}.`)
    // Só a contagem: nada do documento nem do paciente.
    const pendentes = Number(
      (
        await db.rawQuery(`SELECT count(*)::int AS n FROM documents WHERE doctor_id = ? AND status = 'awaiting_signature'`, [user.id])
      ).rows[0]?.n ?? 0
    )
    linhas.push(`Documentos aguardando assinatura: ${pendentes}.`)
    item('documentos', 'Documentos para assinar', pendentes ? `${pendentes} aguardando` : 'nenhum pendente', pendentes ? 'atencao' : 'ok')
    try {
      const { resumo } = await import('#services/signature/autorizacao')
      const a = await resumo(user.id, tokenDeAcesso)
      linhas.push(
        a.ativa
          ? `Assinatura digital do dia (VIDaaS): ativa até ${dataBr(a.expiraEm)}, ${a.assinaturas} documento(s) assinado(s) nela.`
          : 'Assinatura digital do dia (VIDaaS): não está ativa agora (o próximo documento pede o QR code).'
      )
      item('assinatura_dia', 'Assinatura do dia', a.ativa ? `ativa até ${horaOuData(a.expiraEm)}` : 'não está ativa', a.ativa ? 'ok' : 'neutro')
    } catch {
      /* sem assinatura configurada: a IA só não sabe */
    }

    const m = (await db.rawQuery(`SELECT id FROM tele_medicos WHERE user_id = ?`, [user.id])).rows[0]
    if (m) {
      const { estadoDoMedico } = await import('#services/rede/estado')
      const e: any = await estadoDoMedico(user.id)
      const med = e.medico
      linhas.push(`Pacientes do bula (rede): ${STATUS_REDE[med.status] ?? med.status}.`)
      if (med.status === 'pausado' && med.pausaMotivo) linhas.push(`Motivo da pausa: ${limparMensagem(med.pausaMotivo, 160)}.`)
      if (med.devolucao?.motivo) linhas.push(`O cadastro voltou da análise com este pedido: ${limparMensagem(med.devolucao.motivo, 200)}.`)
      if (e.pendencias?.length) linhas.push(`Falta no cadastro da rede: ${e.pendencias.map((p: any) => p.texto).join(' ')}`)
      linhas.push(`Atende por vídeo: ${med.aceitaVideo ? 'sim' : 'não'}. Atende por escrito: ${med.aceitaEscrita ? 'sim' : 'não'}.`)
      linhas.push(
        e.chaves?.vigente
          ? `Chave Pix para receber: cadastrada e conferida (${e.chaves.vigente.tipoRotulo}, ${e.chaves.vigente.chaveMascarada}).`
          : e.chaveEmConferencia
            ? 'Chave Pix: em conferência.'
            : 'Chave Pix: não tem chave conferida.'
      )
      item('pix', 'Chave Pix', e.chaves?.vigente ? 'conferida' : e.chaveEmConferencia ? 'em conferência' : 'sem chave conferida', e.chaves?.vigente ? 'ok' : e.chaveEmConferencia ? 'neutro' : 'atencao')
      const rec = med.recebimento
      if (rec) {
        const modo = rec.modo === 'horarios' ? 'só nos horários que escolheu' : 'o dia todo'
        linhas.push(
          `Recebe pedidos: ${rec.ligado ? `ligado, ${modo}` : 'desligado'}${rec.desligadoMotivo === 'faltou_video' ? ' (foi desligado porque não entrou numa consulta por vídeo que aceitou)' : ''}.`
        )
        item(
          'rede',
          'Pacientes do bula',
          med.status !== 'ativo' ? (REDE_CURTO[med.status] ?? med.status) : rec.recebendoAgora ? 'recebendo agora' : (FORA_CURTO[rec.motivo] ?? 'sem receber agora'),
          med.status === 'ativo' && rec.recebendoAgora ? 'ok' : med.status === 'pausado' || med.status === 'removido' ? 'atencao' : 'neutro'
        )
        linhas.push(
          rec.recebendoAgora
            ? 'Está recebendo pedidos agora.'
            : `Não está recebendo pedidos agora porque ${MOTIVO_FORA[rec.motivo] ?? rec.motivo}${rec.abreEm ? ` (volta a receber em ${dataBr(rec.abreEm)})` : ''}.`
        )
      }
      if (!itens.some((i) => i.chave === 'rede')) {
        item('rede', 'Pacientes do bula', REDE_CURTO[med.status] ?? (med.status === 'ativo' ? 'ativo' : med.status), med.status === 'ativo' ? 'ok' : 'neutro')
      }
      const tot = (
        await db.rawQuery(
          `SELECT coalesce(sum(valor_centavos) FILTER (WHERE status = 'previsto'), 0) AS retido,
                  coalesce(sum(valor_centavos) FILTER (WHERE status IN ('liberado', 'em_pagamento')), 0) AS a_receber
             FROM tele_repasses WHERE medico_id = ?`,
          [m.id]
        )
      ).rows[0]
      linhas.push(`Honorários: ${reais(Number(tot.a_receber))} liberados para envio, ${reais(Number(tot.retido))} ainda aguardando a liberação.`)
      const envio = (
        await db.rawQuery(`SELECT valor_centavos, status, criado_em, concluido_em FROM tele_pagamentos WHERE medico_id = ? ORDER BY id DESC LIMIT 1`, [m.id])
      ).rows[0]
      if (envio) {
        linhas.push(
          `Último Pix enviado ao médico: ${reais(Number(envio.valor_centavos))}, situação "${envio.status}", pedido em ${dataBr(envio.criado_em)}${envio.concluido_em ? `, concluído em ${dataBr(envio.concluido_em)}` : ''}.`
        )
      }
    } else {
      linhas.push('Pacientes do bula (rede): não entrou na rede.')
      item('rede', 'Pacientes do bula', 'não entrou na rede', 'neutro')
    }
  }
  if (plano) itens.push(plano)
  const ordem: ItemConta['chave'][] = ['senha', 'assinatura_dia', 'documentos', 'crm', 'rede', 'pix', 'plano']
  itens.sort((a, b) => ordem.indexOf(a.chave) - ordem.indexOf(b.chave))
  return { linhas, itens }
}

/**
 * O fato da conta que acompanha a resposta: o primeiro item ligado ao vídeo
 * mostrado ou, sem vídeo, ao artigo mais útil da resposta.
 */
export function itemDaResposta(itens: ItemConta[], slugs: string[]): ItemConta | null {
  for (const s of slugs) {
    // O item em que o artigo aparece mais à frente da lista é o mais ligado a ele.
    let melhor: ItemConta | null = null
    for (const i of itens) {
      const pos = i.artigos.indexOf(s)
      if (pos >= 0 && (!melhor || pos < melhor.artigos.indexOf(s))) melhor = i
    }
    if (melhor) return melhor
  }
  return null
}

/** Trechos (frases com o segundo em que começam) dos vídeos ativos destes artigos. */
export async function trechosDosVideos(slugs: string[]): Promise<Map<string, { duracao: number | null; trechos: Trecho[] }>> {
  const m = new Map<string, { duracao: number | null; trechos: Trecho[] }>()
  if (!slugs.length) return m
  const r = await db.rawQuery(`SELECT artigo_slug, duracao_s, legenda_vtt FROM ajuda_videos WHERE ativo AND artigo_slug = ANY(?)`, [slugs])
  const porSlug = new Map<string, any>(r.rows.map((v: any) => [v.artigo_slug, v]))
  // Na ordem da busca: o vídeo do artigo mais próximo da pergunta vai primeiro para a IA.
  for (const s of slugs) {
    const v = porSlug.get(s)
    if (v) m.set(s, { duracao: v.duracao_s == null ? null : Number(v.duracao_s), trechos: trechosDaLegenda(v.legenda_vtt) })
  }
  return m
}

// ------------------------------------------------------------- perguntas

/** Quantas perguntas o usuário fez na última hora e hoje. */
export async function usoDoUsuario(userId: number): Promise<{ hora: number; dia: number }> {
  const inicioDia = DateTime.now().setZone('America/Sao_Paulo').startOf('day').toUTC().toSQL()!
  const r = (
    await db.rawQuery(
      `SELECT count(*) FILTER (WHERE criado_em > now() - interval '1 hour')::int AS hora,
              count(*) FILTER (WHERE criado_em >= ?)::int AS dia
         FROM ajuda_perguntas WHERE user_id = ? AND origem = 'chat' AND criado_em >= least(?::timestamptz, now() - interval '1 hour')`,
      [inicioDia, userId, inicioDia]
    )
  ).rows[0]
  return { hora: Number(r.hora), dia: Number(r.dia) }
}

/**
 * Limpeza preguiçosa (roda a cada pergunta nova, barata pelos índices
 * parciais): tira o texto das respondidas sem reclamação depois de 7 dias e
 * apaga tudo com mais de 1 ano.
 */
export async function limparAntigas(): Promise<void> {
  await db.rawQuery(
    `UPDATE ajuda_perguntas SET pergunta = NULL, resposta = NULL
      WHERE pergunta IS NOT NULL AND situacao = 'respondida' AND criado_em < now() - make_interval(days => ?)
        AND util IS DISTINCT FROM false AND escalada_em IS NULL`,
    [DIAS_TEXTO]
  )
  await db.rawQuery(`DELETE FROM ajuda_perguntas WHERE criado_em < now() - make_interval(days => ?)`, [DIAS_TUDO])
}

export interface NovaPergunta {
  user: User
  origem: 'chat' | 'artigo' | 'busca'
  tela: string | null
  pergunta: string | null
  resposta: string | null
  artigos: string[]
  situacao: 'respondida' | 'sem_resposta' | 'fora_do_escopo' | 'falhou'
  util?: boolean | null
  modelo?: string | null
  tokensEntrada?: number | null
  tokensSaida?: number | null
}

export async function registrarPergunta(p: NovaPergunta): Promise<number> {
  // Dúvida clínica e falha da IA não guardam texto (não viram lacuna).
  const foraDoEscopo = p.situacao === 'fora_do_escopo' || p.situacao === 'falhou'
  const r = await db.rawQuery(
    `INSERT INTO ajuda_perguntas
       (user_id, clinic_id, papel, origem, tela, pergunta, resposta, artigos, situacao, util, modelo, tokens_entrada, tokens_saida)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?::text[], ?, ?, ?, ?, ?) RETURNING id`,
    [
      p.user.id,
      p.user.clinicId ?? null,
      papelDe(p.user),
      p.origem,
      p.tela,
      foraDoEscopo || !p.pergunta ? null : p.pergunta.slice(0, 600),
      foraDoEscopo || p.origem !== 'chat' || !p.resposta ? null : p.resposta.slice(0, 3000),
      p.artigos.slice(0, 10),
      p.situacao,
      p.util ?? null,
      p.modelo ? p.modelo.slice(0, 60) : null,
      p.tokensEntrada ?? null,
      p.tokensSaida ?? null,
    ]
  )
  limparAntigas().catch(() => {})
  return Number(r.rows[0].id)
}
