<script setup lang="ts">
import { useAuthStore, type AuthUser } from '~/stores/auth'
import { CHAVE_CONVITE_GUARDADO, reais, type ConvitePublico } from '~/composables/useRede'

/**
 * Link do convite que o médico recebe no WhatsApp (etapa 2 da consulta
 * avulsa). Quem ainda não tem conta cria aqui; quem já assina o med.bula
 * entra e ativa em "Pacientes do bula".
 */
definePageMeta({ layout: 'auth' })
useHead({ title: 'Convite para atender pelo bula · med.bula', meta: [{ name: 'robots', content: 'noindex' }] })

const route = useRoute()
const auth = useAuthStore()
const { apiBase } = useRuntimeConfig().public
const token = String(route.params.token || '')

interface EspecialidadeEscolhida {
  codigo: string
  rqe: string | null
  principal: boolean
}
type Convite = ConvitePublico & { honorarios?: { video: number | null; escrita: number | null } }
const convite = ref<Convite | null>(null)
const carregando = ref(true)
const erroCarga = ref('')

const form = reactive({
  nome: '',
  cpf: '',
  celular: '',
  email: '',
  senha: '',
})
const especialidades = ref<EspecialidadeEscolhida[]>([])
const generalista = ref(false)
const verSenha = ref(false)
const enviando = ref(false)
const erro = ref('')

onMounted(async () => {
  if (import.meta.client && !auth.token) auth.hydrateFromStorage()
  try {
    const r = await $fetch<{ data: Convite }>(`${apiBase}/api/public/rede/convites/${encodeURIComponent(token)}`)
    convite.value = r.data
    form.nome = r.data.nome
    form.celular = r.data.celular ?? ''
    form.email = r.data.email ?? ''
  } catch (e: any) {
    erroCarga.value = mensagemErro(e, 'Não foi possível abrir o convite.')
  } finally {
    carregando.value = false
  }
})

const primeiroNome = computed(() => (convite.value?.nome ?? '').split(' ')[0] ?? '')
const honorarioVideo = computed(() => convite.value?.honorarios?.video ?? null)
const honorarioEscrita = computed(() => convite.value?.honorarios?.escrita ?? null)

/** Quem já tem conta guarda o convite e entra; a tela da rede usa depois. */
function guardarConvite() {
  try {
    sessionStorage.setItem(CHAVE_CONVITE_GUARDADO, token)
  } catch {}
}
async function entrarComConta() {
  guardarConvite()
  await navigateTo(auth.isAuthenticated ? '/rede' : '/login')
}

const faltaEspecialidade = computed(() => !generalista.value && especialidades.value.length === 0)

async function criarConta() {
  erro.value = ''
  if (form.nome.trim().split(/\s+/).length < 2) return (erro.value = 'Escreva o nome completo, como está no CRM.')
  if (!cpfValido(form.cpf)) return (erro.value = 'CPF inválido: confira os 11 números.')
  if (form.celular.replace(/\D+/g, '').length !== 11) return (erro.value = 'Informe o celular com DDD e o 9 (é por ele que chegam os pedidos).')
  if (form.senha.length < 8) return (erro.value = 'A senha precisa de pelo menos 8 caracteres.')
  if (faltaEspecialidade.value) return (erro.value = 'Escolha a sua especialidade ou marque que atende como generalista.')
  enviando.value = true
  try {
    const r = await $fetch<{ token: string; user: AuthUser }>(
      `${apiBase}/api/public/rede/convites/${encodeURIComponent(token)}/cadastro`,
      {
        method: 'POST',
        body: {
          nome: form.nome.trim(),
          cpf: form.cpf,
          crm: convite.value!.crm,
          crmUf: convite.value!.crmUf,
          celular: form.celular,
          email: form.email.trim(),
          senha: form.senha,
          especialidades: generalista.value ? [] : especialidades.value,
          generalista: generalista.value,
        },
      }
    )
    auth.token = r.token
    auth.setUser(r.user)
    await navigateTo('/rede')
  } catch (e: any) {
    const codigo = e?.data?.code
    if (codigo === 'EMAIL_EM_USO' || codigo === 'CRM_EM_USO') guardarConvite()
    erro.value = mensagemErro(e, 'Não foi possível criar a conta. Tente de novo.')
  } finally {
    enviando.value = false
  }
}
</script>

