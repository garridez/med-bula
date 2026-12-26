import router from '@adonisjs/core/services/router'
import { middleware } from './kernel.js'

const AuthController = () => import('#controllers/auth_controller')
const PatientsController = () => import('#controllers/patients_controller')
const CepController = () => import('#controllers/cep_controller')
const GanchosController = () => import('#controllers/ganchos_controller')
const AppointmentsController = () => import('#controllers/appointments_controller')
const ClinicsController = () => import('#controllers/clinics_controller')
const MedicalRecordsController = () =>
  import('#controllers/medical_records_controller')
const DocumentsController = () => import('#controllers/documents_controller')
const SignatureController = () => import('#controllers/signature_controller')
const AtendimentoController = () => import('#controllers/atendimento_controller')
const DocumentDeliveryController = () =>
  import('#controllers/document_delivery_controller')
const ProfileController = () => import('#controllers/profile_controller')
const InsurancesController = () => import('#controllers/insurances_controller')
const ReportsController = () => import('#controllers/reports_controller')
const UsersController = () => import('#controllers/users_controller')
const AdminController = () => import('#controllers/admin_controller')
const AdminIaController = () => import('#controllers/admin_ia_controller')
const MedicationsController = () =>
  import('#controllers/medications_controller')
const PlansController = () => import('#controllers/plans_controller')
const LeadsController = () => import('#controllers/leads_controller')
const SncrController = () => import('#controllers/sncr_controller')
const WhatsappStatusController = () => import('#controllers/whatsapp_status_controller')
const RecordTemplatesController = () => import('#controllers/record_templates_controller')
const ExamesController = () => import('#controllers/exames_controller')
const CidController = () => import('#controllers/cid_controller')
const IaController = () => import('#controllers/ia_controller')
const RedeController = () => import('#controllers/rede_controller')
const RedeConviteController = () => import('#controllers/rede_convite_controller')
const AdminRedeController = () => import('#controllers/admin_rede_controller')
const AdminDinheiroController = () => import('#controllers/admin_dinheiro_controller')
const EfiWebhookController = () => import('#controllers/efi_webhook_controller')
const PacienteController = () => import('#controllers/paciente_controller')
const RedeOfertaController = () => import('#controllers/rede_oferta_controller')
const RedeAtendimentoController = () => import('#controllers/rede_atendimento_controller')
const AdminPedidosController = () => import('#controllers/admin_pedidos_controller')
const AdminIntegridadeController = () => import('#controllers/admin_integridade_controller')
const AjudaController = () => import('#controllers/ajuda_controller')
const AdminAjudaController = () => import('#controllers/admin_ajuda_controller')
const SalaController = () => import('#controllers/sala_controller')
const ContingenciaController = () => import('#controllers/contingencia_controller')

router.get('/', async () => ({ ok: true, app: 'med-bula', version: '0.5.0a' }))

// ==========================================================================
// PUBLIC, sem auth.
// ==========================================================================
router.get('/api/public/r/:token', [DocumentDeliveryController, 'preview'])
router.post('/api/public/r/:token/verify', [DocumentDeliveryController, 'verify'])
router.post('/api/public/r/:token/dispense', [DocumentDeliveryController, 'dispense'])
router.get('/api/public/r/:token/pdf', [DocumentDeliveryController, 'pdf'])
router.get('/api/signature/callback', [SignatureController, 'callback'])
// Status de entrega do WhatsApp, repassados pelo bula (assinados, ver whatsapp_status_controller).
router.post('/api/webhooks/whatsapp/status', [WhatsappStatusController, 'receber'])
// Webhook Pix da Efí (segredo no caminho; a Efí acrescenta /pix). Só dispara consulta.
router.post('/api/webhooks/efi/:segredo', [EfiWebhookController, 'receber'])
router.post('/api/webhooks/efi/:segredo/pix', [EfiWebhookController, 'receber'])

