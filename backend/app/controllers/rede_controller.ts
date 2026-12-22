import db from '@adonisjs/lucid/services/db'
import type { HttpContext } from '@adonisjs/core/http'
import {
  chaveValidator,
  entrarValidator,
  modalidadesValidator,
  areasValidator,
  pausaValidator,
  recebimentoValidator,
  termosValidator,
} from '#validators/rede'
import { lerConfiguracao } from '#services/configuracoes'
import { ChaveInvalida, mascararChave, normalizarChave } from '#services/efi/chave_pix'
import { comoAtor, RedeErro, responderErro } from '#services/rede/comum'
import { estadoDoMedico, chavesDoMedico, pendenciasDoMedico } from '#services/rede/estado'
import { hashToken, situacaoDoConvite, tokenComFormato } from '#services/rede/convites'
import { TERMOS_VERSAO } from '#services/rede/termos'
import { type Faixa, fusoValido, HorarioInvalido, normalizarFaixas } from '#services/rede/horarios'
import {
  conferirValidacao,
  iniciarValidacao,
  PENDENTES,
  serializarValidacao,
} from '#services/rede/validacao_chave'
import { somenteDigitos } from '#utils/documentos'
import { especialidadePorCodigo } from '#utils/especialidades_cfm'

/** Chaves novas por médico em 24 h (o que custa é a conferência, limitada à parte). */
const CHAVES_POR_DIA = 10

/**
 * "Pacientes do bula": a entrada do médico na rede, pelo painel dele.
 * Só médico (rota com role doctor). O médico avulso (plano portal) e o
 * assinante do Consultório usam a mesma tela.
 */
export default class RedeController {
  private async medicoDe(userId: number, trx: any = db, travar = false) {
    const r = await trx.rawQuery(`SELECT * FROM tele_medicos WHERE user_id = ?${travar ? ' FOR UPDATE' : ''}`, [userId])
    const m = r.rows[0]
    if (!m) throw new RedeErro(404, 'Você ainda não entrou na rede. Toque em "Quero participar".', 'FORA_DA_REDE')
    return m
  }

  /** GET /api/rede/eu */
  async eu({ auth }: HttpContext) {
    const user = auth.getUserOrFail()
    // A tela aberta conta como presença (o pedido sob demanda vem na etapa 4).
    await db.rawQuery(`UPDATE tele_medicos SET presenca_em = now() WHERE user_id = ? AND status = 'ativo'`, [user.id])
    return { data: await estadoDoMedico(user.id) }
  }

