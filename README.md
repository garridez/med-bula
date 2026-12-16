# med.bula.com.br — Drop 1

Sistema de gestão de consultório. **Drop 1 = base completa do projeto** rodando em containers: Postgres + AdonisJS v6 + Nuxt 3 SSR sobem com **um único comando**.

## Stack

- **Backend:** AdonisJS v6 (TypeScript, ESM) + Lucid ORM + Postgres 16
- **Frontend:** Nuxt 3 + Tailwind (cor primária `#e53935`) + Pinia
- **Auth:** Access tokens (`@adonisjs/auth`)
- **Deploy:** Docker Compose. Dev: Postgres local. Produção: Coolify na AWS, banco no Aurora, arquivos no S3

---

## Subir local — um comando

```bash
cp .env.example .env
docker compose up -d --build
```

E pronto:

| Serviço   | URL                        |
| --------- | -------------------------- |
| Frontend  | http://localhost:3000      |
| Backend   | http://localhost:3333      |
| Postgres  | `localhost:5432` (med/med) |

O backend roda **migrations + seed automaticamente** no entrypoint (idempotente — pode reiniciar à vontade). Logs em tempo real:

```bash
docker compose logs -f backend
```

### Credenciais de teste

| Role        | Email                   | Senha     |
|-------------|-------------------------|-----------|
| Super Admin | `super@bula.com.br`     | `senha123`|
| Admin       | `admin@clinica.com.br`  | `senha123`|
| Médico      | `medico@clinica.com.br` | `senha123`|
| Secretária  | `sec@clinica.com.br`    | `senha123`|

A tela de login tem 4 botões pré-preenchidos pra alternar entre perfis rápido.

---

## Deploy em produção (AWS + Coolify)

Produção usa **`docker-compose.coolify.yml`**: só backend e frontend. O
servidor não guarda estado.

| Peça      | Onde                                                                 |
| --------- | -------------------------------------------------------------------- |
| Banco     | Aurora PostgreSQL Serverless v2, TLS obrigatório e verificado        |
| Arquivos  | S3 (imagens e anexos), privado, versionado, cifrado com KMS          |
| Segredos  | Secrets Manager (`med-bula/...`), lidos no boot pelo papel da EC2    |
| Servidor  | EC2 t4g + Coolify; 80/443 só do Cloudflare; ninguém entra por SSH    |
| Catálogo  | `medications.json` + `posologies.json` embutidos na imagem; o boot carrega no Aurora se o hash mudou |

### 1. Infra

`infra/aws/medbula.yml` (CloudFormation) cria tudo com `Project=med-bula`
e prefixo `medbula-`. No CloudShell (us-east-1), com os dois arquivos de
`infra/aws/` enviados:

```bash
bash deploy.sh plano                      # só leitura
ADMIN_EMAIL=voce@exemplo.com bash deploy.sh aplicar
```

As saídas trazem `ServerPublicIp`, `DbEndpoint` e `BucketName`. Nenhuma
senha aparece: todas nascem no Secrets Manager.

### 2. Coolify

**New Resource → Docker Compose (Private Repository)**

| Campo                   | Valor                                    |
| ----------------------- | ---------------------------------------- |
| Repository              | `github.com/garridez/med-bula`           |
| Branch                  | `master`                                 |
| Docker Compose Location | `/docker-compose.coolify.yml`            |

Variáveis: só as de `infra/aws/coolify.env.example` (`DB_HOST`,
`S3_BUCKET`, `SUPER_ADMIN_EMAIL`, `SUPER_ADMIN_NAME`). **Nenhuma senha
entra no Coolify.**

### 3. Domínios

| Serviço    | Domínio               | Porta |
| ---------- | --------------------- | ----- |
| `frontend` | `med.bula.com.br`     | 3000  |
| `backend`  | `api-med.bula.com.br` | 3333  |

`api-med`, e não `api.med`: o certificado gratuito do Cloudflare cobre só
um nível de subdomínio. Os dois registros A apontam para o `ServerPublicIp`
com o proxy do Cloudflare ligado (o servidor só aceita 80/443 vindos dele).

### 4. Vidaas

`VIDAAS_REDIRECT_URI` fica `https://api-med.bula.com.br/api/signature/callback`
e precisa estar cadastrada igual no console da Soluti. `client_id` e
`client_secret` vão no segredo `med-bula/vidaas`
(`{"client_id":"...","client_secret":"..."}`); enquanto ele não existir, a
assinatura fica desligada e o resto funciona.

### 5. O que o boot faz

`docker-entrypoint.sh`, nesta ordem:

