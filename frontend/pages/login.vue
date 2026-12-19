<script setup lang="ts">
import { useAuthStore } from '~/stores/auth'

definePageMeta({ layout: 'auth' })

const auth = useAuthStore()
const router = useRouter()

const email = ref('')
const password = ref('')
const showPassword = ref(false)
const error = ref<string | null>(null)
const ajudaSenha = ref(false)

async function submit() {
  error.value = null
  try {
    const u = await auth.login(email.value, password.value)
    // Veio do link de convite da rede com conta que já existia: volta para a rede.
    let convite: string | null = null
    try {
      convite = sessionStorage.getItem('mb_rede_convite')
    } catch {}
    await router.push(convite && u.role === 'doctor' ? '/rede' : '/')
  } catch (e: any) {
    error.value =
      mensagemErro(e, 'Não foi possível fazer login. Tente novamente.')
  }
}

// Contas de demonstração: só com NUXT_PUBLIC_SHOW_TEST_ACCOUNTS=true (compose de dev).
const showTestAccounts = String(useRuntimeConfig().public.showTestAccounts) === 'true'

const testAccounts = [
  { label: 'Médico', email: 'medico@clinica.com.br' },
  { label: 'Secretária', email: 'sec@clinica.com.br' },
  { label: 'Admin', email: 'admin@clinica.com.br' },
  { label: 'Super Admin', email: 'super@bula.com.br' },
]

function pickAccount(e: string) {
  email.value = e
  password.value = 'senha123'
}
</script>

<template>
  <div class="space-y-6">
    <div class="space-y-2">
      <h1 class="text-[34px] leading-[1.15] font-extrabold tracking-tight text-slate-900">
        Entrar no consultório
      </h1>
      <p class="text-[15px] leading-relaxed text-slate-600">
        Agenda, prontuário e receitas do seu consultório em um só lugar.
      </p>
    </div>

    <form @submit.prevent="submit" class="space-y-5">
      <div>
        <label for="email" class="label">E-mail</label>
        <input
          id="email"
          v-model="email"
          type="email"
          autocomplete="email"
          required
          placeholder="voce@consultorio.com.br"
          class="input h-12"
          :disabled="auth.loading"
        />
      </div>

      <div>
        <div class="flex items-baseline justify-between mb-1.5">
          <label for="password" class="label !mb-0">Senha</label>
          <button
            type="button"
            class="text-[13px] font-semibold text-bula-600 hover:text-bula-700"
            :aria-expanded="ajudaSenha"
            @click="ajudaSenha = !ajudaSenha"
          >
            Esqueci a senha
          </button>
        </div>
        <div class="relative">
          <input
            id="password"
            v-model="password"
            :type="showPassword ? 'text' : 'password'"
            autocomplete="current-password"
            required
            placeholder="Sua senha"
            class="input h-12 pr-12"
            :disabled="auth.loading"
          />
          <button
            type="button"
            @click="showPassword = !showPassword"
            class="absolute right-0.5 top-0.5 w-11 h-11 flex items-center justify-center text-slate-500 hover:text-slate-800 rounded-xl"
            :aria-label="showPassword ? 'Esconder senha' : 'Mostrar senha'"
          >
            <svg v-if="!showPassword" class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" />
            </svg>
            <svg v-else class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M3 3l18 18" /><path d="M10.6 5.1A10.4 10.4 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.2M6.6 6.6C3.6 8.5 2 12 2 12s3.5 7 10 7a9.6 9.6 0 0 0 5.4-1.6" /><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
            </svg>
          </button>
        </div>
      </div>

      <Transition name="fade">
        <div
          v-if="error"
          role="alert"
          class="p-3 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700 flex items-start gap-2"
        >
          <svg class="w-4 h-4 mt-0.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <path stroke-linecap="round" stroke-linejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
          </svg>
          <span>{{ error }}</span>
        </div>
      </Transition>

      <div
        v-if="ajudaSenha"
        class="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm leading-relaxed text-slate-700"
      >
        Peça uma senha temporária ao suporte do med.bula:
        <a href="mailto:contato@bula.com.br?subject=Senha%20do%20med.bula" class="font-semibold text-bula-700 hover:underline">contato@bula.com.br</a>.
        Ao entrar com ela, você cria uma senha nova. Em clínicas, o administrador também pode redefinir a senha da equipe.
      </div>

      <button type="submit" class="btn-primary w-full h-[50px] text-base" :disabled="auth.loading">
        <svg v-if="auth.loading" class="animate-spin w-4 h-4" fill="none" viewBox="0 0 24 24" aria-hidden="true">
          <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4" />
          <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
        </svg>
        {{ auth.loading ? 'Entrando…' : 'Entrar' }}
      </button>

      <p class="text-center text-sm text-slate-600">
        Ainda não usa o med.bula?
        <NuxtLink to="/#contato" class="font-bold text-bula-500 hover:text-bula-700">Conheça o med.bula</NuxtLink>
      </p>
    </form>

    <!-- Contas de teste (só em dev) -->
    <div v-if="showTestAccounts" class="pt-4 border-t border-slate-100">
      <p class="text-xs text-slate-500 mb-2.5 uppercase tracking-wider font-semibold">
        Contas de teste (senha: senha123)
      </p>
      <div class="grid grid-cols-2 gap-2">
        <button
          v-for="acc in testAccounts"
          :key="acc.email"
          @click="pickAccount(acc.email)"
          class="text-left px-3 py-2 rounded-xl border border-slate-200 hover:border-bula-300 hover:bg-bula-50 transition-colors group"
          type="button"
        >
          <div class="text-xs font-semibold text-slate-700 group-hover:text-bula-700">{{ acc.label }}</div>
          <div class="text-[11px] text-slate-500 truncate">{{ acc.email }}</div>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.fade-enter-active,
.fade-leave-active {
  transition: opacity 200ms ease, transform 200ms ease;
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}
</style>
