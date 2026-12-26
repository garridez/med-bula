import { useAuthStore } from '~/stores/auth'

// '/' é a landing (só a raiz exata: '/' + '/' não casa com mais nada).
// '/rede/convite': o link que o médico recebe no WhatsApp, antes de ter conta.
// '/rede/sair': "Não quero receber" do convite em massa (o token é a chave).
// '/rede/oferta': o link da oferta de pedido no WhatsApp (o token é a chave).
// '/medico-online': área do paciente da consulta avulsa (sessão própria).
// '/sala': sala de vídeo da teleconsulta, pelo link que o médico mandou.
// '/privacidade' e '/termos': textos legais, abertos a qualquer um.
const PUBLIC_ROUTE_PREFIXES = ['/', '/login', '/r', '/rede/convite', '/rede/sair', '/rede/oferta', '/medico-online', '/sala', '/privacidade', '/termos']

type AuthStore = ReturnType<typeof useAuthStore>

/**
 * Regra de acesso por prefixo de rota. Função recebe a store de auth e
 * decide se libera. Permite checar role + plano de uma vez.
 *
 * Lógica:
 *   - /consulta, /documentos: só quem tem permissão clínica (não secretária)
 *   - /sncr: só médico (o número do SNCR é do CRM de quem prescreve)
 *   - /convenios, /financeiro: gestor da clínica (admin OU médico
 *     consultório). Médico em plano clínica NÃO vê, admin que cuida.
 *   - /medicos: admin de clínica (multi-médico). Consultório não tem.
 *   - /secretarias: admin OU médico consultório (gerencia próprias).
 *   - /admin/*: super_admin.
 *   - /rede: médico do Consultório ou da rede (plano portal). O convite
 *     (/rede/convite/:token) é público e fica antes na lista.
 */
const ROUTE_RULES: Record<string, (a: AuthStore) => boolean> = {
  '/inicio': (a) => a.canAccessAgenda,
  '/consulta': (a) => a.canStartConsultation,
  '/documentos': (a) => a.canAccessDocumentos,
  '/sncr': (a) => a.isDoctor && !a.isPortal,
  '/agenda': (a) => !a.isPortal,
  '/rede/convite': () => true,
  '/rede/sair': () => true,
  '/rede/oferta': () => true,
  '/rede': (a) => a.podeAtenderRede,
  '/convenios': (a) => a.isClinicAdmin,
  '/financeiro': (a) => a.isClinicAdmin,
  '/medicos': (a) => a.isAdmin || a.isSuperAdmin,
  '/secretarias': (a) => a.isAdmin || (a.isDoctor && a.isConsultorio),
  '/admin': (a) => a.isSuperAdmin,
  // Modo contingência: o que foi feito sem conexão e precisa de alguém.
  '/contingencia': (a) => (a.isDoctor || a.isSecretary || a.isAdmin) && !a.isPortal,
}

export default defineNuxtRouteMiddleware((to) => {
  const auth = useAuthStore()

  if (import.meta.client && !auth.token) {
    auth.hydrateFromStorage()
  }

  const isPublic = PUBLIC_ROUTE_PREFIXES.some(
    (p) => to.path === p || to.path.startsWith(p + '/')
  )

  if (!auth.isAuthenticated && !isPublic) {
    return navigateTo('/login')
  }
  if (auth.isAuthenticated && to.path === '/login') {
    return navigateTo(auth.user?.senhaTemporaria ? '/trocar-senha' : auth.homeRoute)
  }
  if (!auth.isAuthenticated) return

  // Senha redefinida pelo suporte: o backend recusa tudo até a troca.
  if (auth.user?.senhaTemporaria) {
    if (to.path !== '/trocar-senha') return navigateTo('/trocar-senha')
    return
  }
  if (to.path === '/trocar-senha') return navigateTo(auth.homeRoute)

  for (const [prefix, allow] of Object.entries(ROUTE_RULES)) {
    if (to.path === prefix || to.path.startsWith(prefix + '/')) {
      if (!allow(auth)) {
        return navigateTo(auth.homeRoute)
      }
      break
    }
  }
})
