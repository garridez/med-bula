import { Env } from '@adonisjs/core/env'

export default await Env.create(new URL('../', import.meta.url), {
  NODE_ENV: Env.schema.enum(['development', 'production', 'test'] as const),
  PORT: Env.schema.number(),
  APP_KEY: Env.schema.string(),
  HOST: Env.schema.string({ format: 'host' }),
  LOG_LEVEL: Env.schema.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']),

  DB_HOST: Env.schema.string({ format: 'host' }),
  DB_PORT: Env.schema.number(),
  DB_USER: Env.schema.string(),
  DB_PASSWORD: Env.schema.string.optional(),
  DB_DATABASE: Env.schema.string(),
  // Aurora: DB_SSL=true + DB_SSL_CA (o Dockerfile já define o caminho do bundle).
  DB_SSL: Env.schema.boolean.optional(),
  DB_SSL_CA: Env.schema.string.optional(),
  DB_POOL_MIN: Env.schema.number.optional(),
  DB_POOL_MAX: Env.schema.number.optional(),

  FRONTEND_URL: Env.schema.string(),

  VIDAAS_BASE_URL: Env.schema.string.optional(),
  VIDAAS_CLIENT_ID: Env.schema.string.optional(),
  VIDAAS_CLIENT_SECRET: Env.schema.string.optional(),
  VIDAAS_REDIRECT_URI: Env.schema.string.optional(),

  // SNCR (Anvisa), números de receituário controlado. 'hmg' é o ambiente de
  // treinamento: número de lá não vale em receita real. SNCR_API_URL só se a
  // Anvisa mudar o endereço. SNCR_CNPJ_PLATAFORMA é o CNPJ da empresa dona do
  // med.bula (exigido nos pedidos de RCE e RET).
  SNCR_AMBIENTE: Env.schema.enum.optional(['hmg', 'prd'] as const),
  SNCR_API_URL: Env.schema.string.optional(),
  SNCR_CNPJ_PLATAFORMA: Env.schema.string.optional(),
  // Receita controlada eletrônica (app/services/sncr/emissao.ts):
  // desligada (padrão: só RCE e RET sem número, até 03/03/2027),
  // treinamento (com SNCR_AMBIENTE=hmg, PDF marcado "sem validade") ou
  // ativa (com SNCR_AMBIENTE=prd, número real).
  SNCR_EMISSAO: Env.schema.enum.optional(['desligada', 'treinamento', 'ativa'] as const),

  // Web service do CFM (consulta de CRM). A chave vem do contrato com o CFM
  // (SEI-Medicina) e, em produção, do segredo med-bula/cfm. Sem chave, a
  // verificação de CRM é só a manual. CFM_WS_URL só para teste ou se o CFM
  // mudar o endereço.
  CFM_WS_CHAVE: Env.schema.string.optional(),
  CFM_WS_URL: Env.schema.string.optional(),

  // WhatsApp: envio do documento ao paciente (app/services/whatsapp/).
  // 'meta' = Cloud API, mesma conta (WABA) e mesmo número do bula. Sem token ou
  // sem phone_number_id, cai no fluxo manual (abre o WhatsApp do médico).
  // O token vem do segredo med-bula/whatsapp (chave "token") ou do painel.
  WHATSAPP_PROVIDER: Env.schema.enum.optional(['mock', 'zapi', 'twilio', 'meta'] as const),
  WHATSAPP_PHONE_NUMBER_ID: Env.schema.string.optional(),
  WHATSAPP_TOKEN: Env.schema.string.optional(),
  WHATSAPP_API_VERSION: Env.schema.string.optional(),
  WHATSAPP_TEMPLATE_DOCUMENTO: Env.schema.string.optional(),
  WHATSAPP_TEMPLATE_IDIOMA: Env.schema.string.optional(),
  /** Código de acesso do paciente (template de autenticação; o mesmo do bula). Padrão: codigo_verificacao. */
  WHATSAPP_TEMPLATE_CODIGO: Env.schema.string.optional(),
  /** Oferta de pedido ao médico. Vazio = a oferta vai só para o painel /rede. */
  WHATSAPP_TEMPLATE_OFERTA: Env.schema.string.optional(),
  /** Link da sala de vídeo ao paciente (medbula_link_teleconsulta). Vazio = sem envio pelo bula. */
  WHATSAPP_TEMPLATE_SALA: Env.schema.string.optional(),
  /** Convite em massa à rede (medbula_convite_rede, marketing). Vazio = sem disparo. */
  WHATSAPP_TEMPLATE_CONVITE: Env.schema.string.optional(),
  /** Janela do convite em massa, horas de Brasília "início-fim" (padrão 8-21). */
  CONVITE_HORARIO: Env.schema.string.optional(),
  /** Worker da Cloudflare que entrega credenciais de TURN (vídeo). Vazio = só STUN. */
  TURN_WORKER_URL: Env.schema.string.optional(),

  /*
  |----------------------------------------------------------
  | Endereço pelo CEP (ViaCEP e, se cair, BrasilAPI). Só para teste.
  |----------------------------------------------------------
  */
  CEP_VIACEP_URL: Env.schema.string.optional(),
  CEP_BRASILAPI_URL: Env.schema.string.optional(),
  // Teto de envios por clínica em 24 h (o número também manda o OTP do bula).
  WHATSAPP_LIMITE_CLINICA_DIA: Env.schema.number.optional(),
  // Conta do WhatsApp Business (WABA), só para a tela de integridade conferir os
  // modelos aprovados. Vazio = 947989881000710, a do bula.
  WHATSAPP_WABA_ID: Env.schema.string.optional(),
  // Só para teste (servidor falso da Graph API). Em produção, vazio.
  WHATSAPP_GRAPH_URL: Env.schema.string.optional(),

  // IA no prontuário (app/services/ia/), pela API da OpenAI. Sem IA_API_KEY a
  // IA fica desligada e o resto segue igual (os alertas de alergia são regra
  // fixa, não usam IA). A chave vem do segredo med-bula/ia (chave "chave") ou
  // do painel. IA_MODEL vazio = gpt-6.2-sol. IA_BASE_URL: outro endereço
  // compatível com a API da OpenAI (ou o servidor falso dos testes).
  IA_API_KEY: Env.schema.string.optional(),
  IA_MODEL: Env.schema.string.optional(),
  IA_BASE_URL: Env.schema.string.optional(),
  IA_REASONING_EFFORT: Env.schema.string.optional(),
  IA_TIMEOUT_MS: Env.schema.number.optional(),
  // Teto de pedidos à IA por médico por dia.
  IA_LIMITE_MEDICO_DIA: Env.schema.number.optional(),
  // Escuta da consulta pelo microfone: modelo de fala para texto (padrão
  // gpt-transcribe), teto de minutos por médico por dia (padrão 240) e
  // tamanho máximo de cada trecho de áudio em segundos (padrão 40).
  IA_TRANSCRICAO_MODEL: Env.schema.string.optional(),
  IA_ESCUTA_MIN_MEDICO_DIA: Env.schema.number.optional(),
  IA_ESCUTA_TRECHO_S: Env.schema.number.optional(),
  IA_VIVO_MODEL: Env.schema.string.optional(),
  IA_VIVO_DELAY: Env.schema.string.optional(),
  IA_ESCUTA_PARCIAL_S: Env.schema.number.optional(),

  // Arquivos (imagens e anexos). 'local' em dev, 's3' em produção.
  // No S3 não há chave de acesso: a credencial é o papel da instância EC2.
  STORAGE_DRIVER: Env.schema.enum.optional(['local', 's3'] as const),
  STORAGE_LOCAL_DIR: Env.schema.string.optional(),
  S3_BUCKET: Env.schema.string.optional(),
  S3_REGION: Env.schema.string.optional(),

  // Catálogo de medicamentos (default: scripts/cliquerx-scraper/data).
  MEDICATIONS_DATA_DIR: Env.schema.string.optional(),

  // Seeder de demonstração (usuários com senha fixa). Só o compose de dev liga.
  ALLOW_DEMO_SEED: Env.schema.boolean.optional(),

  // Efí, API Pix (envio e consulta): conferência da chave do médico da rede e,
  // na etapa 3, o repasse do honorário. Segredo med-bula/efi. Ver
  // app/services/efi/cliente.ts.
  EFI_CLIENT_ID: Env.schema.string.optional(),
  EFI_CLIENT_SECRET: Env.schema.string.optional(),
  EFI_CERTIFICADO: Env.schema.string.optional(),
  EFI_CERTIFICADO_SENHA: Env.schema.string.optional(),
  EFI_CHAVE_PAGADORA: Env.schema.string.optional(),
  EFI_AMBIENTE: Env.schema.enum.optional(['producao', 'homologacao'] as const),
  // Só para teste com servidor falso; ignorado em produção.
  EFI_PIX_BASE: Env.schema.string.optional(),
  // Dinheiro da consulta (etapa 3). Chave que recebe o Pix do paciente (vazio
  // = a pagadora). Webhook: URL pública do backend + segredo (24+ caracteres)
  // no caminho; IPs de onde a Efí chama (vazio = não confere IP).
  EFI_CHAVE_RECEBEDORA: Env.schema.string.optional(),
  EFI_WEBHOOK_URL_BASE: Env.schema.string.optional(),
  EFI_WEBHOOK_SEGREDO: Env.schema.string.optional(),
  EFI_WEBHOOK_IPS: Env.schema.string.optional(),

  // Primeiro super_admin de produção (node ace bootstrap:admin). Sem fallback.
  SUPER_ADMIN_EMAIL: Env.schema.string.optional(),
  SUPER_ADMIN_PASSWORD: Env.schema.string.optional(),
  SUPER_ADMIN_NAME: Env.schema.string.optional(),

  // Verificação automática das conexões (tela /admin/integridade), em minutos.
  // Vazio = 30 em produção e desligada fora dela; 0 desliga.
  INTEGRIDADE_AUTO_MIN: Env.schema.number.optional(),

  // Catálogo completado pela lista de preços da CMED (rotina diária do servidor).
  // Vazio = ligada em produção e desligada fora dela; 1 liga; 0 desliga.
  CATALOGO_CMED_AUTO: Env.schema.string.optional(),
  // Página da lista na Anvisa. Vazio usa a oficial; só muda em teste.
  CMED_PAGINA_URL: Env.schema.string.optional(),
})
