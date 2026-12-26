import db from '@adonisjs/lucid/services/db'
import app from '@adonisjs/core/services/app'
import { videosDaPastaNaoPublicados } from '#services/ajuda/videos'
import { limparMensagem } from '#services/integridade/falhas'
import { lerConfiguracao } from '#services/configuracoes'
import { envioAutomaticoEsperandoSaldo } from '#services/dinheiro/pagamentos'
import { precosVigentes } from '#services/rede/comum'
import { medicosElegiveis } from '#services/rede/ofertas'
import { TERMOS_VERSAO } from '#services/rede/termos'

/**
 * O que está parado AGORA por causa de uma comunicação (tela /admin/integridade).
 *
 * Diferente do registro de falhas (o que deu erro), aqui é estado: mensagem
 * aceita pela Meta que nunca teve retorno, Pix sem confirmação, aviso da Efí
 * que chegou e não foi processado, pedido de números do SNCR incerto.
 * Só contagens e ids internos: nada de nome, telefone ou conteúdo clínico.
 */

export type Area = 'whatsapp' | 'bula' | 'efi' | 'sncr' | 'vidaas' | 'ia' | 'rede' | 'tabelas' | 'ajuda' | 'sistema' | 'contingencia'

export interface Pendencia {
  id: string
  area: Area
  nivel: 'erro' | 'aviso' | 'info'
  titulo: string
  quantidade: number
  detalhe?: string
  link?: string
}

const ENVIOS: { tabela: string; nome: string; link?: string }[] = [
  { tabela: 'document_envios', nome: 'Documento ao paciente' },
  { tabela: 'tele_sala_envios', nome: 'Link da sala de vídeo' },
  { tabela: 'tele_convite_envios', nome: 'Convite à rede', link: '/admin/rede?aba=convites' },
]

async function contar(sql: string, params: unknown[] = []): Promise<any> {
  try {
    return (await db.rawQuery(sql, params)).rows[0] ?? {}
  } catch (e: any) {
    if (e?.code === '42P01' || e?.code === '42703') return {}
    throw e
  }
}

