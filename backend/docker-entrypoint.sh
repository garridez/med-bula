#!/bin/sh
# docker-entrypoint.sh · boot sequence (local e Coolify)
#
# IMPORTANTE: line endings LF (não CRLF) e sem BOM UTF-8.
# O Dockerfile já normaliza, mas se editar no Windows converta antes
# (VSCode: canto inferior direito "CRLF" -> "LF").
set -e

# ---------------------------------------------------------------------
# 0. Segredos (produção): APP_KEY, usuário/senha do banco etc. vêm do
#    AWS Secrets Manager, lidos com o papel da instância. No painel do
#    Coolify fica só o NOME de cada segredo (SECRETS_MANAGER_MAP).
#    Sem a variável (dev), este passo não existe.
# ---------------------------------------------------------------------
if [ -n "${SECRETS_MANAGER_MAP:-}" ]; then
  echo "🔐 Lendo segredos do Secrets Manager (${AWS_REGION:-região não definida})..."
  SECRETS_SH="$(node bin/load_secrets.js)" || {
    echo "❌ Não consegui ler os segredos. Abortando o boot."
    exit 1
  }
  eval "$SECRETS_SH"
  unset SECRETS_SH
fi

# ---------------------------------------------------------------------
# 1. Espera o banco aceitar conexão TCP.
#    Dev: o serviço "postgres" do compose. Produção: o endpoint do Aurora
#    (DB_HOST). Se não responder, quase sempre é security group ou
#    endpoint errado · o container aborta em vez de subir sem banco.
# ---------------------------------------------------------------------
echo "⏳ Aguardando Postgres em ${DB_HOST:-postgres}:${DB_PORT:-5432} (TLS: ${DB_SSL:-false})..."
i=0
until node -e "
const net = require('net');
const s = net.connect(Number(process.env.DB_PORT || 5432), process.env.DB_HOST || 'postgres');
s.on('connect', () => { s.end(); process.exit(0); });
s.on('error', () => process.exit(1));
s.setTimeout(3000, () => { s.destroy(); process.exit(1); });
" 2>/dev/null; do
  i=$((i + 1))
  if [ "$i" -ge 60 ]; then
    echo "❌ Postgres não respondeu em 60 tentativas. Abortando."
    echo "   Aurora: confira DB_HOST (endpoint writer do cluster) e se o security group"
    echo "   do banco libera a 5432 para o security group deste servidor."
    exit 1
  fi
  sleep 2
done
echo "✅ Postgres respondendo."

# ---------------------------------------------------------------------
# 2. Migrations
# ---------------------------------------------------------------------
# Na troca sem queda (Coolify com rolling update), o backend antigo continua
# atendendo enquanto este roda as migrations: só migration compatível com o
# código anterior. Adicionar tabela, coluna anulável ou índice pode; renomear
# ou apagar coluna/tabela é em duas entregas (primeiro o código para de usar,
# no deploy seguinte a migration apaga).
echo "🔧 Aplicando migrations pendentes..."
node ace migration:run --force

# ---------------------------------------------------------------------
# 3. Seed de DEMONSTRAÇÃO, só em dev.
#
#    O seeder cria usuários com senha fixa (inclusive um super_admin).
#    Ele mesmo se recusa a rodar sem ALLOW_DEMO_SEED=true, que só o
#    docker-compose.yml de dev define. Em produção o primeiro acesso
#    nasce pelo passo 4.
# ---------------------------------------------------------------------
if [ "${RUN_SEED:-false}" = "true" ]; then
  echo "🌱 RUN_SEED=true, rodando seed de demonstração..."
  # Sem --force: o db:seed do Lucid 21 não tem essa flag (com ela o
  # comando morria com "Unknown flag" e o seed nunca rodava).
  node ace db:seed || {
    echo "⚠️  Seed não rodou (em produção isso é o esperado), seguindo o boot."
  }
else
  echo "⏭️  RUN_SEED != true, pulando seed."
fi

# ---------------------------------------------------------------------
# 4. Primeiro super_admin (produção).
#    Só roda se as duas variáveis existirem (a senha vem do segredo
#    med-bula/super-admin, passo 0). É idempotente: se o e-mail já
#    existe, não mexe na senha. Troque a senha no primeiro login.
# ---------------------------------------------------------------------
if [ -n "${SUPER_ADMIN_EMAIL:-}" ] && [ -n "${SUPER_ADMIN_PASSWORD:-}" ]; then
  echo "👤 Garantindo o super_admin ${SUPER_ADMIN_EMAIL}..."
  node ace bootstrap:admin || {
    echo "⚠️  bootstrap:admin falhou (veja a mensagem acima), seguindo o boot sem criar o usuário."
  }
fi

# ---------------------------------------------------------------------
# 5. Catálogo de medicamentos e posologias (os dois JSONs do scraper,
#    embutidos na imagem). Skip automático se o hash bater com a última
#    importação; no primeiro boot num banco vazio, carrega tudo.
# ---------------------------------------------------------------------
echo "💊 Importando catálogo de medicamentos (skip se hash bater)..."
node ace medications:import --by=auto || {
  # Se o import falhar, AVISA mas não bloqueia o boot.
  # O app ainda funciona com o catálogo da última importação válida.
  echo "⚠️  Import de medicamentos falhou, seguindo com catálogo atual."
}

# ---------------------------------------------------------------------
# 5b. TUSS 22 da ANS (database/dados/tuss22_AAAAMM.csv, embutido na
#     imagem). Pula se o arquivo for o da última carga.
# ---------------------------------------------------------------------
echo "🧪 Carregando a TUSS 22 (skip se o arquivo for o mesmo)..."
node ace tuss:importar || {
  echo "⚠️  Carga da TUSS falhou, seguindo com a tabela atual (a busca de exames pode ficar vazia)."
}

# ---------------------------------------------------------------------
# 5c. CID-10 do DATASUS (database/dados/cid10_datasus_AAAA.csv, embutido
#     na imagem). Pula se o arquivo for o da última carga.
# ---------------------------------------------------------------------
echo "🩺 Carregando a CID-10 (skip se o arquivo for o mesmo)..."
node ace cid:importar || {
  echo "⚠️  Carga da CID-10 falhou, seguindo com a tabela atual (a busca de CID pode ficar vazia)."
}

# ---------------------------------------------------------------------
# 5d. Artigos da central de ajuda (database/dados/ajuda/*.md). Só muda o
#     artigo cujo arquivo mudou; arquivo inválido não muda nada.
# ---------------------------------------------------------------------
echo "❓ Carregando os artigos da central de ajuda..."
node ace ajuda:importar || {
  echo "⚠️  Carga da central de ajuda falhou, seguindo com os artigos atuais."
}

# ---------------------------------------------------------------------
# 6. Arquivos no S3: grava, lê e apaga um objeto de teste. Só avisa.
#    Se falhar aqui, upload de imagem/anexo vai falhar também, e o
#    motivo (papel da instância, bucket, região) aparece neste log.
# ---------------------------------------------------------------------
if [ "${STORAGE_DRIVER:-local}" = "s3" ]; then
  echo "🗄️  Conferindo o bucket ${S3_BUCKET:-?}..."
  node ace storage:check || {
    echo "⚠️  storage:check falhou, o app sobe, mas upload/download de arquivo não vai funcionar."
  }
fi

echo "🚀 Iniciando servidor..."
exec node bin/server.js
