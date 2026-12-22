import db from '@adonisjs/lucid/services/db'
import { lerConfiguracao } from '#services/configuracoes'
import { efiConfigurada } from '#services/efi/cliente'
import { mascararChave, mascararCpf, ROTULO_CHAVE, type TipoChave } from '#services/efi/chave_pix'
import { especialidadePorCodigo } from '#utils/especialidades_cfm'
import { cpfValido } from '#utils/documentos'
import { TERMOS_REDE, TERMOS_VERSAO } from '#services/rede/termos'
import { iso, precosVigentes } from '#services/rede/comum'
import { serializarValidacao, PENDENTES } from '#services/rede/validacao_chave'
import { type Faixa, proximasMudancas } from '#services/rede/horarios'

/**
 * Tudo o que a tela "Pacientes do bula" do médico precisa numa chamada:
 * situação na rede, o que falta para a análise, chaves Pix, preço vigente,
 * termos e regras de disponibilidade.
 */

export type StatusRede = 'convidado' | 'cadastro' | 'em_analise' | 'ativo' | 'pausado' | 'removido'

export interface Pendencia {
  codigo: 'cpf' | 'especialidade' | 'termos' | 'modalidade' | 'chave'
  texto: string
}

function serializarChave(c: any, validacao: any | null) {
  const tipo = c.tipo as TipoChave
  return {
    id: Number(c.id),
    tipo,
    tipoRotulo: ROTULO_CHAVE[tipo],
    chave: c.chave as string,
    chaveMascarada: mascararChave(tipo, c.chave),
    validadaEm: iso(c.validada_em),
    vigenteDesde: iso(c.vigente_desde),
    titularDoc: c.titular_doc_mascarado ?? null,
    criadaEm: iso(c.criado_em),
    validacao: validacao ? serializarValidacao(validacao) : null,
    validacoesFeitas: Number(c.validacoes ?? 0),
  }
}

/** Situação das chaves: a que recebe agora, a troca esperando 24 h e a que falta conferir. */
export async function chavesDoMedico(medicoId: number) {
  const linhas = (
    await db.rawQuery(
      `SELECT c.*,
              (SELECT count(*) FROM tele_chave_validacoes v WHERE v.chave_id = c.id) AS validacoes,
              (SELECT row_to_json(v) FROM tele_chave_validacoes v WHERE v.chave_id = c.id ORDER BY v.id DESC LIMIT 1) AS ultima
         FROM tele_medico_chaves c
        WHERE c.medico_id = ? AND c.substituida_em IS NULL
        ORDER BY c.id DESC`,
      [medicoId]
    )
  ).rows
  const agora = Date.now()
  const validadas = linhas.filter((c: any) => c.validada_em)
  const vigente = validadas.find((c: any) => new Date(c.vigente_desde).getTime() <= agora) ?? null
  const proxima = validadas.find((c: any) => new Date(c.vigente_desde).getTime() > agora) ?? null
  const pendente = linhas.find((c: any) => !c.validada_em) ?? null
  return {
    vigente: vigente ? serializarChave(vigente, null) : null,
    proxima: proxima ? serializarChave(proxima, null) : null,
    pendente: pendente ? serializarChave(pendente, pendente.ultima) : null,
  }
}

export function pendenciasDoMedico(
  usuario: { cpf: string | null; especialidades: any[] | null; generalista: boolean | null },
  medico: { termos_versao: string | null; aceita_video: boolean; aceita_escrita: boolean } | null,
  temChaveVigente: boolean
): Pendencia[] {
  const p: Pendencia[] = []
  if (!cpfValido(usuario.cpf)) p.push({ codigo: 'cpf', texto: 'Falta o seu CPF no cadastro. Peça ao suporte do med.bula para incluir.' })
  if (!usuario.generalista && !(usuario.especialidades ?? []).length) {
    p.push({ codigo: 'especialidade', texto: 'Diga a sua especialidade (ou se atende como generalista).' })
  }
  if (!medico || medico.termos_versao !== TERMOS_VERSAO) p.push({ codigo: 'termos', texto: 'Leia e aceite os termos da rede.' })
  if (!medico || !(medico.aceita_video || medico.aceita_escrita)) {
    p.push({ codigo: 'modalidade', texto: 'Escolha como quer atender: vídeo, por escrito ou os dois.' })
  }
  if (!temChaveVigente) p.push({ codigo: 'chave', texto: 'Cadastre e confira a sua chave Pix.' })
  return p
}