<template>
  <div class="space-y-6">
    <div v-if="carregando" class="py-16 text-center text-sm text-slate-500">Abrindo o convite…</div>

    <div v-else-if="erroCarga" class="space-y-4">
      <h1 class="text-[28px] leading-[1.15] font-extrabold tracking-tight text-slate-900">Convite indisponível</h1>
      <p class="text-[15px] leading-relaxed text-slate-600">{{ erroCarga }}</p>
      <NuxtLink to="/login" class="btn-secondary">Já tenho conta: entrar</NuxtLink>
    </div>

    <template v-else-if="convite">
      <div class="space-y-2">
        <h1 class="text-[30px] sm:text-[34px] leading-[1.15] font-extrabold tracking-tight text-slate-900">
          {{ primeiroNome }}, atenda os pacientes do bula.com.br
        </h1>
        <p class="text-[15px] leading-relaxed text-slate-600">
          Convite pessoal para o CRM {{ convite.crm }}/{{ convite.crmUf }}.
        </p>
      </div>

      <ul class="space-y-3 text-[14.5px] leading-relaxed text-slate-700">
        <li class="flex gap-3">
          <svg class="w-5 h-5 mt-0.5 shrink-0 text-bula-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-3.2-6.9L21 3v6h-6" /></svg>
          <span>Os pedidos chegam no seu WhatsApp quando você estiver disponível. Você aceita só os que quiser.</span>
        </li>
        <li class="flex gap-3">
          <svg class="w-5 h-5 mt-0.5 shrink-0 text-bula-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 13h6M9 17h6" /></svg>
          <span>Atendimento por vídeo{{ honorarioEscrita ? ' ou por escrito' : '' }}, registrado no prontuário do med.bula com a sua assinatura digital.</span>
        </li>
        <li class="flex gap-3">
          <svg class="w-5 h-5 mt-0.5 shrink-0 text-bula-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 13l4 4L19 7" /></svg>
          <span>Você escolhe as áreas em que quer receber pedidos. O relato do paciente é direcionado para a área certa.</span>
        </li>
        <li v-if="honorarioVideo || honorarioEscrita" class="flex gap-3">
          <svg class="w-5 h-5 mt-0.5 shrink-0 text-bula-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2v20M17 6.5C17 4.6 14.8 3.5 12 3.5S7 4.6 7 6.5 9.2 9.3 12 10s5 1.6 5 3.5-2.2 3-5 3-5-1.1-5-3" /></svg>
          <span>
            Seu honorário:
            <template v-if="honorarioVideo">{{ reais(honorarioVideo) }} por vídeo</template><template v-if="honorarioVideo && honorarioEscrita">, </template>
            <template v-if="honorarioEscrita">{{ reais(honorarioEscrita) }} por escrito</template>.
            Pago por Pix na chave do seu CPF.
          </span>
        </li>
      </ul>

      <div v-if="convite.situacao !== 'pendente'" class="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        <template v-if="convite.situacao === 'usado'">Este convite já foi usado. Entre com o seu e-mail e senha.</template>
        <template v-else>Este convite venceu. Peça um link novo a quem convidou você.</template>
      </div>

      <div v-if="convite.situacao === 'usado' || convite.jaTemConta || auth.isAuthenticated" class="space-y-3">
        <p v-if="convite.jaTemConta && convite.situacao === 'pendente'" class="text-[14.5px] text-slate-700">
          Você já tem conta no med.bula. Entre com ela e ative o atendimento em <strong>Pacientes do bula</strong>.
        </p>
        <p v-else-if="auth.isAuthenticated && convite.situacao === 'pendente'" class="text-[14.5px] text-slate-700">
          Você está conectado como <strong>{{ auth.user?.fullName }}</strong>.
        </p>
        <button type="button" class="btn-primary w-full h-12" @click="entrarComConta">
          {{ auth.isAuthenticated ? 'Ir para Pacientes do bula' : 'Entrar e ativar' }}
        </button>
      </div>

      <form v-else-if="convite.situacao === 'pendente'" class="space-y-5" novalidate @submit.prevent="criarConta">
        <h2 class="text-lg font-extrabold text-slate-900">Crie a sua conta</h2>
        <div>
          <label for="nome" class="label">Nome completo</label>
          <input id="nome" v-model="form.nome" type="text" autocomplete="name" maxlength="200" class="input h-12" />
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label for="cpf" class="label">CPF</label>
            <input id="cpf" v-model="form.cpf" v-mask="'cpf'" type="text" inputmode="numeric" autocomplete="off" placeholder="000.000.000-00" class="input h-12" />
          </div>
          <div>
            <span class="label">CRM</span>
            <p class="input h-12 flex items-center bg-slate-50 text-slate-700" aria-readonly="true">{{ convite.crm }}/{{ convite.crmUf }}</p>
          </div>
        </div>
        <p class="-mt-3 text-[12.5px] text-slate-500">O CPF é o da chave Pix onde o honorário cai. O CRM é o do convite.</p>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label for="celular" class="label">Celular (WhatsApp)</label>
            <input id="celular" v-model="form.celular" v-mask="'telefone'" type="tel" autocomplete="tel-national" placeholder="(00) 00000-0000" class="input h-12" />
          </div>
          <div>
            <label for="email" class="label">E-mail</label>
            <input id="email" v-model="form.email" type="email" autocomplete="email" class="input h-12" />
          </div>
        </div>
        <div>
          <label for="senha" class="label">Senha</label>
          <div class="relative">
            <input
              id="senha"
              v-model="form.senha"
              :type="verSenha ? 'text' : 'password'"
              autocomplete="new-password"
              minlength="8"
              class="input h-12 pr-20"
            />
            <button type="button" class="absolute right-2 top-1/2 -translate-y-1/2 px-2 h-9 text-[13px] font-semibold text-bula-600" @click="verSenha = !verSenha">
              {{ verSenha ? 'Ocultar' : 'Mostrar' }}
            </button>
          </div>
          <p class="mt-1 text-[12.5px] text-slate-500">Pelo menos 8 caracteres.</p>
        </div>
        <div>
          <span class="label">Especialidade</span>
          <EspecialidadeEditor
            v-model:especialidades="especialidades"
            v-model:generalista="generalista"
            fonte="/api/public/especialidades"
          />
        </div>

        <p v-if="erro" class="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700" role="alert">{{ erro }}</p>
        <p v-if="erro && (erro.includes('já tem conta') || erro.includes('Já existe uma conta'))" class="text-sm">
          <NuxtLink to="/login" class="font-semibold text-bula-600">Entrar com a conta que já existe</NuxtLink>
        </p>

        <button type="submit" class="btn-primary w-full h-12" :disabled="enviando">
          {{ enviando ? 'Criando a conta…' : 'Criar minha conta' }}
        </button>
        <p class="text-[12.5px] leading-relaxed text-slate-500">
          No próximo passo você lê os termos da rede e cadastra a chave Pix. A sua entrada passa por análise antes do primeiro pedido.
        </p>
      </form>

      <p v-if="convite.situacao === 'pendente' && !auth.isAuthenticated" class="text-center text-[12.5px] text-slate-500">
        Não tem interesse?
        <NuxtLink :to="`/rede/sair/${token}`" class="font-semibold underline" data-convite-sair-link>Não quero receber convites</NuxtLink>
      </p>
    </template>
  </div>
</template>
