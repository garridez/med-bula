import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Central de ajuda do med.bula (22/12/2026).
 *
 * ajuda_artigos   Artigos de ajuda. A fonte é o repositório
 *                 (database/dados/ajuda/*.md), carregada por
 *                 `node ace ajuda:importar` no boot. Ninguém edita pelo
 *                 painel: muda o arquivo, o próximo deploy carrega. Artigo
 *                 cujo arquivo sumiu fica ativo=false (nunca é apagado).
 * ajuda_videos    Vídeo de cada artigo, no S3 (ajuda/videos/...), com a
 *                 legenda WebVTT no banco. Um vídeo ativo por artigo; trocar
 *                 desativa o anterior.
 * ajuda_perguntas O que o chat de ajuda recebeu, para virar artigo ou vídeo
 *                 novo quando ficou sem resposta.
 *
 * Travas de privacidade de ajuda_perguntas (o médico pode escrever dado de
 * paciente na pergunta, por mais que a tela peça que não):
 *  - O texto chega já limpo (CPF, telefone, e-mail, chave longa viram •••).
 *  - Pergunta fora do escopo (dúvida clínica) nunca guarda o texto.
 *  - Pergunta respondida que ninguém marcou como "não resolveu" nem mandou
 *    ao suporte perde o texto em 7 dias (só fica a contagem).
 *  - Tudo some em 1 ano.
 *  - Só o super admin lê; nada disso volta para o portal.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('ajuda_artigos', (table) => {
      table.increments('id')
      table.string('slug', 80).notNullable().unique()
      table.string('titulo', 120).notNullable()
      table.string('resumo', 300).notNullable()
      table.string('categoria', 40).notNullable()
      table.smallint('ordem').notNullable().defaultTo(100)
      table.specificType('papeis', 'text[]').notNullable()
      /** Sinônimos e jeitos de perguntar, separados por vírgula (só para a busca). */
      table.text('palavras').notNullable().defaultTo('')
      table.text('corpo_md').notNullable()
      /** Gerado pelo importador a partir do markdown, com tudo escapado. */
      table.text('corpo_html').notNullable()
      /** Texto falado no vídeo (roteiro). Artigo com roteiro espera vídeo. */
      table.text('narracao').nullable()
      table.string('arquivo_hash', 64).notNullable()
      table.boolean('ativo').notNullable().defaultTo(true)
      table.integer('vistas').notNullable().defaultTo(0)
      table.integer('util').notNullable().defaultTo(0)
      table.integer('nao_util').notNullable().defaultTo(0)
      table.timestamp('importado_em', { useTz: true }).notNullable().defaultTo(this.now())
      table.timestamp('atualizado_em', { useTz: true }).notNullable().defaultTo(this.now())
    })
    this.schema.raw(`
      ALTER TABLE ajuda_artigos
        ADD CONSTRAINT ajuda_artigos_slug_chk CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
        ADD CONSTRAINT ajuda_artigos_titulo_chk CHECK (length(btrim(titulo)) >= 3),
        ADD CONSTRAINT ajuda_artigos_resumo_chk CHECK (length(btrim(resumo)) >= 10),
        ADD CONSTRAINT ajuda_artigos_categoria_chk CHECK (categoria IN (
          'primeiros-passos', 'agenda-e-pacientes', 'atendimento', 'documentos',
          'teleconsulta', 'pacientes-do-bula', 'clinica', 'conta'
        )),
        ADD CONSTRAINT ajuda_artigos_papeis_chk CHECK (
          cardinality(papeis) >= 1 AND papeis <@ ARRAY['doctor', 'secretary', 'admin', 'super_admin']::text[]
        ),
        ADD CONSTRAINT ajuda_artigos_corpo_chk CHECK (length(corpo_md) BETWEEN 20 AND 20000 AND length(corpo_html) <= 60000),
        ADD CONSTRAINT ajuda_artigos_narracao_chk CHECK (narracao IS NULL OR length(narracao) BETWEEN 20 AND 4000),
        ADD CONSTRAINT ajuda_artigos_contagem_chk CHECK (vistas >= 0 AND util >= 0 AND nao_util >= 0),
        ADD COLUMN busca text GENERATED ALWAYS AS (
          lower(immutable_unaccent(titulo || ' ' || resumo || ' ' || palavras))
        ) STORED,
        ADD COLUMN documento tsvector GENERATED ALWAYS AS (
          setweight(to_tsvector('portuguese', immutable_unaccent(titulo)), 'A') ||
          setweight(to_tsvector('portuguese', immutable_unaccent(palavras)), 'A') ||
          setweight(to_tsvector('portuguese', immutable_unaccent(resumo)), 'B') ||
          setweight(to_tsvector('portuguese', immutable_unaccent(corpo_md)), 'C')
        ) STORED
    `)
    this.schema.raw(`CREATE INDEX ajuda_artigos_busca_trgm_idx ON ajuda_artigos USING gin (busca gin_trgm_ops)`)
    this.schema.raw(`CREATE INDEX ajuda_artigos_documento_idx ON ajuda_artigos USING gin (documento)`)

    this.schema.createTable('ajuda_videos', (table) => {
      table.increments('id')
      table.string('artigo_slug', 80).notNullable().references('slug').inTable('ajuda_artigos').onUpdate('CASCADE').onDelete('RESTRICT')
      table.string('chave', 300).notNullable().unique()
      table.integer('bytes').notNullable()
      table.string('sha256', 64).notNullable()
      table.decimal('duracao_s', 6, 2).nullable()
      table.text('legenda_vtt').nullable()
      table.boolean('ativo').notNullable().defaultTo(true)
      table.integer('enviado_por').nullable().references('id').inTable('users').onDelete('SET NULL')
      table.timestamp('criado_em', { useTz: true }).notNullable().defaultTo(this.now())
      table.timestamp('substituido_em', { useTz: true }).nullable()
    })
    this.schema.raw(`
      ALTER TABLE ajuda_videos
        ADD CONSTRAINT ajuda_videos_chave_chk CHECK (chave ~ '^ajuda/videos/[a-z0-9-]+/[0-9a-f-]{36}[.]mp4$'),
        ADD CONSTRAINT ajuda_videos_bytes_chk CHECK (bytes > 0 AND bytes <= 62914560),
        ADD CONSTRAINT ajuda_videos_sha_chk CHECK (sha256 ~ '^[0-9a-f]{64}$'),
        ADD CONSTRAINT ajuda_videos_duracao_chk CHECK (duracao_s IS NULL OR (duracao_s > 0 AND duracao_s <= 900)),
        ADD CONSTRAINT ajuda_videos_vtt_chk CHECK (legenda_vtt IS NULL OR (legenda_vtt LIKE 'WEBVTT%' AND length(legenda_vtt) <= 50000)),
        ADD CONSTRAINT ajuda_videos_ativo_chk CHECK (ativo = (substituido_em IS NULL))
    `)
    this.schema.raw(`CREATE UNIQUE INDEX ajuda_videos_um_ativo_idx ON ajuda_videos (artigo_slug) WHERE ativo`)

    this.schema.createTable('ajuda_perguntas', (table) => {
      table.bigIncrements('id')
      table.integer('user_id').nullable().references('id').inTable('users').onDelete('SET NULL')
      table.integer('clinic_id').nullable().references('id').inTable('clinics').onDelete('SET NULL')
      table.string('papel', 20).notNullable()
      /** De onde veio: o chat, a avaliação de um artigo ou uma busca sem resultado. */
      table.string('origem', 10).notNullable()
      /** Rota da tela, sem número (ex.: /consulta/:id). */
      table.string('tela', 80).nullable()
      table.text('pergunta').nullable()
      table.text('resposta').nullable()
      table.specificType('artigos', 'text[]').notNullable().defaultTo('{}')
      table.string('situacao', 20).notNullable()
      /** "Isso ajudou?": true, false ou sem resposta. */
      table.boolean('util').nullable()
      table.timestamp('escalada_em', { useTz: true }).nullable()
      table.timestamp('tratada_em', { useTz: true }).nullable()
      table.integer('tratada_por').nullable().references('id').inTable('users').onDelete('SET NULL')
      table.string('tratada_nota', 300).nullable()
      table.string('modelo', 60).nullable()
      table.integer('tokens_entrada').nullable()
      table.integer('tokens_saida').nullable()
      table.timestamp('criado_em', { useTz: true }).notNullable().defaultTo(this.now())
    })
    this.schema.raw(`
      ALTER TABLE ajuda_perguntas
        ADD CONSTRAINT ajuda_perguntas_papel_chk CHECK (papel IN ('doctor', 'secretary', 'admin', 'super_admin')),
        ADD CONSTRAINT ajuda_perguntas_origem_chk CHECK (origem IN ('chat', 'artigo', 'busca')),
        ADD CONSTRAINT ajuda_perguntas_situacao_chk CHECK (situacao IN ('respondida', 'sem_resposta', 'fora_do_escopo', 'falhou')),
        ADD CONSTRAINT ajuda_perguntas_pergunta_chk CHECK (pergunta IS NULL OR length(pergunta) BETWEEN 1 AND 600),
        ADD CONSTRAINT ajuda_perguntas_resposta_chk CHECK (resposta IS NULL OR length(resposta) <= 3000),
        ADD CONSTRAINT ajuda_perguntas_tela_chk CHECK (tela IS NULL OR tela ~ '^/[a-z0-9/:_-]*$'),
        -- Dúvida clínica nunca guarda o texto.
        ADD CONSTRAINT ajuda_perguntas_escopo_chk CHECK (situacao <> 'fora_do_escopo' OR (pergunta IS NULL AND resposta IS NULL)),
        -- Busca sem resultado e artigo que não ajudou não têm resposta da IA.
        ADD CONSTRAINT ajuda_perguntas_origem_resposta_chk CHECK (origem = 'chat' OR resposta IS NULL),
        ADD CONSTRAINT ajuda_perguntas_tratada_chk CHECK (
          (tratada_em IS NULL AND tratada_por IS NULL AND tratada_nota IS NULL) OR tratada_em IS NOT NULL
        ),
        ADD CONSTRAINT ajuda_perguntas_tokens_chk CHECK (coalesce(tokens_entrada, 0) >= 0 AND coalesce(tokens_saida, 0) >= 0)
    `)
    this.schema.raw(`CREATE INDEX ajuda_perguntas_usuario_idx ON ajuda_perguntas (user_id, criado_em DESC)`)
    // Lista de lacunas do admin: sem resposta, "não resolveu" ou mandada ao suporte.
    this.schema.raw(`
      CREATE INDEX ajuda_perguntas_lacunas_idx ON ajuda_perguntas (criado_em DESC)
        WHERE situacao = 'sem_resposta' OR util = false OR escalada_em IS NOT NULL
    `)
    // Limpeza de texto das respondidas (7 dias).
    this.schema.raw(`
      CREATE INDEX ajuda_perguntas_texto_idx ON ajuda_perguntas (criado_em)
        WHERE pergunta IS NOT NULL AND situacao = 'respondida'
    `)
  }

  async down() {
    this.schema.dropTableIfExists('ajuda_perguntas')
    this.schema.dropTableIfExists('ajuda_videos')
    this.schema.dropTableIfExists('ajuda_artigos')
  }
}