// Convite da rede (médico avulso): confere os dados e cria a conta.
router.get('/api/public/rede/convites/:token', [RedeConviteController, 'mostrar'])
router.post('/api/public/rede/convites/:token/cadastro', [RedeConviteController, 'cadastrar'])
router.post('/api/public/rede/convites/:token/recusar', [RedeConviteController, 'recusar'])
// Oferta de pedido ao médico pelo link do WhatsApp (o token é o médico e o pedido; sem queixa).
router.get('/api/public/rede/ofertas/:token', [RedeOfertaController, 'mostrar'])
router.post('/api/public/rede/ofertas/:token/aceitar', [RedeOfertaController, 'aceitarPeloLink'])
router.post('/api/public/rede/ofertas/:token/recusar', [RedeOfertaController, 'recusarPeloLink'])

// Paciente da consulta avulsa: entrada por código no WhatsApp e área própria (sessão 'pc_').
router.get('/api/public/medico-online', [PacienteController, 'vitrine'])
router.post('/api/paciente/codigo', [PacienteController, 'codigo'])
router.post('/api/paciente/entrar', [PacienteController, 'entrar'])
router
  .group(() => {
    router.post('/sair', [PacienteController, 'sair'])
    router.get('/eu', [PacienteController, 'eu'])
    router.post('/pessoas', [PacienteController, 'criarPessoa'])
    router.put('/pessoas/:id', [PacienteController, 'editarPessoa']).where('id', router.matchers.number())
    router.delete('/pessoas/:id', [PacienteController, 'removerPessoa']).where('id', router.matchers.number())
    router.get('/pedidos', [PacienteController, 'pedidos'])
    router.post('/pedidos', [PacienteController, 'comecar'])
    router.get('/pedidos/:codigo', [PacienteController, 'pedido'])
    router.put('/pedidos/:codigo/queixa', [PacienteController, 'queixa'])
    router.post('/pedidos/:codigo/fotos', [PacienteController, 'foto'])
    router.delete('/pedidos/:codigo/fotos/:id', [PacienteController, 'apagarFoto']).where('id', router.matchers.number())
    router.post('/pedidos/:codigo/enviar', [PacienteController, 'enviar'])
    router.post('/pedidos/:codigo/cancelar', [PacienteController, 'cancelar'])
    router.get('/pedidos/:codigo/qrcode', [PacienteController, 'qrcode'])
    router.get('/fotos/:id', [PacienteController, 'verFoto']).where('id', router.matchers.number())
  })
  .prefix('/api/paciente')
  .use(middleware.paciente())

// Sala de vídeo da teleconsulta: o paciente entra pelo link (token) que o médico mandou.
router.get('/api/public/salas/:token', [SalaController, 'paciente'])
router.post('/api/public/salas/:token/entrar', [SalaController, 'pacienteEntra'])
router.post('/api/public/salas/:token/ice', [SalaController, 'icePaciente'])
router.post('/api/public/salas/:token/sinais', [SalaController, 'sinalPaciente'])
router.get('/api/public/salas/:token/sinais', [SalaController, 'sinaisPaciente'])
// O Worker `medbula-turn` (Cloudflare) confere o tíquete antes de entregar o TURN.
router.post('/api/public/turn/conferir', [SalaController, 'conferirTiquete'])

// Vídeo da central de ajuda quando não há S3 (dev): link com validade e assinatura.
router.get('/api/public/ajuda/videos/:id', [AjudaController, 'arquivo']).where('id', router.matchers.number())

// Lista de especialidades do CFM (dado público): a tela do convite usa antes do login.
router.get('/api/public/especialidades', [ProfileController, 'especialidades'])

// Landing (med.bula.com.br/): planos do catálogo e pedido de contato.
router.get('/api/public/plans', [PlansController, 'publicIndex'])
router.post('/api/public/leads', [LeadsController, 'store'])

