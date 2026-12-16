# Interconexão bula.com.br ↔ med.bula

Especificação de implementação. Escrita para ser executada sem contexto da
conversa que a originou.

---

## 0. Status — atualizado em 08/09/2026

### Feito e commitável

Toda a base do Drop A que não depende de decisão pendente:

| Arquivo | O que é |
| --- | --- |
| `database/migrations/0023_create_doctor_availability_rules.ts` | Janela recorrente de atendimento |
| `database/migrations/0024_create_doctor_availability_blocks.ts` | Férias, feriado, folga pontual |
| `database/migrations/0025_alter_appointments_for_public_booking.ts` | `modality`, `origin`, `external_ref`, `hold_expires_at`, `confirmed_at`, status `pending_confirmation` e `expired`, índice único parcial |
| `database/migrations/0026_create_doctor_public_profiles.ts` | Token público, `display_mode`, modalidades, lead time, horizonte, hold, SLA |
| `app/models/doctor_availability_rule.ts` | Model |
| `app/models/doctor_availability_block.ts` | Model |
| `app/models/doctor_public_profile.ts` | Model, com getter `modalities` |
| `app/services/availability/slot_engine.ts` | **Motor puro** — recorrência, fuso, vigência, colisão. Sem banco. |
| `app/services/availability_service.ts` | Busca no banco e delega ao motor |
| `scripts/testar_slots.ts` | 34 asserções, `npx tsx scripts/testar_slots.ts` — passando |

### A fazer para fechar o Drop A

1. **`npm run typecheck`** — o código acima foi escrito lendo o schema, sem
   executar o projeto. Rodar antes de qualquer migration.
2. **Controller de booking.** Dentro de uma transação: revalidar o slot com
   `AvailabilityService.horarioDisponivel`, criar/vincular `patient` (chave:
   telefone + data de nascimento), inserir `appointment` com
   `status='pending_confirmation'`, `origin='bula'`, `modality`,
   `external_ref` e `hold_expires_at = now + hold_minutes`. Violação do índice
   `appointments_slot_unico` → **409**, não 500.
3. **Rotas públicas** conforme §7.2, com HMAC (§7.1) nas escritas e
   `Cache-Control: no-store` em tudo.
4. **Job de expiração de hold** — a cada minuto, `pending_confirmation` com
   `hold_expires_at < now` vira `expired`.
5. **Tela de disponibilidade** no painel, acessível ao papel `secretary`.
6. **Seed/comando** para criar o `doctor_public_profile` de um médico e emitir
   o `public_token`.
7. **Deploy** — o `DEPLOY.md` já existe e nunca foi executado.

### Depois

- **Drop B** — pareamento e bloco de agenda no perfil do bula, WhatsApp de
  confirmação, piloto presencial com o médico parceiro.
- **Drop C** — `tele_agendada`. Depende da PJ inscrita no CRM com RT; o médico
  parceiro do med.bula será o RT.
- **Drop D** — `tele_assincrona` primeiro, `tele_on_demand` depois. Migrations
  0027 e 0028 ainda não escritas.

### Gotchas já descobertos (não redescobrir)

- Em `appointments` a coluna do médico é **`doctor_id`**, não `user_id`.
- Luxon usa 1=segunda…7=domingo; `weekday` no banco é 0=domingo…6=sábado. A
  conversão é `dt.weekday % 7`.
- O `.enum()` do Knex em Postgres gera CHECK constraint, não tipo nativo:
  acrescentar valor exige dropar e recriar a constraint (feito na 0025).
- Intervalos são meio-abertos `[ini, fim)` — encostar não é sobrepor, senão
  slots consecutivos se anulariam. Há teste para isso.
- `pending_confirmation` precisa estar em `STATUS_QUE_OCUPAM`
  (`availability_service.ts`). É o que faz a reserva bloquear o horário.
