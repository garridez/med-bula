# Roadmap — med.bula.com.br

Estado em 09/09/2026. Ordem por risco, não por vontade.
Regra que organiza tudo abaixo: **P0 é o que separa "deployado" de
"pode receber paciente real".** Prontuário é dado sensível — um vazamento
aqui não é bug, é incidente de LGPD.

Legenda de esforço: 🟢 < 1h · 🟡 meio dia · 🔴 vários dias

---

## P0 — Bloqueia produção

Nada disso é feature. É o que impede o sistema de ser irresponsável.

### 0.1 Commitar o trabalho que está solto 🟢

`git status` tem migrations e código não versionados. Se o Coolify puxar do
GitHub hoje, o servidor sobe **sem** nada disso:

```
backend/database/migrations/0023_create_doctor_availability_rules.ts
backend/database/migrations/0024_create_doctor_availability_blocks.ts
backend/database/migrations/0025_alter_appointments_for_public_booking.ts
backend/database/migrations/0026_create_doctor_public_profiles.ts
backend/app/models/doctor_availability_rule.ts
backend/app/models/doctor_availability_block.ts
backend/app/models/doctor_public_profile.ts
backend/app/services/availability/
backend/app/services/availability_service.ts
INTERCONEXAO-BULA.md
```

Antes de commitar, decidir se agendamento público entra no primeiro deploy
ou fica numa branch. Migration pela metade em produção é dor de cabeça
garantida.

### 0.2 Neutralizar a migration 0010 🟢 — ✅ feito em 15/12/2026

`0010_update_doctor_to_gustavo.ts` grava nome e CPF reais em **qualquer**
deploy novo, produção inclusive. Migration não é lugar de dado de pessoa.

Fazer: transformar o `up()` em no-op (mantendo o arquivo, já que ele
provavelmente já rodou em bancos existentes) e mover o dado para o seeder,
condicionado a `NODE_ENV !== 'production'`.

### 0.3 Matar a senha `senha123` em produção 🟡 — ✅ em parte (15/12/2026)

> Feito: `node ace bootstrap:admin` (sem fallback, senha do Secrets Manager) e
> seeder travado por `ALLOW_DEMO_SEED`. **Falta:** `must_change_password` no
> primeiro login.

O seeder cria quatro usuários com senha fixa — incluindo
`super@bula.com.br`, que enxerga **todas** as clínicas. Com `RUN_SEED=true`
no primeiro deploy do Coolify, isso vira uma porta aberta na internet.

Fazer:

- Comando `node ace bootstrap:admin`, lendo `SUPER_ADMIN_EMAIL` e
  `SUPER_ADMIN_PASSWORD` do ambiente, sem fallback — falha se faltar.
- Seeder de demonstração passa a abortar se `NODE_ENV === 'production'`.
- Forçar troca de senha no primeiro login (`must_change_password` em
  `users`).

### 0.4 Rate limit no OTP público 🟡

`POST /api/public/r/:token/verify` valida os 4 últimos dígitos do telefone
do paciente. São 10.000 combinações e **não há limite de tentativas**: quem
tiver o token abre receita e atestado por força bruta em minutos. O mesmo
vale para `GET /api/public/r/:token/pdf?otp=`, que revalida o OTP sozinho.

Fazer:

- `@adonisjs/limiter` (Redis ou o próprio Postgres como store).
- 5 tentativas por token+IP a cada 15 min; 20 por token/dia.
- `document.otp_attempts` + bloqueio do token após N falhas, com o médico
  vendo isso na tela do documento.
- Logar tentativa falha com IP — já existe precedente de auditoria em
  `document_dispensings`.

Vale considerar OTP de 6 dígitos aleatórios com validade curta, em vez dos
4 últimos do telefone. O telefone do paciente não é segredo.

### 0.5 Backup do Postgres 🟡 — ✅ no desenho (15/12/2026), falta o restore de teste

> O banco de produção passa a ser o Aurora (PITR de 35 dias + backup mensal
> de 12 meses no AWS Backup, `infra/aws/medbula.yml`). O texto abaixo vale só
> para quem rodar com o Postgres do compose.

O Postgres é um serviço dentro do compose, não um Database do Coolify —
**não entra** no agendador de backup automático. Hoje: um `docker compose
down -v` acidental apaga prontuário.

Fazer: cron de `pg_dump` para storage externo (R2/S3), retenção de 30 dias,
e — a parte que todo mundo pula — **um restore de teste** antes de confiar.

### 0.6 Segredos novos e revisão de env 🟢 — ✅ feito em 15/12/2026

> `APP_KEY`, senha do banco e senha inicial do super_admin são geradas no
> Secrets Manager e lidas no boot (`backend/bin/load_secrets.ts`). Nada disso
> entra no painel do Coolify nem no repositório.