// ==========================================================================
// API
// ==========================================================================
router
  .group(() => {
    // ---------- Auth ----------
    router.post('/auth/login', [AuthController, 'login'])
    router.get('/auth/me', [AuthController, 'me']).use(middleware.auth())
    router.post('/auth/logout', [AuthController, 'logout']).use(middleware.auth())

    // ---------- Protected ----------
    router
      .group(() => {
        // ---- Profile (qualquer role autenticado) ----
        router.get('/profile/me', [ProfileController, 'me'])
        router.patch('/profile/me', [ProfileController, 'update'])
        router.post('/profile/password', [ProfileController, 'changePassword'])
        // Lista de especialidades do CFM (tela de perfil do médico)
        router.get('/especialidades', [ProfileController, 'especialidades'])

        // ---- Central de ajuda (qualquer papel; nada de paciente) ----
        const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/
        router.get('/ajuda/artigos', [AjudaController, 'artigos'])
        router.get('/ajuda/conta', [AjudaController, 'conta'])
        router.get('/ajuda/artigos/:slug', [AjudaController, 'artigo']).where('slug', SLUG)
        router.get('/ajuda/artigos/:slug/video', [AjudaController, 'video']).where('slug', SLUG)
        router.post('/ajuda/artigos/:slug/avaliar', [AjudaController, 'avaliarArtigo']).where('slug', SLUG)
        router.post('/ajuda/perguntar', [AjudaController, 'perguntar'])
        router.post('/ajuda/perguntas/:id/avaliar', [AjudaController, 'avaliarPergunta']).where('id', router.matchers.number())
        router.post('/ajuda/perguntas/:id/suporte', [AjudaController, 'suporte']).where('id', router.matchers.number())

        // ---- Clínica ----
        router.get('/clinics/doctors', [ClinicsController, 'doctors'])
        router.get('/clinic/me', [ClinicsController, 'showMine'])
        router.patch('/clinic/me', [ClinicsController, 'update']) // forbid secretary in controller

        // ---- Relatórios financeiros (médico ou admin) ----
        router
          .group(() => {
            router.get('/reports/financial', [ReportsController, 'financial'])
          })
          .use(middleware.role(['doctor', 'admin', 'super_admin']))

        // ---- Gestão de usuários (admin clínica + doctor consultório) ----
        router
          .group(() => {
            router.get('/users', [UsersController, 'index'])
            router.get('/users/:id', [UsersController, 'show'])
            router.post('/users', [UsersController, 'store'])
            router.patch('/users/:id', [UsersController, 'update'])
            router.delete('/users/:id', [UsersController, 'destroy'])
            router.post('/users/:id/reset-password', [
              UsersController,
              'resetPassword',
            ])
          })
          .use(middleware.role(['doctor', 'admin', 'super_admin']))

        // ---- Super admin (painel do dono do SaaS) ----
        router
          .group(() => {
            router.get('/admin/metrics', [AdminController, 'metrics'])
            router.get('/admin/clinics', [AdminController, 'listClinics'])
            router.get('/admin/clinics/:id', [AdminController, 'showClinic'])
            router.post('/admin/clinics', [AdminController, 'createClinic'])
            router.patch('/admin/clinics/:id', [AdminController, 'updateClinic'])
            router.delete('/admin/clinics/:id', [AdminController, 'destroyClinic'])
            router.post('/admin/impersonate', [AdminController, 'impersonate'])
            router
              .get('/admin/users/:id', [AdminController, 'showUser'])
              .where('id', router.matchers.number())
            router
              .patch('/admin/users/:id', [AdminController, 'updateUser'])
              .where('id', router.matchers.number())
            router
              .post('/admin/users/:id/password', [AdminController, 'resetPassword'])
              .where('id', router.matchers.number())
            router
              .post('/admin/users/:id/crm/verificacao', [AdminController, 'verifyCrm'])
              .where('id', router.matchers.number())
            router
              .delete('/admin/users/:id/crm/verificacao', [AdminController, 'removeCrmVerification'])
              .where('id', router.matchers.number())

            // Catálogo da landing e pedidos de contato
            router.get('/admin/plans', [PlansController, 'index'])
            router.post('/admin/plans', [PlansController, 'store'])
            router.patch('/admin/plans/:id', [PlansController, 'update'])
            router.delete('/admin/plans/:id', [PlansController, 'destroy'])
            router.get('/admin/ia', [AdminIaController, 'show'])
            router.patch('/admin/ia', [AdminIaController, 'update'])
            // Rede que atende a demanda do bula: convites, análise, preço, regras, Efí
            router.get('/admin/rede', [AdminRedeController, 'resumo'])
            router.get('/admin/rede/medicos', [AdminRedeController, 'medicos'])
            router.get('/admin/rede/medicos/:id', [AdminRedeController, 'medico']).where('id', router.matchers.number())
            router
              .post('/admin/rede/medicos/:id/decisao', [AdminRedeController, 'decidir'])
              .where('id', router.matchers.number())
            router.get('/admin/rede/convites', [AdminRedeController, 'convites'])
            router.post('/admin/rede/convites', [AdminRedeController, 'convidar'])
            router.post('/admin/rede/convites/importar', [AdminRedeController, 'importarConvites'])
            router.get('/admin/rede/convites/lotes', [AdminRedeController, 'lotesDeConvite'])
            router.post('/admin/rede/convites/lotes/:lote/disparar', [AdminRedeController, 'dispararConvites']).where('lote', router.matchers.number())
            router.post('/admin/rede/convites/lotes/:lote/parar', [AdminRedeController, 'pararConvites']).where('lote', router.matchers.number())
            router
              .post('/admin/rede/convites/:id/link', [AdminRedeController, 'novoLink'])
              .where('id', router.matchers.number())
            router.get('/admin/rede/precos', [AdminRedeController, 'precos'])
            router.post('/admin/rede/precos', [AdminRedeController, 'novoPreco'])
            router.get('/admin/rede/config', [AdminRedeController, 'config'])
            router.patch('/admin/rede/config', [AdminRedeController, 'salvarConfig'])
            router.get('/admin/rede/efi', [AdminRedeController, 'efi'])
            // Pedidos de consulta avulsa (sem queixa, fotos nem celular do paciente)
            router.get('/admin/rede/pedidos', [AdminPedidosController, 'lista'])
            router.get('/admin/rede/pedidos/:codigo', [AdminPedidosController, 'detalhe'])
            router.post('/admin/rede/pedidos/:codigo/decidir', [AdminPedidosController, 'decidir'])
            // Dinheiro da rede: cobranças, devoluções, créditos, envios, ajustes, conferência
            router.get('/admin/rede/dinheiro', [AdminDinheiroController, 'resumo'])
            router.get('/admin/rede/dinheiro/cobrancas', [AdminDinheiroController, 'cobrancas'])
            router.get('/admin/rede/dinheiro/cobrancas/:id', [AdminDinheiroController, 'cobranca']).where('id', router.matchers.number())
            router.post('/admin/rede/dinheiro/cobrancas/:id/conferir', [AdminDinheiroController, 'conferirCobranca']).where('id', router.matchers.number())
            router.post('/admin/rede/dinheiro/cobrancas/:id/devolver', [AdminDinheiroController, 'devolver']).where('id', router.matchers.number())
            router.get('/admin/rede/dinheiro/devolucoes', [AdminDinheiroController, 'devolucoes'])
            router.post('/admin/rede/dinheiro/devolucoes/:id/conferir', [AdminDinheiroController, 'conferirDevolucao']).where('id', router.matchers.number())
            router.get('/admin/rede/dinheiro/creditos', [AdminDinheiroController, 'creditos'])
            router.patch('/admin/rede/dinheiro/medicos/:id/modo', [AdminDinheiroController, 'modoRepasse']).where('id', router.matchers.number())
            router.get('/admin/rede/dinheiro/pagamentos', [AdminDinheiroController, 'pagamentos'])
            router.post('/admin/rede/dinheiro/pagamentos', [AdminDinheiroController, 'enviar'])
            router.post('/admin/rede/dinheiro/pagamentos/:id/conferir', [AdminDinheiroController, 'conferirPagamento']).where('id', router.matchers.number())
            router.get('/admin/rede/dinheiro/ajustes', [AdminDinheiroController, 'ajustes'])
            router.post('/admin/rede/dinheiro/ajustes', [AdminDinheiroController, 'novoAjuste'])
            router.post('/admin/rede/dinheiro/ajustes/:id/cancelar', [AdminDinheiroController, 'cancelarAjuste']).where('id', router.matchers.number())
            router.get('/admin/rede/dinheiro/conciliacoes', [AdminDinheiroController, 'conciliacoes'])
            router.post('/admin/rede/dinheiro/conciliacoes', [AdminDinheiroController, 'conciliar'])
            router.patch('/admin/rede/dinheiro/config', [AdminDinheiroController, 'salvarConfig'])
            router.post('/admin/rede/dinheiro/teste/cobranca', [AdminDinheiroController, 'testeCobranca'])
            router.post('/admin/rede/dinheiro/teste/credito', [AdminDinheiroController, 'testeCredito'])
            router.get('/admin/rede/dinheiro/webhook', [AdminDinheiroController, 'webhook'])
            router.post('/admin/rede/dinheiro/webhook', [AdminDinheiroController, 'cadastrarWebhook'])
            router.get('/admin/integridade', [AdminIntegridadeController, 'show'])
            router.post('/admin/integridade/verificar', [AdminIntegridadeController, 'verificar'])
            router.get('/admin/integridade/falhas', [AdminIntegridadeController, 'falhas'])
            router.get('/admin/ajuda', [AdminAjudaController, 'resumo'])
            router.get('/admin/ajuda/lacunas', [AdminAjudaController, 'lacunas'])
            router.post('/admin/ajuda/lacunas/:id/tratar', [AdminAjudaController, 'tratar']).where('id', router.matchers.number())
            router.delete('/admin/ajuda/lacunas/:id/tratar', [AdminAjudaController, 'reabrir']).where('id', router.matchers.number())
            router.post('/admin/ajuda/videos/:slug', [AdminAjudaController, 'enviarVideo']).where('slug', /^[a-z0-9]+(-[a-z0-9]+)*$/)
            router.delete('/admin/ajuda/videos/:slug', [AdminAjudaController, 'retirarVideo']).where('slug', /^[a-z0-9]+(-[a-z0-9]+)*$/)
            router.get('/admin/ajuda/videos/:slug', [AdminAjudaController, 'verVideo']).where('slug', /^[a-z0-9]+(-[a-z0-9]+)*$/)
            router.get('/admin/leads', [LeadsController, 'index'])
            router.patch('/admin/leads/:id', [LeadsController, 'update'])
            router.delete('/admin/leads/:id', [LeadsController, 'destroy'])
          })
          .use(middleware.role(['super_admin']))

        // ---- Catálogo de medicamentos (autocomplete de prescrição) ----
        // Secretária NÃO acessa, só quem prescreve.
        router
          .group(() => {
            router.get('/medications/search', [
              MedicationsController,
              'search',
            ])
            router.get('/medications/:id', [MedicationsController, 'show'])
            router.get('/medications/:id/posologies', [
              MedicationsController,
              'posologies',
            ])
          })
          .use(middleware.role(['doctor', 'admin', 'super_admin']))

        // ---- Convênios ----
        // Leitura: todo mundo autenticado (secretária precisa pra agendar)
        router.get('/insurances', [InsurancesController, 'index'])
        router.get('/insurances/by-doctor/:doctorId', [
          InsurancesController,
          'byDoctor',
        ])
        // Escrita: bloqueio extra de role já no próprio controller
        router
          .group(() => {
            router.post('/insurances', [InsurancesController, 'store'])
            router.patch('/insurances/:id', [InsurancesController, 'update'])
            router.delete('/insurances/:id', [InsurancesController, 'destroy'])
            router.post('/insurances/:id/doctors', [
              InsurancesController,
              'upsertDoctorInsurance',
            ])
            router.patch('/doctor-insurances/:id', [
              InsurancesController,
              'updateDoctorInsurance',
            ])
            router.delete('/doctor-insurances/:id', [
              InsurancesController,
              'destroyDoctorInsurance',
            ])
          })
          .use(middleware.role(['doctor', 'admin', 'super_admin']))

        // ---- Contingência: sem conexão no navegador (médico, secretária e admin da clínica) ----
        router.post('/contingencia/aparelho', [ContingenciaController, 'aparelho'])
        router.post('/contingencia/contato', [ContingenciaController, 'contato'])
        router.post('/contingencia/sincronizar', [ContingenciaController, 'sincronizar'])
        router.get('/contingencia/catalogo/:nome', [ContingenciaController, 'catalogo'])
        router.get('/contingencia/ia-contexto', [ContingenciaController, 'iaContexto'])
        router.get('/contingencia/aparelhos', [ContingenciaController, 'aparelhos'])
        router.delete('/contingencia/aparelhos/:id', [ContingenciaController, 'revogar'])
        router.get('/contingencia/pendencias', [ContingenciaController, 'pendencias'])
        router.get('/contingencia/pendencias/:id', [ContingenciaController, 'pendencia'])
        router.post('/contingencia/pendencias/:id/resolver', [ContingenciaController, 'resolver'])

        // ---- Pacientes (médico + secretária) ----
        router.get('/cep/:cep', [CepController, 'show'])
        router.get('/patients', [PatientsController, 'index'])
        router.get('/patients/:id', [PatientsController, 'show'])
        router.post('/patients', [PatientsController, 'store'])
        router.patch('/patients/:id', [PatientsController, 'update'])
        router.delete('/patients/:id', [PatientsController, 'destroy'])
        // Histórico clínico, médico/admin only (secretária não vê SOAP)
        router
          .get('/patients/:id/history', [PatientsController, 'history'])
          .use(middleware.role(['doctor', 'admin', 'super_admin']))

        // ---- Consultas (médico + secretária) ----
        router.get('/appointments', [AppointmentsController, 'index'])
        router.get('/appointments/:id', [AppointmentsController, 'show'])
        router.post('/appointments', [AppointmentsController, 'store'])
        router.patch('/appointments/:id', [AppointmentsController, 'update'])
        router.delete('/appointments/:id', [AppointmentsController, 'destroy'])
        router.post('/appointments/:id/payment', [
          AppointmentsController,
          'markPayment',
        ])
        router.delete('/appointments/:id/payment', [
          AppointmentsController,
          'clearPayment',
        ])

        // ---- Prontuário (SÓ médico/admin, secretária BLOQUEADA) ----
        router
          .group(() => {
            router.get('/medical-records', [MedicalRecordsController, 'index'])
            router.get('/medical-records/:id', [MedicalRecordsController, 'show'])
            router.post('/medical-records', [MedicalRecordsController, 'upsert'])
            // Salvamento por bloco (só o que vem muda)
            router
              .patch('/medical-records/consulta/:appointmentId', [MedicalRecordsController, 'patchConsulta'])
              .where('appointmentId', router.matchers.number())
          })
          .use(middleware.role(['doctor', 'admin', 'super_admin']))

        // ---- Adendo de prontuário finalizado, modelos de prontuário e IA (SÓ médico) ----
        router
          .group(() => {
            router
              .post('/medical-records/consulta/:appointmentId/adendos', [MedicalRecordsController, 'adendo'])
              .where('appointmentId', router.matchers.number())

            router.get('/prontuario/modelos', [RecordTemplatesController, 'index'])
            router.post('/prontuario/modelos', [RecordTemplatesController, 'store'])
            router.post('/prontuario/modelos/padrao', [RecordTemplatesController, 'padrao'])
            router
              .patch('/prontuario/modelos/:id', [RecordTemplatesController, 'update'])
              .where('id', router.matchers.number())
            router
              .delete('/prontuario/modelos/:id', [RecordTemplatesController, 'destroy'])
              .where('id', router.matchers.number())

            // CID-10 oficial (DATASUS)
            router.get('/cid', [CidController, 'buscar'])
            // Exames: TUSS 22 e baterias do médico
            router.get('/exames/tuss', [ExamesController, 'tuss'])
            router.get('/exames/modelos', [ExamesController, 'index'])
            router.post('/exames/modelos', [ExamesController, 'store'])
            router.put('/exames/modelos/:id', [ExamesController, 'update']).where('id', router.matchers.number())
            router.delete('/exames/modelos/:id', [ExamesController, 'destroy']).where('id', router.matchers.number())

            router.get('/ia/status', [IaController, 'status'])
            router.patch('/ia/preferencias', [IaController, 'preferencias'])
            // Ganchos de conversa do paciente: só o médico, só os dele.
            router.get('/patients/:id/ganchos', [GanchosController, 'index']).where('id', router.matchers.number())
            router.post('/patients/:id/ganchos', [GanchosController, 'store']).where('id', router.matchers.number())
            router.delete('/patients/:id/ganchos', [GanchosController, 'destroyAll']).where('id', router.matchers.number())
            router.post('/ganchos/:id/aceitar', [GanchosController, 'aceitar']).where('id', router.matchers.number())
            router.patch('/ganchos/:id', [GanchosController, 'update']).where('id', router.matchers.number())
            router.delete('/ganchos/:id', [GanchosController, 'destroy']).where('id', router.matchers.number())
            router.post('/ia/consultas/:id/painel', [IaController, 'painel']).where('id', router.matchers.number())
            router.post('/ia/consultas/:id/resumo', [IaController, 'resumo']).where('id', router.matchers.number())
            router.post('/ia/consultas/:id/sugestoes', [IaController, 'sugestoes']).where('id', router.matchers.number())
            router.post('/ia/consultas/:id/transcricao', [IaController, 'transcricao']).where('id', router.matchers.number())
            router.post('/ia/consultas/:id/perguntar', [IaController, 'perguntar']).where('id', router.matchers.number())
            router.post('/ia/sugestoes/:id/decidir', [IaController, 'decidir']).where('id', router.matchers.number())
            // Escuta da consulta pelo microfone (consentimento, trechos de áudio em memória)
            router.post('/ia/consultas/:id/escuta', [IaController, 'escutaIniciar']).where('id', router.matchers.number())
            router.post('/ia/escutas/:id/audio', [IaController, 'escutaAudio']).where('id', router.matchers.number())
            router.post('/ia/escutas/:id/encerrar', [IaController, 'escutaEncerrar']).where('id', router.matchers.number())
            router.post('/ia/escutas/:id/vivo', [IaController, 'escutaVivoAbrir']).where('id', router.matchers.number())
            router.post('/ia/escutas/:id/vivo/audio', [IaController, 'escutaVivoAudio']).where('id', router.matchers.number())
          })
          .use(middleware.role(['doctor']))

        // ---- Documentos (SÓ médico/admin, secretária BLOQUEADA) ----
        router
          .group(() => {
            router.get('/documents', [DocumentsController, 'index'])
            router.get('/documents/:id', [DocumentsController, 'show'])
            router.get('/documents/:id/pdf', [DocumentsController, 'pdf'])
            router.post('/documents', [DocumentsController, 'store'])
            router.delete('/documents/:id', [DocumentsController, 'destroy'])
            router.post('/documents/:id/send-whatsapp', [
              DocumentDeliveryController,
              'sendToWhatsApp',
            ])
            router.get('/documents/:id/envios', [DocumentDeliveryController, 'envios'])
          })
          .use(middleware.role(['doctor', 'admin', 'super_admin']))

        // ---- Atendimento em andamento: minimizar, voltar, consulta esquecida (SÓ médico) ----
        router
          .group(() => {
            router.get('/atendimentos/abertos', [AtendimentoController, 'abertos'])
            router.post('/atendimentos/atividade', [AtendimentoController, 'atividade'])
            router.post('/atendimentos/:id/continuar', [AtendimentoController, 'continuar'])
            router.post('/atendimentos/:id/finalizar', [AtendimentoController, 'finalizar'])
          })
          .use(middleware.role(['doctor']))

        // ---- Assinatura (SÓ médico, secretária e admin BLOQUEADA) ----
        router
          .group(() => {
            router.get('/signature/providers', [SignatureController, 'providers'])
            router.post('/signature/sessions', [SignatureController, 'createSession'])
            router.get('/signature/sessions/:id', [SignatureController, 'getSession'])
            router.get('/signature/authorization', [SignatureController, 'authorization'])
            router.delete('/signature/authorization', [SignatureController, 'endAuthorization'])
            router.post('/signature/sign', [SignatureController, 'sign'])
          })
          .use(middleware.role(['doctor']))

        // ---- Pacientes do bula: entrada do médico na rede (SÓ médico) ----
        router
          .group(() => {
            router.get('/rede/eu', [RedeController, 'eu'])
            router.post('/rede/entrar', [RedeController, 'entrar'])
            router.post('/rede/termos', [RedeController, 'termos'])
            router.patch('/rede/modalidades', [RedeController, 'modalidades'])
            router.patch('/rede/areas', [RedeController, 'areas'])
            router.post('/rede/chaves', [RedeController, 'chaveCriar'])
            router.post('/rede/chaves/:id/validar', [RedeController, 'chaveValidar']).where('id', router.matchers.number())
            router.delete('/rede/chaves/:id', [RedeController, 'chaveDescartar']).where('id', router.matchers.number())
            router.get('/rede/validacoes/:id', [RedeController, 'validacao']).where('id', router.matchers.number())
            router.post('/rede/analise', [RedeController, 'enviarAnalise'])
            router.put('/rede/recebimento', [RedeController, 'recebimento'])
            router.post('/rede/pausa', [RedeController, 'pausar'])
            router.delete('/rede/pausa', [RedeController, 'retomar'])
            router.get('/rede/recebimentos', [RedeController, 'recebimentos'])
            router.get('/rede/ofertas', [RedeOfertaController, 'abertas'])
            router.get('/rede/consultas/:id/pedido', [RedeAtendimentoController, 'pedido']).where('id', router.matchers.number())
            router
              .get('/rede/consultas/:id/pedido/fotos/:foto', [RedeAtendimentoController, 'foto'])
              .where('id', router.matchers.number())
              .where('foto', router.matchers.number())
            router.post('/rede/consultas/:id/concluir', [RedeAtendimentoController, 'concluir']).where('id', router.matchers.number())
            router.post('/rede/consultas/:id/ausente', [RedeAtendimentoController, 'ausente']).where('id', router.matchers.number())
            router.post('/rede/ofertas/:id/aceitar', [RedeOfertaController, 'aceitar']).where('id', router.matchers.number())
            router.post('/rede/ofertas/:id/recusar', [RedeOfertaController, 'recusar']).where('id', router.matchers.number())
            router.get('/rede/pedidos', [RedeOfertaController, 'meusPedidos'])
          })
          .use(middleware.role(['doctor']))

        // ---- Sala de vídeo da teleconsulta (SÓ o médico da consulta) ----
        router
          .group(() => {
            router.get('/consultas/:id/sala', [SalaController, 'mostrar'])
            router.post('/consultas/:id/sala', [SalaController, 'abrir'])
            router.post('/consultas/:id/sala/novo-link', [SalaController, 'novoLink'])
            router.post('/consultas/:id/sala/whatsapp', [SalaController, 'enviarWhatsapp'])
            router.post('/consultas/:id/sala/encerrar', [SalaController, 'encerrar'])
            router.post('/consultas/:id/sala/entrar', [SalaController, 'medicoEntra'])
            router.post('/consultas/:id/sala/ice', [SalaController, 'iceMedico'])
            router.post('/consultas/:id/sala/sinais', [SalaController, 'sinalMedico'])
            router.get('/consultas/:id/sala/sinais', [SalaController, 'sinaisMedico'])
            router.post('/consultas/:id/sala/conexao', [SalaController, 'conexao'])
          })
          .where('id', router.matchers.number())
          .use(middleware.role(['doctor']))

        // ---- SNCR, números de receituário controlado (SÓ médico) ----
        router
          .group(() => {
            router.get('/sncr/config', [SncrController, 'config'])
            router.get('/sncr/resumo', [SncrController, 'resumo'])
            router.post('/sncr/lotes', [SncrController, 'criar'])
            router
              .post('/sncr/lotes/:id/executar', [SncrController, 'executar'])
              .where('id', router.matchers.uuid())
          })
          .use(middleware.role(['doctor']))
      })
      .use([middleware.auth(), middleware.portalEscopo()])
  })
  .prefix('/api')