- O papel `secretary` **já existe** em `users.role`. Não criar outro.
- A prescrição assinada já funciona com **VIDaaS**; não trocar por Memed ou
  Nexodata. O que falta avaliar é integração com o SNCR (controlados) e
  validação na rede de farmácias.

---

## 1. O que estamos construindo e por quê

O **bula.com.br** é um portal de bulas com ~500 mil visualizações/mês e um
diretório de médicos vindo do CNES, com perfis que o próprio médico reivindica
(OTP + moderação). O perfil já registra visitas e cliques de revelação de
telefone — ou seja, **a intenção de contato já é medida**, mas ela morre num
número revelado. Ninguém sabe se virou consulta.

O **med.bula** é o sistema de gestão do consultório: pacientes, agenda,
prontuário, documentos e receita assinada em ICP-Brasil via VIDaaS.

### O ponto central: a agenda é a do consultório

Não existe "agenda de telemedicina" separada. **A agenda é a real, do
consultório, abastecida no dia a dia pela secretária** (o papel `secretary` já
existe em `users.role`). O portal apenas **publica os buracos dela** e devolve
marcações para dentro.

Três consequências de projeto que caem daí, e que valem mais que qualquer
detalhe de implementação abaixo:

1. **O paciente do portal entra no mesmo prontuário.** Não há módulo paralelo.
   Quem veio do bula é paciente do médico, com histórico — e por isso pode
   virar paciente recorrente de consultório.
2. **Concorrência é real e constante.** A secretária está marcando enquanto o
   site mostra horário. Colisão não é caso raro de teste: é operação normal.
   Ver §5.3 e §7.3.
3. **Publicar a agenda é opção do médico.** Muitos não vão querer. O perfil
   precisa funcionar bem nos dois modos — ver §3.

### A lógica de negócio, em uma frase

O médico assina o med.bula pelo software de consultório; a demanda do portal é
o que ele atende **no tempo ocioso** (buraco de agenda, no-show, fim de tarde),
onde o custo marginal dele é quase zero.

---

## 2. Modalidades

Cada médico habilita as que quiser, de forma independente.

| Modalidade | Ocupa slot? | O que é | Trava regulatória |
| --- | --- | --- | --- |
| `presencial` | sim | Consulta no consultório | Nenhuma |
| `tele_agendada` | sim | Teleconsulta em horário marcado | PJ com CRM + RT (§4) |
| `tele_assincrona` | **não** | Caso enviado, médico responde no prazo | idem |
| `tele_on_demand` | **não** | Paciente pede agora e espera aceite | idem, mais SLA curto |

Duas famílias, e o código deve tratá-las assim:

- **Agendadas** (`presencial`, `tele_agendada`) → consomem slot da agenda real.
- **Sob demanda** (`tele_assincrona`, `tele_on_demand`) → não têm horário;
  entram em fila (§5.5). Diferem só no SLA e na exigência de presença online.

`presencial` vai primeiro e sozinha: agendamento de consulta presencial **não é
telemedicina** e não depende de nenhuma exigência do CFM sobre plataformas.

---

## 3. Os dois modos do perfil

`doctor_public_profiles.display_mode`:

- **`contato`** (padrão) — o perfil mostra apenas botão de WhatsApp e telefone,
  como hoje. Nenhuma integração de agenda. O médico que não quer expor horário
  continua tendo valor no diretório.
- **`agenda`** — o perfil mostra horários livres e aceita marcação.

O padrão é `contato`. Publicar agenda é opt-in explícito, e reversível a
qualquer momento pelo próprio médico. Desligar `display_mode` **não cancela**
marcações já confirmadas.

---

## 4. Pré-requisitos regulatórios

Levantados sobre a Resolução CFM nº 2.314/2022 e a Lei 14.510/2022. **Confirmar
com advogado de direito médico antes de ligar qualquer modalidade `tele_*`.**

- **Art. 2º** — telemedicina pode ser síncrona **ou assíncrona**. O modelo
  assíncrono não é zona cinzenta.
