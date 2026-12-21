import { randomInt } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import { lerConfiguracao } from '#services/configuracoes'
import { comoAtor, iso, precosVigentes, RedeErro } from '#services/rede/comum'
import { avisarOfertas, criarOfertas, disponibilidade, elegiveisComArea } from '#services/rede/ofertas'
import { triar } from '#services/rede/triagem'
import { especialidadePorCodigo } from '#utils/especialidades_cfm'
import { criarCobranca, qrDaCobranca, removerCobranca } from '#services/dinheiro/cobrancas'
import { storage, storageKeys } from '#services/storage_service'
import { cpfValido, somenteDigitos } from '#utils/documentos'
import { celularMascarado, hashIp } from '#services/paciente/sessao'
import { dimensoes, EXTENSAO, FotoInvalida, prepararFoto } from '#services/paciente/fotos'
import { linkDaSalaAberta } from '#services/sala/sala'
import {
  ALARMES,
  ALARMES_VERSAO,
  CODIGOS_ALARME,
  CONSENTIMENTOS,
  CONSENTIMENTOS_VERSAO,
  ORIENTACAO_ALARME,
} from '#services/paciente/textos'

/**
 * Pedido de consulta avulsa visto e conduzido pelo paciente (etapa 4).
 *
 * Ordem do pedido: para quem → modalidade → sinais de alarme → o que sente e
 * fotos → consentimentos → enviar. O banco segura cada passagem (0041/0043);
 * aqui fica só o que é de aplicação: quem pode, limites e mensagens.
 *
 * O que o paciente escreveu só ele e o médico que aceitar veem. Admin e
 * portal enxergam estado, valores e horários.
 */

/** Em andamento: bloqueia novo pedido (a averiguação de ausência não bloqueia). */
const ANDAMENTO = ['aberto', 'aceito', 'pago', 'em_atendimento']
/** Ainda ligado à pessoa: os dados dela não mudam. */
const VIVOS = [...ANDAMENTO, 'paciente_ausente']
const ALFABETO = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
const MAX_FOTO = 10 * 1024 * 1024
const PARENTESCOS = ['filho', 'conjuge', 'pai_mae', 'outro'] as const

export const ROTULO_PEDIDO: Record<string, string> = {
  rascunho: 'Em preenchimento',
  aberto: 'Procurando médico',
  aceito: 'Aguardando o Pix',
  pago: 'Pago, aguardando o médico',
  em_atendimento: 'Em atendimento',
  paciente_ausente: 'Em averiguação',
  concluido: 'Concluída',
  alarme: 'Encaminhado ao pronto-socorro',
  sem_medico: 'Sem médico no momento',
  sem_pagamento: 'Pix não pago no prazo',
  cancelado: 'Cancelado',
  nao_atendido: 'Não atendido, Pix devolvido',
}

function novoCodigo() {
  let c = ''
  for (let i = 0; i < 8; i++) c += ALFABETO[randomInt(0, ALFABETO.length)]
  return c
}

function idade(nascimento: string | Date): number {
  const n = new Date(nascimento)
  const h = new Date()
  let a = h.getFullYear() - n.getFullYear()
  if (h.getMonth() < n.getMonth() || (h.getMonth() === n.getMonth() && h.getDate() < n.getDate())) a--
  return a
}

function serializarPessoa(p: any) {
  return {
    id: Number(p.id),
    titular: !!p.titular,
    nome: p.nome as string,
    nascimento: p.nascimento instanceof Date ? p.nascimento.toISOString().slice(0, 10) : String(p.nascimento).slice(0, 10),
    idade: idade(p.nascimento),
    sexo: p.sexo ?? null,
    cpf: p.cpf ?? null,
    parentesco: p.parentesco ?? null,
  }
}

// ------------------------------------------------------------------ conta

export async function eu(contaId: number) {
  const conta = (await db.rawQuery(`SELECT id, celular, criado_em FROM plat_contas WHERE id = ?`, [contaId])).rows[0]
  const pessoas = (await db.rawQuery(`SELECT * FROM plat_pessoas WHERE conta_id = ? AND ativo ORDER BY titular DESC, id`, [contaId])).rows
  const vivo = (
    await db.rawQuery(`SELECT codigo, status FROM tele_pedidos WHERE conta_id = ? AND status = ANY(?) ORDER BY id DESC LIMIT 1`, [contaId, ANDAMENTO])
  ).rows[0]
  const [precos, disp, rede] = await Promise.all([precosVigentes(), disponibilidade(), lerConfiguracao('tele.rede')])
  return {
    conta: { id: Number(conta.id), celular: celularMascarado(conta.celular) },
    pessoas: pessoas.map(serializarPessoa),
    pedidoVivo: vivo ? { codigo: vivo.codigo, status: vivo.status } : null,
    precos,
    disponibilidade: disp,
    modalidades: { video: rede.videoAberto, escrita: rede.escritaAberta },
    regras: { minutosOferta: rede.minutosOferta, minutosPagamento: rede.minutosPagamento, maxFotos: 8, maxFotoMb: 10 },
    alarmes: { versao: ALARMES_VERSAO, itens: ALARMES, orientacao: ORIENTACAO_ALARME },
    consentimentos: { versao: CONSENTIMENTOS_VERSAO, itens: CONSENTIMENTOS },
  }
}

