import { dispararLote, importarLote, lotes, pararLote } from '#services/rede/convite_massa'
import { importarConvitesValidator } from '#validators/rede'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import type { HttpContext } from '@adonisjs/core/http'
import {
  configRedeValidator,
  conviteValidator,
  decisaoValidator,
  precoValidator,
} from '#validators/rede'
import { gravarConfiguracao, lerConfiguracao, LIMITES_REDE } from '#services/configuracoes'
import { efiConfigurada, efiEscopos, efiResumo, EfiErro } from '#services/efi/cliente'
import { mascararCpf, ROTULO_CHAVE, type TipoChave } from '#services/efi/chave_pix'
import { especialidadePorCodigo } from '#utils/especialidades_cfm'
import { cfmConfigurado } from '#services/crm/cfm_client'
import { comoAtor, iso, precosVigentes, RedeErro, responderErro } from '#services/rede/comum'
import { chavesDoMedico, pendenciasDoMedico, recebimentoDo } from '#services/rede/estado'
import { SQL_RECEBE_AGORA } from '#services/rede/ofertas'
import { TERMOS_VERSAO } from '#services/rede/termos'
import { serializarValidacao } from '#services/rede/validacao_chave'
import {
  gerarToken,
  hashToken,
  linkDoConvite,
  linkWhatsapp,
  situacaoDoConvite,
} from '#services/rede/convites'

/**
 * /admin/rede (super_admin): convites, fila de análise e decisões sobre os
 * médicos, preço por modalidade, regras de operação e a Efí.
 *
 * Toda decisão sobre o médico passa pelo gatilho da 0042 com ator = admin e
 * fica em tele_medico_eventos com o motivo.
 */

/** Rede (conferência da chave) + dinheiro da consulta (etapa 3). */
const ESCOPOS_NECESSARIOS = [
  'pix.send',
  'gn.pix.send.read',
  'cob.write',
  'cob.read',
  'pix.read',
  'pix.write',
  'webhook.write',
  'webhook.read',
  'gn.balance.read',
]

/** O banco guarda 55 + DDD + número; a tela usa DDD + número. */
const celular11 = (v: string | null) => (v && v.length === 13 && v.startsWith('55') ? v.slice(2) : v)

function especialidadeDe(m: { generalista: boolean; especialidades: any[] | null }): string | null {
  if (m.generalista) return 'Generalista'
  const lista = m.especialidades ?? []
  const e = lista.find((x: any) => x.principal) ?? lista[0]
  return e ? especialidadePorCodigo(e.codigo)?.nome ?? e.codigo : null
}

function serializarConvite(c: any, link: string | null = null) {
  const celular = celular11(c.celular)
  return {
    id: Number(c.id),
    nome: c.nome,
    crm: c.crm,
    crmUf: c.crm_uf,
    celular,
    email: c.email,
    onda: Number(c.onda),
    situacao: situacaoDoConvite(c),
    enviadoEm: iso(c.enviado_em),
    abertoEm: iso(c.aberto_em),
    expiraEm: iso(c.expira_em),
    criadoEm: iso(c.criado_em),
    userId: c.user_id ? Number(c.user_id) : null,
    medicoStatus: c.medico_status ?? null,
    link,
    whatsapp: link ? linkWhatsapp(celular, c.nome, link) : null,
  }
}

async function regrasAbertas() {
  const c = await lerConfiguracao('tele.rede')
  return { videoAberto: c.videoAberto !== false, escritaAberta: c.escritaAberta === true }
}

