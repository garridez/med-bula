import type { EnvioWhatsApp, StatusEnvioWhatsApp } from '~/composables/useDocuments'

/**
 * Como a tela mostra o envio pelo WhatsApp. "Aceito" pela Meta não é
 * entrega: só 'entregue' e 'lido' dizem que chegou no celular do paciente.
 */
const ROTULO: Record<StatusEnvioWhatsApp, string> = {
  criado: 'Enviando',
  aceito: 'Aguardando entrega',
  enviado: 'Enviado',
  entregue: 'Entregue',
  lido: 'Lido',
  incerto: 'Sem confirmação',
  erro_envio: 'Não enviado',
  falhou: 'Não entregue',
}

const COR: Record<StatusEnvioWhatsApp, string> = {
  criado: 'bg-amber-50 text-amber-700',
  aceito: 'bg-amber-50 text-amber-700',
  enviado: 'bg-slate-100 text-slate-700',
  entregue: 'bg-emerald-50 text-emerald-700',
  lido: 'bg-blue-50 text-blue-700',
  incerto: 'bg-amber-50 text-amber-800',
  erro_envio: 'bg-red-50 text-red-700',
  falhou: 'bg-red-50 text-red-700',
}

export const rotuloEnvio = (s: StatusEnvioWhatsApp) => ROTULO[s] ?? s
export const corEnvio = (s: StatusEnvioWhatsApp) => COR[s] ?? 'bg-slate-100 text-slate-700'

/** Ainda pode mudar sozinho (vale continuar consultando). */
export const envioEmAndamento = (e: EnvioWhatsApp | null | undefined) =>
  !!e && ['criado', 'aceito', 'enviado', 'entregue'].includes(e.status)

export const envioFalhou = (e: EnvioWhatsApp | null | undefined) =>
  !!e && (e.status === 'falhou' || e.status === 'erro_envio')
