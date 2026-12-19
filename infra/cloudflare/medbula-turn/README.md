# medbula-turn (Cloudflare Worker)

Entrega credenciais de TURN (Cloudflare Realtime) à sala de vídeo do med.bula.

- Endereço: `https://medbula-turn.garridez.workers.dev` (`/ice` e `/saude`).
- Conta Cloudflare `bf8dae972c9a08ea675d969f8afe2eca`. Chave TURN `medbula` (Realtime > TURN Server).
- Variáveis: `MEDBULA_API=https://api-med.bula.com.br`, `ORIGENS=https://med.bula.com.br`, `TURN_KEY_ID`.
- Segredo: `TURN_KEY_API_TOKEN`, gravado pela API junto com a criação da chave. Não existe cópia fora da Cloudflare.
- O backend aponta para cá com `TURN_WORKER_URL` (docker-compose.coolify.yml). Sem ela, a sala usa só STUN.
- Fluxo: backend emite tíquete de 2 min (`tele_turn_tiquetes`) → navegador manda ao Worker → Worker confere em `POST /api/public/turn/conferir` (uso único) → gera credenciais de 4 h com `customIdentifier = sala-<id>-<medico|paciente>`.
- Trocar o token: criar chave nova no painel (ou pela API) e regravar o segredo do Worker; apagar a chave antiga.
