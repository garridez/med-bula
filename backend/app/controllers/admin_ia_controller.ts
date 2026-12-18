import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'
import { iaConfig } from '#services/ia/cliente'
import { lerConfiguracao, gravarConfiguracao } from '#services/configuracoes'
import { configEscutaValidator } from '#validators/ia'

const ZONA = 'America/Sao_Paulo'

/**
 * Preço público da OpenAI por minuto de áudio, conferido em 18/12/2026
 * (gpt-live-transcribe e gpt-transcribe). Serve só para a estimativa do
 * admin; a conta de verdade é a fatura da OpenAI.
 */
const USD_POR_MINUTO = { vivo: 0.017, trechos: 0.0045 }

interface UsoDoModo {
  escutas: number
  minutos: number
  falhas: number
  parciais: number
  custoUsd: number
}

async function uso(desde: DateTime): Promise<Record<'vivo' | 'trechos', UsoDoModo>> {
  const linhas = await db
    .from('ia_escutas')
    .where('iniciada_em', '>=', desde.toUTC().toSQL()!)
    .groupBy('modo')
    .select('modo')
    .count('* as escutas')
    .sum('segundos as segundos')
    .sum('falhas as falhas')
    .sum('parciais as parciais')
  const vazio = (): UsoDoModo => ({ escutas: 0, minutos: 0, falhas: 0, parciais: 0, custoUsd: 0 })
  const saida = { vivo: vazio(), trechos: vazio() }
  for (const l of linhas) {
    const modo = l.modo === 'vivo' ? 'vivo' : 'trechos'
    const minutos = Number(l.segundos ?? 0) / 60
    saida[modo] = {
      escutas: Number(l.escutas ?? 0),
      minutos: Math.round(minutos * 10) / 10,
      falhas: Number(l.falhas ?? 0),
      parciais: Number(l.parciais ?? 0),
      custoUsd: Math.round(minutos * USD_POR_MINUTO[modo] * 100) / 100,
    }
  }
  return saida
}

/** Painel do dono: interruptores da IA e o consumo da escuta. Nenhum dado clínico passa por aqui. */
export default class AdminIaController {
  /** GET /api/admin/ia */
  async show({}: HttpContext) {
    const cfg = iaConfig()
    const agora = DateTime.now().setZone(ZONA)
    return {
      data: {
        escuta: await lerConfiguracao('ia.escuta'),
        ia: {
          ativa: cfg.ativa,
          modelo: cfg.modelo,
          modeloTrechos: cfg.modeloTranscricao,
          modeloVivo: cfg.modeloVivo,
          escutaMinutosDia: cfg.escutaMinutosDia,
          parcialS: cfg.parcialS,
        },
        precoUsdPorMinuto: USD_POR_MINUTO,
        uso: {
          hoje: await uso(agora.startOf('day')),
          dias30: await uso(agora.minus({ days: 30 }).startOf('day')),
        },
      },
    }
  }

  /** PATCH /api/admin/ia { modo?, soapAoVivo? } */
  async update({ request, auth }: HttpContext) {
    const novo = await request.validateUsing(configEscutaValidator)
    const escuta = await gravarConfiguracao('ia.escuta', novo, auth.getUserOrFail().id)
    return { data: { escuta } }
  }
}