export default class AdminRedeController {
  /** GET /api/admin/rede: números do topo da página. */
  async resumo() {
    const porStatus = (await db.rawQuery(`SELECT status, count(*)::int AS n FROM tele_medicos GROUP BY status`)).rows
    const contagem: Record<string, number> = { cadastro: 0, em_analise: 0, ativo: 0, pausado: 0, removido: 0, convidado: 0 }
    for (const l of porStatus) contagem[l.status] = l.n
    const disponiveis = (
      // Ativos, ligados e no horário, com termos atuais e chave vigente: quem
      // pode receber oferta agora (as travas de modalidade ficam na oferta).
      await db.rawQuery(
        `SELECT count(*)::int AS n FROM tele_medicos m JOIN users u ON u.id = m.user_id
          WHERE m.status = 'ativo' AND u.is_active AND ${SQL_RECEBE_AGORA}
            AND m.termos_versao = ? AND tele_chave_vigente(m.id) IS NOT NULL`,
        [TERMOS_VERSAO]
      )
    ).rows[0].n
    const convites = (
      await db.rawQuery(
        `SELECT count(*) FILTER (WHERE user_id IS NULL AND expira_em > now())::int AS pendentes,
                count(*) FILTER (WHERE user_id IS NOT NULL)::int AS usados,
                count(*)::int AS total
           FROM tele_convites`
      )
    ).rows[0]
    return {
      data: {
        medicos: contagem,
        disponiveisAgora: disponiveis,
        convites,
        precos: await precosVigentes(),
        config: await lerConfiguracao('tele.rede'),
        efi: efiResumo(),
        termosVersao: TERMOS_VERSAO,
      },
    }
  }

  /** GET /api/admin/rede/medicos?status= */
  async medicos({ request }: HttpContext) {
    const status = String(request.input('status', '') || '')
    const r = await db.rawQuery(
      `SELECT m.*, u.full_name, u.email, u.phone, u.cpf, u.crm, u.crm_uf, u.crm_verificado_em, u.especialidades,
              u.generalista, c.plan AS clinica_plano,
              (SELECT c2.tipo FROM tele_medico_chaves c2 WHERE c2.id = tele_chave_vigente(m.id)) AS chave_tipo,
              (SELECT count(*)::int FROM tele_chave_validacoes v WHERE v.medico_id = m.id AND v.nome_confere = false) AS nomes_divergentes,
              (SELECT max(e.em) FROM tele_medico_eventos e WHERE e.medico_id = m.id) AS ultima_mudanca,
              ${SQL_RECEBE_AGORA} AS recebe_agora
         FROM tele_medicos m
         JOIN users u ON u.id = m.user_id
         LEFT JOIN clinics c ON c.id = m.clinic_id
        ${status ? 'WHERE m.status = ?' : ''}
        ORDER BY CASE m.status WHEN 'em_analise' THEN 0 WHEN 'ativo' THEN 1 WHEN 'pausado' THEN 2 WHEN 'cadastro' THEN 3 ELSE 4 END,
                 m.atualizado_em DESC NULLS LAST, m.id DESC
        LIMIT 500`,
      status ? [status] : []
    )
    return {
      data: r.rows.map((m: any) => ({
        id: Number(m.id),
        userId: Number(m.user_id),
        status: m.status,
        nome: m.full_name,
        email: m.email,
        celular: m.phone,
        crm: m.crm,
        crmUf: m.crm_uf,
        crmVerificado: !!m.crm_verificado_em,
        especialidade: especialidadeDe(m),
        plano: m.clinica_plano,
        aceitaVideo: !!m.aceita_video,
        aceitaEscrita: !!m.aceita_escrita,
        termosAtuais: m.termos_versao === TERMOS_VERSAO,
        chaveVigente: m.chave_tipo ? ROTULO_CHAVE[m.chave_tipo as TipoChave] : null,
        nomeDivergente: m.nomes_divergentes > 0,
        disponivel: m.status === 'ativo' && m.recebe_agora === true,
        recebe: { ligado: !!m.recebe_ofertas, modo: m.recebe_modo, desligadoMotivo: m.recebe_desligado_motivo ?? null },
        pausaOrigem: m.pausa_origem,
        ultimaMudanca: iso(m.ultima_mudanca),
        criadoEm: iso(m.criado_em),
      })),
    }
  }

