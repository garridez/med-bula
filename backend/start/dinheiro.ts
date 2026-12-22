/*
|--------------------------------------------------------------------------
| Varredor do dinheiro da consulta (só no servidor web, ver adonisrc.ts)
|--------------------------------------------------------------------------
| A verdade de cada prazo e de cada pagamento fica no banco e na consulta à
| Efí; este laço só pergunta e termina o que ficou no meio: cob paga sem
| webhook, cob vencida, devolução e envio ao médico pendentes, conferência do
| dia. Um laço por processo, sem sobreposição. Mantenha UMA réplica do backend
| (o mesmo vale para a escuta ao vivo); com mais, as travas do banco seguram o
| dinheiro, mas as chamadas à Efí dobram.
*/
import logger from '@adonisjs/core/services/logger'
import { varrerDinheiro } from '#services/dinheiro/varredor'
import { varrerPedidos } from '#services/paciente/pedidos'
import { limparSalas } from '#services/sala/sala'
import { limparSugestoesVelhas } from '#services/ganchos'
import { limparFalhasVelhas } from '#services/integridade/falhas'
import { intervaloAutomatico, rodarVerificacoes } from '#services/integridade/verificacoes'

const INTERVALO_MS = Number(process.env.DINHEIRO_VARREDOR_MS) >= 500 ? Number(process.env.DINHEIRO_VARREDOR_MS) : 20_000
let rodando = false
let ultimaLimpezaSalas = 0
// Verificação automática das conexões (tela /admin/integridade): a primeira
// 2 min depois do boot, depois a cada INTEGRIDADE_AUTO_MIN (30 em produção).
const bootEm = Date.now()
let ultimaVerificacao = 0

const laco = setInterval(async () => {
  if (rodando) return
  rodando = true
  try {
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
    await varrerDinheiro()
  } catch (e: any) {
    // Antes da migration 0043 as tabelas não existem: silêncio.
    if (e?.code !== '42P01') logger.warn({ erro: e?.message }, '[dinheiro] varredor falhou')
  } finally {
    rodando = false
  }
}, INTERVALO_MS)
laco.unref()