0. lê os segredos do Secrets Manager (`SECRETS_MANAGER_MAP`);
1. espera o Aurora responder;
2. `migration:run`;
3. seed de demonstração: **não roda em produção** (precisa de `ALLOW_DEMO_SEED=true`, que só o compose de dev define);
4. `bootstrap:admin`: cria o super_admin de `SUPER_ADMIN_EMAIL` com a senha do segredo `med-bula/super-admin` (se já existe, não mexe);
5. `medications:import`: 23.834 medicamentos e 28.741 posologias (30–60 s na primeira vez; depois pula pelo hash);
6. `storage:check`: grava, lê e apaga um objeto de teste no S3.

Primeiro login: `SUPER_ADMIN_EMAIL` + a senha do segredo
`med-bula/super-admin`. Troque a senha em seguida.

### Rodar comandos no container (Coolify)

Botão **Terminal** no recurso → container `backend`:

```bash
node ace migration:status
node ace medications:import --force   # reimporta o catálogo do zero
node ace storage:check                # testa o S3
```

> `medications:import --force` faz `TRUNCATE` + `COPY`. Durante os ~30s do
> COPY o autocomplete de prescrição fica vazio.

### Backup

Aurora: restauração para qualquer instante dos últimos 35 dias, mais um
backup mensal guardado por 12 meses (AWS Backup, cofre `medbula-backup`).
S3: versionado; a aplicação não consegue apagar versões. Falta o passo que
todo mundo pula: **um restore de teste** antes de ter paciente real.

---

## Estrutura

```
med-bula/
├── docker-compose.yml          # DEV: Postgres + backend + frontend
├── docker-compose.coolify.yml  # PRODUÇÃO: backend + frontend (Aurora + S3)
├── infra/aws/                  # CloudFormation, deploy.sh e roteiro de variáveis
├── .env.example                # vars do compose de dev
├── backend/                    # AdonisJS v6
│   ├── Dockerfile              # multi-stage build
│   ├── docker-entrypoint.sh    # migrations + seed + start
│   ├── app/
│   │   ├── controllers/        # auth_controller
│   │   ├── middleware/         # auth, role
│   │   └── models/             # User, Clinic, Patient, Appointment, MedicalRecord, Document
│   ├── database/
│   │   ├── migrations/         # 7 tabelas
│   │   └── seeders/            # idempotente
│   ├── config/
│   └── start/
└── frontend/                   # Nuxt 3 SSR
    ├── Dockerfile              # multi-stage, output em .output/
    ├── components/
    │   └── OtpInput.vue        # 4-digit OTP (pronto pra v2)
    ├── pages/
    │   ├── login.vue           # split-screen vermelho com logo
    │   ├── index.vue           # dashboard
    │   └── pacientes.vue
    ├── layouts/
    ├── stores/auth.ts          # Pinia + localStorage
    └── composables/useApi.ts
```

## Roles e permissões

- **`super_admin`** — acesso global (v2 expande pra multi-clínica)
- **`admin`** — gestor da clínica
- **`doctor`** — médico, pacientes próprios + prontuário + documentos
- **`secretary`** — agenda + pacientes + cobrança (configurável pelo médico, sem prontuário)

## Comandos úteis

```bash
# Ver logs
docker compose logs -f backend
docker compose logs -f frontend

# Restart só o backend (após mudar código + rebuild)
docker compose up -d --build backend

# Rodar uma migration manual / rollback
docker compose exec backend node ace migration:status
docker compose exec backend node ace migration:rollback

# Acessar o Postgres
docker compose exec postgres psql -U med -d med_bula

# Reset total (apaga volume!)
docker compose down -v
```

---

## Roadmap

Roadmap priorizado e com esforço estimado: **[ROADMAP.md](./ROADMAP.md)**.

Estado dos drops:

- **Drop 1** ✅ skeleton + auth + migrations + seed + login
- **Drop 2** ✅ CRUD pacientes + agenda (calendário semanal)
- **Drop 3** ✅ prontuário SOAP + receita/exame/atestado em PDF
- **Drop 4** ✅ Vidaas (assinatura ICP-Brasil) + entrega por link + OTP + baixa por CNPJ
- **Drop 5** ✅ convênios, financeiro, gestão de usuários, super-admin
- **Drop 6** 🚧 catálogo de medicamentos (importado) · agendamento público (em branch local, não commitado)

**Antes de receber paciente real** ainda há P0 aberto no ROADMAP.md: rate
limit no OTP público, troca de senha forçada no primeiro login e o restore
de teste do backup. WhatsApp e cobrança Efí ainda são mock/inexistentes.
