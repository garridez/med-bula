import router from '@adonisjs/core/services/router'
import { middleware } from './kernel.js'

const AuthController = () => import('#controllers/auth_controller')
const PatientsController = () => import('#controllers/patients_controller')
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
const IaController = () => import('#controllers/ia_controller')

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

        // ---- Pacientes (médico + secretária) ----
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

            router.get('/ia/status', [IaController, 'status'])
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
      .use(middleware.auth())
  })
  .prefix('/api')