/** Por que o médico não recebe pedido agora, na ordem em que ele resolve. */
export type MotivoFora =
  | 'nao_ativo'
  | 'desligado'
  | 'fora_do_horario'
  | 'termos'
  | 'sem_chave'
  | 'sem_modalidade'
  | 'modalidade_fechada'
  | 'em_consulta'

/**
 * Quando recebe pedido (migration 0052) e se está recebendo agora. A conta do
 * "agora" é a mesma da oferta (`tele_recebe_agora` e as travas de
 * `elegiveisComArea`), para o painel nunca dizer "recebendo" à toa.
 */
export async function recebimentoDo(
  m: any,
  temChave: boolean,
  regras: { videoAberto: boolean; escritaAberta: boolean },
  usuarioAtivo = true
) {
  const r = (
    await db.rawQuery(
      `SELECT tele_recebe_agora(true, m.recebe_modo, m.recebe_horarios, m.recebe_fuso, now()) AS no_horario,
              EXISTS (SELECT 1 FROM tele_pedidos p WHERE p.medico_id = m.id AND p.modalidade = 'video'
                         AND p.status IN ('aceito', 'pago', 'em_atendimento')) AS em_video
         FROM tele_medicos m WHERE m.id = ?`,
      [m.id]
    )
  ).rows[0]
  const faixas: Faixa[] = Array.isArray(m.recebe_horarios) ? m.recebe_horarios : []
  const porHorario = m.recebe_modo === 'horarios'
  const { abreEm, fechaEm } = porHorario ? proximasMudancas(faixas, m.recebe_fuso) : { abreEm: null, fechaEm: null }
  const video = !!m.aceita_video && regras.videoAberto
  const escrita = !!m.aceita_escrita && regras.escritaAberta
  let motivo: MotivoFora | null = null
  if (m.status !== 'ativo' || !usuarioAtivo) motivo = 'nao_ativo'
  else if (!m.recebe_ofertas) motivo = 'desligado'
  else if (porHorario && !r?.no_horario) motivo = 'fora_do_horario'
  else if (m.termos_versao !== TERMOS_VERSAO) motivo = 'termos'
  else if (!temChave) motivo = 'sem_chave'
  else if (!(m.aceita_video || m.aceita_escrita)) motivo = 'sem_modalidade'
  else if (!video && !escrita) motivo = 'modalidade_fechada'
  else if (r?.em_video && !escrita) motivo = 'em_consulta'
  return {
    ligado: !!m.recebe_ofertas,
    modo: m.recebe_modo as 'sempre' | 'horarios',
    horarios: faixas,
    fuso: m.recebe_fuso as string,
    desligadoEm: iso(m.recebe_desligado_em),
    desligadoMotivo: (m.recebe_desligado_motivo ?? null) as null | 'medico' | 'faltou_video' | 'admin',
    recebendoAgora: motivo === null,
    motivo,
    /** Fechado agora por horário: quando abre. Aberto por horário: quando fecha. */
    abreEm: abreEm ? abreEm.toISO() : null,
    fechaEm: fechaEm ? fechaEm.toISO() : null,
  }
}

