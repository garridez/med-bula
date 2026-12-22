import { createHash, randomBytes } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import encryption from '@adonisjs/core/services/encryption'
import logger from '@adonisjs/core/services/logger'
import env from '#start/env'
import { iso, RedeErro } from '#services/rede/comum'
import { hashIp } from '#services/paciente/sessao'
import { whatsappDaSala } from '#services/sala/envio_whatsapp'

/**
 * Sala de vídeo da teleconsulta (ligada à consulta). Ver migration 0044.
 *
 * Conexão: WebRTC entre os dois navegadores. O servidor só passa recados
 * (oferta, resposta, candidatos ICE) por consulta curta: quem fala é o médico
 * (faz a oferta), o paciente responde. Cada oferta leva um número de sessão;
 * recado de sessão velha é ignorado do lado de lá.
 *
 * Travas:
 *  - só o médico da consulta abre, encerra e troca o link;
 *  - o paciente só entra depois de aceitar o termo de telemedicina (com
 *    versão). Desde 2026-12-21 o termo é um só e já informa a transcrição
 *    (a versão 2026-12-21b acrescenta os assuntos pessoais: ver services/ganchos.ts)
 *    por IA: aceitar o termo registra também o aceite da escuta; sem esse
 *    aceite, a escuta do médico é recusada (ia_controller);
 *  - sala encerrada não volta: para outra chamada, abre-se outra sala.
 */

export const TERMO_SALA_VERSAO = '2026-12-21b'
export const TERMO_SALA = {
  telemedicina:
    'Entendo que esta é uma consulta a distância, por vídeo, feita por médico com CRM ativo (Resolução CFM 2.314/2022), e que o médico pode concluir que preciso de avaliação presencial. A chamada não é gravada. O áudio é transcrito por inteligência artificial para ajudar o médico a preencher o prontuário; o áudio não é guardado e o médico revisa o texto. O que for registrado fica no meu prontuário. A transcrição também pode sugerir ao médico assuntos pessoais que eu contar (como time ou hobby), para ele retomar a conversa numa próxima consulta; só ele vê essas anotações e eu posso pedir que sejam apagadas.',
}

const PROPOSITO = 'tele-sala'
const ONLINE_MS = 8000
/**
 * Teto de recados por sala nos últimos 10 minutos. Era um teto da sala inteira
 * (3.000): uma consulta longa em rede instável, com dezenas de reconexões,
 * batia nele e a sala parava de negociar no meio do atendimento. Por janela,
 * a chamada reconecta quantas vezes precisar e o abuso continua barrado.
 */
const MAX_SINAIS = 1500
const JANELA_SINAIS = '10 minutes'
const hash = (t: string) => createHash('sha256').update(t).digest('hex')
// FRONTEND_URL aceita lista (CORS); o link usa o primeiro endereço.
const base = () => String(env.get('FRONTEND_URL') ?? '').split(',')[0].trim().replace(/\/+$/, '')

export type Quem = 'medico' | 'paciente'

// ------------------------------------------------------------- médico

/** A consulta, se for deste médico. */
export async function consultaDoMedico(userId: number, appointmentId: number, client: any = db, travar = false) {
  const a = (
    await client.rawQuery(
      `SELECT a.*, p.full_name AS paciente_nome, p.phone AS paciente_fone, c.plan AS clinica_plano
         FROM appointments a JOIN patients p ON p.id = a.patient_id JOIN clinics c ON c.id = a.clinic_id
        WHERE a.id = ?${travar ? ' FOR UPDATE OF a' : ''}`,
      [appointmentId]
    )
  ).rows[0]
  if (!a) throw new RedeErro(404, 'Consulta não encontrada.')
  if (Number(a.doctor_id) !== userId) throw new RedeErro(403, 'Só o médico da consulta abre a sala de vídeo.', 'NAO_E_O_MEDICO')
  return a
}

async function salaAberta(appointmentId: number, client: any = db, travar = false) {
  return (
    await client.rawQuery(`SELECT * FROM tele_salas WHERE appointment_id = ? AND encerrada_em IS NULL${travar ? ' FOR UPDATE' : ''}`, [appointmentId])
  ).rows[0] as any
}

