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

const INTERVALO_MS = Number(process.env.DINHEIRO_VARREDOR_MS) >= 500 ? Number(process.env.DINHEIRO_VARREDOR_MS) : 20_000
let rodando = false
let ultimaLimpezaSalas = 0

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
