import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Quando o médico recebe pedido (21/12/2026). Substitui a janela de horas
 * (`disponivel_ate`, que o médico renovava à mão) por uma preferência fixa:
 *
 * - `recebe_ofertas`: liga e desliga. Nasce ligado: aprovado, o médico já
 *   recebe. Desligado guarda quando e por quê (`medico` pelo painel,
 *   `faltou_video` quando aceitou, o paciente pagou e ele não entrou na sala,
 *   `admin` pelo admin).
 * - `recebe_modo`: `sempre` (o dia todo) ou `horarios` (só nas faixas da
 *   semana em `recebe_horarios`). Trocar para "o dia todo" não apaga as faixas:
 *   voltar para "nos meus horários" traz o que ele tinha.
 * - `recebe_horarios`: lista de faixas `{dia, de, ate}`. `dia` 0 = domingo
 *   (como o `dow` do Postgres), `de` e `ate` em minutos desde a meia-noite
 *   (`ate` até 1440). Faixa que passa da meia-noite são duas faixas. Faixas do
 *   mesmo dia não se sobrepõem.
 * - `recebe_fuso`: o fuso em que as faixas foram marcadas (o do navegador do
 *   médico, só fusos do Brasil).
 *
 * A regra "recebe agora" fica numa função só (`tele_recebe_agora`), usada pela
 * oferta, pela tela do paciente, pelo admin e pela integridade.
 * `disponivel_ate` fica na tabela, sem uso (migrations não apagam coluna com
 * histórico).
 *
 * Nada de "?" no SQL cru: o Knex lê como parâmetro.
 */
const FUSOS = [
  'America/Sao_Paulo',
  'America/Bahia',
  'America/Fortaleza',
  'America/Recife',
  'America/Maceio',
  'America/Belem',
  'America/Araguaina',
  'America/Santarem',
  'America/Manaus',
  'America/Boa_Vista',
  'America/Porto_Velho',
  'America/Cuiaba',
  'America/Campo_Grande',
  'America/Rio_Branco',
  'America/Eirunepe',
  'America/Noronha',
]

