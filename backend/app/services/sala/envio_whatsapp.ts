import { createHash } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import encryption from '@adonisjs/core/services/encryption'
import logger from '@adonisjs/core/services/logger'
import env from '#start/env'
import { RedeErro } from '#services/rede/comum'
import { enviarTemplate, metaConfigurada } from '#services/whatsapp/cloud_api'
import { normalizarCelular, resumoEnvio, type ResumoEnvio } from '#services/whatsapp/enviar_documento'

/**
 * Envio do link da sala ao paciente pelo WhatsApp do bula (migration 0045).
 *
 * Ordem igual à dos documentos: trava clínica e sala, confere limites, GRAVA
 * o envio ('criado') e só então chama a Meta. Resposta da Meta vira 'aceito',
 * 'erro_envio' ou 'incerto'; entregue/lido/falhou chegam pelo repasse do bula
 * (callback 'medbula:sala:<id>').
 *
 * Só o médico da consulta envia, só com a sala aberta e dentro da validade.
 */

export const LIMITE_POR_SALA = 5
export const INTERVALO_MINIMO_S = 60
const CRIADO_ABANDONADO_MIN = 2
const PROPOSITO = 'tele-sala'
const hash = (t: string) => createHash('sha256').update(t).digest('hex')

export function templateDaSala(): string {
  return (env.get('WHATSAPP_TEMPLATE_SALA') ?? '').trim()
}

/** O botão só aparece com Meta configurada e template definido. */
export function envioDisponivel(): boolean {
  return metaConfigurada() && templateDaSala() !== ''
}

function primeiroNome(nome: string | null | undefined): string {
  const p = String(nome ?? '').trim().split(/\s+/)[0] ?? ''
  if (!p) return 'paciente'
  return p.charAt(0).toLocaleUpperCase('pt-BR') + p.slice(1).toLocaleLowerCase('pt-BR')
}

function medicoComCrm(nome: string | null, crm: string | null, uf: string | null): string {
  const n = String(nome ?? '').trim() || 'seu médico'
  const c = String(crm ?? '').replace(/\D/g, '')
  const u = String(uf ?? '').trim().toUpperCase()
  return c && u ? `${n} (CRM-${u} ${c})` : n
}

function resumo(row: any, tokenHashAtual: string | null) {
  return {
    ...resumoEnvio({
      id: String(row.id),
      status: row.status,
      telefone: row.telefone,
      erroCodigo: row.erro_codigo,
      erroTitulo: row.erro_titulo,
      criadoEm: row.criado_em,
      entregueEm: row.entregue_em,
      lidoEm: row.lido_em,
      falhouEm: row.falhou_em,
    }),
    // O médico trocou o link depois deste envio: a mensagem aponta para um link morto.
    linkTrocado: !!tokenHashAtual && row.token_hash !== tokenHashAtual,
  }
}

export type ResumoEnvioSala = ResumoEnvio & { linkTrocado: boolean }

/** Estado do envio para o painel da sala (último envio, se houver). */
export async function whatsappDaSala(s: { id: number | string; token_hash: string } | null) {
  const disponivel = envioDisponivel()
  if (!s) return { disponivel, ultimo: null as ResumoEnvioSala | null }
  const row = (
    await db.rawQuery(`SELECT * FROM tele_sala_envios WHERE sala_id = ? ORDER BY criado_em DESC, id DESC LIMIT 1`, [s.id])
  ).rows[0]
  return { disponivel, ultimo: row ? (resumo(row, s.token_hash) as ResumoEnvioSala) : null }
}

/**
 * Envia o link da sala aberta da consulta. Recusa antes da Meta lança
 * RedeErro; recusa da Meta volta como envio 'erro_envio' (a tela oferece o
 * caminho manual).
 */