  /** GET /api/admin/rede/medicos/:id */
  async medico({ params, response }: HttpContext) {
    const m = (
      await db.rawQuery(
        `SELECT m.*, u.full_name, u.email, u.phone, u.cpf, u.crm, u.crm_uf, u.crm_verificado_em, u.crm_verificacao_fonte,
                u.crm_verificacao_obs, u.especialidades, u.generalista, u.is_active, c.plan AS clinica_plano, c.name AS clinica_nome
           FROM tele_medicos m JOIN users u ON u.id = m.user_id LEFT JOIN clinics c ON c.id = m.clinic_id
          WHERE m.id = ?`,
        [Number(params.id)]
      )
    ).rows[0]
    if (!m) return response.notFound({ error: 'Médico não encontrado na rede.' })

    const todas = (
      await db.rawQuery(`SELECT * FROM tele_medico_chaves WHERE medico_id = ? ORDER BY id DESC LIMIT 20`, [m.id])
    ).rows
    const validacoes = (
      await db.rawQuery(`SELECT * FROM tele_chave_validacoes WHERE medico_id = ? ORDER BY id DESC LIMIT 20`, [m.id])
    ).rows
    const eventos = (
      await db.rawQuery(
        `SELECT e.*, u.full_name AS ator_nome FROM tele_medico_eventos e
           LEFT JOIN users u ON u.id = e.ator_id AND e.ator_tipo IN ('admin', 'medico')
          WHERE e.medico_id = ? ORDER BY e.id DESC LIMIT 50`,
        [m.id]
      )
    ).rows
    const convite = m.convite_id
      ? (await db.rawQuery(`SELECT * FROM tele_convites WHERE id = ?`, [m.convite_id])).rows[0]
      : null
    const chaves = await chavesDoMedico(Number(m.id))
    const usouVidaas = !!(await db.rawQuery(`SELECT 1 FROM signature_log WHERE user_id = ? LIMIT 1`, [m.user_id])).rows[0]

    return {
      data: {
        id: Number(m.id),
        userId: Number(m.user_id),
        status: m.status,
        nome: m.full_name,
        email: m.email,
        celular: m.phone,
        cpfMascarado: mascararCpf(m.cpf) || null,
        crm: m.crm,
        crmUf: m.crm_uf,
        crmVerificado: !!m.crm_verificado_em,
        crmVerificadoEm: iso(m.crm_verificado_em),
        crmVerificacaoFonte: m.crm_verificacao_fonte,
        crmVerificacaoObs: m.crm_verificacao_obs,
        cfmConfigurado: cfmConfigurado(),
        usuarioAtivo: !!m.is_active,
        especialidades: (m.especialidades ?? []).map((e: any) => ({
          codigo: e.codigo,
          principal: !!e.principal,
          rqe: e.rqe ?? null,
          nome: especialidadePorCodigo(e.codigo)?.nome ?? e.codigo,
        })),
        generalista: !!m.generalista,
        plano: m.clinica_plano,
        clinicaNome: m.clinica_nome,
        aceitaVideo: !!m.aceita_video,
        aceitaEscrita: !!m.aceita_escrita,
        termosVersao: m.termos_versao,
        termosAtuais: m.termos_versao === TERMOS_VERSAO,
        termosAceitosEm: iso(m.termos_aceitos_em),
        aprovadoEm: iso(m.aprovado_em),
        pausaOrigem: m.pausa_origem,
        pausaMotivo: m.pausa_motivo,
        removidoMotivo: m.removido_motivo,
        recebimento: await recebimentoDo(m, !!chaves.vigente, await regrasAbertas(), !!m.is_active),
        presencaEm: iso(m.presenca_em),
        usouVidaas,
        pendencias: pendenciasDoMedico(m, m, !!chaves.vigente),
        chaves,
        historicoChaves: todas.map((c: any) => ({
          id: Number(c.id),
          tipo: ROTULO_CHAVE[c.tipo as TipoChave],
          chave: c.chave,
          validadaEm: iso(c.validada_em),
          vigenteDesde: iso(c.vigente_desde),
          substituidaEm: iso(c.substituida_em),
          titularDoc: c.titular_doc_mascarado,
        })),
        validacoes: validacoes.map((v: any) => ({ ...serializarValidacao(v), idEnvio: v.id_envio, e2e: v.e2e })),
        eventos: eventos.map((e: any) => ({
          id: Number(e.id),
          de: e.de,
          para: e.para,
          atorTipo: e.ator_tipo,
          atorNome: e.ator_nome ?? null,
          motivo: e.motivo,
          em: iso(e.em),
        })),
        convite: convite ? serializarConvite(convite) : null,
        criadoEm: iso(m.criado_em),
      },
    }
  }