  /**
   * GET /api/rede/recebimentos: o que o médico tem a receber e o que já
   * recebeu (crédito por pedido e envios de Pix). Sem dado clínico.
   */
  async recebimentos({ auth }: HttpContext) {
    const user = auth.getUserOrFail()
    const m = (await db.rawQuery(`SELECT id, modo_repasse FROM tele_medicos WHERE user_id = ?`, [user.id])).rows[0]
    if (!m) return { data: null }
    const rede = await lerConfiguracao('tele.rede')
    const tot = (
      await db.rawQuery(
        `SELECT coalesce(sum(valor_centavos) FILTER (WHERE status = 'previsto'), 0) AS retido,
                coalesce(sum(valor_centavos) FILTER (WHERE status IN ('liberado', 'em_pagamento')), 0) AS a_receber,
                coalesce(sum(valor_centavos) FILTER (WHERE status = 'pago'
                  AND date_trunc('month', pago_em AT TIME ZONE 'America/Sao_Paulo') = date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo')), 0) AS pago_mes
           FROM tele_repasses WHERE medico_id = ?`,
        [m.id]
      )
    ).rows[0]
    const ajustes = (
      await db.rawQuery(`SELECT coalesce(sum(valor_centavos), 0) AS s FROM tele_ajustes WHERE medico_id = ? AND status IN ('pendente', 'em_pagamento') AND NOT teste`, [m.id])
    ).rows[0]
    const creditos = (
      await db.rawQuery(
        `SELECT r.id, r.valor_centavos, r.status, r.criado_em, r.liberado_em, r.pago_em, p.codigo, p.modalidade
           FROM tele_repasses r JOIN tele_pedidos p ON p.id = r.pedido_id
          WHERE r.medico_id = ? ORDER BY r.id DESC LIMIT 50`,
        [m.id]
      )
    ).rows
    const envios = (
      await db.rawQuery(
        `SELECT id, valor_centavos, status, chave_tipo, chave, e2e, criado_em, concluido_em
           FROM tele_pagamentos WHERE medico_id = ? ORDER BY id DESC LIMIT 20`,
        [m.id]
      )
    ).rows
    const iso = (v: any) => (v ? new Date(v).toISOString() : null)
    return {
      data: {
        modo: m.modo_repasse ?? rede.modoRepassePadrao,
        retidoCentavos: Number(tot.retido),
        aReceberCentavos: Number(tot.a_receber) + Number(ajustes.s),
        pagoMesCentavos: Number(tot.pago_mes),
        creditos: creditos.map((c: any) => ({
          id: Number(c.id),
          pedido: c.codigo,
          modalidade: c.modalidade,
          valorCentavos: Number(c.valor_centavos),
          status: c.status,
          criadoEm: iso(c.criado_em),
          liberadoEm: iso(c.liberado_em),
          pagoEm: iso(c.pago_em),
        })),
        envios: envios.map((e: any) => ({
          id: Number(e.id),
          valorCentavos: Number(e.valor_centavos),
          status: e.status,
          chave: mascararChave(e.chave_tipo, e.chave),
          e2e: e.e2e ?? null,
          criadoEm: iso(e.criado_em),
          concluidoEm: iso(e.concluido_em),
        })),
      },
    }
  }

  /** POST /api/rede/entrar { convite? } */
  async entrar(ctx: HttpContext) {
    const { auth, request } = ctx
    const user = auth.getUserOrFail()
    const { convite } = await request.validateUsing(entrarValidator)
    try {
      await db.transaction(async (trx) => {
        const ja = (await trx.rawQuery(`SELECT id FROM tele_medicos WHERE user_id = ?`, [user.id])).rows[0]
        if (ja) throw new RedeErro(409, 'Você já está na rede.', 'JA_NA_REDE')
        const plano = user.clinicId
          ? (await trx.rawQuery(`SELECT plan FROM clinics WHERE id = ?`, [user.clinicId])).rows[0]?.plan
          : null
        if (plano !== 'consultorio' && plano !== 'portal') {
          throw new RedeErro(403, 'No plano Clínica, a entrada na rede é combinada com o suporte do med.bula.', 'PLANO_CLINICA')
        }
        // O assinante entra com ou sem convite. O convite só fica ligado a ele
        // quando é dele (mesmo CRM) e ainda vale; senão é ignorado, para não
        // gastar o convite de outro médico com um link repassado.
        let conviteId: number | null = null
        if (convite && tokenComFormato(convite)) {
          const c = (await trx.rawQuery(`SELECT * FROM tele_convites WHERE token_hash = ? FOR UPDATE`, [hashToken(convite)])).rows[0]
          const mesmoCrm =
            !!c &&
            String(c.crm).replace(/\D+/g, '') === String(user.crm ?? '').replace(/\D+/g, '') &&
            c.crm_uf === user.crmUf
          if (c && mesmoCrm && situacaoDoConvite(c) === 'pendente') {
            conviteId = c.id
            await trx.rawQuery(`UPDATE tele_convites SET user_id = ?, aberto_em = COALESCE(aberto_em, now()) WHERE id = ?`, [user.id, c.id])
          }
        }
        await comoAtor(trx, 'medico', user.id)
        await trx.rawQuery(
          `INSERT INTO tele_medicos (user_id, clinic_id, convite_id, status) VALUES (?, ?, ?, 'cadastro')`,
          [user.id, user.clinicId!, conviteId as any]
        )
      })
      return { data: await estadoDoMedico(user.id) }
    } catch (e) {
      return responderErro(ctx, e)
    }
  }

