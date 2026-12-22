import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import { SERVICOS, limparMensagem, limparOperacao, type ServicoExterno } from '#services/integridade/texto'

/**
 * Registro das comunicações com serviços de fora que falharam
 * (tabela integracao_falhas, migration 0051).
 *
 * Regras:
 *  - Nunca derruba quem chamou: qualquer erro aqui vira só log.
 *  - Nunca grava dado pessoal: a mensagem passa por `limparMensagem` (números
 *    longos, e-mails, tokens e query string somem) e `ref` só aceita
 *    "tipo:id interno".
 *  - O mesmo erro no mesmo minuto soma em `repeticoes` (uma linha por minuto).
 */

export { SERVICOS, limparMensagem, limparOperacao } from '#services/integridade/texto'
export type { ServicoExterno } from '#services/integridade/texto'

export interface FalhaNova {
  servico: ServicoExterno
  operacao: string
  httpStatus?: number | null
  codigo?: string | number | null
  mensagem: string
  ref?: string | null
}

function limparRef(ref: string | null | undefined): string | null {
  if (!ref) return null
  const r = String(ref).trim().toLowerCase()
  return /^[a-z_]{1,30}(:[0-9a-f-]{1,40})?$/.test(r) ? r : null
}

/**
 * Grava a falha. Assíncrono e sem lançar: quem chama pode fazer `void
 * registrarFalha(...)` no caminho do erro, sem esperar.
 */
export async function registrarFalha(f: FalhaNova): Promise<void> {
  try {
    const operacao = limparOperacao(f.operacao)
    const codigo = f.codigo === null || f.codigo === undefined || f.codigo === '' ? null : String(f.codigo).slice(0, 60)
    const status =
      Number.isInteger(f.httpStatus) && Number(f.httpStatus) >= 100 && Number(f.httpStatus) <= 599 ? Number(f.httpStatus) : null
    const mensagem = limparMensagem(f.mensagem)
    const assinatura = [f.servico, operacao, status ?? '', codigo ?? ''].join('|').slice(0, 200)
    await db.rawQuery(
      `INSERT INTO integracao_falhas (servico, operacao, http_status, codigo, mensagem, ref, assinatura, minuto)
       VALUES (?, ?, ?, ?, ?, ?, ?, date_trunc('minute', now()))
       ON CONFLICT (assinatura, minuto) DO UPDATE
          SET repeticoes = integracao_falhas.repeticoes + 1,
              ultima_em = now(),
              mensagem = EXCLUDED.mensagem,
              ref = COALESCE(EXCLUDED.ref, integracao_falhas.ref)`,
      [f.servico, operacao, status, codigo, mensagem, limparRef(f.ref), assinatura]
    )
  } catch (e: any) {
    // Antes da 0051 a tabela não existe; banco fora também cai aqui.
    if (e?.code !== '42P01') logger.warn({ erro: e?.message, servico: f.servico }, '[integridade] falha não registrada')
  }
}

/** Versão que não espera: para o caminho de erro de quem não pode atrasar. */
export function anotarFalha(f: FalhaNova): void {
  void registrarFalha(f)
}

export async function limparFalhasVelhas(): Promise<number> {
  const r = await db.rawQuery(`DELETE FROM integracao_falhas WHERE ultima_em < now() - interval '30 days'`)
  const v = await db.rawQuery(`DELETE FROM integridade_verificacoes WHERE terminada_em < now() - interval '7 days'`)
  return Number(r.rowCount ?? 0) + Number(v.rowCount ?? 0)
}

export interface FalhaRegistrada {
  id: number
  servico: ServicoExterno
  servicoNome: string
  operacao: string
  httpStatus: number | null
  codigo: string | null
  mensagem: string
  ref: string | null
  primeiraEm: string
  ultimaEm: string
  repeticoes: number
}

export async function listarFalhas(opcoes: { dias?: number; servico?: string | null; limite?: number } = {}) {
  const dias = Math.min(30, Math.max(1, Number(opcoes.dias) || 7))
  const limite = Math.min(500, Math.max(1, Number(opcoes.limite) || 200))
  const servico = opcoes.servico && opcoes.servico in SERVICOS ? opcoes.servico : null
  const linhas = (
    await db.rawQuery(
      `SELECT id, servico, operacao, http_status, codigo, mensagem, ref, primeira_em, ultima_em, repeticoes
         FROM integracao_falhas
        WHERE ultima_em > now() - make_interval(days => ?)
          AND (?::text IS NULL OR servico = ?::text)
        ORDER BY ultima_em DESC, id DESC
        LIMIT ?`,
      [dias, servico, servico, limite]
    )
  ).rows
  const totais = (
    await db.rawQuery(
      `SELECT servico, sum(repeticoes)::int AS vezes, count(*)::int AS linhas, max(ultima_em) AS ultima_em
         FROM integracao_falhas
        WHERE ultima_em > now() - make_interval(days => ?)
        GROUP BY servico
        ORDER BY max(ultima_em) DESC`,
      [dias]
    )
  ).rows
  const ultimas24h = (
    await db.rawQuery(`SELECT coalesce(sum(repeticoes), 0)::int AS n FROM integracao_falhas WHERE ultima_em > now() - interval '24 hours'`)
  ).rows[0]
  return {
    dias,
    servico,
    ultimas24h: Number(ultimas24h?.n ?? 0),
    totais: totais.map((t: any) => ({
      servico: t.servico as ServicoExterno,
      servicoNome: SERVICOS[t.servico as ServicoExterno] ?? t.servico,
      vezes: Number(t.vezes),
      linhas: Number(t.linhas),
      ultimaEm: new Date(t.ultima_em).toISOString(),
    })),
    falhas: linhas.map(
      (l: any): FalhaRegistrada => ({
        id: Number(l.id),
        servico: l.servico,
        servicoNome: SERVICOS[l.servico as ServicoExterno] ?? l.servico,
        operacao: l.operacao,
        httpStatus: l.http_status === null ? null : Number(l.http_status),
        codigo: l.codigo,
        mensagem: l.mensagem,
        ref: l.ref,
        primeiraEm: new Date(l.primeira_em).toISOString(),
        ultimaEm: new Date(l.ultima_em).toISOString(),
        repeticoes: Number(l.repeticoes),
      })
    ),
  }
}