export async function listarPendencias(): Promise<Pendencia[]> {
  const p: Pendencia[] = []
  const add = (x: Pendencia) => {
    if (x.quantidade > 0) p.push(x)
  }

  // ------------------------------------------------------------ WhatsApp
  let semRetornoTotal = 0
  for (const e of ENVIOS) {
    // O nome da tabela vem da lista fixa acima, nunca de fora.
    const r = await contar(
      `SELECT count(*) FILTER (WHERE status IN ('criado', 'incerto') AND criado_em < now() - interval '10 minutes')::int AS sem_confirmacao,
              count(*) FILTER (WHERE status = 'aceito' AND coalesce(aceito_em, criado_em) < now() - interval '30 minutes')::int AS sem_retorno,
              count(*) FILTER (WHERE status IN ('erro_envio', 'falhou'))::int AS falhas,
              count(*)::int AS total
         FROM ${e.tabela} WHERE criado_em > now() - interval '7 days'`
    )
    semRetornoTotal += Number(r.sem_retorno ?? 0)
    add({ id: `${e.tabela}:incerto`, area: 'whatsapp', nivel: 'aviso', titulo: `${e.nome}: saída não confirmada pela Meta`, quantidade: Number(r.sem_confirmacao ?? 0),
      detalhe: 'O pedido foi feito e a resposta da Meta não chegou (rede ou tempo esgotado). Pode ter saído ou não.', link: e.link })
    add({ id: `${e.tabela}:falhas`, area: 'whatsapp', nivel: 'info', titulo: `${e.nome}: não entregues nos últimos 7 dias`, quantidade: Number(r.falhas ?? 0),
      detalhe: `De ${Number(r.total ?? 0)} enviados. O motivo de cada um está no registro de falhas abaixo.`, link: e.link })
  }
  const of = await contar(
    `SELECT count(*) FILTER (WHERE envio_status IN ('criado', 'incerto') AND criada_em < now() - interval '10 minutes')::int AS sem_confirmacao,
            count(*) FILTER (WHERE envio_status = 'aceito' AND criada_em < now() - interval '30 minutes')::int AS sem_retorno,
            count(*) FILTER (WHERE envio_status IN ('erro_envio', 'falhou'))::int AS falhas,
            count(*) FILTER (WHERE envio_status IS NOT NULL)::int AS total
       FROM tele_ofertas WHERE criada_em > now() - interval '7 days'`
  )
  semRetornoTotal += Number(of.sem_retorno ?? 0)
  add({ id: 'tele_ofertas:falhas', area: 'whatsapp', nivel: 'info', titulo: 'Oferta ao médico: não entregues nos últimos 7 dias', quantidade: Number(of.falhas ?? 0),
    detalhe: `De ${Number(of.total ?? 0)} enviadas. A oferta continua no painel /rede do médico.`, link: '/admin/rede?aba=pedidos' })

  // Aceito pela Meta e nenhum retorno depois: quem traz o retorno é o bula.
  add({ id: 'bula:repasse', area: 'bula', nivel: 'aviso', titulo: 'Mensagens aceitas pela Meta há mais de 30 min sem nenhum retorno', quantidade: semRetornoTotal,
    detalhe: '"Aceito" não é entrega. Os status (enviado, entregue, lido, falhou) chegam pelo repasse do bula. Se todas estão assim, o repasse parou: confira o WHATSAPP_TOKEN, que precisa ser o mesmo nos dois sistemas.' })

  // ------------------------------------------------------------------ Efí
  const cob = await contar(
    `SELECT count(*) FILTER (WHERE status = 'criando' AND criada_em < now() - interval '10 minutes')::int AS presas,
            count(*) FILTER (WHERE status = 'falhou' AND criada_em > now() - interval '7 days')::int AS falhas
       FROM tele_cobrancas`
  )
  add({ id: 'efi:cob_presa', area: 'efi', nivel: 'erro', titulo: 'Cobrança Pix parada em "criando"', quantidade: Number(cob.presas ?? 0),
    detalhe: 'O pedido de cobrança à Efí não teve resposta. O varredor consulta de novo; se continuar, veja a cobrança no Dinheiro.', link: '/admin/rede?aba=dinheiro' })
  add({ id: 'efi:cob_falhou', area: 'efi', nivel: 'info', titulo: 'Cobranças que a Efí recusou nos últimos 7 dias', quantidade: Number(cob.falhas ?? 0), link: '/admin/rede?aba=dinheiro' })

  const pag = await contar(
    `SELECT count(*) FILTER (WHERE status IN ('incerto', 'nao_encontrado')
                              OR (status IN ('criado', 'enviando', 'em_processamento') AND criado_em < now() - interval '30 minutes'))::int AS incertos,
            count(*) FILTER (WHERE status IN ('recusado', 'nao_realizado') AND criado_em > now() - interval '7 days')::int AS recusados
       FROM tele_pagamentos`
  )
  add({ id: 'efi:pag_incerto', area: 'efi', nivel: 'erro', titulo: 'Envio de honorário sem confirmação da Efí', quantidade: Number(pag.incertos ?? 0),
    detalhe: 'Não se sabe se o Pix saiu. Não mande de novo: confira pelo identificador do envio no Dinheiro.', link: '/admin/rede?aba=dinheiro' })
  add({ id: 'efi:pag_recusado', area: 'efi', nivel: 'aviso', titulo: 'Envios de honorário recusados nos últimos 7 dias', quantidade: Number(pag.recusados ?? 0), link: '/admin/rede?aba=dinheiro' })

  // Honorário: liberado e parado. Só conta quem é "imediato": semanal e mensal
  // esperam o dia de propósito.
  const [cfgDinheiro, cfgRede] = await Promise.all([lerConfiguracao('tele.dinheiro'), lerConfiguracao('tele.rede')])
  const hon = await contar(
    `SELECT count(DISTINCT r.medico_id)::int AS medicos, coalesce(sum(r.valor_centavos), 0)::bigint AS centavos
       FROM tele_repasses r JOIN tele_medicos m ON m.id = r.medico_id
      WHERE r.status = 'liberado' AND r.liberado_em < now() - interval '2 hours'
        AND coalesce(m.modo_repasse, ?) = 'imediato'`,
    [cfgRede.modoRepassePadrao]
  )
  const esperandoSaldo = envioAutomaticoEsperandoSaldo()
  const reaisDe = (c: number) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
  add({ id: 'efi:honorario_parado', area: 'efi', nivel: 'aviso', titulo: 'Honorários liberados há mais de 2 horas sem envio', quantidade: Number(hon.medicos ?? 0),
    detalhe: `${reaisDe(Number(hon.centavos ?? 0))} para ${Number(hon.medicos ?? 0)} médico(s). ${
      !cfgDinheiro.envioAutomatico
        ? 'O envio automático está desligado: envie pelo Dinheiro.'
        : esperandoSaldo
          ? `Faltou saldo na Efí; o automático tenta de novo às ${new Date(esperandoSaldo).toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' })}.`
          : 'O envio automático está ligado: veja abaixo se algum médico ficou de fora por recusa.'
    }`,
    link: '/admin/rede?aba=dinheiro' })
  const fora = await contar(
    `SELECT count(*)::int AS n FROM tele_medicos m
      WHERE EXISTS (SELECT 1 FROM tele_repasses r WHERE r.medico_id = m.id AND r.status = 'liberado')
        AND (SELECT p.status FROM tele_pagamentos p WHERE p.medico_id = m.id ORDER BY p.criado_em DESC, p.id DESC LIMIT 1)
            IN ('recusado', 'nao_realizado')`
  )
  add({ id: 'efi:auto_parado', area: 'efi', nivel: 'aviso', titulo: 'Médicos fora do envio automático depois de uma recusa', quantidade: Number(fora.n ?? 0),
    detalhe: 'O último envio a eles foi recusado ou não realizado. Confira a chave Pix e envie pelo Dinheiro: um envio que dá certo devolve o médico ao automático.',
    link: '/admin/rede?aba=dinheiro' })

  const dev = await contar(
    `SELECT count(*) FILTER (WHERE status = 'incerto'
                              OR (status IN ('pendente', 'enviando', 'em_processamento') AND criada_em < now() - interval '30 minutes'))::int AS incertas
       FROM tele_devolucoes`
  )
  add({ id: 'efi:dev_incerta', area: 'efi', nivel: 'erro', titulo: 'Devolução ao paciente sem confirmação', quantidade: Number(dev.incertas ?? 0), link: '/admin/rede?aba=dinheiro' })

  const val = await contar(
    `SELECT count(*) FILTER (WHERE status = 'incerto'
                              OR (status IN ('enviando', 'em_processamento') AND criado_em < now() - interval '30 minutes'))::int AS incertas
       FROM tele_chave_validacoes`
  )
  add({ id: 'efi:chave_incerta', area: 'efi', nivel: 'aviso', titulo: 'Conferência da chave Pix de médico sem resposta', quantidade: Number(val.incertas ?? 0), link: '/admin/rede?aba=medicos' })

  const ev = await contar(
    `SELECT count(*)::int AS n, (array_agg(erro ORDER BY recebido_em DESC) FILTER (WHERE erro IS NOT NULL))[1] AS erro
       FROM efi_eventos WHERE processado_em IS NULL AND recebido_em < now() - interval '10 minutes'`
  )
  add({ id: 'efi:webhook', area: 'efi', nivel: 'erro', titulo: 'Avisos de Pix da Efí recebidos e não processados', quantidade: Number(ev.n ?? 0),
    detalhe: ev.erro ? `Último erro: ${limparMensagem(ev.erro, 160)}` : undefined, link: '/admin/rede?aba=dinheiro' })

  const conc = await contar(
    `SELECT ok, rodada_em, (SELECT count(*) FROM tele_cobrancas WHERE status = 'paga' AND paga_em > now() - interval '30 days')::int AS pagas
       FROM tele_conciliacoes ORDER BY rodada_em DESC LIMIT 1`
  )
  if (conc.ok === false) {
    add({ id: 'efi:conferencia', area: 'efi', nivel: 'erro', titulo: 'A última conferência do dinheiro não fechou', quantidade: 1,
      detalhe: `Rodada em ${new Date(conc.rodada_em).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}. O envio automático fica suspenso.`, link: '/admin/rede?aba=dinheiro' })
  } else if (conc.rodada_em && Number(conc.pagas ?? 0) > 0 && Date.now() - new Date(conc.rodada_em).getTime() > 26 * 3600_000) {
    add({ id: 'efi:conferencia_velha', area: 'efi', nivel: 'aviso', titulo: 'A conferência do dinheiro não roda há mais de 26 horas', quantidade: 1, link: '/admin/rede?aba=dinheiro' })
  }

  // ----------------------------------------------------------------- SNCR
  const sn = await contar(
    `SELECT count(*) FILTER (WHERE status = 'incerto')::int AS incertos,
            count(*) FILTER (WHERE status = 'enviado' AND coalesce(enviado_em, created_at) < now() - interval '10 minutes')::int AS parados,
            count(*) FILTER (WHERE status = 'erro' AND created_at > now() - interval '7 days')::int AS erros
       FROM sncr_lotes`
  )
  add({ id: 'sncr:incerto', area: 'sncr', nivel: 'erro', titulo: 'Pedido de números do SNCR com resultado incerto', quantidade: Number(sn.incertos ?? 0),
    detalhe: 'A Anvisa pode ter reservado números que o med.bula não gravou. Conferir no SNCR antes de pedir de novo.' })
  add({ id: 'sncr:parado', area: 'sncr', nivel: 'aviso', titulo: 'Pedido de números do SNCR enviado e sem resposta', quantidade: Number(sn.parados ?? 0) })
  add({ id: 'sncr:erro', area: 'sncr', nivel: 'info', titulo: 'Pedidos de números recusados pelo SNCR nos últimos 7 dias', quantidade: Number(sn.erros ?? 0) })

  // --------------------------------------------------------------- VIDaaS
  const sig = await contar(
    `SELECT count(*)::int AS n, (array_agg(error ORDER BY updated_at DESC))[1] AS erro
       FROM signature_sessions WHERE status = 'failed' AND updated_at > now() - interval '7 days'`
  )
  add({ id: 'vidaas:falhas', area: 'vidaas', nivel: 'aviso', titulo: 'Assinaturas que falharam nos últimos 7 dias', quantidade: Number(sig.n ?? 0),
    detalhe: sig.erro ? `Última: ${limparMensagem(sig.erro, 160)}` : undefined })

  // ------------------------------------------------------------------- IA
  const ia = await contar(
    `SELECT count(*)::int AS total, count(*) FILTER (WHERE ok = false)::int AS falhas
       FROM ia_interacoes WHERE created_at > now() - interval '24 hours'`
  )
  const totalIa = Number(ia.total ?? 0)
  const falhasIa = Number(ia.falhas ?? 0)
  if (falhasIa > 0) {
    add({ id: 'ia:falhas', area: 'ia', nivel: falhasIa >= 3 && falhasIa / Math.max(1, totalIa) >= 0.2 ? 'aviso' : 'info',
      titulo: 'Pedidos à IA que falharam nas últimas 24 horas', quantidade: falhasIa, detalhe: `De ${totalIa} pedidos.`, link: '/admin/ia' })
  }
  const esc = await contar(
    `SELECT coalesce(sum(falhas), 0)::int AS falhas, count(*) FILTER (WHERE falhas > 0)::int AS escutas
       FROM ia_escutas WHERE iniciada_em > now() - interval '7 days'`
  )
  add({ id: 'ia:escuta', area: 'ia', nivel: 'info', titulo: 'Trechos da escuta que não foram transcritos (7 dias)', quantidade: Number(esc.falhas ?? 0),
    detalhe: `Em ${Number(esc.escutas ?? 0)} consulta(s).`, link: '/admin/ia' })

  // ------------------------------------------------------------ Rede
  // Modalidade aberta ao paciente sem preço ou sem nenhum médico recebendo:
  // o pedido não abre (nada é cobrado, mas o paciente volta sem atendimento).
  const rede = await lerConfiguracao('tele.rede')
  const precos = await precosVigentes()
  const abertas = ([['video', 'vídeo', rede.videoAberto !== false], ['escrita', 'escrita', rede.escritaAberta === true]] as const).filter((x) => x[2])
  for (const [mod, nome] of abertas) {
    add({ id: `rede:sem_preco:${mod}`, area: 'rede', nivel: 'erro', titulo: `Consulta por ${nome} aberta ao paciente sem preço vigente: ninguém consegue pedir`,
      quantidade: precos[mod] ? 0 : 1, link: '/admin/rede?aba=precos' })
  }
  if (abertas.length) {
    const ativos = await contar(
      `SELECT count(*)::int AS ativos,
              count(*) FILTER (WHERE NOT m.recebe_ofertas)::int AS desligados,
              count(*) FILTER (WHERE NOT m.recebe_ofertas AND m.recebe_desligado_motivo = 'faltou_video')::int AS faltou,
              count(*) FILTER (WHERE m.recebe_ofertas AND m.recebe_modo = 'horarios'
                                 AND NOT tele_recebe_agora(true, m.recebe_modo, m.recebe_horarios, m.recebe_fuso, now()))::int AS fora_horario,
              count(*) FILTER (WHERE m.termos_versao IS DISTINCT FROM ?)::int AS termos,
              count(*) FILTER (WHERE tele_chave_vigente(m.id) IS NULL)::int AS sem_chave,
              count(*) FILTER (WHERE EXISTS (SELECT 1 FROM tele_pedidos p WHERE p.medico_id = m.id AND p.modalidade = 'video'
                                               AND p.status IN ('aceito', 'pago', 'em_atendimento')))::int AS em_video
         FROM tele_medicos m JOIN users u ON u.id = m.user_id
        WHERE m.status = 'ativo' AND u.is_active`,
      [TERMOS_VERSAO]
    )
    const n = (k: string) => Number(ativos[k] ?? 0)
    for (const [mod, nome] of abertas) {
      if (!precos[mod]) continue
      const recebendo = (await medicosElegiveis(mod)).length
      const partes = [
        n('desligados') ? `${n('desligados')} desligou o recebimento${n('faltou') ? ` (${n('faltou')} por não entrar no vídeo)` : ''}` : '',
        n('fora_horario') ? `${n('fora_horario')} fora do horário que marcou` : '',
        n('termos') ? `${n('termos')} sem aceitar os termos novos` : '',
        n('sem_chave') ? `${n('sem_chave')} sem chave Pix vigente` : '',
        mod === 'video' && n('em_video') ? `${n('em_video')} em consulta por vídeo` : '',
      ].filter(Boolean)
      add({ id: `rede:sem_medico:${mod}`, area: 'rede', nivel: 'aviso', titulo: `Nenhum médico recebendo pedido por ${nome} agora`,
        quantidade: recebendo === 0 ? 1 : 0,
        detalhe: n('ativos') === 0 ? 'Não há médico ativo na rede.' : `${n('ativos')} médico(s) ativo(s): ${partes.join('; ') || 'nenhum aceita esta modalidade'}.`,
        link: '/admin/rede?aba=medicos' })
    }
    add({ id: 'rede:faltou_video', area: 'rede', nivel: 'info', titulo: 'Médicos que pararam de receber por não entrar no vídeo', quantidade: n('faltou'),
      detalhe: 'Só voltam a receber quando ligarem de novo no painel /rede.', link: '/admin/rede?aba=medicos' })
  }

  // ------------------------------------------------------------ Tabelas oficiais
  // Carregadas no boot (cid:importar e tuss:importar). Vazias, a busca de CID
  // no prontuário e a de exames ficam sem resultado.
  const tabelas = await contar(
    `SELECT (SELECT count(*) FROM cid10 WHERE ativo)::int AS cid, (SELECT count(*) FROM tuss_procedimentos WHERE ativo)::int AS tuss`
  )
  add({ id: 'tabelas:cid10', area: 'tabelas', nivel: 'erro', titulo: 'Tabela CID-10 não carregada: a busca de CID no prontuário fica vazia',
    quantidade: tabelas.cid === 0 ? 1 : 0, detalhe: 'Roda no boot: node ace cid:importar. Veja o log do deploy.' })
  add({ id: 'tabelas:tuss', area: 'tabelas', nivel: 'erro', titulo: 'Tabela TUSS não carregada: a busca de exames fica vazia',
    quantidade: tabelas.tuss === 0 ? 1 : 0, detalhe: 'Roda no boot: node ace tuss:importar. Veja o log do deploy.' })

  // Catálogo completado pela lista de preços da CMED (rotina diária do servidor,
  // claude/catalogo-cmed-e-fora-do-catalogo.md).
  await pendenciaCmed(add)

  // ------------------------------------------------- central de ajuda
  // Laços (dinheiro, pedidos, limpezas): com dois backends no deploy, só o
  // líder roda e grava a batida. Ninguém batendo há 2 min = dinheiro parado.
  const lac = await contar(
    `SELECT (SELECT count(*) FROM lacos_batidas WHERE nome = 'dinheiro' AND batida_em < now() - interval '2 minutes')::int AS parado,
            (SELECT instancia FROM lacos_batidas WHERE nome = 'dinheiro') AS instancia,
            (SELECT to_char(batida_em AT TIME ZONE 'America/Sao_Paulo', 'DD/MM HH24:MI:SS') FROM lacos_batidas WHERE nome = 'dinheiro') AS quando`
  )
  add({ id: 'sistema:lacos_parados', area: 'sistema', nivel: 'erro', titulo: 'Laço do dinheiro e dos pedidos parado há mais de 2 minutos',
    // Sem batida nenhuma com o processo de pé há mais de 2 min: o laço nunca rodou.
    quantidade: Number(lac.parado ?? 0) || (lac.quando == null && process.uptime() > 120 ? 1 : 0),
    detalhe: `Última volta ${lac.quando ?? 'nunca'}${lac.instancia ? `, no processo ${lac.instancia}` : ''}. Cobrança paga sem aviso, envio ao médico e prazos dos pedidos esperam. Veja o log do backend ("[lider]").` })
  // ------------------------------------------------- contingência no navegador
  // O que foi feito sem conexão e ainda não subiu, conflitos sem dono e o que
  // o servidor recusou (claude/medbula-contingencia-modelo.md, seção 11).
  const ct = await contar(
    `SELECT
       (SELECT count(*) FROM contingencia_aparelhos WHERE revogado_em IS NULL AND fila_pendente > 0
          AND mais_antiga_pendente_em < now() - interval '1 hour' AND ultimo_contato_em > now() - interval '24 hours')::int AS fila_1h,
       (SELECT count(*) FROM contingencia_aparelhos WHERE revogado_em IS NULL AND fila_pendente > 0
          AND mais_antiga_pendente_em < now() - interval '24 hours' AND ultimo_contato_em > now() - interval '24 hours')::int AS fila_24h,
       (SELECT count(*) FROM contingencia_aparelhos WHERE revogado_em IS NULL AND fila_pendente > 0
          AND ultimo_contato_em < now() - interval '24 hours')::int AS sumidos,
       (SELECT coalesce(sum(fila_pendente), 0) FROM contingencia_aparelhos WHERE revogado_em IS NULL
          AND fila_pendente > 0 AND ultimo_contato_em < now() - interval '24 hours')::int AS sumidos_ops,
       (SELECT count(*) FROM contingencia_pendencias WHERE resolvida_em IS NULL)::int AS pendencias,
       (SELECT count(*) FROM contingencia_pendencias WHERE resolvida_em IS NULL AND criada_em < now() - interval '48 hours')::int AS pendencias_velhas,
       (SELECT count(*) FROM contingencia_operacoes WHERE resultado = 'recusada' AND recebida_em > now() - interval '7 days')::int AS recusadas,
       (SELECT count(*) FROM contingencia_operacoes WHERE motivo = 'OPERACAO_ADULTERADA' AND recebida_em > now() - interval '7 days')::int AS adulteradas,
       (SELECT string_agg(motivo || ' ' || n, ', ') FROM (SELECT motivo, count(*) AS n FROM contingencia_operacoes
          WHERE resultado = 'recusada' AND recebida_em > now() - interval '7 days' GROUP BY motivo ORDER BY n DESC LIMIT 5) m) AS motivos,
       (SELECT count(DISTINCT aparelho_id) FROM contingencia_operacoes WHERE abs(desvio_relogio_s) > 300
          AND recebida_em > now() - interval '7 days')::int AS relogio,
       (SELECT count(*) FROM documents WHERE status = 'papel' AND created_at > now() - interval '7 days')::int AS papel,
       (SELECT coalesce(sum(local_trechos), 0) FROM ia_escutas WHERE local_trechos + local_falhas > 0 AND iniciada_em > now() - interval '7 days')::int AS local_trechos,
       (SELECT coalesce(sum(local_falhas), 0) FROM ia_escutas WHERE local_trechos + local_falhas > 0 AND iniciada_em > now() - interval '7 days')::int AS local_falhas,
       (SELECT count(*) FROM ia_sugestoes WHERE onde = 'computador' AND created_at > now() - interval '7 days')::int AS local_sugestoes,
       (SELECT count(*) FROM ia_sugestoes WHERE onde = 'computador' AND status = 'aceita' AND created_at > now() - interval '7 days')::int AS local_aceitas`
  )
  add({ id: 'contingencia:fila_parada', area: 'contingencia', nivel: Number(ct.fila_24h ?? 0) > 0 ? 'erro' : 'aviso',
    titulo: 'Computador com o que foi feito sem conexão esperando para subir',
    quantidade: Number(ct.fila_1h ?? 0),
    detalhe: 'O aparelho está em contato, mas a fila não anda há mais de 1 hora (erro com mais de 24 horas). Veja as operações recusadas abaixo e o console do navegador.' })
  add({ id: 'contingencia:aparelho_sumido', area: 'contingencia', nivel: 'erro',
    titulo: 'Computador com texto clínico que não subiu e sem contato há mais de 24 horas',
    quantidade: Number(ct.sumidos ?? 0),
    detalhe: `${Number(ct.sumidos_ops ?? 0)} operação(ões) só existem nesses computadores. Peça para abrirem o med.bula neles com internet.` })
  add({ id: 'contingencia:pendencias', area: 'contingencia', nivel: Number(ct.pendencias_velhas ?? 0) > 0 ? 'aviso' : 'info',
    titulo: 'Conflitos da contingência esperando o médico ou a secretária',
    quantidade: Number(ct.pendencias ?? 0),
    detalhe: Number(ct.pendencias_velhas ?? 0) > 0 ? `${ct.pendencias_velhas} há mais de 48 horas.` : 'Aparecem para cada um em Pendências da contingência.' })
  add({ id: 'contingencia:recusadas', area: 'contingencia', nivel: Number(ct.adulteradas ?? 0) > 0 ? 'erro' : 'aviso',
    titulo: 'Operações feitas sem conexão que o servidor recusou (7 dias)',
    quantidade: Number(ct.recusadas ?? 0),
    detalhe: ct.motivos ? `Motivos: ${ct.motivos}.${Number(ct.adulteradas ?? 0) > 0 ? ' OPERACAO_ADULTERADA quer dizer conteúdo trocado depois de enviado.' : ''}` : undefined })
  add({ id: 'contingencia:desvio_relogio', area: 'contingencia', nivel: 'info',
    titulo: 'Computadores com o relógio mais de 5 minutos fora (7 dias)', quantidade: Number(ct.relogio ?? 0),
    detalhe: 'A hora gravada é corrigida pelo desvio, mas vale acertar o relógio do computador.' })
  add({ id: 'contingencia:papel', area: 'contingencia', nivel: 'info',
    titulo: 'Receitas e atestados em papel, assinados à mão, nos últimos 7 dias', quantidade: Number(ct.papel ?? 0),
    detalhe: 'Saíram sem conexão. Não têm assinatura digital nem foram enviados por WhatsApp.' })
  // IA do computador (med.bula Local, claude/medbula-local-windows.md): o que ela
  // fez sem conexão, pela trilha que sobe na operação ia.local.
  const localTotal = Number(ct.local_trechos ?? 0) + Number(ct.local_falhas ?? 0)
  const localFalhas = Number(ct.local_falhas ?? 0)
  add({ id: 'contingencia:ia_local_falhas', area: 'contingencia', nivel: localTotal >= 20 && localFalhas / localTotal > 0.2 ? 'aviso' : 'info',
    titulo: 'Trechos da escuta que a IA do computador não transcreveu (7 dias)', quantidade: localFalhas,
    detalhe: localTotal
      ? `${localFalhas} de ${localTotal} trechos. O áudio desses trechos não sai do computador; acima de 20% vale ver o computador (memória, processador) e o agente.log em %LOCALAPPDATA%\\med.bula.`
      : 'Nenhuma escuta transcrita no computador nos últimos 7 dias.' })
  add({ id: 'contingencia:ia_local_sugestoes', area: 'contingencia', nivel: 'info',
    titulo: 'Sugestões da IA do computador nos últimos 7 dias', quantidade: Number(ct.local_sugestoes ?? 0),
    detalhe: Number(ct.local_sugestoes ?? 0) ? `${ct.local_aceitas} aceitas pelo médico. Nenhuma entra sozinha no registro.` : undefined })

  const aj = await contar(
    `SELECT (SELECT count(*) FROM ajuda_artigos WHERE ativo)::int AS artigos,
            (SELECT count(*) FROM ajuda_artigos a WHERE a.ativo AND a.narracao IS NOT NULL
               AND NOT EXISTS (SELECT 1 FROM ajuda_videos v WHERE v.artigo_slug = a.slug AND v.ativo))::int AS sem_video,
            (SELECT count(*) FROM ajuda_videos v JOIN ajuda_artigos a ON a.slug = v.artigo_slug
              WHERE v.ativo AND a.ativo AND v.legenda_vtt IS NULL)::int AS sem_legenda,
            (SELECT count(*) FROM ajuda_perguntas p
              WHERE (p.situacao = 'sem_resposta' OR p.util = false OR p.escalada_em IS NOT NULL) AND p.tratada_em IS NULL)::int AS lacunas,
            (SELECT count(*) FROM ajuda_perguntas p
              WHERE (p.situacao = 'sem_resposta' OR p.util = false OR p.escalada_em IS NOT NULL) AND p.tratada_em IS NULL
                AND p.criado_em < now() - interval '7 days')::int AS lacunas_velhas,
            (SELECT count(*) FROM ajuda_perguntas WHERE situacao = 'falhou' AND criado_em > now() - interval '7 days')::int AS falhas`
  )
  add({ id: 'ajuda:sem_artigos', area: 'ajuda', nivel: 'erro', titulo: 'Central de ajuda sem nenhum artigo: o chat de ajuda não tem o que responder',
    quantidade: aj.artigos === 0 ? 1 : 0, detalhe: 'Roda no boot: node ace ajuda:importar. Veja o log do deploy.' })
  add({ id: 'ajuda:sem_video', area: 'ajuda', nivel: 'aviso', titulo: 'Artigos com roteiro de vídeo e sem o vídeo enviado', quantidade: Number(aj.sem_video ?? 0),
    detalhe: 'O vídeo vem no deploy (database/dados/ajuda/videos/<slug>.mp4 e .vtt, publicados no boot) ou pelo envio em Central de ajuda, aba Artigos e vídeos.',
    link: '/admin/ajuda?aba=artigos' })
  add({ id: 'ajuda:sem_legenda', area: 'ajuda', nivel: 'aviso', titulo: 'Vídeos da ajuda sem legenda: o suporte mostra o vídeo do começo, sem achar o passo',
    quantidade: Number(aj.sem_legenda ?? 0),
    detalhe: 'O chat usa a legenda (.vtt) para saber em que segundo cada passo aparece e para a transcrição clicável. Envie o vídeo de novo com a legenda.',
    link: '/admin/ajuda?aba=artigos' })
  const naoPublicados = await videosDaPastaNaoPublicados(app.makePath('database', 'dados', 'ajuda', 'videos')).catch(() => [] as string[])
  add({ id: 'ajuda:videos_repo', area: 'ajuda', nivel: 'aviso', titulo: 'Vídeos que vieram no deploy e não foram publicados', quantidade: naoPublicados.length,
    detalhe: naoPublicados.length
      ? `${naoPublicados.slice(0, 6).join(', ')}${naoPublicados.length > 6 ? '…' : ''}. O motivo está no log do boot (node ace ajuda:importar): artigo inexistente, arquivo que não é MP4, acima de 20 MB ou falha no S3.`
      : undefined })
  add({ id: 'ajuda:lacunas', area: 'ajuda', nivel: Number(aj.lacunas_velhas ?? 0) > 0 ? 'aviso' : 'info',
    titulo: 'Perguntas da ajuda sem resposta, que não resolveram ou foram ao suporte', quantidade: Number(aj.lacunas ?? 0),
    detalhe: Number(aj.lacunas_velhas ?? 0) > 0 ? `${aj.lacunas_velhas} esperam há mais de 7 dias. Cada uma vira artigo ou vídeo novo.` : 'Cada uma vira artigo ou vídeo novo.',
    link: '/admin/ajuda' })
  add({ id: 'ajuda:falhas', area: 'ajuda', nivel: 'info', titulo: 'Perguntas da ajuda que a IA não respondeu (7 dias): a pessoa viu só a busca',
    quantidade: Number(aj.falhas ?? 0) })

  const ordem = { erro: 0, aviso: 1, info: 2 }
  return p.sort((a, b) => ordem[a.nivel] - ordem[b.nivel])
}


const dataBr = (d: string | Date | null | undefined) => (d ? new Date(d).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '')

async function pendenciaCmed(add: (x: Pendencia) => void) {
  let ultima: any
  let ok: any
  let ativos = 0
  try {
    ultima = (await db.rawQuery(`SELECT * FROM catalogo_atualizacoes WHERE fonte = 'cmed' ORDER BY id DESC LIMIT 1`)).rows[0]
    ok = (await db.rawQuery(`SELECT * FROM catalogo_atualizacoes WHERE fonte = 'cmed' AND status = 'ok' ORDER BY id DESC LIMIT 1`)).rows[0]
    ativos = Number((await db.rawQuery(`SELECT count(*)::int AS n FROM medications WHERE origem = 'cmed' AND available`)).rows[0]?.n ?? 0)
  } catch (e: any) {
    if (e?.code === '42P01' || e?.code === '42703') return // antes da migration 0059
    throw e
  }
  const dias = (d: any) => (d ? (Date.now() - new Date(d).getTime()) / 86_400_000 : Infinity)
  const detalheComando = 'Para rodar na hora: node ace catalogo:cmed --forcar.'
  if (!ultima) {
    add({ id: 'tabelas:cmed', area: 'tabelas', nivel: 'info', titulo: 'Catálogo pela lista da CMED: a rotina diária ainda não rodou',
      quantidade: 1, detalhe: `Liga sozinha em produção (CATALOGO_CMED_AUTO). ${detalheComando}` })
    return
  }
  if (dias(ultima.criado_em) > 2) {
    add({ id: 'tabelas:cmed', area: 'tabelas', nivel: 'aviso', titulo: 'A rotina diária da lista da CMED parou',
      quantidade: 1, detalhe: `Última checagem em ${dataBr(ultima.criado_em)}. ${detalheComando}` })
    return
  }
  if (ultima.status === 'erro' && dias(ok?.criado_em) > 8) {
    add({ id: 'tabelas:cmed', area: 'tabelas', nivel: 'aviso', titulo: 'A lista da CMED não está sendo lida',
      quantidade: 1, detalhe: `${ultima.erro}. Última leitura que deu certo: ${ok ? dataBr(ok.criado_em) : 'nenhuma'}. ${detalheComando}` })
    return
  }
  if (dias(ok?.criado_em) > 45) {
    add({ id: 'tabelas:cmed', area: 'tabelas', nivel: 'aviso', titulo: 'Catálogo sem lista nova da CMED há mais de 45 dias',
      quantidade: 1, detalhe: `Lista aplicada: ${ok ? dataBr(ok.publicada_em) : 'nenhuma'}. A página da Anvisa pode ter mudado. ${detalheComando}` })
    return
  }
  add({ id: 'tabelas:cmed', area: 'tabelas', nivel: 'info', titulo: 'Itens do catálogo que vieram da lista da CMED',
    quantidade: ativos, detalhe: `Lista de ${dataBr(ok.publicada_em)}, aplicada em ${dataBr(ok.criado_em)}: ${ok.novos} novos, ${ok.desativados} saíram, ${ok.ignorados} de fora por segurança. Última checagem: ${dataBr(ultima.criado_em)}.` })
}