- **Art. 17** — empresa que presta serviço de telemedicina precisa de sede no
  Brasil, **inscrição no CRM e responsável técnico médico**. Se o med.bula
  hospeda a teleconsulta, é prestador e cai aqui. Bloqueia as três `tele_*`;
  **não bloqueia `presencial`**.
- **Art. 13** — prescrição a distância exige assinatura ICP-Brasil (VIDaaS, já
  implementado) e **registro no prontuário de que foi por telemedicina**. É daí
  que vem a coluna `modality` da §5.3: requisito legal, não organização.
- **Art. 6º §2º** — doença crônica exige presencial a cada 180 dias. Vira o
  alerta da §10.3. Casar paciente com médico da mesma cidade transforma essa
  exigência em vantagem: o presencial semestral acontece no consultório dele.
- **Art. 4º** — o médico decide se aceita atender por telemedicina. Recusar
  precisa ser caminho de primeira classe, sem penalidade.
- **CFM 2.333/2023** — vedada terapia hormonal com fim estético, ganho de massa
  ou desempenho esportivo. O tráfego do portal tem volume em testosterona; não
  pode existir funil para isso.

---

## 5. Modelo de dados

Migrations novas na sequência atual (a última é `0022_widen_medication_text_fields`).

> **Atenção:** em `appointments` a coluna do médico é **`doctor_id`**, não
> `user_id`. As tabelas novas seguem o mesmo nome.

### 5.1 `0023_create_doctor_availability_rules`

Regra recorrente de atendimento. É o que não existe hoje: `appointments` guarda
o que já foi marcado, não a disponibilidade.

```
id                increments
doctor_id         integer -> users.id, cascade
clinic_id         integer -> clinics.id, cascade
modality          enum('presencial','tele_agendada') notNullable
weekday           smallint notNullable           // 0=domingo … 6=sábado
start_time        time notNullable               // hora local
end_time          time notNullable
slot_minutes      integer default 30 notNullable
price             decimal(10,2) nullable         // sobrepõe o preço padrão
location_label    string(160) nullable           // "Consultório Centro"
valid_from        date nullable
valid_until       date nullable
is_active         boolean default true notNullable
created_at/updated_at

index (doctor_id, weekday, is_active)
check (end_time > start_time)
```

### 5.2 `0024_create_doctor_availability_blocks`

Exceções: férias, feriado, compromisso pontual. Subtrai da regra.

```
id          increments
doctor_id   integer -> users.id, cascade
starts_at   timestamp notNullable
ends_at     timestamp notNullable
reason      string(200) nullable
created_at/updated_at

index (doctor_id, starts_at)
```

### 5.3 `0025_alter_appointments_for_public_booking`

```
modality         enum('presencial','tele_agendada','tele_assincrona','tele_on_demand')
                 default 'presencial' notNullable
origin           enum('consultorio','bula','outro') default 'consultorio' notNullable
external_ref     string(80) nullable        // id do lado do bula, p/ conciliação
hold_expires_at  timestamp nullable         // só p/ pending_confirmation
confirmed_at     timestamp nullable

index (modality)
index (origin)
index (hold_expires_at)
```

`modality` é exigência do Art. 13. Não é opcional e não deve ser inferida.

**Novos status.** O enum atual é `scheduled, confirmed, in_progress, completed,
cancelled, no_show`. Acrescentar:

- `pending_confirmation` — reserva feita pelo portal, aguardando o paciente
  confirmar no WhatsApp (§7.3).
- `expired` — reserva que não foi confirmada a tempo.

`expired` existe separado de `cancelled` porque a taxa de não-confirmação é
métrica de produto: ela diz se o fluxo do WhatsApp está funcionando.

> O `.enum()` do Knex em Postgres gera uma CHECK constraint, não um tipo
> nativo. A migration precisa dropar e recriar a constraint, não só alterar a
> coluna.

**Trava contra dupla marcação** — na mesma migration:

```sql
CREATE UNIQUE INDEX appointments_slot_unico
  ON appointments (doctor_id, scheduled_at)
  WHERE status NOT IN ('cancelled', 'expired', 'no_show');
```

Índice parcial. Ele é o que faz a reserva funcionar: enquanto o appointment
está em `pending_confirmation`, **ele ocupa o slot de verdade** — não existe
tabela separada de hold, o próprio appointment é o hold. Ao expirar, vira
`expired` e o slot volta sozinho.

Sem esse índice, a secretária e o site marcam o mesmo horário na primeira
semana, e o médico perde a confiança no canal — que é o único ativo que não dá
para recomprar.

### 5.4 `0026_create_doctor_public_profiles`

Pareamento entre a conta do med.bula e o perfil no bula, mais as preferências
de exposição.

```
id                     increments
doctor_id              integer unique -> users.id, cascade
public_token           uuid unique notNullable    // opaco, rotacionável
display_mode           enum('contato','agenda') default 'contato' notNullable
external_profile_id    integer nullable           // medicos.id no bula

accepts_presencial       boolean default true  notNullable
accepts_tele_agendada    boolean default false notNullable
accepts_tele_assincrona  boolean default false notNullable
accepts_tele_on_demand   boolean default false notNullable

default_price          decimal(10,2) nullable
lead_time_minutes      integer default 120 notNullable  // antecedência mínima
horizon_days           integer default 30  notNullable  // janela publicada
hold_minutes           integer default 30  notNullable  // validade da reserva
async_sla_hours        integer default 24  notNullable
created_at/updated_at

index (public_token)
```

`public_token` é o que aparece na URL pública. É rotacionável: se vazar, o
médico gera outro e os links antigos morrem sem afetar a conta.

### 5.5 `0027_create_tele_requests`

Fila das modalidades sob demanda — serve `tele_assincrona` e `tele_on_demand`,
que diferem apenas em SLA e exigência de presença.

```
id                  uuid primary default gen_random_uuid()
mode                enum('assincrona','on_demand') notNullable
origin              string(30) default 'bula' notNullable
external_ref        string(80) nullable
patient_name        string(200) notNullable
patient_phone       string(30) notNullable
patient_birthdate   date nullable
specialty           string(120) nullable
city                string(120) nullable
uf                  char(2) nullable
complaint           text notNullable        // queixa livre
questionnaire       json nullable           // triagem estruturada
status              enum('pending','offered','accepted','expired',
                         'cancelled','done') default 'pending' notNullable
offered_to_doctor_id  integer nullable -> users.id
offered_at            timestamp nullable
offer_expires_at      timestamp nullable
attempts              integer default 0 notNullable
accepted_by_doctor_id integer nullable -> users.id
accepted_at           timestamp nullable
respond_by            timestamp nullable    // SLA prometido ao paciente
appointment_id        integer nullable -> appointments.id
price                 decimal(10,2) nullable
payment_status        enum('none','pending','paid','refunded') default 'none'
pix_txid              string(60) nullable
created_at/updated_at

index (status, created_at)
index (offered_to_doctor_id, status)
index (offer_expires_at) where status = 'offered'
```

`complaint` e `questionnaire` são **dado de saúde** — categoria sensível na
LGPD. Ver §10.4.

### 5.6 `0028_create_doctor_presence`

Quem está disponível **agora** para `tele_on_demand`.

```
doctor_id      integer primary -> users.id, cascade
is_online      boolean default false notNullable
online_until   timestamp nullable       // expira sozinho
last_seen_at   timestamp nullable
updated_at
```

Presença é sempre **explícita e com validade**. Médico que esqueceu o toggle
ligado não pode continuar recebendo oferta — daí `online_until`.

---

## 6. Geração de slots

`app/services/availability_service.ts`

```
slots(doctorId, from, to, modality) -> Slot[]
```

1. Carrega `doctor_availability_rules` ativas do médico, na modalidade, com
   vigência cobrindo a janela.