export default class extends BaseSchema {
  async up() {
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION tele_horarios_validos(h jsonb) RETURNS boolean AS $$
        SELECT h IS NOT NULL
           AND jsonb_typeof(h) = 'array'
           AND jsonb_array_length(h) BETWEEN 1 AND 70
           AND NOT EXISTS (
                 SELECT 1 FROM jsonb_array_elements(h) e
                  WHERE jsonb_typeof(e) <> 'object'
                     OR (SELECT count(*) FROM jsonb_object_keys(e)) <> 3
                     OR NOT jsonb_exists_all(e, ARRAY['dia', 'de', 'ate'])
                     OR jsonb_typeof(e->'dia') <> 'number' OR jsonb_typeof(e->'de') <> 'number' OR jsonb_typeof(e->'ate') <> 'number'
                     OR (e->>'dia') !~ '^[0-6]$'
                     OR (e->>'de') !~ '^[0-9]{1,4}$'
                     OR (e->>'ate') !~ '^[0-9]{1,4}$'
                     OR (e->>'de')::int > 1439
                     OR (e->>'ate')::int > 1440
                     OR (e->>'de')::int >= (e->>'ate')::int)
           AND NOT EXISTS (
                 SELECT 1
                   FROM jsonb_array_elements(h) WITH ORDINALITY a(e, i)
                   JOIN jsonb_array_elements(h) WITH ORDINALITY b(e, i) ON b.i > a.i
                  WHERE (a.e->>'dia') = (b.e->>'dia')
                    AND (a.e->>'de')::int < (b.e->>'ate')::int
                    AND (b.e->>'de')::int < (a.e->>'ate')::int)
      $$ LANGUAGE sql IMMUTABLE
    `)

    // Os "::int" só rodam depois do CHECK acima ter aceitado as faixas.
    this.schema.raw(`
      CREATE OR REPLACE FUNCTION tele_recebe_agora(ligado boolean, modo text, h jsonb, fuso text, quando timestamptz)
      RETURNS boolean AS $$
        SELECT coalesce(ligado, false) AND (
          modo = 'sempre'
          OR (modo = 'horarios' AND EXISTS (
                SELECT 1
                  FROM jsonb_array_elements(coalesce(h, '[]'::jsonb)) e,
                       LATERAL (SELECT (quando AT TIME ZONE fuso) AS l) x,
                       LATERAL (SELECT (extract(hour FROM x.l) * 60 + extract(minute FROM x.l))::int AS minuto) y
                 WHERE (e->>'dia')::int = extract(dow FROM x.l)::int
                   AND (e->>'de')::int <= y.minuto
                   AND y.minuto < (e->>'ate')::int)))
      $$ LANGUAGE sql STABLE
    `)

    this.schema.alterTable('tele_medicos', (table) => {
      table.boolean('recebe_ofertas').notNullable().defaultTo(true)
      table.string('recebe_modo', 10).notNullable().defaultTo('sempre')
      table.jsonb('recebe_horarios').nullable()
      table.string('recebe_fuso', 40).notNullable().defaultTo('America/Sao_Paulo')
      table.timestamp('recebe_desligado_em', { useTz: true }).nullable()
      table.string('recebe_desligado_motivo', 20).nullable()
      table.timestamp('recebe_mudou_em', { useTz: true }).nullable()
    })

    const fusos = FUSOS.map((f) => `'${f}'`).join(', ')
    this.schema.raw(`
      ALTER TABLE tele_medicos
        ADD CONSTRAINT tele_medicos_recebe_modo_chk CHECK (recebe_modo IN ('sempre', 'horarios')),
        ADD CONSTRAINT tele_medicos_recebe_horarios_chk
          CHECK (recebe_horarios IS NULL OR tele_horarios_validos(recebe_horarios)),
        ADD CONSTRAINT tele_medicos_recebe_horarios_modo_chk
          CHECK (recebe_modo <> 'horarios' OR recebe_horarios IS NOT NULL),
        ADD CONSTRAINT tele_medicos_recebe_fuso_chk CHECK (recebe_fuso IN (${fusos})),
        ADD CONSTRAINT tele_medicos_recebe_desligado_chk
          CHECK (recebe_ofertas = (recebe_desligado_em IS NULL)
                 AND (recebe_desligado_em IS NULL) = (recebe_desligado_motivo IS NULL)),
        ADD CONSTRAINT tele_medicos_recebe_motivo_chk
          CHECK (recebe_desligado_motivo IS NULL OR recebe_desligado_motivo IN ('medico', 'faltou_video', 'admin'))
    `)
  }

  async down() {
    this.schema.raw(`
      ALTER TABLE tele_medicos
        DROP CONSTRAINT IF EXISTS tele_medicos_recebe_motivo_chk,
        DROP CONSTRAINT IF EXISTS tele_medicos_recebe_desligado_chk,
        DROP CONSTRAINT IF EXISTS tele_medicos_recebe_fuso_chk,
        DROP CONSTRAINT IF EXISTS tele_medicos_recebe_horarios_modo_chk,
        DROP CONSTRAINT IF EXISTS tele_medicos_recebe_horarios_chk,
        DROP CONSTRAINT IF EXISTS tele_medicos_recebe_modo_chk
    `)
    this.schema.alterTable('tele_medicos', (table) => {
      table.dropColumn('recebe_mudou_em')
      table.dropColumn('recebe_desligado_motivo')
      table.dropColumn('recebe_desligado_em')
      table.dropColumn('recebe_fuso')
      table.dropColumn('recebe_horarios')
      table.dropColumn('recebe_modo')
      table.dropColumn('recebe_ofertas')
    })
    this.schema.raw('DROP FUNCTION IF EXISTS tele_recebe_agora(boolean, text, jsonb, text, timestamptz)')
    this.schema.raw('DROP FUNCTION IF EXISTS tele_horarios_validos(jsonb)')
  }
}