  /** POST /api/rede/termos { versao } */
  async termos(ctx: HttpContext) {
    const { auth, request } = ctx
    const user = auth.getUserOrFail()
    const { versao } = await request.validateUsing(termosValidator)
    try {
      if (versao !== TERMOS_VERSAO) {
        throw new RedeErro(409, 'Os termos mudaram enquanto a página estava aberta. Recarregue e leia de novo.', 'TERMOS_DESATUALIZADOS')
      }
      await db.transaction(async (trx) => {
        const m = await this.medicoDe(user.id, trx, true)
        if (m.status === 'removido') throw new RedeErro(409, 'A sua participação foi encerrada.')
        await comoAtor(trx, 'medico', user.id)
        await trx.rawQuery(`UPDATE tele_medicos SET termos_versao = ?, termos_aceitos_em = now() WHERE id = ?`, [versao, m.id])
      })
      return { data: await estadoDoMedico(user.id) }
    } catch (e) {
      return responderErro(ctx, e)
    }
  }

  /** PATCH /api/rede/modalidades { aceitaVideo, aceitaEscrita } */
  async modalidades(ctx: HttpContext) {
    const { auth, request } = ctx
    const user = auth.getUserOrFail()
    const d = await request.validateUsing(modalidadesValidator)
    try {
      await db.transaction(async (trx) => {
        const m = await this.medicoDe(user.id, trx, true)
        if (m.status === 'removido') throw new RedeErro(409, 'A sua participação foi encerrada.')
        if ((m.status === 'ativo' || m.status === 'em_analise') && !d.aceitaVideo && !d.aceitaEscrita) {
          throw new RedeErro(422, 'Mantenha ao menos um jeito de atender. Para parar de receber pedidos, use "Pausar".')
        }
        await comoAtor(trx, 'medico', user.id)
        await trx.rawQuery(`UPDATE tele_medicos SET aceita_video = ?, aceita_escrita = ? WHERE id = ?`, [
          d.aceitaVideo,
          d.aceitaEscrita,
          m.id,
        ])
      })
      return { data: await estadoDoMedico(user.id) }
    } catch (e) {
      return responderErro(ctx, e)
    }
  }

  /** PATCH /api/rede/areas { areas: string[], atendeGeral } */
  async areas(ctx: HttpContext) {
    const { auth, request } = ctx
    const user = auth.getUserOrFail()
    const d = await request.validateUsing(areasValidator)
    try {
      const areas = [...new Set(d.areas)]
      const invalida = areas.find((c) => !especialidadePorCodigo(c))
      if (invalida) throw new RedeErro(422, 'Área desconhecida.', 'AREA_INVALIDA')
      if (!areas.length && !d.atendeGeral) {
        throw new RedeErro(422, 'Marque ao menos uma área ou "Clínica geral". Para parar de receber pedidos, use "Pausar".', 'SEM_AREA')
      }
      await db.transaction(async (trx) => {
        const m = await this.medicoDe(user.id, trx, true)
        if (m.status === 'removido') throw new RedeErro(409, 'A sua participação foi encerrada.')
        await comoAtor(trx, 'medico', user.id)
        await trx.rawQuery(`UPDATE tele_medicos SET atende_especialidades = ?::jsonb, atende_geral = ? WHERE id = ?`, [
          JSON.stringify(areas),
          d.atendeGeral,
          m.id,
        ])
      })
      return { data: await estadoDoMedico(user.id) }
    } catch (e) {
      return responderErro(ctx, e)
    }
  }