function linkDe(s: any): string | null {
  try {
    const t = encryption.decrypt<string>(s.token_cifrado, PROPOSITO)
    return t ? `${base()}/sala/${t}` : null
  } catch {
    return null
  }
}

function novoToken() {
  const token = randomBytes(24).toString('base64url')
  return { token, token_hash: hash(token), token_cifrado: encryption.encrypt(token, undefined, PROPOSITO) }
}

const online = (v: any) => !!v && Date.now() - new Date(v).getTime() < ONLINE_MS

/** Estado da sala com o último envio do link pelo WhatsApp do bula. */
async function estadoComEnvio(s: any, a?: any) {
  return { ...estadoParaMedico(s, a), whatsapp: await whatsappDaSala(s) }
}

/** O que o médico vê da sala. */
export function estadoParaMedico(s: any, a?: any) {
  return {
    id: Number(s.id),
    link: linkDe(s),
    expiraEm: iso(s.expira_em),
    encerrada: !!s.encerrada_em,
    pacienteEntrouEm: iso(s.paciente_entrou_em),
    pacienteOnline: online(s.paciente_visto_em),
    pacienteConsentiu: !!s.paciente_consentiu_em,
    escutaConsentida: !!s.escuta_consentida_em,
    conectadaEm: iso(s.conectada_em),
    segundosConectada: Number(s.segundos_conectada ?? 0),
    paciente: a ? { nome: a.paciente_nome as string, fone: (a.paciente_fone as string | null) ?? null } : undefined,
  }
}

/** Abre (ou devolve a aberta). A consulta passa a constar como teleconsulta. */
export async function abrirSala(userId: number, appointmentId: number) {
  return db.transaction(async (trx) => {
    const a = await consultaDoMedico(userId, appointmentId, trx, true)
    if (['completed', 'cancelled', 'no_show', 'expired'].includes(a.status)) {
      throw new RedeErro(409, 'A consulta já foi encerrada.', 'CONSULTA_ENCERRADA')
    }
    let s = await salaAberta(appointmentId, trx, true)
    if (s && new Date(s.expira_em).getTime() <= Date.now()) {
      await trx.rawQuery(`UPDATE tele_salas SET encerrada_em = now() WHERE id = ?`, [s.id])
      s = null
    }
    if (!s) {
      const t = novoToken()
      const agendada = new Date(a.scheduled_at).getTime()
      const expira = new Date(Math.max(Date.now(), agendada) + 12 * 3600_000)
      s = (
        await trx.rawQuery(
          `INSERT INTO tele_salas (appointment_id, clinic_id, doctor_id, token_hash, token_cifrado, expira_em) VALUES (?, ?, ?, ?, ?, ?) RETURNING *`,
          [a.id, a.clinic_id, userId, t.token_hash, t.token_cifrado, expira]
        )
      ).rows[0]
      // Registro: a consulta aconteceu a distância.
      if (a.modality === 'presencial') {
        await trx.rawQuery(`UPDATE appointments SET modality = 'tele_agendada', updated_at = now() WHERE id = ?`, [a.id])
      }
      logger.info({ sala: s.id, consulta: a.id }, '[sala] aberta')
    }
    return estadoComEnvio(s, a)
  })
}

/**
 * Abre a sala sem o médico pedir (pedido do bula pago: o paciente já recebe o
 * link). Só para consulta de teleconsulta em aberto; devolve o id da sala.
 */
