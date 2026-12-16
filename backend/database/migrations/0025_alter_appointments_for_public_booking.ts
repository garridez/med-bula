import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Agenda pública — o que muda em appointments.
 *
 * MODALITY NÃO É ORGANIZAÇÃO DE CÓDIGO, É EXIGÊNCIA LEGAL.
 * A Resolução CFM nº 2.314/2022, Art. 13, exige que o prontuário registre que
 * o atendimento foi por telemedicina. Por isso a coluna é notNullable, tem
 * default explícito e nunca deve ser inferida a partir de outro campo.
 *
 * RESERVA É O PRÓPRIO APPOINTMENT.
 * Marcação vinda do portal nasce em `pending_confirmation` com
 * `hold_expires_at` e só vira compromisso quando o paciente confirma pelo
 * WhatsApp. Não existe tabela separada de hold: o appointment em
 * pending_confirmation JÁ ocupa o slot, via o índice único parcial criado
 * abaixo. Se o paciente não confirmar, um job vira o status para `expired` e
 * o horário volta a ser oferecido sozinho.
 *
 * Por que isso importa: a agenda é a real do consultório. Sem confirmação, ela
 * encheria de marcação fantasma vinda de um site que o médico não controla —
 * que é exatamente o medo de quem publica agenda. E sem o índice, a secretária
 * e o portal marcam o mesmo horário na primeira semana.
 *
 * `expired` existe separado de `cancelled` porque a taxa de não-confirmação é
 * métrica de produto: ela diz se o fluxo do WhatsApp está funcionando.
 */
export default class extends BaseSchema {
  protected tableName = 'appointments'

  private readonly statusAntigos = [
    'scheduled',
    'confirmed',
    'in_progress',
    'completed',
    'cancelled',
    'no_show',
  ]

  private readonly statusNovos = [
    ...this.statusAntigos,
    'pending_confirmation',
    'expired',
  ]

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table
        .enum('modality', [
          'presencial',
          'tele_agendada',
          'tele_assincrona',
          'tele_on_demand',
        ])
        .defaultTo('presencial')
        .notNullable()

      table
        .enum('origin', ['consultorio', 'bula', 'outro'])
        .defaultTo('consultorio')
        .notNullable()

      /** Identificador do lado do bula, para conciliação e idempotência. */
      table.string('external_ref', 80).nullable()

      /** Só preenchido enquanto o status é pending_confirmation. */
      table.timestamp('hold_expires_at').nullable()

      table.timestamp('confirmed_at').nullable()

      table.index(['modality'], 'appointments_modality_idx')
      table.index(['origin'], 'appointments_origin_idx')
      table.index(['hold_expires_at'], 'appointments_hold_idx')
      table.unique(['external_ref'], { indexName: 'appointments_external_ref_unq' })
    })

    // O .enum() do Knex em Postgres gera uma CHECK constraint, não um tipo
    // nativo. Para acrescentar valores é preciso derrubar e recriar o check.
    this.schema.raw(`
      ALTER TABLE appointments
      DROP CONSTRAINT IF EXISTS appointments_status_check
    `)

    this.schema.raw(`
      ALTER TABLE appointments
      ADD CONSTRAINT appointments_status_check
      CHECK (status IN (${this.statusNovos.map((s) => `'${s}'`).join(', ')}))
    `)

    // A trava de dupla marcação. Índice parcial: horários liberados
    // (cancelled, expired, no_show) não bloqueiam o slot.
    this.schema.raw(`
      CREATE UNIQUE INDEX appointments_slot_unico
      ON appointments (doctor_id, scheduled_at)
      WHERE status NOT IN ('cancelled', 'expired', 'no_show')
    `)
  }

  async down() {
    this.schema.raw(`DROP INDEX IF EXISTS appointments_slot_unico`)

    // Qualquer linha nos status novos precisa sair antes de restaurar o check.
    this.schema.raw(`
      UPDATE appointments
      SET status = 'cancelled'
      WHERE status IN ('pending_confirmation', 'expired')
    `)

    this.schema.raw(`
      ALTER TABLE appointments
      DROP CONSTRAINT IF EXISTS appointments_status_check
    `)

    this.schema.raw(`
      ALTER TABLE appointments
      ADD CONSTRAINT appointments_status_check
      CHECK (status IN (${this.statusAntigos.map((s) => `'${s}'`).join(', ')}))
    `)

    this.schema.alterTable(this.tableName, (table) => {
      table.dropUnique(['external_ref'], 'appointments_external_ref_unq')
      table.dropColumn('modality')
      table.dropColumn('origin')
      table.dropColumn('external_ref')
      table.dropColumn('hold_expires_at')
      table.dropColumn('confirmed_at')
    })
  }
}