  /** POST /api/admin/rede/medicos/:id/decisao { acao, motivo } */
  async decidir(ctx: HttpContext) {
    const { params, request, auth } = ctx
    const admin = auth.getUserOrFail()
    const { acao, motivo } = await request.validateUsing(decisaoValidator)
    const PARA: Record<typeof acao, string> = {
      aprovar: 'ativo',
      devolver: 'cadastro',
      pausar: 'pausado',
      reativar: 'ativo',
      remover: 'removido',
      reanalisar: 'em_analise',
    }
    try {
      if (['devolver', 'pausar', 'remover'].includes(acao) && (!motivo || motivo.length < 5)) {
        throw new RedeErro(422, 'Escreva o motivo (o médico vê o motivo da devolução e da pausa).')
      }
      await db.transaction(async (trx) => {
        const m = (await trx.rawQuery(`SELECT * FROM tele_medicos WHERE id = ? FOR UPDATE`, [Number(params.id)])).rows[0]
        if (!m) throw new RedeErro(404, 'Médico não encontrado na rede.')
        if (acao === 'aprovar') {
          if (m.status !== 'em_analise') throw new RedeErro(409, 'Só cadastro em análise é aprovado.')
          if (m.termos_versao !== TERMOS_VERSAO) {
            throw new RedeErro(409, 'O médico aceitou uma versão antiga dos termos. Devolva para ele aceitar a atual.')
          }
          const crm = (await trx.rawQuery(`SELECT crm_verificado_em FROM users WHERE id = ?`, [m.user_id])).rows[0]
          if (!crm?.crm_verificado_em) throw new RedeErro(409, 'Verifique o CRM antes de aprovar (botão "Verificar CRM").', 'CRM_NAO_VERIFICADO')
        }
        if (acao === 'reativar' && m.status !== 'pausado') throw new RedeErro(409, 'Só médico pausado é reativado.')
        if (acao === 'reanalisar' && m.status !== 'removido') throw new RedeErro(409, 'Só médico removido volta para análise.')
        await comoAtor(trx, 'admin', admin.id, motivo ?? null)
        if (acao === 'aprovar') {
          await trx.rawQuery(`UPDATE tele_medicos SET status = 'ativo', aprovado_em = now(), aprovado_por = ? WHERE id = ?`, [admin.id, m.id])
        } else {
          await trx.rawQuery(`UPDATE tele_medicos SET status = ? WHERE id = ?`, [PARA[acao], m.id])
        }
      })
      return this.medico(ctx)
    } catch (e) {
      return responderErro(ctx, e)
    }
  }

  // ------------------------------------------------------------ convites

  /** GET /api/admin/rede/convites */
  async convites() {
    const r = await db.rawQuery(
      `SELECT c.*, m.status AS medico_status
         FROM tele_convites c LEFT JOIN tele_medicos m ON m.user_id = c.user_id
        ORDER BY c.id DESC LIMIT 500`
    )
    return { data: r.rows.map((c: any) => serializarConvite(c)) }
  }