2. Expande cada regra pelos dias da janela que casam com `weekday`.
3. Fatia a faixa em blocos de `slot_minutes`.
4. **Subtrai** `doctor_availability_blocks` que interceptem.
5. **Subtrai** `appointments` do médico com status fora de
   (`cancelled`, `expired`, `no_show`) que colidam — comparar intervalo usando
   `duration_minutes`, não só o início. Aqui entram tanto as marcações da
   secretária quanto as reservas em `pending_confirmation`.
6. Descarta o passado e o que estiver dentro de `lead_time_minutes`.
7. Trunca em `horizon_days`.

Retorno por slot: `starts_at` (ISO 8601 com offset), `ends_at`, `modality`,
`price`, `location_label`.

**Fuso:** o backend trabalha em UTC; `start_time`/`end_time` são hora local de
`America/Sao_Paulo`. Converter na expansão, nunca no front, usando a tz nomeada
e não offset fixo.

**Cache:** no máximo 60s, e invalidado por qualquer escrita em `appointments`
do médico. A secretária está marcando o tempo todo; slot velho vira 409.

---

## 7. API pública

Prefixo `/api/public/`, seguindo o padrão que já existe no `routes.ts` para a
entrega de documento. Todas as respostas com `Cache-Control: no-store`.

### 7.1 Autenticação

- **Leitura** (`GET`): `public_token` na URL + rate limit por IP.
- **Escrita** (`POST`): além do token, header `X-Bula-Signature` com
  `HMAC-SHA256(corpo_bruto, BULA_SHARED_SECRET)` e `X-Bula-Timestamp`.
  Rejeitar timestamp com mais de 5 minutos (replay). O segredo vive nas envs
  dos dois lados e nunca aparece no front.

### 7.2 Endpoints

```
GET  /api/public/booking/:token/doctor
GET  /api/public/booking/:token/slots?from=&to=&modality=
POST /api/public/booking/:token/appointments
POST /api/public/booking/:token/appointments/:id/confirm
POST /api/public/teleconsulta/requests
GET  /api/public/teleconsulta/requests/:id
POST /api/public/teleconsulta/requests/:id/cancel
```

**`GET .../doctor`** — só o que já é público no perfil, mais o modo:

```json
{ "name": "...", "specialty": "...", "crm": "...", "crm_uf": "SP",
  "display_mode": "agenda",
  "modalities": ["presencial", "tele_assincrona"],
  "locations": ["Consultório Centro"] }
```

Com `display_mode: "contato"`, `modalities` vem vazio e o bula renderiza só os
botões de WhatsApp e telefone.

**`GET .../slots`** — janela máxima de 60 dias por requisição:

```json
{ "slots": [
  { "starts_at": "2026-09-15T14:00:00-03:00", "ends_at": "2026-09-15T14:30:00-03:00",
    "modality": "presencial", "price": "250.00", "location_label": "Consultório Centro" }
] }
```

**`POST .../appointments`** — cria a **reserva**, não a consulta confirmada:

```json
{ "starts_at": "2026-09-15T14:00:00-03:00", "modality": "presencial",
  "patient": { "name": "...", "phone": "...", "birthdate": "1990-01-01" },
  "reason": "texto curto", "external_ref": "bula:agendamento:123" }
```

Resposta `201`:

```json
{ "appointment_id": 987, "status": "pending_confirmation",
  "hold_expires_at": "2026-09-08T23:30:00-03:00" }
```

Resposta `409`: slot tomado entre a leitura e o POST. **É comportamento
esperado, não erro a esconder** — o front recarrega e mostra os horários
atualizados.

### 7.3 O fluxo de confirmação

Marcação vinda do portal **não entra direto na agenda como confirmada**. Ela
nasce como reserva e só vira compromisso depois que o paciente confirma pelo
WhatsApp:

```
paciente escolhe horário no bula
   └─> POST /appointments  ──> appointment status=pending_confirmation
                                hold_expires_at = now + hold_minutes
                                (o slot já fica bloqueado pelo índice único)
   └─> WhatsApp para o paciente com link/botão de confirmação
         ├─ confirmou  ──> status=confirmed, confirmed_at=now
         │                 aparece na agenda do médico como compromisso
         └─ não confirmou até hold_expires_at
                       ──> status=expired  (job da §8) → slot volta a aparecer
```

Por que assim:

- **Protege a agenda do médico.** Sem confirmação, a agenda dele encheria de
  marcação fantasma vinda de um site que ele não controla. Esse é o medo número
  um de quem publica agenda.
- **Corta parte do no-show.** Quem confirma ativamente comparece mais.
- **O hold é o próprio appointment**, então não existe janela em que dois
  pacientes vejam o mesmo horário livre.

A confirmação chega por `POST .../appointments/:id/confirm`, disparada pelo
webhook de resposta do WhatsApp no lado do bula, ou por link curto assinado.

**Marcação criada pela secretária no painel continua nascendo `scheduled`.**
O fluxo de confirmação vale apenas para `origin='bula'`.

### 7.4 Fila sob demanda

`POST /api/public/teleconsulta/requests` cria com `status='pending'` e devolve
`{ id, status, poll_after_seconds }`. O paciente acompanha por
`GET .../requests/:id`, que devolve `status` e, quando aceito, o canal.

**Nunca cobrar antes de `accepted`.** Cobrar e não ter médico é a pior falha
possível deste produto.

---

## 8. Máquinas de estado

### 8.1 Marcação agendada

```
pending_confirmation ──confirma──> confirmed ──> in_progress ──> completed
         │                              │
         │                              └──> cancelled | no_show
         └──hold_expires_at──> expired
```

Job a cada minuto: `pending_confirmation` com `hold_expires_at < now` vira
`expired`.

### 8.2 Fila sob demanda

```
pending ──oferta──> offered ──aceite──> accepted ──atendido──> done
   ^                   │
   └───timeout─────────┘   (attempts++)

qualquer estado ──> cancelled (paciente desiste)
pending/offered ──> expired  (esgotou tentativas ou tempo total)
```

- Oferta para **um médico por vez**, `offer_expires_at = now + 90s` no
  `on_demand`; no modo `assincrona` a janela é maior (sugestão: 30 min).
- Ordem de oferta: para `on_demand`, só quem tem `doctor_presence.is_online` e
  `online_until > now`. Filtrar por especialidade quando informada, e priorizar
  **mesma cidade → mesmo estado → demais**. A prioridade por cidade não é
  detalhe: é o que permite o presencial dos 180 dias no consultório do próprio
  médico.
- Timeout ou recusa: `attempts++`, volta a `pending`, oferece ao próximo.
- Sem médico após `MAX_ATTEMPTS` ou `MAX_WAIT` (sugestão: 8 tentativas ou 10
  minutos no `on_demand`): `expired`, e o paciente recebe a alternativa de
  agendar.
- Job a cada 30s varre `offered` com `offer_expires_at < now`.

**Se ninguém estiver online, dizer na hora.** A tela nunca deve prometer
"aguarde, um médico vai atender" quando não há médico disponível.

---

## 9. Lado do bula (Laravel) — o contrato

Não faz parte deste repositório, mas define a integração:

1. **Pareamento** — o médico gera um código no med.bula e cola no painel do
   perfil no bula; o bula guarda `public_token` em `medico_perfis`. O portal já
   tem OTP de reivindicação, o gesto é o mesmo.
2. **Bloco de agenda no perfil** — carregado por htmx com
   `hx-trigger="revealed once"`, igual à sidebar de ofertas. **Não pode ir no
   HTML renderizado**: a página é cacheada na borda por 600s, e slot vencido é
   pior que slot nenhum.
3. **Modo `contato`** — sem chamada de agenda, só os botões de WhatsApp e
   telefone que já existem, com o clique registrado em `medico_visitas`.