  /** POST /api/rede/chaves { tipo, chave } */
  async chaveCriar(ctx: HttpContext) {
    const { auth, request } = ctx
    const user = auth.getUserOrFail()
    const d = await request.validateUsing(chaveValidator)
    try {
      const cpf = somenteDigitos(user.cpf)
      let n: { tipo: string; chave: string }
      try {
        n = normalizarChave(d.tipo, d.chave, cpf || null)
      } catch (e) {
        if (e instanceof ChaveInvalida) throw new RedeErro(422, e.message, 'CHAVE_INVALIDA')
        throw e
      }
      if (n.tipo === 'cnpj') {
        throw new RedeErro(422, 'Chave CNPJ ainda não é aceita: cadastre uma chave no seu CPF (CPF, e-mail, celular ou aleatória).', 'CHAVE_CNPJ')
      }
      if (n.tipo === 'cpf' && n.chave !== cpf) {
        throw new RedeErro(422, cpf ? 'Essa chave é um CPF diferente do seu.' : 'Cadastre o seu CPF em Configurações antes.', 'CHAVE_OUTRO_CPF')
      }

      await db.transaction(async (trx) => {
        const m = await this.medicoDe(user.id, trx, true)
        if (m.status === 'removido') throw new RedeErro(409, 'A sua participação foi encerrada.')
        const hoje = (
          await trx.rawQuery(`SELECT count(*)::int AS n FROM tele_medico_chaves WHERE medico_id = ? AND criado_em > now() - interval '24 hours'`, [m.id])
        ).rows[0].n
        if (hoje >= CHAVES_POR_DIA) throw new RedeErro(429, 'Muitas chaves cadastradas hoje. Tente de novo amanhã.', 'LIMITE_CHAVES')

        const pendente = (
          await trx.rawQuery(
            `SELECT c.id,
                    (SELECT v.status FROM tele_chave_validacoes v WHERE v.chave_id = c.id ORDER BY v.id DESC LIMIT 1) AS ultima
               FROM tele_medico_chaves c
              WHERE c.medico_id = ? AND c.validada_em IS NULL AND c.substituida_em IS NULL
              FOR UPDATE OF c`,
            [m.id]
          )
        ).rows[0]
        if (pendente && (PENDENTES as readonly string[]).includes(pendente.ultima)) {
          throw new RedeErro(409, 'A conferência da chave anterior ainda está em andamento. Aguarde o resultado.', 'VALIDACAO_EM_ANDAMENTO')
        }
        if (pendente) await trx.rawQuery(`UPDATE tele_medico_chaves SET substituida_em = now() WHERE id = ?`, [pendente.id])

        const igual = (await chavesDoMedico(m.id)).vigente
        if (igual && igual.chave === n.chave) throw new RedeErro(409, 'Esta já é a chave que recebe os seus pagamentos.', 'CHAVE_IGUAL')

        await trx.rawQuery(`INSERT INTO tele_medico_chaves (medico_id, chave, tipo, criado_por) VALUES (?, ?, ?, ?)`, [
          m.id,
          n.chave,
          n.tipo,
          user.id,
        ])
      })
      return { data: await estadoDoMedico(user.id) }
    } catch (e) {
      return responderErro(ctx, e)
    }
  }

  /** POST /api/rede/chaves/:id/validar */
  async chaveValidar(ctx: HttpContext) {
    const { auth, params } = ctx
    const user = auth.getUserOrFail()
    try {
      const m = await this.medicoDe(user.id)
      if (m.status === 'removido') throw new RedeErro(409, 'A sua participação foi encerrada.')
      const v = await iniciarValidacao(Number(m.id), Number(params.id))
      return { data: { validacao: v, estado: await estadoDoMedico(user.id) } }
    } catch (e) {
      return responderErro(ctx, e)
    }
  }

  /** GET /api/rede/validacoes/:id (a tela consulta enquanto o Pix anda) */
  async validacao(ctx: HttpContext) {
    const { auth, params } = ctx
    const user = auth.getUserOrFail()
    try {
      const m = await this.medicoDe(user.id)
      const v = await db.from('tele_chave_validacoes').where('id', Number(params.id)).where('medico_id', m.id).first()
      if (!v) throw new RedeErro(404, 'Conferência não encontrada.')
      let atual = serializarValidacao(v)
      const ultimaConsulta = v.ultima_consulta_em ? new Date(v.ultima_consulta_em).getTime() : 0
      if ((PENDENTES as readonly string[]).includes(v.status) && Date.now() - ultimaConsulta > 3000) {
        atual = await conferirValidacao(Number(v.id))
      }
      const terminou = !(PENDENTES as readonly string[]).includes(atual.status)
      return { data: { validacao: atual, estado: terminou ? await estadoDoMedico(user.id) : null } }
    } catch (e) {
      return responderErro(ctx, e)
    }
  }