  /** POST /api/admin/rede/convites (o link aparece só nesta resposta) */
  async convidar(ctx: HttpContext) {
    const { request, auth, response } = ctx
    const admin = auth.getUserOrFail()
    const d = await request.validateUsing(conviteValidator)
    try {
      if (!d.crm || !d.crmUf) throw new RedeErro(422, 'Informe o CRM e a UF.')
      if (d.celular && d.celular.length !== 11) throw new RedeErro(422, 'Use o celular com DDD e o 9.')
      const aberto = (
        await db.rawQuery(
          `SELECT id FROM tele_convites WHERE crm = ? AND crm_uf = ? AND user_id IS NULL AND expira_em > now() LIMIT 1`,
          [d.crm, d.crmUf]
        )
      ).rows[0]
      if (aberto) throw new RedeErro(409, 'Já existe um convite aberto para este CRM. Use "Novo link" nele.', 'CONVITE_ABERTO')
      const token = gerarToken()
      const c = (
        await db.rawQuery(
          `INSERT INTO tele_convites (token_hash, nome, crm, crm_uf, celular, email, onda, canal, enviado_em, expira_em, criado_por)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'pessoal', now(), ?, ?) RETURNING *`,
          [
            hashToken(token),
            d.nome,
            d.crm,
            d.crmUf,
            d.celular ? `55${d.celular}` : null,
            d.email ?? null,
            d.onda ?? 0,
            DateTime.now().plus({ days: d.validadeDias ?? 14 }).toSQL(),
            admin.id,
          ]
        )
      ).rows[0]
      return response.created({ data: serializarConvite(c, linkDoConvite(token)) })
    } catch (e) {
      return responderErro(ctx, e)
    }
  }

  /** POST /api/admin/rede/convites/importar { csv, validadeDias? }: lista do bula vira um lote. */
  async importarConvites(ctx: HttpContext) {
    const d = await ctx.request.validateUsing(importarConvitesValidator)
    try {
      return { data: await importarLote(ctx.auth.getUserOrFail().id, d.csv, d.validadeDias ?? 30) }
    } catch (e) {
      return responderErro(ctx, e)
    }
  }

  /** GET /api/admin/rede/convites/lotes: números de cada lote (sem nome nem telefone). */
  async lotesDeConvite() {
    return { data: await lotes() }
  }

  /** POST /api/admin/rede/convites/lotes/:lote/disparar */
  async dispararConvites(ctx: HttpContext) {
    try {
      return { data: await dispararLote(ctx.auth.getUserOrFail().id, Number(ctx.params.lote) || 0) }
    } catch (e) {
      return responderErro(ctx, e)
    }
  }

  /** POST /api/admin/rede/convites/lotes/:lote/parar */
  async pararConvites(ctx: HttpContext) {
    return { data: pararLote(Number(ctx.params.lote) || 0) }
  }

  /** POST /api/admin/rede/convites/:id/link (troca o token: o link anterior para de valer) */
  async novoLink(ctx: HttpContext) {
    const { params, request } = ctx
    try {
      const token = gerarToken()
      const dias = Math.min(60, Math.max(1, Number(request.input('validadeDias', 14)) || 14))
      const c = (
        await db.rawQuery(
          `UPDATE tele_convites SET token_hash = ?, expira_em = ?, enviado_em = now()
            WHERE id = ? AND user_id IS NULL RETURNING *`,
          [hashToken(token), DateTime.now().plus({ days: dias }).toSQL(), Number(params.id)]
        )
      ).rows[0]
      if (!c) throw new RedeErro(409, 'Convite já usado (ou não existe): não precisa de link novo.')
      return { data: serializarConvite(c, linkDoConvite(token)) }
    } catch (e) {
      return responderErro(ctx, e)
    }
  }

  // --------------------------------------------------------------- preços