export async function enviarLinkDaSala(userId: number, appointmentId: number): Promise<ResumoEnvioSala> {
  if (!metaConfigurada()) {
    throw new RedeErro(503, 'Envio pelo WhatsApp do bula não está configurado.', 'SEM_INTEGRACAO')
  }
  const template = templateDaSala()
  if (!template) {
    throw new RedeErro(503, 'O modelo de mensagem da teleconsulta ainda não foi ativado.', 'SEM_TEMPLATE')
  }
  const idioma = (env.get('WHATSAPP_TEMPLATE_IDIOMA') ?? '').trim() || 'pt_BR'
  const limiteClinica = Number(env.get('WHATSAPP_LIMITE_CLINICA_DIA') ?? 200) || 200

  const preparo = await db.transaction(async (trx) => {
    const a = (
      await trx.rawQuery(
        `SELECT a.id, a.clinic_id, a.doctor_id, a.status, p.full_name AS paciente, p.phone,
                u.full_name AS medico, u.crm, u.crm_uf
           FROM appointments a
           JOIN patients p ON p.id = a.patient_id
           JOIN users u ON u.id = a.doctor_id
          WHERE a.id = ?`,
        [appointmentId]
      )
    ).rows[0]
    if (!a) throw new RedeErro(404, 'Consulta não encontrada.')
    if (Number(a.doctor_id) !== userId) {
      throw new RedeErro(403, 'Só o médico da consulta envia o link.', 'NAO_E_O_MEDICO')
    }
    if (['completed', 'cancelled', 'no_show', 'expired'].includes(a.status)) {
      throw new RedeErro(409, 'A consulta já foi encerrada.', 'CONSULTA_ENCERRADA')
    }
    const telefone = normalizarCelular(a.phone)
    if (!telefone) {
      throw new RedeErro(
        400,
        'O paciente precisa de um celular com DDD no cadastro (ex.: (31) 98765-4321). Telefone fixo não recebe WhatsApp.',
        'TELEFONE_INVALIDO'
      )
    }

    // Ordem fixa das travas (clínica, depois sala), a mesma dos documentos.
    await trx.rawQuery('SELECT id FROM clinics WHERE id = ? FOR UPDATE', [a.clinic_id])
    const s = (
      await trx.rawQuery(
        `SELECT id, token_hash, token_cifrado, expira_em FROM tele_salas
          WHERE appointment_id = ? AND encerrada_em IS NULL FOR UPDATE`,
        [appointmentId]
      )
    ).rows[0]
    if (!s) throw new RedeErro(404, 'Abra a sala de vídeo antes de enviar o link.', 'SEM_SALA')
    if (new Date(s.expira_em).getTime() <= Date.now()) {
      throw new RedeErro(410, 'A sala venceu. Abra outra para enviar um link novo.', 'SALA_ENCERRADA')
    }
    let token: string | null = null
    try {
      token = encryption.decrypt<string>(s.token_cifrado, PROPOSITO)
    } catch {
      token = null
    }
    if (!token || hash(token) !== s.token_hash) {
      throw new RedeErro(409, 'O link da sala não pôde ser lido. Gere um link novo.', 'LINK_ILEGIVEL')
    }

    await trx.rawQuery(
      `UPDATE tele_sala_envios
          SET status = 'incerto', erro_titulo = 'Envio interrompido antes da resposta da Meta'
        WHERE sala_id = ? AND status = 'criado' AND criado_em < now() - (? * interval '1 minute')`,
      [s.id, CRIADO_ABANDONADO_MIN]
    )
    const st = (
      await trx.rawQuery(
        `SELECT count(*) FILTER (WHERE status = 'criado')::int AS em_andamento,
                count(*) FILTER (WHERE status <> 'erro_envio')::int AS feitos,
                extract(epoch FROM (now() - max(criado_em)))::int AS segundos_desde_ultimo
           FROM tele_sala_envios WHERE sala_id = ?`,
        [s.id]
      )
    ).rows[0]
    if (st.em_andamento > 0) throw new RedeErro(409, 'O link já está sendo enviado.', 'EM_ANDAMENTO')
    if (st.segundos_desde_ultimo !== null && st.segundos_desde_ultimo < INTERVALO_MINIMO_S) {
      const falta = INTERVALO_MINIMO_S - st.segundos_desde_ultimo
      throw new RedeErro(429, `Aguarde ${falta} s para enviar de novo.`, 'AGUARDE')
    }
    if (st.feitos >= LIMITE_POR_SALA) {
      throw new RedeErro(429, `O link desta sala já foi enviado ${LIMITE_POR_SALA} vezes. Copie o link e mande por outro canal.`, 'LIMITE_SALA')
    }
    // O limite diário da clínica é um só para documentos e links de sala.
    const c = (
      await trx.rawQuery(
        `SELECT (SELECT count(*) FROM document_envios
                  WHERE clinic_id = ? AND status <> 'erro_envio' AND criado_em > now() - interval '24 hours')
              + (SELECT count(*) FROM tele_sala_envios
                  WHERE clinic_id = ? AND status <> 'erro_envio' AND criado_em > now() - interval '24 hours') AS n`,
        [a.clinic_id, a.clinic_id]
      )
    ).rows[0]
    if (Number(c.n) >= limiteClinica) {
      throw new RedeErro(429, `A clínica chegou ao limite de ${limiteClinica} envios pelo WhatsApp em 24 horas. Copie o link.`, 'LIMITE_CLINICA')
    }

    const ins = await trx.rawQuery(
      `INSERT INTO tele_sala_envios (sala_id, clinic_id, enviado_por, telefone, template, idioma, token_hash, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'criado') RETURNING id`,
      [s.id, a.clinic_id, userId, telefone, template, idioma, s.token_hash]
    )
    return {
      envioId: Number(ins.rows[0].id),
      salaId: Number(s.id),
      tokenHash: s.token_hash as string,
      token,
      telefone,
      corpo: [primeiroNome(a.paciente), medicoComCrm(a.medico, a.crm, a.crm_uf)],
    }
  })

  const r = await enviarTemplate({
    to: preparo.telefone,
    template,
    idioma,
    corpo: preparo.corpo,
    botaoUrl: preparo.token,
    callback: `medbula:sala:${preparo.envioId}`,
  })

  if (r.ok) {
    const u = await db.rawQuery(
      `UPDATE tele_sala_envios SET status = 'aceito', wamid = ?, aceito_em = now()
        WHERE id = ? AND status IN ('criado', 'incerto')`,
      [r.wamid, preparo.envioId]
    )
    if (!u.rowCount) {
      await db.rawQuery(
        `UPDATE tele_sala_envios SET wamid = COALESCE(wamid, ?), aceito_em = COALESCE(aceito_em, now()) WHERE id = ?`,
        [r.wamid, preparo.envioId]
      )
    }
    logger.info({ envio: preparo.envioId, sala: preparo.salaId }, '[sala] link aceito pela Meta')
  } else if (r.incerto) {
    await db.rawQuery(
      `UPDATE tele_sala_envios SET status = 'incerto', erro_titulo = ? WHERE id = ? AND status = 'criado'`,
      [r.titulo, preparo.envioId]
    )
    logger.warn({ envio: preparo.envioId, motivo: r.titulo }, '[sala] envio do link incerto')
  } else {
    await db.rawQuery(
      `UPDATE tele_sala_envios SET status = 'erro_envio', erro_codigo = ?, erro_titulo = ?, falhou_em = now()
        WHERE id = ? AND status = 'criado'`,
      [r.codigo, r.titulo, preparo.envioId]
    )
    logger.error({ envio: preparo.envioId, codigo: r.codigo, titulo: r.titulo }, '[sala] Meta recusou o link')
  }

  const row = (await db.rawQuery(`SELECT * FROM tele_sala_envios WHERE id = ?`, [preparo.envioId])).rows[0]
  return resumo(row, preparo.tokenHash) as ResumoEnvioSala
}