  /** DELETE /api/rede/chaves/:id (descarta a pendente ou cancela a troca que espera 24 h) */
  async chaveDescartar(ctx: HttpContext) {
    const { auth, params } = ctx
    const user = auth.getUserOrFail()
    try {
      await db.transaction(async (trx) => {
        const m = await this.medicoDe(user.id, trx, true)
        const c = (
          await trx.rawQuery(`SELECT * FROM tele_medico_chaves WHERE id = ? AND medico_id = ? FOR UPDATE`, [Number(params.id), m.id])
        ).rows[0]
        if (!c || c.substituida_em) throw new RedeErro(404, 'Chave não encontrada.')
        const ultima = (
          await trx.rawQuery(`SELECT status FROM tele_chave_validacoes WHERE chave_id = ? ORDER BY id DESC LIMIT 1`, [c.id])
        ).rows[0]
        if (ultima && (PENDENTES as readonly string[]).includes(ultima.status)) {
          throw new RedeErro(409, 'A conferência desta chave está em andamento. Aguarde o resultado.', 'VALIDACAO_EM_ANDAMENTO')
        }
        const vigenteId = (await trx.rawQuery(`SELECT tele_chave_vigente(?) AS id`, [m.id])).rows[0].id
        if (vigenteId && Number(vigenteId) === Number(c.id)) {
          throw new RedeErro(409, 'Esta é a chave que recebe os seus pagamentos. Para trocar, cadastre a nova: esta vale até a nova entrar.', 'CHAVE_VIGENTE')
        }
        await trx.rawQuery(`UPDATE tele_medico_chaves SET substituida_em = now() WHERE id = ?`, [c.id])
      })
      return { data: await estadoDoMedico(user.id) }
    } catch (e) {
      return responderErro(ctx, e)
    }
  }

  /** POST /api/rede/analise */
  async enviarAnalise(ctx: HttpContext) {
    const { auth } = ctx
    const user = auth.getUserOrFail()
    try {
      await db.transaction(async (trx) => {
        const m = await this.medicoDe(user.id, trx, true)
        if (m.status !== 'cadastro') throw new RedeErro(409, 'O seu cadastro já foi enviado.', 'JA_ENVIADO')
        const u = (await trx.rawQuery(`SELECT cpf, especialidades, generalista FROM users WHERE id = ?`, [user.id])).rows[0]
        const vigente = (await trx.rawQuery(`SELECT tele_chave_vigente(?) AS id`, [m.id])).rows[0].id
        const faltam = pendenciasDoMedico(u, m, !!vigente)
        if (faltam.length) {
          throw new RedeErro(422, `Falta: ${faltam.map((p) => p.texto.replace(/\.$/, '').toLowerCase()).join('; ')}.`, 'PENDENCIAS', {
            pendencias: faltam,
          })
        }
        await comoAtor(trx, 'medico', user.id)
        await trx.rawQuery(`UPDATE tele_medicos SET status = 'em_analise' WHERE id = ?`, [m.id])
      })
      return { data: await estadoDoMedico(user.id) }
    } catch (e) {
      return responderErro(ctx, e)
    }
  }

