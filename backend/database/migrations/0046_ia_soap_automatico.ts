import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * SOAP automático durante a escuta (21/12/2026).
 *
 * Com o "Preencher o SOAP sozinho" ligado, a tela escreve a sugestão da
 * escuta direto no bloco e marca a sugestão como aceita sem o clique do
 * médico. Esta coluna separa na trilha o que entrou assim do que o médico
 * aceitou bloco a bloco. O registro continua em rascunho: o médico revisa e
 * finaliza; depois de finalizado, nada muda (adendo).
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('ia_sugestoes', (table) => {
      table.boolean('aceita_automaticamente').notNullable().defaultTo(false)
    })
    this.schema.raw(`
      ALTER TABLE ia_sugestoes ADD CONSTRAINT ia_sugestoes_automatica_chk
        CHECK (NOT aceita_automaticamente OR status = 'aceita')
    `)
  }

  async down() {
    this.schema.raw('ALTER TABLE ia_sugestoes DROP CONSTRAINT IF EXISTS ia_sugestoes_automatica_chk')
    this.schema.alterTable('ia_sugestoes', (table) => {
      table.dropColumn('aceita_automaticamente')
    })
  }
}
