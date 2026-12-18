<script setup lang="ts">
import { useAuthStore } from '~/stores/auth'
import { useProfile } from '~/composables/useProfile'
import { mensagemErro } from '~/utils/erros'

definePageMeta({ layout: 'auth' })

const auth = useAuthStore()
const profileApi = useProfile()

const atual = ref('')
const nova = ref('')
const confirmacao = ref('')
const salvando = ref(false)
const erro = ref<string | null>(null)

async function submit() {
  erro.value = null
  if (nova.value.length < 8) {
    erro.value = 'A nova senha precisa ter pelo menos 8 caracteres.'
    return
  }
  if (nova.value !== confirmacao.value) {
    erro.value = 'A confirmação não bate com a nova senha.'
    return
  }
  if (nova.value === atual.value) {
    erro.value = 'A nova senha precisa ser diferente da temporária.'
    return
  }
  salvando.value = true
  try {
    await profileApi.changePassword(atual.value, nova.value)
    await auth.fetchMe()
    await navigateTo(auth.homeRoute, { replace: true })
  } catch (e: any) {
    erro.value = mensagemErro(e, 'Não foi possível trocar a senha. Tente de novo.')
  } finally {
    salvando.value = false
  }
}

async function sair() {
  await auth.logout()
  await navigateTo('/login', { replace: true })
}
</script>

<template>
  <div class="space-y-6">
    <div class="space-y-2">
      <h1 class="text-[30px] leading-[1.15] font-extrabold tracking-tight text-slate-900">
        Crie a sua senha
      </h1>
      <p class="text-[15px] leading-relaxed text-slate-600">
        Você entrou com uma senha temporária do suporte do med.bula. Antes de continuar, crie uma senha só sua.
      </p>
    </div>

    <form @submit.prevent="submit" class="space-y-5">
      <div>
        <label for="atual" class="label">Senha temporária</label>
        <input
          id="atual"
          v-model="atual"
          type="password"
          autocomplete="current-password"
          required
          class="input h-12"
          :disabled="salvando"
        />
      </div>
      <div>
        <label for="nova" class="label">Nova senha</label>
        <input
          id="nova"
          v-model="nova"
          type="password"
          autocomplete="new-password"
          required
          minlength="8"
          class="input h-12"
          :disabled="salvando"
        />
      </div>
      <div>
        <label for="confirmacao" class="label">Confirme a nova senha</label>
        <input
          id="confirmacao"
          v-model="confirmacao"
          type="password"
          autocomplete="new-password"
          required
          class="input h-12"
          :disabled="salvando"
        />
      </div>

      <div
        v-if="erro"
        class="p-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-sm"
      >
        {{ erro }}
      </div>

      <button type="submit" class="btn-primary w-full h-[50px] text-base" :disabled="salvando">
        {{ salvando ? 'Salvando…' : 'Salvar e entrar' }}
      </button>
      <button
        type="button"
        class="w-full text-sm text-slate-500 hover:text-slate-700"
        @click="sair"
      >
        Sair
      </button>
    </form>
  </div>
</template>
