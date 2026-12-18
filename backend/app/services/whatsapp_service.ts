import logger from '@adonisjs/core/services/logger'
import env from '#start/env'
import { metaConfigurada } from '#services/whatsapp/cloud_api'

export interface WhatsAppMessage {
  to: string // E.164 ou só dígitos BR
  template: 'document_delivery' | 'appointment_reminder' | 'pix_advance'
  variables: Record<string, string>
}

export interface WhatsAppResult {
  messageId: string
  provider: string
  ok: boolean
}

/**
 * Provider mock, só loga no console + retorna ID fake. O envio real do
 * documento ao paciente é o template da Cloud API, em
 * services/whatsapp/enviar_documento.ts.
 */
class WhatsAppMockProvider {
  async send(msg: WhatsAppMessage): Promise<WhatsAppResult> {
    const id = `mock-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    // Só o modelo e o id: telefone, nome do paciente e link do documento não
    // vão para o log do servidor.
    logger.info({ whatsappMock: true, template: msg.template, messageId: id }, '[whatsapp:mock]')

    return { messageId: id, provider: 'mock', ok: true }
  }

  renderTemplate(
    template: WhatsAppMessage['template'],
    vars: Record<string, string>
  ): string {
    switch (template) {
      case 'document_delivery':
        return [
          `Olá, ${vars.patientName ?? 'paciente'}!`,
          ``,
          `${vars.doctorName || 'Seu médico'} enviou ${vars.docTypeLabel ?? 'seu documento'}. Acesse pelo link:`,
          `${vars.url}`,
          ``,
          `Para abrir, digite os 4 últimos dígitos do seu telefone.`,
          ``,
          `med.bula`,
        ].join('\n')
      case 'appointment_reminder':
        return [
          `Olá, ${vars.patientName ?? 'paciente'}!`,
          `Lembrando da sua consulta com ${vars.doctorName} em ${vars.when}.`,
          `Aguardamos você!`,
        ].join('\n')
      case 'pix_advance':
        return [
          `Olá, ${vars.patientName ?? 'paciente'}!`,
          `Que tal garantir sua consulta antecipando o pagamento via PIX e ganhar ${vars.discount}% de desconto?`,
          `${vars.url}`,
        ].join('\n')
      default:
        return JSON.stringify(vars)
    }
  }
}

const mock = new WhatsAppMockProvider()

export const whatsapp = {
  /**
   * Existe envio de verdade? Só com WHATSAPP_PROVIDER=meta, token e
   * phone_number_id (services/whatsapp/cloud_api.ts). Sem isso, quem chama não
   * pode dizer ao usuário que a mensagem foi enviada.
   */
  enviaDeVerdade(): boolean {
    return metaConfigurada()
  },

  /** Texto da mensagem, para mostrar na tela ou abrir no WhatsApp do próprio usuário. */
  texto(msg: Pick<WhatsAppMessage, 'template' | 'variables'>): string {
    return mock.renderTemplate(msg.template, msg.variables)
  },

  send(msg: WhatsAppMessage): Promise<WhatsAppResult> {
    const provider = env.get('WHATSAPP_PROVIDER', 'mock')
    // No futuro, switch por provider; por ora todos caem no mock.
    void provider
    return mock.send(msg)
  },
}