  /** GET /api/admin/rede/precos */
  async precos() {
    const historico = (
      await db.rawQuery(
        `SELECT p.*, u.full_name AS criado_por_nome FROM tele_precos p LEFT JOIN users u ON u.id = p.criado_por
          ORDER BY p.vigente_desde DESC, p.id DESC LIMIT 50`
      )
    ).rows
    return {
      data: {
        vigentes: await precosVigentes(),
        historico: historico.map((p: any) => ({
          id: Number(p.id),
          modalidade: p.modalidade,
          honorarioCentavos: Number(p.honorario_centavos),
          taxaCentavos: Number(p.taxa_centavos),
          totalCentavos: Number(p.honorario_centavos) + Number(p.taxa_centavos),
          vigenteDesde: iso(p.vigente_desde),
          criadoEm: iso(p.criado_em),
          criadoPor: p.criado_por_nome,
          futuro: new Date(p.vigente_desde).getTime() > Date.now(),
        })),
      },
    }
  }

  /** POST /api/admin/rede/precos (preço é só linha nova; vale para pedidos novos) */
  async novoPreco(ctx: HttpContext) {
    const { request, auth, response } = ctx
    const d = await request.validateUsing(precoValidator)
    try {
      const quando = d.vigenteDesde ? DateTime.fromJSDate(d.vigenteDesde) : DateTime.now()
      if (quando < DateTime.now().minus({ minutes: 1 })) throw new RedeErro(422, 'O preço novo não pode valer para trás.')
      await db.rawQuery(
        `INSERT INTO tele_precos (modalidade, honorario_centavos, taxa_centavos, vigente_desde, criado_por) VALUES (?, ?, ?, ?, ?)`,
        [d.modalidade, d.honorarioCentavos, d.taxaCentavos, quando.toSQL(), auth.getUserOrFail().id]
      )
      return response.created(await this.precos())
    } catch (e) {
      return responderErro(ctx, e)
    }
  }

  // -------------------------------------------------------------- regras

  /** GET /api/admin/rede/config */
  async config() {
    return { data: { config: await lerConfiguracao('tele.rede'), limites: LIMITES_REDE } }
  }

  /** PATCH /api/admin/rede/config */
  async salvarConfig(ctx: HttpContext) {
    const { request, auth } = ctx
    const d = await request.validateUsing(configRedeValidator)
    try {
      for (const [k, [min, max]] of Object.entries(LIMITES_REDE)) {
        const v = (d as any)[k]
        if (v !== undefined && (v < min || v > max)) throw new RedeErro(422, `Valor fora do limite (${min} a ${max}).`, 'FORA_DO_LIMITE', { campo: k })
      }
      if (d.pixValidacaoAtiva && !efiConfigurada()) {
        throw new RedeErro(409, 'A Efí não está configurada neste servidor: a conferência por Pix não liga sem ela.', 'EFI_NAO_CONFIGURADA')
      }
      const config = await gravarConfiguracao('tele.rede', d as any, auth.getUserOrFail().id)
      return { data: { config, limites: LIMITES_REDE } }
    } catch (e) {
      return responderErro(ctx, e)
    }
  }

  /** GET /api/admin/rede/efi?testar=1 (com testar: pede token novo e lê os escopos) */
  async efi({ request }: HttpContext) {
    const resumo = efiResumo()
    if (!request.input('testar') || !resumo.configurada) return { data: { ...resumo, teste: null } }
    try {
      const escopos = await efiEscopos(true)
      const faltam = escopos ? ESCOPOS_NECESSARIOS.filter((e) => !escopos.includes(e)) : ESCOPOS_NECESSARIOS
      return {
        data: {
          ...resumo,
          teste: {
            ok: !!escopos && faltam.length === 0,
            escopos,
            faltam,
            mensagem: !escopos
              ? 'A Efí autenticou, mas não informou os escopos do token.'
              : faltam.length
                ? `Marque na aplicação da Efí: ${faltam.join(', ')}.`
                : 'Autenticou e tem os escopos de envio e consulta.',
          },
        },
      }
    } catch (e: any) {
      return {
        data: {
          ...resumo,
          teste: {
            ok: false,
            escopos: null,
            faltam: ESCOPOS_NECESSARIOS,
            mensagem: e instanceof EfiErro ? e.message : `Não foi possível falar com a Efí: ${String(e?.message ?? e).slice(0, 200)}`,
          },
        },
      }
    }
  }
}
