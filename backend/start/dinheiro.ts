/*
|--------------------------------------------------------------------------
| Varredor do dinheiro da consulta (só no servidor web, ver adonisrc.ts)
|--------------------------------------------------------------------------
| A verdade de cada prazo e de cada pagamento fica no banco e na consulta à
| Efí; este laço só pergunta e termina o que ficou no meio: cob paga sem
| webhook, cob vencida, devolução e envio ao médico pendentes, conferência do
| dia. Um laço por processo, sem sobreposição.
|
| Dois backends ao mesmo tempo (troca sem queda no deploy): só o líder roda
| (trava do Postgres em app/services/lider.ts); o outro assume quando o
| antigo sai. As travas do banco continuam segurando o dinheiro.
*/
import app from '@adonisjs/core/services/app'
import logger from '@adonisjs/core/services/logger'
import { vezDoLider, baterLaco, largarLideranca } from '#services/lider'
import { varrerDinheiro } from '#services/dinheiro/varredor'
import { varrerPedidos } from '#services/paciente/pedidos'
import { limparSalas } from '#services/sala/sala'
import { limparSugestoesVelhas } from '#services/ganchos'
import { limparFalhasVelhas } from '#services/integridade/falhas'
import { intervaloAutomatico, rodarVerificacoes } from '#services/integridade/verificacoes'
import { cmedDoDia } from '#services/catalogo/cmed'

const INTERVALO_MS = Number(process.env.DINHEIRO_VARREDOR_MS) >= 500 ? Number(process.env.DINHEIRO_VARREDOR_MS) : 20_000
let rodando = false
let saindo = false
let ultimaLimpezaSalas = 0
// Verificação automática das conexões (tela /admin/integridade): a primeira
// 2 min depois do boot, depois a cada INTEGRIDADE_AUTO_MIN (30 em produção).
const bootEm = Date.now()
let ultimaVerificacao = 0
// Lista de preços da CMED (catálogo): confere a cada 6 h se já rodou hoje.
let ultimaCmed = 0

const laco = setInterval(async () => {
  if (rodando || saindo) return
  rodando = true
  try {
    if (!(await vezDoLider())) return
    await baterLaco('dinheiro')
    // Prazos do pedido que não envolvem dinheiro (oferta vencida, rascunho
    // parado, limpeza de 30 dias). Etapa 4.
    await varrerPedidos().catch((e: any) => {
      if (e?.code !== '42P01') logger.warn({ erro: e?.message }, '[paciente] varredor de pedidos falhou')
    })
    if (Date.now() - ultimaLimpezaSalas > 10 * 60_000) {
      ultimaLimpezaSalas = Date.now()
      await limparSalas().catch((e: any) => {
        if (e?.code !== '42P01') logger.warn({ erro: e?.message }, '[sala] limpeza falhou')
      })
      await limparSugestoesVelhas().catch((e: any) => {
        if (e?.code !== '42P01') logger.warn({ erro: e?.message }, '[ganchos] limpeza falhou')
      })
      await limparFalhasVelhas().catch((e: any) => {
        if (e?.code !== '42P01') logger.warn({ erro: e?.message }, '[integridade] limpeza falhou')
      })
    }
    const minutos = intervaloAutomatico()
    const primeira = ultimaVerificacao === 0 && Date.now() - bootEm > Math.min(2, minutos) * 60_000
    if (minutos > 0 && (primeira || (ultimaVerificacao > 0 && Date.now() - ultimaVerificacao > minutos * 60_000))) {
      ultimaVerificacao = Date.now()
      // Sem await: as chamadas de fora não atrasam o varredor do dinheiro.
      void rodarVerificacoes('automatica').catch((e: any) => {
        if (e?.code !== '42P01') logger.warn({ erro: e?.message }, '[integridade] verificação automática falhou')
      })
    }
    if (Date.now() - bootEm > 3 * 60_000 && Date.now() - ultimaCmed > 6 * 60 * 60_000) {
      ultimaCmed = Date.now()
      // Sem await: baixar e ler a lista (13 MB) não atrasa o varredor do dinheiro.
      void cmedDoDia().catch((e: any) => {
        if (e?.code !== '42P01') logger.warn({ erro: e?.message }, '[catalogo] rotina da CMED falhou')
      })
    }
    await varrerDinheiro()
  } catch (e: any) {
    // Antes da migration 0043 as tabelas não existem: silêncio.
    if (e?.code !== '42P01') logger.warn({ erro: e?.message }, '[dinheiro] varredor falhou')
  } finally {
    rodando = false
  }
}, INTERVALO_MS)
laco.unref()

// Deploy: o processo que sai termina a volta em curso e solta a trava, para o
// novo assumir na hora (sem esperar a conexão da trava cair).
app.terminating(async () => {
  saindo = true
  clearInterval(laco)
  for (let i = 0; i < 100 && rodando; i++) await new Promise((r) => setTimeout(r, 100))
  await largarLideranca()
})