- `APP_KEY` e `DB_PASSWORD` gerados só para produção, nunca os de dev.
- Conferir que `RUN_SEED` voltou para `false` depois do primeiro boot.
- `.env` local nunca versionado (o `.gitignore` já cobre; confirmar).

### 0.7 Smoke test do fluxo inteiro em produção 🟡

Manual, uma vez, no ambiente real: login → paciente → agenda → consulta →
SOAP → receita → assinatura Vidaas → link do documento → OTP → baixa por
CNPJ. É o único jeito de saber se o `VIDAAS_REDIRECT_URI` bate com o
cadastro na Soluti — e essa peça só funciona em HTTPS público.

---

## P1 — Sem isso, o produto não se sustenta comercialmente

### 1.1 WhatsApp de verdade 🔴

`whatsapp_service.ts` é 100% mock: todo provider cai no
`WhatsAppMockProvider`, que só imprime no log. Ou seja, **nenhuma** mensagem
sai hoje — nem entrega de documento, nem lembrete. Os itens 2 e 13 do
escopo dependem disso.

A interface (`send`, templates `document_delivery` / `appointment_reminder`
/ `pix_advance`) já está desenhada; falta o provider real e os templates
aprovados na Meta. O `duke-whatsapp-sender` já resolveu essa parte da Cloud
API — dá para reaproveitar o aprendizado de parâmetros nomeados vs
posicionais em template.

### 1.2 Agendador 🟡

Não existe cron/scheduler no backend. Sem ele, lembrete de consulta,
cobrança de mensalidade e expiração de sessão de assinatura nunca disparam.
A coluna `reminder_sent` em `appointments` já existe esperando.

### 1.3 Efí: mensalidade e Pix antecipado 🔴

`clinics` tem `subscription_status`, `monthly_fee`, `next_billing_at` — e
nada os movimenta. `appointments` tem `pix_txid` sem ninguém preenchendo.
Itens 2 e 9 do escopo.

Efí Pix Recorrente já foi resolvido no associado-camilo e o fluxo de cartão
no webingressos: os dois são ponto de partida direto.

### 1.4 Tirar os PDFs de dentro do Postgres 🟡

> A camada de arquivos já existe (`app/services/storage_service.ts`, S3 em
> produção) e o bucket nasce no stack. Falta mover os PDFs para ela.

`documents.pdf_unsigned_base64` e `pdf_signed_base64` guardam o PDF inteiro
em base64 na linha. Cada documento assinado engorda a tabela e **todo
backup**. Com volume real isso fica caro e lento rápido.

Fazer: R2/S3, guardando só a chave e o SHA256 no banco. Migração dos
existentes é simples enquanto são poucos — depois, não.

### 1.5 Testes dos caminhos que machucam 🔴

`adonisrc.ts` declara as suítes unit e functional; a pasta `tests/` não
existe. Cobrir primeiro: isolamento por `clinic_id` (um médico não pode ver
paciente de outra clínica), bloqueio da secretária no prontuário, e o fluxo
de OTP.

### 1.6 Observabilidade 🟢

Sem Sentry, sem alerta. Hoje, se a assinatura quebrar no
`executeSignatureAsync` (que roda em background e engole o erro num
`console.error`), ninguém fica sabendo.

---

## P2 — Completar o escopo prometido

- **LGPD além do P0**: log de auditoria de quem abriu qual prontuário,
  política de retenção, termo de consentimento do paciente, e resposta a
  pedido de exclusão. Item que um cliente maior vai perguntar antes de
  assinar.
- **Autocomplete de CID e TUSS**: hoje são campos de texto livre no
  `consulta/[id].vue`. O catálogo de medicamentos já provou o caminho.
- **Posologia automática** a partir da bula.com.br, usando peso e data de
  nascimento do paciente (item 14 do escopo).
- **Maquineta** USB/Bluetooth/serial na agenda da secretária (item 8).
- **IA de resumo do prontuário** (item 5).
- **Migrations com prefixo duplicado**: existem dois `0017`. Funciona por
  ordem alfabética, mas é frágil — renomear enquanto o histórico é curto.

---

## P3 — V2, depois do produto estar de pé

- Gravação da consulta com transcrição e sugestão de conduta (item 6).
- Multi-clínica completo e super-admin com impersonação madura.
- Baixa farmacêutica ampliada e integração mais funda com a bula.com.br.

---

## Como isso muda o deploy

O que já foi feito em 08/09/2026 (ver `README.md` → Deploy no Coolify):
`docker-compose.coolify.yml`, entrypoint que finalmente roda o seed,
`.env.example`, imagem do backend 60MB menor.

Ordem sugerida: **0.1 → 0.2 → 0.6 → deploy no Coolify → 0.7 → 0.3 → 0.4 →
0.5 → abrir para o primeiro médico real.**

Subir para testar sozinho, sem paciente real, é seguro depois do 0.2. Abrir
para outra pessoa, só com o P0 fechado.
