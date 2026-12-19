/*
|--------------------------------------------------------------------------
| Varredor da rede (só no servidor web, ver adonisrc.ts)
|--------------------------------------------------------------------------
| O med.bula não tem fila nem agendador. A verdade de cada prazo fica no
| banco (comparada no próprio UPDATE); este laço só termina o que ficou no
| meio: a conferência de chave Pix de quem fechou a tela antes do resultado.
|
| Um laço por processo, sem sobreposição. Com mais de uma réplica, cada
| consulta à Efí é idempotente (o resultado aplicado é o mesmo).
*/
import logger from '@adonisjs/core/services/logger'
import { varrerValidacoes } from '#services/rede/validacao_chave'

const INTERVALO_MS = 60_000
let rodando = false

const laco = setInterval(async () => {
  if (rodando) return
  rodando = true
  try {
    await varrerValidacoes()
  } catch (e: any) {
    // Antes da migration 0042 a tabela não existe: silêncio, sem derrubar nada.
    if (e?.code !== '42P01') logger.warn({ erro: e?.message }, '[rede] varredor falhou')
  } finally {
    rodando = false
  }
}, INTERVALO_MS)
laco.unref()