export interface DadosPessoa {
  titular?: boolean
  nome: string
  nascimento: string
  sexo?: string | null
  cpf?: string | null
  parentesco?: string | null
}

/** Cria ou edita uma pessoa da conta. A primeira é o titular (adulto, com CPF). */
export async function salvarPessoa(contaId: number, dados: DadosPessoa, pessoaId?: number) {
  const nome = String(dados.nome ?? '').replace(/\s+/g, ' ').trim()
  if (nome.length < 3 || !nome.includes(' ')) throw new RedeErro(422, 'Informe o nome completo.', 'NOME')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dados.nascimento ?? ''))) throw new RedeErro(422, 'Informe a data de nascimento.', 'NASCIMENTO')
  const sexo = dados.sexo && ['M', 'F', 'O'].includes(dados.sexo) ? dados.sexo : null
  const cpf = dados.cpf ? somenteDigitos(dados.cpf) : null
  if (cpf && !cpfValido(cpf)) throw new RedeErro(422, 'CPF inválido.', 'CPF')

  return db.transaction(async (trx) => {
    const titular = (await trx.rawQuery(`SELECT * FROM plat_pessoas WHERE conta_id = ? AND titular FOR UPDATE`, [contaId])).rows[0]
    const ehTitular = pessoaId ? Number(titular?.id) === pessoaId : !titular
    if (ehTitular) {
      if (!cpf) throw new RedeErro(422, 'O CPF de quem paga é obrigatório (vai no Pix e no recibo).', 'CPF')
      if (idade(dados.nascimento) < 18) {
        throw new RedeErro(422, 'A conta é de um adulto. Para atender um menor, cadastre-se e inclua o menor como dependente.', 'MENOR')
      }
    } else {
      if (!titular) throw new RedeErro(422, 'Cadastre primeiro os seus dados.', 'SEM_TITULAR')
      if (!PARENTESCOS.includes(dados.parentesco as any)) throw new RedeErro(422, 'Informe o parentesco.', 'PARENTESCO')
    }
    if (pessoaId) {
      const atual = (await trx.rawQuery(`SELECT * FROM plat_pessoas WHERE id = ? AND conta_id = ? AND ativo FOR UPDATE`, [pessoaId, contaId])).rows[0]
      if (!atual) throw new RedeErro(404, 'Pessoa não encontrada.')
      const emUso = (
        await trx.rawQuery(
          `SELECT 1 FROM tele_pedidos WHERE status = ANY(?) AND (pessoa_id = ? OR (? AND conta_id = ?)) LIMIT 1`,
          [VIVOS, pessoaId, ehTitular, contaId]
        )
      ).rows[0]
      if (emUso) throw new RedeErro(409, 'Há uma consulta em andamento. Os dados podem ser alterados depois que ela terminar.', 'EM_USO')
      const r = await trx.rawQuery(
        `UPDATE plat_pessoas SET nome = ?, nascimento = ?, sexo = ?, cpf = ?, parentesco = ? WHERE id = ? RETURNING *`,
        [nome, dados.nascimento, sexo, cpf, ehTitular ? null : (dados.parentesco ?? null), pessoaId] as any[]
      )
      return serializarPessoa(r.rows[0])
    }
    const r = await trx.rawQuery(
      `INSERT INTO plat_pessoas (conta_id, titular, nome, nascimento, sexo, cpf, parentesco) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      [contaId, ehTitular, nome, dados.nascimento, sexo, cpf, ehTitular ? null : (dados.parentesco ?? null)] as any[]
    )
    return serializarPessoa(r.rows[0])
  })
}

export async function removerDependente(contaId: number, pessoaId: number) {
  const p = (await db.rawQuery(`SELECT * FROM plat_pessoas WHERE id = ? AND conta_id = ? AND ativo`, [pessoaId, contaId])).rows[0]
  if (!p) throw new RedeErro(404, 'Pessoa não encontrada.')
  if (p.titular) throw new RedeErro(422, 'O titular da conta não é removido.')
  const emUso = (await db.rawQuery(`SELECT 1 FROM tele_pedidos WHERE pessoa_id = ? AND status = ANY(?)`, [pessoaId, VIVOS])).rows[0]
  if (emUso) throw new RedeErro(409, 'Há uma consulta em andamento para esta pessoa.', 'EM_USO')
  await db.rawQuery(`UPDATE plat_pessoas SET ativo = false WHERE id = ?`, [pessoaId])
}

// ----------------------------------------------------------------- pedido

async function pedidoDaConta(client: any, contaId: number, codigo: string, travar = false) {
  const p = (
    await client.rawQuery(`SELECT * FROM tele_pedidos WHERE codigo = ? AND conta_id = ?${travar ? ' FOR UPDATE' : ''}`, [
      String(codigo ?? '').toUpperCase(),
      contaId,
    ])
  ).rows[0]
  if (!p) throw new RedeErro(404, 'Pedido não encontrado.')
  return p
}

export interface Origem {
  tipo?: string | null
  ref?: string | null
  url?: string | null
}
const TIPOS_ORIGEM = ['bula', 'doenca', 'pergunta', 'medico', 'direto', 'outro']

/**
 * Começa (ou retoma) o pedido. Com sinal de alarme marcado o pedido nasce e
 * fecha na hora em 'alarme', sem a queixa e sem cobrança.
 */
export async function comecarPedido(
  contaId: number,
  dados: { pessoaId: number; modalidade: 'video' | 'escrita'; alarmes: string[]; origem?: Origem }
) {
  const alarmes = [...new Set((dados.alarmes ?? []).filter((a) => CODIGOS_ALARME.has(a)))]
  const redeCfg = await lerConfiguracao('tele.rede')
  if (!(dados.modalidade === 'video' ? redeCfg.videoAberto : redeCfg.escritaAberta)) {
    throw new RedeErro(409, 'Esta modalidade não está disponível no momento.', 'MODALIDADE_FECHADA')
  }
  return db.transaction(async (trx) => {
    await comoAtor(trx, 'paciente', contaId, null)
    const pessoa = (await trx.rawQuery(`SELECT id FROM plat_pessoas WHERE id = ? AND conta_id = ? AND ativo`, [dados.pessoaId, contaId])).rows[0]
    if (!pessoa) throw new RedeErro(422, 'Escolha para quem é a consulta.', 'PESSOA')
    const vivo = (await trx.rawQuery(`SELECT codigo FROM tele_pedidos WHERE conta_id = ? AND status = ANY(?) LIMIT 1`, [contaId, ANDAMENTO])).rows[0]
    if (vivo && !alarmes.length) {
      throw new RedeErro(409, 'Você já tem uma consulta em andamento.', 'PEDIDO_EM_ANDAMENTO', { codigo: vivo.codigo })
    }
    // Um rascunho por conta: retoma o que existe.
    let p = (
      await trx.rawQuery(`SELECT * FROM tele_pedidos WHERE conta_id = ? AND status = 'rascunho' ORDER BY id DESC LIMIT 1 FOR UPDATE`, [contaId])
    ).rows[0]
    const origemTipo = TIPOS_ORIGEM.includes(String(dados.origem?.tipo)) ? dados.origem!.tipo : null
    if (!p) {
      for (let tentativa = 0; tentativa < 5 && !p; tentativa++) {
        try {
          p = (
            await trx.rawQuery(
              `INSERT INTO tele_pedidos (codigo, conta_id, pessoa_id, modalidade, origem_tipo, origem_ref, origem_url)
               VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *`,
              [
                novoCodigo(),
                contaId,
                dados.pessoaId,
                dados.modalidade,
                origemTipo ?? null,
                String(dados.origem?.ref ?? '').slice(0, 120) || null,
                String(dados.origem?.url ?? '').slice(0, 500) || null,
              ] as any[]
            )
          ).rows[0]
        } catch (e: any) {
          if (e?.constraint !== 'tele_pedidos_codigo_unq') throw e
        }
      }
    } else {
      p = (await trx.rawQuery(`UPDATE tele_pedidos SET pessoa_id = ?, modalidade = ? WHERE id = ? RETURNING *`, [dados.pessoaId, dados.modalidade, p.id]))
        .rows[0]
    }
    if (alarmes.length) {
      await comoAtor(trx, 'paciente', contaId, 'Sinal de alarme marcado')
      p = (
        await trx.rawQuery(`UPDATE tele_pedidos SET status = 'alarme', alarme_motivo = ?, queixa = NULL WHERE id = ? RETURNING *`, [
          alarmes.join(',').slice(0, 120),
          p.id,
        ])
      ).rows[0]
    }
    return p.codigo as string
  })
}

/** Texto do que sente (só no rascunho). */
export async function salvarQueixa(contaId: number, codigo: string, queixa: string) {
  const texto = String(queixa ?? '').trim()
  if (texto.length > 4000) throw new RedeErro(422, 'Texto longo demais (até 4.000 caracteres).', 'QUEIXA')
  await db.transaction(async (trx) => {
    await comoAtor(trx, 'paciente', contaId, null)
    const p = await pedidoDaConta(trx, contaId, codigo, true)
    if (p.status !== 'rascunho') throw new RedeErro(409, 'O pedido já foi enviado.', 'JA_ENVIADO')
    await trx.rawQuery(`UPDATE tele_pedidos SET queixa = ? WHERE id = ?`, [texto || null, p.id])
  })
}

export async function anexarFoto(contaId: number, codigo: string, bruto: Buffer) {
  if (bruto.length > MAX_FOTO) throw new RedeErro(413, 'Foto acima de 10 MB.', 'FOTO_GRANDE')
  const p = await pedidoDaConta(db, contaId, codigo)
  if (!['rascunho', 'aberto', 'aceito', 'pago', 'em_atendimento'].includes(p.status)) {
    throw new RedeErro(409, 'Este pedido não aceita mais fotos.', 'FOTO_FECHADO')
  }
  let foto
  try {
    foto = prepararFoto(bruto)
  } catch (e) {
    if (e instanceof FotoInvalida) throw new RedeErro(422, e.message, 'FOTO_INVALIDA')
    throw e
  }
  const n = (await db.rawQuery(`SELECT count(*) AS n FROM tele_pedido_anexos WHERE pedido_id = ? AND apagado_em IS NULL`, [p.id])).rows[0].n
  if (Number(n) >= 8) throw new RedeErro(422, 'Até 8 fotos por pedido.', 'FOTO_LIMITE')
  const chave = storageKeys.pedidoAnexo({ pedidoId: Number(p.id), ext: EXTENSAO[foto.mime] })
  await storage().put(chave, foto.dados, { contentType: foto.mime })
  const d = dimensoes(foto.dados, foto.mime)
  const cabe = (v?: number) => (v && v > 0 && v <= 32767 ? v : null)
  try {
    const r = await db.rawQuery(
      `INSERT INTO tele_pedido_anexos (pedido_id, chave_s3, mime, bytes, largura, altura) VALUES (?, ?, ?, ?, ?, ?) RETURNING id, mime, bytes, largura, altura, criado_em`,
      [p.id, chave, foto.mime, foto.dados.length, cabe(d?.largura), cabe(d?.altura)]
    )
    return serializarAnexo(r.rows[0])
  } catch (e) {
    await storage().delete(chave).catch(() => {})
    throw e
  }
}

const serializarAnexo = (a: any) => ({
  id: Number(a.id),
  mime: a.mime,
  bytes: Number(a.bytes),
  largura: a.largura == null ? null : Number(a.largura),
  altura: a.altura == null ? null : Number(a.altura),
  criadoEm: iso(a.criado_em),
})

export async function apagarFoto(contaId: number, codigo: string, anexoId: number) {
  const p = await pedidoDaConta(db, contaId, codigo)
  if (p.status !== 'rascunho') throw new RedeErro(409, 'Depois de enviado, a foto fica com o pedido.', 'JA_ENVIADO')
  const a = (
    await db.rawQuery(`UPDATE tele_pedido_anexos SET apagado_em = now() WHERE id = ? AND pedido_id = ? AND apagado_em IS NULL RETURNING chave_s3`, [
      anexoId,
      p.id,
    ])
  ).rows[0]
  if (!a) throw new RedeErro(404, 'Foto não encontrada.')
  await storage().delete(a.chave_s3).catch(() => {})
}

/** A foto em si, para o próprio paciente. */
export async function fotoDoPaciente(contaId: number, anexoId: number) {
  const a = (
    await db.rawQuery(
      `SELECT a.chave_s3, a.mime FROM tele_pedido_anexos a JOIN tele_pedidos p ON p.id = a.pedido_id
        WHERE a.id = ? AND p.conta_id = ? AND a.apagado_em IS NULL`,
      [anexoId, contaId]
    )
  ).rows[0]
  if (!a) throw new RedeErro(404, 'Foto não encontrada.')
  return { mime: a.mime as string, dados: await storage().get(a.chave_s3) }
}

/**
 * Envia o pedido: confere os consentimentos, congela o preço e oferta aos
 * médicos disponíveis. Sem médico disponível agora, o pedido fica em
 * rascunho e nada é cobrado (o paciente pode tentar de novo ou trocar a
 * modalidade).
 */
export async function enviarPedido(contaId: number, codigo: string, dados: { consentimentos: string[]; versao: string }, ip: string | null) {
  const exigidos = CONSENTIMENTOS.map((c) => c.tipo)
  if (dados.versao !== CONSENTIMENTOS_VERSAO) {
    throw new RedeErro(409, 'Os termos foram atualizados. Leia de novo antes de enviar.', 'TERMOS_NOVOS')
  }
  if (!exigidos.every((t) => dados.consentimentos?.includes(t))) {
    throw new RedeErro(422, 'Para enviar, é preciso concordar com os três pontos.', 'CONSENTIMENTOS')
  }
  const rede = await lerConfiguracao('tele.rede')
  // Triagem por IA antes da transação (pode levar alguns segundos e nunca
  // segura o pedido: falha ou demora vira clínica geral).
  const previa = await pedidoDaConta(db, contaId, codigo)
  if (previa.status !== 'rascunho') throw new RedeErro(409, 'O pedido já foi enviado.', 'JA_ENVIADO')
  if (!previa.queixa || previa.queixa.trim().length < 10) throw new RedeErro(422, 'Conte em poucas palavras o que está sentindo.', 'QUEIXA')
  const pessoaDaTriagem = (await db.rawQuery(`SELECT nome, nascimento, sexo FROM plat_pessoas WHERE id = ?`, [previa.pessoa_id])).rows[0]
  const triagem = await triar(previa.queixa, pessoaDaTriagem ?? {})
  const resultado = await db.transaction(async (trx) => {
    await comoAtor(trx, 'paciente', contaId, null)
    const p = await pedidoDaConta(trx, contaId, codigo, true)
    if (p.status !== 'rascunho') throw new RedeErro(409, 'O pedido já foi enviado.', 'JA_ENVIADO')
    if (!p.queixa || p.queixa.trim().length < 10) throw new RedeErro(422, 'Conte em poucas palavras o que está sentindo.', 'QUEIXA')
    if (!(p.modalidade === 'video' ? rede.videoAberto : rede.escritaAberta)) {
      throw new RedeErro(409, 'Esta modalidade não está disponível no momento.', 'MODALIDADE_FECHADA')
    }
    // A queixa mudou entre a triagem e o envio: a área lida não vale.
    const area = p.queixa === previa.queixa ? triagem : { especialidade: null, origem: 'padrao' as const, modelo: null }
    const titular = (await trx.rawQuery(`SELECT cpf FROM plat_pessoas WHERE conta_id = ? AND titular`, [contaId])).rows[0]
    if (!titular?.cpf) throw new RedeErro(422, 'Informe o seu CPF antes de enviar (vai no Pix).', 'CPF')
    const preco = (await precosVigentes(trx))[p.modalidade as 'video' | 'escrita']
    if (!preco) throw new RedeErro(503, 'Esta modalidade ainda não está disponível.', 'SEM_PRECO')
    const elegiveis = await elegiveisComArea(p.modalidade, area.especialidade, trx)
    if (!elegiveis.length) {
      throw new RedeErro(409, 'Nenhum médico disponível agora para esta modalidade. Nada foi cobrado.', 'SEM_MEDICO_AGORA')
    }
    // Primeiro quem atende a área; sem ninguém da área disponível, já vai a todos.
    const daArea = elegiveis.filter((m) => m.naArea).map((m) => m.id)
    const paraTodos = daArea.length === 0
    const medicos = paraTodos ? elegiveis.map((m) => m.id) : daArea
    const ipH = hashIp(ip)
    for (const tipo of exigidos) {
      await trx.rawQuery(`INSERT INTO tele_consentimentos (pedido_id, tipo, versao, ip_hash) VALUES (?, ?, ?, ?)`, [p.id, tipo, CONSENTIMENTOS_VERSAO, ipH])
    }
    let aberto
    try {
      aberto = (
        await trx.rawQuery(
          `UPDATE tele_pedidos SET status = 'aberto', preco_id = ?, honorario_centavos = ?, taxa_centavos = ?, total_centavos = ?,
                  oferta_expira_em = now() + make_interval(mins => ?),
                  especialidade = ?, triagem_origem = ?, triagem_modelo = ?, triagem_em = now(),
                  oferta_geral_em = CASE WHEN ? THEN now() END
            WHERE id = ? RETURNING *`,
          [
            preco.id,
            preco.honorarioCentavos,
            preco.taxaCentavos,
            preco.totalCentavos,
            rede.minutosOferta,
            area.especialidade,
            area.origem,
            area.modelo ? area.modelo.slice(0, 80) : null,
            paraTodos,
            p.id,
          ] as any[]
        )
      ).rows[0]
    } catch (e: any) {
      if (e?.constraint === 'tele_pedidos_um_vivo_por_conta') {
        throw new RedeErro(409, 'Você já tem uma consulta em andamento.', 'PEDIDO_EM_ANDAMENTO')
      }
      throw e
    }
    const envios = await criarOfertas(trx, aberto, medicos, paraTodos ? 2 : 1)
    return { aberto, envios }
  })
  logger.info({ pedido: resultado.aberto.id, ofertas: resultado.envios.length }, '[paciente] pedido enviado')
  // O WhatsApp sai depois do commit e não segura a resposta do paciente.
  setImmediate(() => {
    avisarOfertas(resultado.aberto, resultado.envios).catch((e) => logger.error({ erro: e?.message }, '[rede] aviso das ofertas falhou'))
  })
  return resultado.aberto.codigo as string
}

/** Cancelar antes de pagar. Se o Pix entrou nesse meio-tempo, o pagamento vale. */
export async function cancelarPedido(contaId: number, codigo: string) {
  const p = await pedidoDaConta(db, contaId, codigo)
  if (!['rascunho', 'aberto', 'aceito'].includes(p.status)) {
    throw new RedeErro(409, p.status === 'pago' ? 'O Pix já foi pago; a consulta segue.' : 'Este pedido não pode mais ser cancelado.', 'NAO_CANCELA')
  }
  if (p.status === 'aceito') {
    const cobs = (await db.rawQuery(`SELECT id, status FROM tele_cobrancas WHERE pedido_id = ? AND status IN ('criando', 'ativa', 'paga')`, [p.id])).rows
    for (const c of cobs) {
      if (c.status === 'criando') throw new RedeErro(409, 'O Pix está sendo gerado. Tente cancelar de novo em alguns segundos.', 'PIX_GERANDO')
      const r = await removerCobranca(Number(c.id))
      if (r.status === 'paga') throw new RedeErro(409, 'O Pix já foi pago; a consulta segue.', 'JA_PAGO')
      if (r.status !== 'removida') throw new RedeErro(409, 'Não deu para cancelar o Pix agora. Tente de novo.', 'PIX_NAO_REMOVIDO')
    }
  }
  await db.transaction(async (trx) => {
    await comoAtor(trx, 'paciente', contaId, 'Cancelado pelo paciente')
    const r = await trx.rawQuery(`UPDATE tele_pedidos SET status = 'cancelado' WHERE id = ? AND status IN ('rascunho', 'aberto', 'aceito') RETURNING id`, [p.id])
    if (!r.rows[0]) throw new RedeErro(409, 'O pedido mudou de situação. Atualize a tela.', 'MUDOU')
  })
}

// --------------------------------------------------------------- leitura

const qrCache = new Map<number, { img: string; ate: number }>()

export async function qrDoPedido(contaId: number, codigo: string) {
  const p = await pedidoDaConta(db, contaId, codigo)
  const c = (await db.rawQuery(`SELECT id, expira_em FROM tele_cobrancas WHERE pedido_id = ? AND status = 'ativa' ORDER BY id DESC LIMIT 1`, [p.id])).rows[0]
  if (!c) throw new RedeErro(404, 'Sem Pix ativo.')
  const id = Number(c.id)
  const guardado = qrCache.get(id)
  if (guardado && guardado.ate > Date.now()) return guardado.img
  const img = await qrDaCobranca(id)
  if (!img) throw new RedeErro(502, 'O QR Code não veio. Use o Pix copia e cola.', 'SEM_QR')
  qrCache.set(id, { img, ate: new Date(c.expira_em).getTime() })
  for (const [k, v] of qrCache) if (v.ate < Date.now()) qrCache.delete(k)
  return img
}

/** Nome da especialidade principal do médico, só quando ele tem RQE dela. */
function especialidadeComRqe(lista: unknown): string | null {
  const l = Array.isArray(lista) ? (lista as Array<{ codigo: string; rqe: string | null; principal: boolean }>) : []
  const comRqe = l.filter((e) => e && String(e.rqe ?? '').trim())
  const e = comRqe.find((x) => x.principal) ?? comRqe[0]
  return e ? (especialidadePorCodigo(e.codigo)?.nome ?? null) : null
}

/** Última tentativa de criar a cobrança pela tela do paciente, por pedido. */
const tentativaDeCobranca = new Map<number, number>()

export async function pedidoDoPaciente(contaId: number, codigo: string) {
  let p = await pedidoDaConta(db, contaId, codigo)
  // Aceito sem nenhuma cobrança (a criação no aceite falhou): tenta já. A tela
  // consulta a cada 3 s; com a Efí fora, uma tentativa a cada 30 s por pedido
  // basta (o varredor também tenta).
  if (p.status === 'aceito') {
    const tem = (await db.rawQuery(`SELECT 1 FROM tele_cobrancas WHERE pedido_id = ? LIMIT 1`, [p.id])).rows[0]
    const ultima = tentativaDeCobranca.get(Number(p.id)) ?? 0
    if (!tem && Date.now() - ultima > 30_000 && new Date(p.pagamento_expira_em).getTime() - Date.now() > 60_000) {
      tentativaDeCobranca.set(Number(p.id), Date.now())
      for (const [k, v] of tentativaDeCobranca) if (Date.now() - v > 10 * 60_000) tentativaDeCobranca.delete(k)
      await criarCobranca(Number(p.id)).catch((e) => logger.warn({ pedido: p.id, erro: e?.message }, '[paciente] cobrança não criada'))
      p = await pedidoDaConta(db, contaId, codigo)
    }
  }
  const pessoa = (await db.rawQuery(`SELECT * FROM plat_pessoas WHERE id = ?`, [p.pessoa_id])).rows[0]
  const anexos = (
    await db.rawQuery(`SELECT id, mime, bytes, largura, altura, criado_em FROM tele_pedido_anexos WHERE pedido_id = ? AND apagado_em IS NULL ORDER BY id`, [p.id])
  ).rows
  const medico = p.medico_id
    ? (
        await db.rawQuery(
          `SELECT u.full_name, u.crm, u.crm_uf, u.especialidades FROM tele_medicos m JOIN users u ON u.id = m.user_id WHERE m.id = ?`,
          [p.medico_id]
        )
      ).rows[0]
    : null
  const cob =
    p.status === 'aceito' || ['pago', 'em_atendimento', 'paciente_ausente', 'concluido', 'nao_atendido'].includes(p.status)
      ? (
          await db.rawQuery(
            `SELECT id, status, copia_cola, expira_em, paga_em, pago_valor_centavos, pagador_nome, e2e FROM tele_cobrancas
              WHERE pedido_id = ? ORDER BY (status = 'paga') DESC, id DESC LIMIT 1`,
            [p.id]
          )
        ).rows[0]
      : null
  const ofertas = p.status === 'aberto' ? Number((await db.rawQuery(`SELECT count(*) AS n FROM tele_ofertas WHERE pedido_id = ?`, [p.id])).rows[0].n) : null
  const devolucao = ['nao_atendido', 'cancelado', 'sem_pagamento'].includes(p.status)
    ? (
        await db.rawQuery(
          `SELECT d.status, d.concluida_em FROM tele_devolucoes d JOIN tele_cobrancas c ON c.id = d.cobranca_id
            WHERE c.pedido_id = ? ORDER BY d.id DESC LIMIT 1`,
          [p.id]
        )
      ).rows[0]
    : null
  const alarmes = p.alarme_motivo ? String(p.alarme_motivo).split(',') : []
  const sala = ['pago', 'em_atendimento'].includes(p.status) ? await linkDaSalaAberta(p.appointment_id ? Number(p.appointment_id) : null) : null
  return {
    codigo: p.codigo,
    status: p.status,
    rotulo: ROTULO_PEDIDO[p.status] ?? p.status,
    modalidade: p.modalidade,
    pessoa: pessoa ? { id: Number(pessoa.id), nome: pessoa.nome, titular: !!pessoa.titular } : null,
    queixa: p.queixa ?? null,
    anexos: anexos.map(serializarAnexo),
    valores: p.preco_id
      ? { honorarioCentavos: Number(p.honorario_centavos), taxaCentavos: Number(p.taxa_centavos), totalCentavos: Number(p.total_centavos) }
      : null,
    ofertas,
    ofertaExpiraEm: iso(p.oferta_expira_em),
    pagamentoExpiraEm: iso(p.pagamento_expira_em),
    // "Especialista" só aparece ao paciente com RQE registrado (CFM 2.336/2023).
    medico: medico ? { nome: medico.full_name, crm: medico.crm, crmUf: medico.crm_uf, especialidade: especialidadeComRqe(medico.especialidades) } : null,
    pix:
      cob && p.status === 'aceito'
        ? { status: cob.status, copiaCola: cob.status === 'ativa' ? cob.copia_cola : null, expiraEm: iso(cob.expira_em) }
        : p.status === 'aceito'
          ? { status: 'gerando', copiaCola: null, expiraEm: null }
          : null,
    recibo:
      cob?.status === 'paga'
        ? {
            pagoEm: iso(cob.paga_em),
            valorCentavos: Number(cob.pago_valor_centavos),
            pagador: cob.pagador_nome ?? null,
            e2e: cob.e2e ?? null,
          }
        : null,
    sala,
    /** Orientação do médico ao encerrar: 'resolvido' ou 'presencial'. */
    desfecho: p.status === 'concluido' && ['resolvido', 'presencial'].includes(p.desfecho) ? (p.desfecho as string) : null,
    devolucao: devolucao ? { status: devolucao.status, devolvidaEm: devolucao.status === 'devolvido' ? iso(devolucao.concluida_em) : null } : null,
    alarme: alarmes.length
      ? {
          ...ORIENTACAO_ALARME,
          autolesao: alarmes.includes('autolesao') ? ORIENTACAO_ALARME.autolesao : null,
          itens: ALARMES.filter((a) => alarmes.includes(a.codigo)).map((a) => a.texto),
        }
      : null,
    criadoEm: iso(p.criado_em),
    enviadoEm: iso(p.enviado_em),
    aceitoEm: iso(p.aceito_em),
    pagoEm: iso(p.pago_em),
    encerradoEm: iso(p.encerrado_em),
  }
}

export async function pedidosDaConta(contaId: number) {
  const r = await db.rawQuery(
    `SELECT p.codigo, p.status, p.modalidade, p.total_centavos, p.criado_em, p.pago_em, p.encerrado_em, pe.nome AS pessoa, u.full_name AS medico
       FROM tele_pedidos p JOIN plat_pessoas pe ON pe.id = p.pessoa_id
       LEFT JOIN tele_medicos m ON m.id = p.medico_id LEFT JOIN users u ON u.id = m.user_id
      WHERE p.conta_id = ? AND p.status <> 'rascunho'
      ORDER BY p.id DESC LIMIT 50`,
    [contaId]
  )
  return r.rows.map((p: any) => ({
    codigo: p.codigo,
    status: p.status,
    rotulo: ROTULO_PEDIDO[p.status] ?? p.status,
    modalidade: p.modalidade,
    totalCentavos: p.total_centavos == null ? null : Number(p.total_centavos),
    pessoa: p.pessoa,
    medico: p.medico ?? null,
    criadoEm: iso(p.criado_em),
    pagoEm: iso(p.pago_em),
    encerradoEm: iso(p.encerrado_em),
  }))
}

// -------------------------------------------------------------- varredor

/**
 * Prazos que não dependem de dinheiro: oferta vencida vira sem médico;
 * rascunho parado há 1 dia é cancelado; queixa e fotos de pedido encerrado
 * sem atendimento saem depois de 30 dias (decisão de 19/12).
 */
export async function varrerPedidos() {
  const { encerrarSemMedico, abrirOfertasParaTodos } = await import('#services/rede/ofertas')
  await abrirOfertasParaTodos().catch((e) => logger.warn({ erro: e?.message }, '[paciente] segunda onda falhou'))
  const { varrerMedicosAusentes } = await import('#services/rede/atendimento')
  await varrerMedicosAusentes().catch((e) => logger.warn({ erro: e?.message }, '[paciente] falta de médico não varrida'))
  const vencidos = (await db.rawQuery(`SELECT id FROM tele_pedidos WHERE status = 'aberto' AND oferta_expira_em <= now() LIMIT 50`)).rows
  for (const v of vencidos) {
    await encerrarSemMedico(Number(v.id)).catch((e) => logger.warn({ pedido: v.id, erro: e?.message }, '[paciente] sem médico falhou'))
  }
  const parados = (await db.rawQuery(`SELECT id, conta_id FROM tele_pedidos WHERE status = 'rascunho' AND criado_em < now() - interval '1 day' LIMIT 50`)).rows
  for (const r of parados) {
    await db
      .transaction(async (trx) => {
        await comoAtor(trx, 'sistema', null, 'Rascunho abandonado')
        await trx.rawQuery(`UPDATE tele_pedidos SET status = 'cancelado' WHERE id = ? AND status = 'rascunho'`, [r.id])
      })
      .catch((e) => logger.warn({ pedido: r.id, erro: e?.message }, '[paciente] rascunho não cancelado'))
  }
  const antigos = (
    await db.rawQuery(
      `SELECT id FROM tele_pedidos
        WHERE status IN ('alarme', 'sem_medico', 'sem_pagamento', 'cancelado') AND encerrado_em < now() - interval '30 days'
          AND (queixa IS NOT NULL OR EXISTS (SELECT 1 FROM tele_pedido_anexos a WHERE a.pedido_id = tele_pedidos.id AND a.apagado_em IS NULL))
        LIMIT 50`
    )
  ).rows
  for (const a of antigos) {
    try {
      await db.rawQuery(`UPDATE tele_pedidos SET queixa = NULL WHERE id = ? AND queixa IS NOT NULL`, [a.id])
      const fotos = (await db.rawQuery(`UPDATE tele_pedido_anexos SET apagado_em = now() WHERE pedido_id = ? AND apagado_em IS NULL RETURNING chave_s3`, [a.id])).rows
      for (const f of fotos) await storage().delete(f.chave_s3).catch(() => {})
    } catch (e: any) {
      logger.warn({ pedido: a.id, erro: e?.message }, '[paciente] limpeza de 30 dias falhou')
    }
  }
}
