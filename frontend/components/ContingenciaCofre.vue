<script setup lang="ts">
/**
 * Sem servidor e com a aba aberta de novo (recarregou, fechou e abriu), o que
 * está neste computador só abre com a senha da conta
 * (claude/medbula-contingencia-modelo.md, seção 4.2). Não tem PIN.
 */
import { useAuthStore } from '~/stores/auth'

const c = useContingencia()
const auth = useAuthStore()
const route = useRoute()

const senha = ref('')
const erro = ref<string | null>(null)
const abrindo = ref(false)
const ver = ref(false)

const PUBLICAS = ['/', '/login', '/r', '/privacidade', '/termos', '/sala', '/medico-online']
const publica = computed(() => PUBLICAS.some((p) => route.path === p || (p !== '/' && route.path.startsWith(p + '/'))))

const mostrar = computed(
  () => c.usaContingencia() && !publica.value && c.estado.value === 'contingencia' && c.fechado.value && !c.aberto.value
)

async function abrir() {
  if (!senha.value || abrindo.value) return
  erro.value = null
  abrindo.value = true
  try {
    const r = await c.abrirSemServidor(senha.value)
    if (!r.ok) erro.value = r.erro ?? 'Não foi possível abrir.'
    else {
      // As chamadas da tela esperavam o cofre abrir e seguem sozinhas.
      senha.value = ''
    }
  } finally {
    abrindo.value = false
  }
}
</script>

<template>
  <div
    v-if="mostrar"
    class="fixed inset-0 z-[80] bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4"
    data-contingencia="cofre"
  >
    <form class="w-full max-w-md bg-white rounded-2xl shadow-xl p-6 space-y-4" @submit.prevent="abrir">
      <div class="space-y-1.5">
        <h2 class="text-[22px] font-extrabold tracking-tight text-slate-900">Sem conexão com o servidor</h2>
        <p class="text-[15px] leading-relaxed text-slate-600">
          Entre com a mesma senha para abrir o que está neste computador. O que fizer fica guardado aqui e é enviado
          quando a conexão voltar.
        </p>
      </div>
      <div v-if="c.travado.value" class="rounded-xl bg-rose-50 border border-rose-200 text-rose-900 p-3 text-[14px]">
        Senha errada vezes demais. Por segurança, o que está neste computador só abre quando a conexão voltar. Nada foi
        apagado.
      </div>
      <template v-else>
        <div>
          <label class="label" for="cofre-email">E-mail</label>
          <input id="cofre-email" class="input h-12 bg-slate-50" :value="auth.user?.email" readonly />
        </div>
        <div>
          <label class="label" for="cofre-senha">Senha</label>
          <div class="relative">
            <input
              id="cofre-senha"
              v-model="senha"
              :type="ver ? 'text' : 'password'"
              autocomplete="current-password"
              class="input h-12 pr-20"
              :disabled="abrindo"
              autofocus
            />
            <button
              type="button"
              class="absolute right-2 top-1/2 -translate-y-1/2 text-[13px] font-semibold text-slate-600 px-2 py-1"
              @click="ver = !ver"
            >
              {{ ver ? 'Esconder' : 'Mostrar' }}
            </button>
          </div>
        </div>
        <p v-if="erro" class="text-[14px] text-rose-700" role="alert">{{ erro }}</p>
        <button type="submit" class="btn-primary w-full h-12" :disabled="abrindo || !senha">
          {{ abrindo ? 'Abrindo...' : 'Abrir' }}
        </button>
      </template>
      <p class="text-[13px] text-slate-500">
        A tela volta ao normal sozinha quando o servidor responder.
      </p>
    </form>
  </div>
</template>