  /**
   * PUT /api/rede/recebimento { ligado?, modo?, horarios?, fuso? }
   * Liga e desliga o recebimento de pedidos e escolhe entre o dia todo e as
   * faixas da semana. Vale em qualquer fase (dá para deixar pronto antes da
   * aprovação); a oferta só sai com a participação ativa.
   */
  async recebimento(ctx: HttpContext) {
    const { auth, request } = ctx
    const user = auth.getUserOrFail()
    const d = await request.validateUsing(recebimentoValidator)
    try {
      await db.transaction(async (trx) => {
        const m = await this.medicoDe(user.id, trx, true)
        if (m.status === 'removido') throw new RedeErro(409, 'Sua participação na rede foi encerrada.', 'REMOVIDO')
        let faixas: Faixa[] | null = Array.isArray(m.recebe_horarios) && m.recebe_horarios.length ? m.recebe_horarios : null
        if (d.horarios !== undefined) {
          try {
            const n = normalizarFaixas(d.horarios)
            faixas = n.length ? n : null
          } catch (e) {
            if (e instanceof HorarioInvalido) throw new RedeErro(422, e.message, 'HORARIO_INVALIDO')
            throw e
          }
        }
        const modo = d.modo ?? m.recebe_modo
        if (modo === 'horarios' && !faixas) {
          throw new RedeErro(422, 'Marque pelo menos um horário na semana.', 'SEM_HORARIOS')
        }
        let fuso = m.recebe_fuso
        if (d.fuso !== undefined) {
          if (!fusoValido(d.fuso)) throw new RedeErro(422, 'Fuso horário não aceito.', 'FUSO')
          fuso = d.fuso
        }
        const ligado = d.ligado ?? !!m.recebe_ofertas
        // Desligar grava quando e por quê; desligar o que já estava desligado
        // mantém o motivo de antes (ex.: "não entrou no vídeo").
        await trx.rawQuery(
          `UPDATE tele_medicos
              SET recebe_desligado_em = CASE WHEN ? THEN NULL WHEN recebe_ofertas THEN now() ELSE recebe_desligado_em END,
                  recebe_desligado_motivo = CASE WHEN ? THEN NULL WHEN recebe_ofertas THEN 'medico' ELSE recebe_desligado_motivo END,
                  recebe_ofertas = ?, recebe_modo = ?, recebe_horarios = ?::jsonb, recebe_fuso = ?,
                  recebe_mudou_em = now(), presenca_em = now()
            WHERE id = ?`,
          [ligado, ligado, ligado, modo, faixas ? JSON.stringify(faixas) : null, fuso, m.id]
        )
      })
      return { data: await estadoDoMedico(user.id) }
    } catch (e) {
      return responderErro(ctx, e)
    }
  }

  /** POST /api/rede/pausa { motivo? } */
  async pausar(ctx: HttpContext) {
    const { auth, request } = ctx
    const user = auth.getUserOrFail()
    const { motivo } = await request.validateUsing(pausaValidator)
    try {
      await db.transaction(async (trx) => {
        const m = await this.medicoDe(user.id, trx, true)
        if (m.status !== 'ativo') throw new RedeErro(409, 'Só dá para pausar com a participação ativa.')
        await comoAtor(trx, 'medico', user.id, motivo || 'Pausado pelo próprio médico')
        await trx.rawQuery(`UPDATE tele_medicos SET status = 'pausado' WHERE id = ?`, [m.id])
      })
      return { data: await estadoDoMedico(user.id) }
    } catch (e) {
      return responderErro(ctx, e)
    }
  }

  /** DELETE /api/rede/pausa (volta a receber, se a pausa foi dele) */
  async retomar(ctx: HttpContext) {
    const user = ctx.auth.getUserOrFail()
    try {
      await db.transaction(async (trx) => {
        const m = await this.medicoDe(user.id, trx, true)
        if (m.status !== 'pausado') throw new RedeErro(409, 'A sua participação não está pausada.')
        if (m.pausa_origem !== 'medico') {
          throw new RedeErro(409, 'Esta pausa foi feita pela plataforma. Fale com o suporte para voltar.', 'PAUSA_DA_PLATAFORMA')
        }
        await comoAtor(trx, 'medico', user.id)
        await trx.rawQuery(`UPDATE tele_medicos SET status = 'ativo' WHERE id = ?`, [m.id])
      })
      return { data: await estadoDoMedico(user.id) }
    } catch (e) {
      return responderErro(ctx, e)
    }
  }
}