export async function abrirSalaDoSistema(appointmentId: number): Promise<number | null> {
  return db.transaction(async (trx) => {
    const a = (await trx.rawQuery(`SELECT id, clinic_id, doctor_id, status, scheduled_at FROM appointments WHERE id = ? FOR UPDATE`, [appointmentId]))
      .rows[0]
    if (!a || ['completed', 'cancelled', 'no_show', 'expired'].includes(a.status)) return null
    const s = await salaAberta(appointmentId, trx, true)
    if (s && new Date(s.expira_em).getTime() > Date.now()) return Number(s.id)
    if (s) await trx.rawQuery(`UPDATE tele_salas SET encerrada_em = now() WHERE id = ?`, [s.id])
    const t = novoToken()
    const expira = new Date(Math.max(Date.now(), new Date(a.scheduled_at).getTime()) + 12 * 3600_000)
    const nova = (
      await trx.rawQuery(
        `INSERT INTO tele_salas (appointment_id, clinic_id, doctor_id, token_hash, token_cifrado, expira_em) VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
        [a.id, a.clinic_id, a.doctor_id, t.token_hash, t.token_cifrado, expira]
      )
    ).rows[0]
    logger.info({ sala: nova.id, consulta: a.id }, '[sala] aberta pelo pagamento do pedido')
    return Number(nova.id)
  })
}

/** Fecha a sala aberta da consulta, sem médico (falta, pedido encerrado). */
export async function encerrarSalaDoSistema(appointmentId: number) {
  const s = await salaAberta(appointmentId)
  if (!s) return
  await db.rawQuery(`INSERT INTO tele_sala_sinais (sala_id, de, tipo) VALUES (?, 'medico', 'tchau')`, [s.id])
  await db.rawQuery(`UPDATE tele_salas SET encerrada_em = now() WHERE id = ? AND encerrada_em IS NULL`, [s.id])
}

/** Link da sala aberta da consulta (o paciente do bula entra pela tela do pedido). */
export async function linkDaSalaAberta(appointmentId: number | null): Promise<string | null> {
  if (!appointmentId) return null
  const s = await salaAberta(appointmentId).catch(() => null)
  if (!s || new Date(s.expira_em).getTime() <= Date.now()) return null
  return linkDe(s)
}

export async function salaDoMedico(userId: number, appointmentId: number) {
  const a = await consultaDoMedico(userId, appointmentId)
  const s = await salaAberta(appointmentId)
  if (!s) {
    const ultima = (await db.rawQuery(`SELECT * FROM tele_salas WHERE appointment_id = ? ORDER BY id DESC LIMIT 1`, [appointmentId])).rows[0]
    return ultima ? estadoComEnvio(ultima, a) : null
  }
  return estadoComEnvio(s, a)
}

export async function novoLink(userId: number, appointmentId: number) {
  return db.transaction(async (trx) => {
    const a = await consultaDoMedico(userId, appointmentId, trx)
    const s = await salaAberta(appointmentId, trx, true)
    if (!s) throw new RedeErro(404, 'Não há sala aberta.')
    const t = novoToken()
    const r = await trx.rawQuery(`UPDATE tele_salas SET token_hash = ?, token_cifrado = ? WHERE id = ? RETURNING *`, [t.token_hash, t.token_cifrado, s.id])
    return estadoComEnvio(r.rows[0], a)
  })
}

export async function encerrarSala(userId: number, appointmentId: number) {
  await consultaDoMedico(userId, appointmentId)
  const s = await salaAberta(appointmentId)
  if (!s) return
  await db.rawQuery(`INSERT INTO tele_sala_sinais (sala_id, de, tipo) VALUES (?, 'medico', 'tchau')`, [s.id])
  await db.rawQuery(`UPDATE tele_salas SET encerrada_em = now() WHERE id = ? AND encerrada_em IS NULL`, [s.id])
  logger.info({ sala: s.id, consulta: appointmentId }, '[sala] encerrada pelo médico')
}

/** Médico na sala (a câmera dele abriu). */
export async function medicoEntrou(userId: number, appointmentId: number) {
  await consultaDoMedico(userId, appointmentId)
  const s = await salaAberta(appointmentId)
  if (!s) throw new RedeErro(404, 'Não há sala aberta.')
  await db.rawQuery(`UPDATE tele_salas SET medico_entrou_em = coalesce(medico_entrou_em, now()), medico_visto_em = now() WHERE id = ?`, [s.id])
  // Consulta que veio de um pedido do bula: o pedido passa a "em atendimento".
  const { medicoNaChamada } = await import('#services/rede/atendimento')
  await medicoNaChamada(userId, appointmentId).catch((e) => logger.warn({ consulta: appointmentId, erro: e?.message }, '[sala] pedido não passou a em atendimento'))
  return Number(s.id)
}

/** O médico informa que a chamada está conectada (e o tempo acumulado). */
export async function marcarConexao(userId: number, appointmentId: number, segundos: number) {
  await consultaDoMedico(userId, appointmentId)
  const s = await salaAberta(appointmentId)
  if (!s) return
  await db.rawQuery(
    `UPDATE tele_salas SET conectada_em = coalesce(conectada_em, now()), segundos_conectada = greatest(segundos_conectada, ?) WHERE id = ?`,
    [Math.max(0, Math.min(86_400, Math.floor(segundos))), s.id]
  )
}

/** Sala aberta da consulta do médico, para recados e tíquete. */
export async function salaIdDoMedico(userId: number, appointmentId: number) {
  await consultaDoMedico(userId, appointmentId)
  const s = await salaAberta(appointmentId)
  if (!s) throw new RedeErro(404, 'Não há sala aberta.', 'SEM_SALA')
  return Number(s.id)
}

// ----------------------------------------------------------- paciente

export async function salaDoToken(token: string) {
  if (!/^[A-Za-z0-9_-]{30,40}$/.test(token)) return null
  const s = (await db.rawQuery(`SELECT * FROM tele_salas WHERE token_hash = ?`, [hash(token)])).rows[0]
  return s ?? null
}

/** O que o paciente vê antes de entrar. */
export async function paraPaciente(token: string) {
  const s = await salaDoToken(token)
  if (!s) return null
  const a = (
    await db.rawQuery(
      `SELECT a.scheduled_at, a.status, p.full_name AS paciente, u.full_name AS medico, u.crm, u.crm_uf, u.specialty
         FROM appointments a JOIN patients p ON p.id = a.patient_id JOIN users u ON u.id = a.doctor_id WHERE a.id = ?`,
      [s.appointment_id]
    )
  ).rows[0]
  const fechada = !!s.encerrada_em || new Date(s.expira_em).getTime() <= Date.now() || ['completed', 'cancelled', 'no_show', 'expired'].includes(a.status)
  return {
    encerrada: fechada,
    medico: { nome: a.medico as string, crm: a.crm as string | null, crmUf: a.crm_uf as string | null, especialidade: (a.specialty as string | null) ?? null },
    // Só o primeiro nome: confirma para quem é, sem expor o cadastro.
    paciente: String(a.paciente ?? '').split(' ')[0],
    agendadaPara: iso(a.scheduled_at),
    consentiu: !!s.paciente_consentiu_em,
    escutaConsentida: !!s.escuta_consentida_em,
    termo: { versao: TERMO_SALA_VERSAO, ...TERMO_SALA },
  }
}

export async function pacienteEntra(token: string, dados: { consentimento: boolean; escuta?: boolean; versao: string }, ip: string | null) {
  const s = await salaDoToken(token)
  if (!s) throw new RedeErro(404, 'Link de sala inválido.', 'LINK_INVALIDO')
  if (s.encerrada_em || new Date(s.expira_em).getTime() <= Date.now()) throw new RedeErro(410, 'Esta sala já foi encerrada.', 'SALA_ENCERRADA')
  if (!s.paciente_consentiu_em) {
    if (!dados.consentimento) throw new RedeErro(422, 'Para entrar, é preciso concordar com a consulta a distância.', 'CONSENTIMENTO')
    if (dados.versao !== TERMO_SALA_VERSAO) throw new RedeErro(409, 'O termo mudou. Leia de novo.', 'TERMO_NOVO')
  }
  await db.rawQuery(
    `UPDATE tele_salas
        SET paciente_consentiu_em = coalesce(paciente_consentiu_em, now()),
            consentimento_versao = coalesce(consentimento_versao, ?),
            -- Só o termo que já fala da transcrição vale como aceite da escuta.
            escuta_consentida_em = CASE WHEN coalesce(consentimento_versao, ?) >= '2026-12-21'
                                        THEN coalesce(escuta_consentida_em, now()) ELSE escuta_consentida_em END,
            paciente_entrou_em = coalesce(paciente_entrou_em, now()),
            paciente_visto_em = now(),
            paciente_ip_hash = coalesce(paciente_ip_hash, ?)
      WHERE id = ?`,
    [TERMO_SALA_VERSAO, TERMO_SALA_VERSAO, hashIp(ip), s.id]
  )
  const { pacienteNaSala } = await import('#services/rede/atendimento')
  await pacienteNaSala(Number(s.appointment_id)).catch((e) => logger.warn({ sala: s.id, erro: e?.message }, '[sala] entrada do paciente não foi ao pedido'))
  return Number(s.id)
}

/** Sala aberta pelo token do paciente (para recados e tíquete). */
export async function salaIdDoPaciente(token: string) {
  const s = await salaDoToken(token)
  if (!s) throw new RedeErro(404, 'Link de sala inválido.', 'LINK_INVALIDO')
  if (s.encerrada_em) throw new RedeErro(410, 'Esta sala já foi encerrada.', 'SALA_ENCERRADA')
  if (!s.paciente_consentiu_em) throw new RedeErro(409, 'Entre pela tela da sala.', 'SEM_CONSENTIMENTO')
  return Number(s.id)
}

// ------------------------------------------------------------- recados

const TIPOS = ['oi', 'offer', 'answer', 'ice', 'tchau'] as const
export type TipoSinal = (typeof TIPOS)[number]

export async function enviarSinal(salaId: number, de: Quem, tipo: string, corpo: unknown) {
  if (!TIPOS.includes(tipo as TipoSinal)) throw new RedeErro(422, 'Recado inválido.')
  const texto = corpo == null ? null : JSON.stringify(corpo)
  if (texto && texto.length > 20_000) throw new RedeErro(413, 'Recado grande demais.')
  const n = (
    await db.rawQuery(`SELECT count(*) AS n FROM tele_sala_sinais WHERE sala_id = ? AND criado_em > now() - interval '${JANELA_SINAIS}'`, [salaId])
  ).rows[0].n
  if (Number(n) >= MAX_SINAIS) throw new RedeErro(429, 'Recados demais nesta sala em pouco tempo. Aguarde alguns minutos.', 'SINAIS_LIMITE')
  const r = await db.rawQuery(`INSERT INTO tele_sala_sinais (sala_id, de, tipo, corpo) VALUES (?, ?, ?, ?::jsonb) RETURNING id`, [salaId, de, tipo, texto])
  return Number(r.rows[0].id)
}

/** Recados do outro lado depois de `depois`, e se o outro está na sala. Marca quem leu como presente. */
export async function lerSinais(salaId: number, quem: Quem, depois: number) {
  const coluna = quem === 'medico' ? 'medico_visto_em' : 'paciente_visto_em'
  // A presença é gravada no máximo a cada 3 s (a leitura vem a cada 1 s na
  // conexão e a cada 2,5 s na chamada; "online" é visto há menos de 8 s).
  // Menos escrita na linha da sala e menos disparo do gatilho de guarda.
  const s = (
    await db.rawQuery(
      `WITH marca AS (
         UPDATE tele_salas SET ${coluna} = now()
          WHERE id = ? AND (${coluna} IS NULL OR ${coluna} < now() - interval '3 seconds')
          RETURNING *
       )
       SELECT coalesce((SELECT row_to_json(marca) FROM marca), (SELECT row_to_json(t) FROM tele_salas t WHERE t.id = ?)) AS sala,
              (SELECT max(id) FROM tele_sala_sinais WHERE sala_id = ?) AS ultimo`,
      [salaId, salaId, salaId]
    )
  ).rows[0]
  const sala = s.sala
  const outro = quem === 'medico' ? 'paciente' : 'medico'
  const r = await db.rawQuery(
    `SELECT id, tipo, corpo FROM tele_sala_sinais WHERE sala_id = ? AND de = ? AND id > ? ORDER BY id LIMIT 200`,
    [salaId, outro, Math.max(0, Math.floor(depois) || 0)]
  )
  // Para quem acaba de chegar: o último recado do próprio lado não importa; o do outro sim.
  const ultimo = s.ultimo
  return {
    sinais: r.rows.map((x: any) => ({ id: Number(x.id), tipo: x.tipo as TipoSinal, corpo: x.corpo })),
    ultimoId: Number(ultimo ?? 0),
    outroOnline: online(quem === 'medico' ? sala.paciente_visto_em : sala.medico_visto_em),
    encerrada: !!sala.encerrada_em,
    escutaConsentida: !!sala.escuta_consentida_em,
  }
}

// ----------------------------------------------------------------- TURN

const STUN = [{ urls: ['stun:stun.cloudflare.com:3478'] }]

/**
 * Servidores ICE para o navegador. Sempre o STUN da Cloudflare; o TURN vem
 * do Worker `medbula-turn` (o token da chave TURN mora só lá), com um tíquete
 * de 2 minutos que o Worker confere aqui (conferirTiquete).
 */
export async function iceDaSala(salaId: number, quem: Quem) {
  const worker = String(env.get('TURN_WORKER_URL') ?? '').trim().replace(/\/+$/, '')
  if (!worker) return { iceServers: STUN, turn: null }
  // Cada pedido grava um tíquete: sem freio, o link da sala encheria a tabela.
  const recentes = (
    await db.rawQuery(`SELECT count(*)::int AS n FROM tele_turn_tiquetes WHERE sala_id = ? AND quem = ? AND expira_em > now() - interval '8 minutes'`, [
      salaId,
      quem,
    ])
  ).rows[0].n
  if (recentes >= 30) return { iceServers: STUN, turn: null }
  const tiquete = randomBytes(24).toString('base64url')
  await db.rawQuery(`INSERT INTO tele_turn_tiquetes (sala_id, quem, tiquete_hash, expira_em) VALUES (?, ?, ?, now() + interval '2 minutes')`, [
    salaId,
    quem,
    hash(tiquete),
  ])
  return { iceServers: STUN, turn: { url: `${worker}/ice`, tiquete } }
}

/** Chamado pelo Worker: o tíquete é de uma sala aberta? Uso único. */
export async function conferirTiquete(tiquete: string) {
  if (!/^[A-Za-z0-9_-]{30,40}$/.test(String(tiquete ?? ''))) return null
  const r = await db.rawQuery(
    `UPDATE tele_turn_tiquetes t SET usado_em = now()
       FROM tele_salas s
      WHERE t.tiquete_hash = ? AND t.usado_em IS NULL AND t.expira_em > now()
        AND s.id = t.sala_id AND s.encerrada_em IS NULL AND s.expira_em > now()
      RETURNING t.sala_id, t.quem`,
    [hash(tiquete)]
  )
  const l = r.rows[0]
  return l ? { sala: Number(l.sala_id), quem: l.quem as Quem } : null
}

/** Limpeza: recados de sala encerrada há 1 dia e tíquetes velhos. */
export async function limparSalas() {
  // Recado de mais de 2 h não serve a ninguém (quem volta pede conexão nova): sala longa não acumula.
  await db.rawQuery(`DELETE FROM tele_sala_sinais WHERE criado_em < now() - interval '2 hours'`)
  await db.rawQuery(
    `DELETE FROM tele_sala_sinais WHERE sala_id IN (SELECT id FROM tele_salas WHERE coalesce(encerrada_em, expira_em) < now() - interval '1 day')`
  )
  await db.rawQuery(`DELETE FROM tele_turn_tiquetes WHERE expira_em < now() - interval '1 day'`)
  await db.rawQuery(`UPDATE tele_salas SET encerrada_em = expira_em WHERE encerrada_em IS NULL AND expira_em < now() - interval '1 hour'`)
}
