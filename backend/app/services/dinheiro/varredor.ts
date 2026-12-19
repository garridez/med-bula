import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import { efiConfigurada } from '#services/efi/cliente'
import { lerConfiguracao } from '#services/configuracoes'
import { conferirCobranca, criarCobranca, encerrarSemPagamento, vencerCobranca } from '#services/dinheiro/cobrancas'
import { conferirDevolucao, enviarDevolucao } from '#services/dinheiro/devolucoes'
import { conferirPagamento, enviarPagamento, montarEnviosAutomaticos } from '#services/dinheiro/pagamentos'
import { conciliar } from '#services/dinheiro/conciliacao'
import { processarEvento } from '#services/dinheiro/webhook'
import { agoraBrasilia } from '#services/dinheiro/comum'

/**
 * Uma volta do varredor do dinheiro (start/dinheiro.ts chama a cada 20 s).
 * Não decide nada sozinho: só pergunta à Efí e aplica, e termina o que ficou
 * no meio (processo que caiu entre gravar e chamar, webhook que não veio).
 * Cada passo isola o próprio erro.
 */
export async function varrerDinheiro() {
  const passo = async (nome: string, fn: () => Promise<unknown>) => {
    try {
      await fn()
    } catch (e: any) {
      if (e?.code === '42P01') throw e
      logger.warn({ passo: nome, erro: e?.message }, '[dinheiro] varredor: passo falhou')
    }
  }
  const ids = async (sql: string, params: unknown[] = []) => (await db.rawQuery(sql, params)).rows.map((r: any) => Number(r.id))
  const cada = async (lista: number[], fn: (id: number) => Promise<unknown>) => {
    for (const id of lista) {
      try {
        await fn(id)
      } catch (e: any) {
        logger.warn({ id, erro: e?.message }, '[dinheiro] varredor: item falhou')
      }
    }
  }

  // Pedido aceito que passou do prazo sem cobrança viva: sem pagamento.
  await passo('prazo do pedido', async () =>
    cada(
      await ids(
        `SELECT p.id FROM tele_pedidos p
          WHERE p.status = 'aceito' AND p.pagamento_expira_em <= now()
            AND NOT EXISTS (SELECT 1 FROM tele_cobrancas c WHERE c.pedido_id = p.id AND c.status IN ('criando', 'ativa', 'paga'))
          LIMIT 50`
      ),
      encerrarSemPagamento
    )
  )
  if (!efiConfigurada()) return

  await passo('cobranças', async () => {
    // Pedido aceito sem nenhuma cobrança (a criação no aceite não chegou a
    // gravar): cria. Cobrança que falhou não é refeita sozinha.
    await cada(
      await ids(
        `SELECT p.id FROM tele_pedidos p
          WHERE p.status = 'aceito' AND p.pagamento_expira_em > now() + interval '60 seconds'
            AND NOT EXISTS (SELECT 1 FROM tele_cobrancas c WHERE c.pedido_id = p.id)
          LIMIT 20`
      ),
      criarCobranca
    )
    await cada(
      await ids(
        `SELECT id FROM tele_cobrancas
          WHERE (status = 'criando' AND criada_em < now() - interval '10 seconds')
             OR (status = 'ativa' AND coalesce(ultima_consulta_em, criada_em) < now() - interval '15 seconds' AND expira_em > now())
          ORDER BY criada_em LIMIT 50`
      ),
      conferirCobranca
    )
    await cada(await ids(`SELECT id FROM tele_cobrancas WHERE status = 'ativa' AND expira_em <= now() LIMIT 50`), vencerCobranca)
    // Paga com o pedido ainda aceito (o passo de efetivar falhou antes).
    await cada(
      await ids(
        `SELECT c.id FROM tele_cobrancas c JOIN tele_pedidos p ON p.id = c.pedido_id
          WHERE c.status = 'paga' AND p.status = 'aceito' LIMIT 20`
      ),
      conferirCobranca
    )
  })

  await passo('devoluções', async () => {
    await cada(await ids(`SELECT id FROM tele_devolucoes WHERE status = 'pendente' ORDER BY criada_em LIMIT 20`), enviarDevolucao)
    await cada(
      await ids(
        `SELECT id FROM tele_devolucoes
          WHERE (status = 'enviando' AND enviada_em < now() - interval '2 minutes')
             OR (status IN ('incerto', 'em_processamento') AND coalesce(ultima_consulta_em, enviada_em) < now() - interval '20 seconds')
          ORDER BY enviada_em LIMIT 20`
      ),
      conferirDevolucao
    )
  })

  await passo('envios', async () => {
    await cada(await ids(`SELECT id FROM tele_pagamentos WHERE status IN ('criado', 'nao_encontrado') ORDER BY criado_em LIMIT 20`), enviarPagamento)
    await cada(
      await ids(
        `SELECT id FROM tele_pagamentos
          WHERE (status = 'enviando' AND enviado_em < now() - interval '2 minutes')
             OR (status IN ('incerto', 'em_processamento') AND coalesce(ultima_consulta_em, enviado_em) < now() - interval '20 seconds')
          ORDER BY enviado_em LIMIT 20`
      ),
      conferirPagamento
    )
    await montarEnviosAutomaticos()
  })

  await passo('eventos', async () =>
    cada(
      await ids(
        `SELECT id FROM efi_eventos WHERE processado_em IS NULL AND tentativas < 5 AND recebido_em < now() - interval '30 seconds'
          ORDER BY id LIMIT 20`
      ),
      processarEvento
    )
  )

  await passo('conferência do dia', async () => {
    const cfg = await lerConfiguracao('tele.dinheiro')
    if (agoraBrasilia().hora < cfg.horaConferencia) return
    const hoje = (
      await db.rawQuery(
        `SELECT 1 FROM tele_conciliacoes WHERE rodada_por IS NULL
            AND (rodada_em AT TIME ZONE 'America/Sao_Paulo')::date = (now() AT TIME ZONE 'America/Sao_Paulo')::date LIMIT 1`
      )
    ).rows[0]
    if (!hoje) await conciliar(null)
  })
}