4. **Proxy server-side** — o bula chama a API do med.bula pelo backend, nunca
   pelo navegador, para o `BULA_SHARED_SECRET` não vazar e para cachear slots
   por 60s no Redis.
5. **WhatsApp de confirmação** — o bula já roda WhatsApp Cloud API v22 em
   produção. A confirmação usa essa infra e chama o endpoint `confirm`.

---

## 10. Requisitos que viram código

### 10.1 Recusar é primeira classe (Art. 4º)

O médico recusa um caso sem justificar e sem efeito em ranking, fila ou
cobrança. Recusa não é métrica de punição.

### 10.2 Registro de telemedicina (Art. 13)

Todo `appointment` com `modality` diferente de `presencial` grava no
`medical_record` a menção de que foi telemedicina. Documento gerado segue o
fluxo VIDaaS existente, sem exceção.

### 10.3 Alerta dos 180 dias (Art. 6º §2º)

Job diário: paciente em acompanhamento crônico cujo último `appointment`
presencial tem mais de 150 dias entra em alerta no painel. Aos 180, novo
atendimento `tele_*` para aquele paciente exibe aviso bloqueante que exige
confirmação explícita do médico.

### 10.4 Dado sensível (LGPD)

`complaint` e `questionnaire` são dado de saúde. Portanto:

- nunca retornados por endpoint público de leitura — `GET .../requests/:id`
  devolve só `status`, jamais a queixa;
- acesso restrito ao médico que aceitou e ao admin da clínica;
- consentimento explícito e destacado no formulário do lado do bula;
- expurgo de `tele_requests` em `expired`/`cancelled` após 90 dias.

### 10.5 Nunca vazar paciente

O endpoint público de slots não pode revelar, nem por diferença, quem está
marcado. Devolver apenas horários livres — nunca ocupados com rótulo.

---

## 11. Ordem de implementação

**Drop A — agenda presencial** (sem nenhuma trava regulatória)
1. Migrations 0023, 0024, 0025, 0026
2. `availability_service` + testes de expansão, bloqueio e colisão
3. Tela de disponibilidade no painel (acessível ao papel `secretary`)
4. `GET /doctor` e `GET /slots`
5. `POST /appointments` com transação, hold e 409
6. Job de expiração de hold
7. Deploy (o `DEPLOY.md` já existe)

**Drop B — perfil do bula**
8. Pareamento e bloco de agenda no perfil, nos dois modos
9. WhatsApp de confirmação e endpoint `confirm`
10. Piloto com o médico parceiro, presencial, agenda real

**Drop C — teleconsulta agendada** (depende de PJ com CRM + RT)
11. Modalidade `tele_agendada` nas regras e no booking
12. Registro do Art. 13 e alerta dos 180 dias

**Drop D — sob demanda**
13. Migrations 0027, 0028
14. `tele_assincrona` primeiro (SLA de horas, sem presença)
15. `tele_on_demand` depois (presença, timeout de 90s)
16. Caixa de casos no painel e notificação por WhatsApp

Assíncrona antes de on-demand de propósito: ela não exige médico disponível
naquele instante, então funciona com poucos médicos na base. On-demand com base
pequena entrega "nenhum médico disponível" na maioria das tentativas.

---

## 12. Decisões em aberto

Marcadas para não travarem o Drop A:

- **Sinal por Pix na marcação.** `appointments` já tem `price` e `pix_txid`.
  Sugestão: avaliar a partir do Drop B, junto do Drop 6 (PIX antecipado) já
  previsto no roadmap. A confirmação por WhatsApp já corta parte do no-show;
  medir antes de adicionar atrito de pagamento.
- **Preço da teleconsulta** — quem define, médico ou plataforma. Sugestão: o
  médico, com faixa sugerida.
- **Take rate.** Cobrar percentual sobre consulta levanta discussão de
  mercantilização e fee-splitting perante o CFM. Recomendação: **não** ter take
  rate. A receita vem da assinatura do med.bula, e a demanda do portal é o que
  justifica a assinatura.