export async function estadoDoMedico(userId: number) {
  const u = (
    await db.rawQuery(
      `SELECT u.id, u.full_name, u.email, u.cpf, u.phone, u.crm, u.crm_uf, u.crm_verificado_em, u.especialidades,
              u.generalista, c.plan AS clinica_plano, c.id AS clinica_id
         FROM users u LEFT JOIN clinics c ON c.id = u.clinic_id
        WHERE u.id = ?`,
      [userId]
    )
  ).rows[0]
  const m = (await db.rawQuery(`SELECT * FROM tele_medicos WHERE user_id = ?`, [userId])).rows[0] ?? null
  const config = await lerConfiguracao('tele.rede')
  const precos = await precosVigentes()
  const chaves = m ? await chavesDoMedico(Number(m.id)) : { vigente: null, proxima: null, pendente: null }

  let devolucao: { motivo: string | null; em: string | null } | null = null
  if (m && m.status === 'cadastro') {
    const ev = (
      await db.rawQuery(
        `SELECT motivo, em FROM tele_medico_eventos WHERE medico_id = ? AND de = 'em_analise' AND para = 'cadastro' ORDER BY id DESC LIMIT 1`,
        [m.id]
      )
    ).rows[0]
    if (ev) devolucao = { motivo: ev.motivo ?? null, em: iso(ev.em) }
  }
  const usouVidaas = !!(
    await db.rawQuery(`SELECT 1 FROM signature_log WHERE user_id = ? LIMIT 1`, [userId])
  ).rows[0]

  const especialidades = (u.especialidades ?? []).map((e: any) => ({
    codigo: e.codigo,
    principal: !!e.principal,
    nome: especialidadePorCodigo(e.codigo)?.nome ?? e.codigo,
  }))

  let podeEntrar = false
  let motivoNaoPode: string | null = null
  if (!m) {
    if (u.clinica_plano === 'consultorio' || u.clinica_plano === 'portal') podeEntrar = true
    else motivoNaoPode = 'No plano Clínica, a entrada na rede é combinada com o suporte do med.bula.'
  }

  const recebimento = m
    ? await recebimentoDo(m, !!chaves.vigente, { videoAberto: config.videoAberto !== false, escritaAberta: config.escritaAberta === true })
    : null

  return {
    podeEntrar,
    motivoNaoPode,
    usuario: {
      nome: u.full_name,
      email: u.email,
      cpfMascarado: mascararCpf(u.cpf) || null,
      temCpf: cpfValido(u.cpf),
      crm: u.crm,
      crmUf: u.crm_uf,
      crmVerificado: !!u.crm_verificado_em,
      especialidades,
      generalista: !!u.generalista,
      plano: u.clinica_plano,
    },
    medico: m
      ? {
          id: Number(m.id),
          status: m.status as StatusRede,
          aceitaVideo: !!m.aceita_video,
          aceitaEscrita: !!m.aceita_escrita,
          // Áreas em que recebe pedido: as que marcou; sem marcar, as especialidades do cadastro.
          areas: Array.isArray(m.atende_especialidades)
            ? (m.atende_especialidades as string[])
            : (Array.isArray(u.especialidades) ? u.especialidades : []).map((e: any) => String(e.codigo)),
          areasEscolhidas: Array.isArray(m.atende_especialidades),
          atendeGeral: m.atende_geral !== false,
          termosVersao: m.termos_versao,
          termosAceitosEm: iso(m.termos_aceitos_em),
          termosAtuais: m.termos_versao === TERMOS_VERSAO,
          recebimento,
          aprovadoEm: iso(m.aprovado_em),
          pausaOrigem: m.pausa_origem ?? null,
          pausaMotivo: m.pausa_motivo ?? null,
          removidoMotivo: m.removido_motivo ?? null,
          devolucao,
          criadoEm: iso(m.criado_em),
        }
      : null,
    pendencias: pendenciasDoMedico(u, m, !!chaves.vigente),
    chaves,
    chaveEmConferencia: !!chaves.pendente?.validacao && (PENDENTES as readonly string[]).includes(chaves.pendente.validacao.status),
    vidaas: { usou: usouVidaas },
    precos,
    termos: { versao: TERMOS_VERSAO, secoes: TERMOS_REDE },
    regras: {
      /** Modalidades abertas ao paciente agora (a fechada não gera pedido). */
      videoAberto: config.videoAberto !== false,
      escritaAberta: config.escritaAberta === true,
      escritasAbertasMax: config.escritasAbertasMax,
      modoRepasse: config.modoRepassePadrao,
      conferenciaPixLigada: config.pixValidacaoAtiva && efiConfigurada(),
    },
  }
}
