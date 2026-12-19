<script setup lang="ts">
import { useAdmin, type AdminUser, type DadosCfm } from '~/composables/useAdmin'
import { cpfValido, telefoneValido } from '~/utils/mascaras'
import { mensagemErro } from '~/utils/erros'
import { formatDateTimeBR } from '~/utils/format'

definePageMeta({ layout: 'default' })

const route = useRoute()
const adminApi = useAdmin()

const user = ref<AdminUser | null>(null)
const loading = ref(true)
const erroCarga = ref('')

const form = reactive({
  fullName: '',
  email: '',
  phone: '',
  cpf: '',
  address: '',
  crm: '',
  crmUf: '',
  specialty: '',
  role: 'doctor' as 'admin' | 'doctor' | 'secretary',
  isActive: true,
})
const salvando = ref(false)
const msgDados = ref<{ tipo: 'ok' | 'erro'; texto: string } | null>(null)

const obsManual = ref('')
const verificando = ref(false)
const msgCrm = ref<{ tipo: 'ok' | 'erro'; texto: string } | null>(null)
const resultadoCfm = ref<DadosCfm | null>(null)
const motivoRemocao = ref('')

const redefinindo = ref(false)
const senhaGerada = ref<{ senha: string; validaAte: string } | null>(null)
const msgSenha = ref<{ tipo: 'ok' | 'erro'; texto: string } | null>(null)
const copiado = ref(false)

const PORTAL_CFM = 'https://portal.cfm.org.br/busca-medicos/'

const roleLabels: Record<string, string> = {
  super_admin: 'Super admin',
  admin: 'Admin da clínica',
  doctor: 'Médico',
  secretary: 'Secretária',
}

const acaoLabels: Record<string, string> = {
  editar_usuario: 'Editou o cadastro',
  redefinir_senha: 'Redefiniu a senha',
  verificar_crm: 'Verificou o CRM',
  remover_verificacao_crm: 'Removeu a verificação do CRM',
  personificar: 'Entrou como este usuário',
}

const campoLabels: Record<string, string> = {
  fullName: 'nome',
  email: 'e-mail',
  phone: 'telefone',
  cpf: 'CPF',
  address: 'endereço',
  crm: 'CRM',
  crmUf: 'UF do CRM',
  specialty: 'especialidade',
  role: 'papel',
  isActive: 'ativo',
}

function preencher(u: AdminUser) {
  user.value = u
  form.fullName = u.fullName
  form.email = u.email
  form.phone = u.phone ?? ''
  form.cpf = u.cpf ?? ''
  form.address = u.address ?? ''
  form.crm = u.crm ?? ''
  form.crmUf = u.crmUf ?? ''
  form.specialty = u.specialty ?? ''
  form.role = (u.role === 'super_admin' ? 'admin' : u.role) as typeof form.role
  form.isActive = u.isActive
}

async function load() {
  loading.value = true
  erroCarga.value = ''
  try {
    const res = await adminApi.showUser(Number(route.params.id))
    preencher(res.data)
  } catch (e: any) {
    erroCarga.value = mensagemErro(e, 'Erro ao carregar o usuário')
  } finally {
    loading.value = false
  }
}
onMounted(load)

const ehSuperAdmin = computed(() => user.value?.role === 'super_admin')
const digitos = (v: string) => v.replace(/\D+/g, '')
const crmMudouNoForm = computed(
  () =>
    !!user.value &&
    (digitos(form.crm) !== (user.value.crm ?? '') ||
      form.crmUf.trim().toUpperCase() !== (user.value.crmUf ?? ''))
)
const senhaTemporariaAtiva = computed(
  () => !!user.value?.senhaTemporariaAte && new Date(user.value.senhaTemporariaAte) > new Date()
)

async function salvar() {
  if (!user.value) return
  msgDados.value = null
  if (form.fullName.trim().length < 2) {
    msgDados.value = { tipo: 'erro', texto: 'Informe o nome.' }
    return
  }
  if (form.cpf && !cpfValido(form.cpf)) {
    msgDados.value = { tipo: 'erro', texto: 'CPF inválido. Confira os 11 números.' }
    return
  }
  if (form.phone && !telefoneValido(form.phone)) {
    msgDados.value = { tipo: 'erro', texto: 'Telefone inválido. Use DDD + número.' }
    return
  }
  if (crmMudouNoForm.value && user.value.crmVerificadoEm) {
    const ok = confirm('Mudar o CRM ou a UF apaga a verificação do CRM. Ele terá de ser verificado de novo antes de pedir números ao SNCR ou emitir receita controlada. Continuar?')
    if (!ok) return
  }
  salvando.value = true
  try {
    const body: Record<string, unknown> = {
      fullName: form.fullName,
      email: form.email,
      phone: form.phone || null,
      cpf: form.cpf || null,
      address: form.address || null,
      crm: form.crm || null,
      crmUf: form.crmUf || null,
      specialty: form.specialty || null,
      isActive: form.isActive,
    }
    if (!ehSuperAdmin.value) body.role = form.role
    const res = await adminApi.updateUser(user.value.id, body)
    preencher(res.data)
    msgDados.value = { tipo: 'ok', texto: 'Cadastro salvo.' }
  } catch (e: any) {
    msgDados.value = { tipo: 'erro', texto: mensagemErro(e) }
  } finally {
    salvando.value = false
  }
}

async function verificarManual() {
  if (!user.value) return
  msgCrm.value = null
  resultadoCfm.value = null
  if (obsManual.value.trim().length < 5) {
    msgCrm.value = { tipo: 'erro', texto: 'Escreva o que você conferiu no portal do CFM.' }
    return
  }
  verificando.value = true
  try {
    const res = await adminApi.verifyCrm(user.value.id, { fonte: 'manual', observacao: obsManual.value })
    preencher(res.data)
    obsManual.value = ''
    msgCrm.value = { tipo: 'ok', texto: 'CRM marcado como verificado.' }
  } catch (e: any) {
    msgCrm.value = { tipo: 'erro', texto: mensagemErro(e) }
  } finally {
    verificando.value = false
  }
}

async function verificarCfm() {
  if (!user.value) return
  msgCrm.value = null
  resultadoCfm.value = null
  verificando.value = true
  try {
    const res = await adminApi.verifyCrm(user.value.id, { fonte: 'cfm' })
    preencher(res.data)
    msgCrm.value = { tipo: 'ok', texto: 'CRM confirmado pelo CFM.' }
  } catch (e: any) {
    resultadoCfm.value = e?.data?.cfm ?? null
    msgCrm.value = { tipo: 'erro', texto: mensagemErro(e) }
  } finally {
    verificando.value = false
  }
}

async function removerVerificacao() {
  if (!user.value) return
  if (!confirm('Remover a verificação do CRM? O médico deixa de poder pedir números ao SNCR e emitir receita controlada até ser verificado de novo.')) return
  msgCrm.value = null
  verificando.value = true
  try {
    const res = await adminApi.removeCrmVerification(user.value.id, motivoRemocao.value || undefined)
    preencher(res.data)
    motivoRemocao.value = ''
    msgCrm.value = { tipo: 'ok', texto: 'Verificação removida.' }
  } catch (e: any) {
    msgCrm.value = { tipo: 'erro', texto: mensagemErro(e) }
  } finally {
    verificando.value = false
  }
}

async function redefinirSenha() {
  if (!user.value) return
  const ok = confirm(`Gerar uma senha temporária para ${user.value.fullName}? A senha atual deixa de valer e as sessões abertas dele são encerradas.`)
  if (!ok) return
  msgSenha.value = null
  senhaGerada.value = null
  redefinindo.value = true
  try {
    const res = await adminApi.resetPassword(user.value.id)
    senhaGerada.value = { senha: res.senhaTemporaria, validaAte: res.validaAte }
    copiado.value = false
    const atual = await adminApi.showUser(user.value.id)
    preencher(atual.data)
  } catch (e: any) {
    msgSenha.value = { tipo: 'erro', texto: mensagemErro(e) }
  } finally {
    redefinindo.value = false
  }
}

async function copiarSenha() {
  if (!senhaGerada.value) return
  try {
    await navigator.clipboard.writeText(senhaGerada.value.senha)
    copiado.value = true
  } catch {
    copiado.value = false
  }
}

function resumoDetalhes(acao: string, d: Record<string, any>): string {
  if (acao === 'editar_usuario') {
    const campos = Object.keys(d.depois ?? {}).map((c) => campoLabels[c] ?? c)
    const partes = [campos.length ? `Alterou: ${campos.join(', ')}` : 'Sem alteração']
    if (d.verificacaoCrmApagada) partes.push('a verificação do CRM foi apagada')
    if (d.sessoesEncerradas) partes.push('sessões encerradas')
    return partes.join('; ')
  }
  if (acao === 'redefinir_senha') return d.validaAte ? `Senha temporária válida até ${formatDateTimeBR(d.validaAte)}` : ''
  if (acao === 'verificar_crm') {
    const fonte = d.fonte === 'cfm' ? 'web service do CFM' : 'conferência manual'
    return `CRM ${d.crm}/${d.uf} por ${fonte}${d.observacao ? `: ${d.observacao}` : ''}`
  }
  if (acao === 'remover_verificacao_crm') return `CRM ${d.crm}/${d.uf}${d.motivo ? `: ${d.motivo}` : ''}`
  return ''
}
</script>

<template>
  <div class="px-4 py-5 sm:p-6 lg:p-8">
    <div class="max-w-4xl mx-auto">
      <div class="mb-4">
        <NuxtLink
          :to="user?.clinicId ? `/admin/clinicas/${user.clinicId}` : '/admin/clinicas'"
          class="text-xs text-slate-500 hover:text-slate-700"
        >
          ← Voltar para a clínica
        </NuxtLink>
      </div>

      <div v-if="loading" class="py-20 text-center text-slate-500 text-sm">Carregando…</div>
      <div
        v-else-if="erroCarga"
        class="p-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-sm"
      >
        {{ erroCarga }}
      </div>

      <template v-else-if="user">
        <h1 class="page-title mb-1">{{ user.fullName }}</h1>
        <div class="flex flex-wrap items-center gap-2 text-sm text-slate-500 mb-6">
          <span>{{ user.email }}</span>
          <span>·</span>
          <span>{{ roleLabels[user.role] ?? user.role }}</span>
          <template v-if="user.clinic">
            <span>·</span>
            <span>{{ user.clinic.name }}</span>
          </template>
          <span
            class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium border"
            :class="user.isActive ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-slate-100 text-slate-500 border-slate-200'"
          >
            {{ user.isActive ? 'Ativo' : 'Inativo' }}
          </span>
          <span
            v-if="user.role === 'doctor' || user.crm"
            class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium border"
            :class="user.crmVerificadoEm ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-amber-50 text-amber-800 border-amber-200'"
          >
            {{ user.crmVerificadoEm ? 'CRM verificado' : 'CRM não verificado' }}
          </span>
          <span
            v-if="senhaTemporariaAtiva"
            class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium border bg-sky-50 text-sky-800 border-sky-200"
          >
            Senha temporária até {{ formatDateTimeBR(user.senhaTemporariaAte) }}
          </span>
        </div>

        <!-- Dados -->
        <div class="bg-white rounded-2xl border border-slate-200 p-6 mb-6">
          <h2 class="text-sm font-semibold text-slate-900 mb-4">Cadastro</h2>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label class="label">Nome</label>
              <input v-model="form.fullName" type="text" maxlength="200" class="input" />
            </div>
            <div>
              <label class="label">E-mail de acesso</label>
              <input v-model="form.email" type="email" maxlength="254" class="input" />
            </div>
            <div>
              <label class="label">Telefone</label>
              <input v-model="form.phone" v-mask="'telefone'" type="tel" placeholder="(00) 00000-0000" class="input" />
            </div>
            <div>
              <label class="label">CPF</label>
              <input v-model="form.cpf" v-mask="'cpf'" type="text" placeholder="000.000.000-00" class="input" />
            </div>
            <div>
              <label class="label">Papel</label>
              <input v-if="ehSuperAdmin" type="text" value="Super admin" disabled class="input" />
              <select v-else v-model="form.role" class="input">
                <option value="doctor">Médico</option>
                <option value="admin">Admin da clínica</option>
                <option value="secretary">Secretária</option>
              </select>
            </div>
            <div>
              <label class="label">Especialidade</label>
              <input v-model="form.specialty" type="text" maxlength="120" class="input" />
            </div>
            <div class="grid grid-cols-3 gap-3">
              <div class="col-span-2">
                <label class="label">CRM</label>
                <input v-model="form.crm" v-mask="'crm'" type="text" class="input" />
              </div>
              <div>
                <label class="label">UF</label>
                <input v-model="form.crmUf" v-mask="'uf'" type="text" class="input uppercase" />
              </div>
            </div>
            <div class="flex items-end pb-2">
              <label class="inline-flex items-center gap-2 text-sm text-slate-700">
                <input v-model="form.isActive" type="checkbox" class="rounded border-slate-300" />
                Usuário ativo
              </label>
            </div>
            <div class="sm:col-span-2">
              <label class="label">Endereço do consultório</label>
              <input
                v-model="form.address"
                type="text"
                maxlength="300"
                placeholder="Rua, número, bairro, cidade/UF"
                class="input"
              />
              <p class="text-[11px] text-slate-500 mt-1">Vai impresso na receita controlada.</p>
            </div>
          </div>
          <p
            v-if="crmMudouNoForm && user.crmVerificadoEm"
            class="mt-4 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2"
          >
            Ao salvar, a verificação do CRM é apagada e precisa ser feita de novo.
          </p>
          <div class="mt-4 flex items-center gap-3">
            <button
              @click="salvar"
              :disabled="salvando"
              class="px-4 py-2 bg-bula-500 hover:bg-bula-600 disabled:opacity-60 text-white rounded-lg text-sm font-medium"
            >
              {{ salvando ? 'Salvando…' : 'Salvar cadastro' }}
            </button>
            <span
              v-if="msgDados"
              class="text-sm"
              :class="msgDados.tipo === 'ok' ? 'text-emerald-700' : 'text-red-700'"
            >
              {{ msgDados.texto }}
            </span>
          </div>
          <p class="text-[11px] text-slate-500 mt-3">
            Mudar o e-mail, o papel ou desativar encerra as sessões abertas do usuário
            ({{ user.sessoesAbertas }} agora).
          </p>
        </div>

        <!-- CRM -->
        <div
          v-if="user.role === 'doctor' || user.crm"
          class="bg-white rounded-2xl border border-slate-200 p-6 mb-6"
        >
          <h2 class="text-sm font-semibold text-slate-900 mb-1">Verificação do CRM</h2>
          <p class="text-xs text-slate-500 mb-4">
            Sem CRM verificado, o médico não pede números ao SNCR nem emite receita controlada.
          </p>

          <div
            v-if="user.crmVerificadoEm"
            class="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900 mb-4"
          >
            <p class="font-medium">
              CRM {{ user.crm }}/{{ user.crmUf }} verificado
              {{ user.crmVerificacaoFonte === 'cfm' ? 'pelo web service do CFM' : 'por conferência manual' }}
            </p>
            <p class="text-xs mt-1">
              {{ formatDateTimeBR(user.crmVerificadoEm) }}
              <template v-if="user.crmVerificadoPorNome"> · {{ user.crmVerificadoPorNome }}</template>
            </p>
            <p v-if="user.crmVerificacaoObs" class="text-xs mt-1">{{ user.crmVerificacaoObs }}</p>
            <p v-if="user.crmVerificacaoDados?.especialidades?.length" class="text-xs mt-1">
              Especialidades no CFM: {{ user.crmVerificacaoDados.especialidades.join('; ') }}
            </p>
          </div>

          <template v-if="!user.crmVerificadoEm">
            <p v-if="!user.crm || !user.crmUf" class="text-sm text-amber-800">
              Preencha e salve o CRM e a UF no cadastro acima para verificar.
            </p>
            <p v-else-if="crmMudouNoForm" class="text-sm text-amber-800">
              Salve o cadastro antes de verificar: o CRM no formulário é diferente do gravado.
            </p>
            <div v-else class="grid gap-4 sm:grid-cols-2">
              <div class="rounded-xl border border-slate-200 p-4">
                <p class="text-sm font-medium text-slate-900">Conferência manual</p>
                <p class="text-xs text-slate-500 mt-1 mb-3">
                  Busque CRM {{ user.crm }}/{{ user.crmUf }} no
                  <a :href="PORTAL_CFM" target="_blank" rel="noopener" class="text-bula-600 hover:underline">portal do CFM</a>
                  e confira nome e situação.
                </p>
                <textarea
                  v-model="obsManual"
                  rows="2"
                  maxlength="500"
                  placeholder="Ex.: Portal do CFM em 18/12: situação Regular, nome confere"
                  class="input text-sm"
                />
                <button
                  @click="verificarManual"
                  :disabled="verificando"
                  class="mt-2 px-3 py-1.5 bg-bula-500 hover:bg-bula-600 disabled:opacity-60 text-white rounded-lg text-sm font-medium"
                >
                  Marcar como verificado
                </button>
              </div>
              <div class="rounded-xl border border-slate-200 p-4">
                <p class="text-sm font-medium text-slate-900">Web service do CFM</p>
                <p class="text-xs text-slate-500 mt-1 mb-3">
                  Confere nome, UF e situação Regular direto no CFM.
                </p>
                <button
                  @click="verificarCfm"
                  :disabled="verificando || !user.cfmConfigurado"
                  class="px-3 py-1.5 border border-slate-300 hover:bg-slate-50 disabled:opacity-60 rounded-lg text-sm font-medium text-slate-700"
                >
                  {{ verificando ? 'Consultando…' : 'Consultar no CFM' }}
                </button>
                <p v-if="!user.cfmConfigurado" class="text-[11px] text-slate-500 mt-2">
                  Disponível quando o contrato com o CFM sair e a chave estiver no segredo med-bula/cfm.
                </p>
              </div>
            </div>
          </template>

          <div v-else class="flex flex-wrap items-end gap-2">
            <div class="flex-1 min-w-[220px]">
              <label class="label">Motivo (opcional)</label>
              <input v-model="motivoRemocao" type="text" maxlength="500" class="input" />
            </div>
            <button
              @click="removerVerificacao"
              :disabled="verificando"
              class="px-3 py-2 text-red-600 hover:bg-red-50 rounded-lg text-sm font-medium"
            >
              Remover verificação
            </button>
          </div>

          <div
            v-if="resultadoCfm"
            class="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-700"
          >
            <p class="font-medium text-slate-900 mb-1">O que o CFM respondeu</p>
            <p>{{ resultadoCfm.nome }} · CRM {{ resultadoCfm.crm }}/{{ resultadoCfm.uf }}</p>
            <p>
              Situação: {{ resultadoCfm.situacaoTexto }}
              <template v-if="resultadoCfm.tipoInscricaoTexto"> · inscrição {{ resultadoCfm.tipoInscricaoTexto.toLowerCase() }}</template>
            </p>
          </div>
          <p
            v-if="msgCrm"
            class="mt-3 text-sm"
            :class="msgCrm.tipo === 'ok' ? 'text-emerald-700' : 'text-red-700'"
          >
            {{ msgCrm.texto }}
          </p>
        </div>

        <!-- Senha -->
        <div class="bg-white rounded-2xl border border-slate-200 p-6 mb-6">
          <h2 class="text-sm font-semibold text-slate-900 mb-1">Senha</h2>
          <p class="text-xs text-slate-500 mb-4">
            Gera uma senha temporária, válida por 7 dias. No primeiro login, o usuário cria a senha dele.
            A senha atual deixa de valer e as sessões abertas são encerradas.
          </p>
          <div
            v-if="senhaGerada"
            class="rounded-xl border border-sky-200 bg-sky-50 p-4 mb-4"
          >
            <p class="text-xs text-sky-900 mb-2">
              Senha temporária (aparece só agora; envie ao usuário por um canal seguro):
            </p>
            <div class="flex items-center gap-3">
              <code class="text-lg font-mono tracking-wider text-slate-900 bg-white border border-sky-200 rounded-lg px-3 py-1.5">
                {{ senhaGerada.senha }}
              </code>
              <button
                @click="copiarSenha"
                class="px-3 py-1.5 border border-sky-300 hover:bg-white rounded-lg text-sm text-sky-900"
              >
                {{ copiado ? 'Copiada' : 'Copiar' }}
              </button>
            </div>
            <p class="text-[11px] text-sky-900 mt-2">
              Válida até {{ formatDateTimeBR(senhaGerada.validaAte) }}. Login: {{ user.email }}
            </p>
          </div>
          <button
            @click="redefinirSenha"
            :disabled="redefinindo || !user.isActive"
            class="px-4 py-2 border border-slate-300 hover:bg-slate-50 disabled:opacity-60 rounded-lg text-sm font-medium text-slate-700"
          >
            {{ redefinindo ? 'Gerando…' : 'Redefinir senha' }}
          </button>
          <p v-if="!user.isActive" class="text-[11px] text-slate-500 mt-2">Ative o usuário antes de redefinir a senha.</p>
          <p
            v-if="msgSenha"
            class="mt-3 text-sm"
            :class="msgSenha.tipo === 'ok' ? 'text-emerald-700' : 'text-red-700'"
          >
            {{ msgSenha.texto }}
          </p>
        </div>

        <!-- Histórico -->
        <div class="bg-white rounded-2xl border border-slate-200 overflow-hidden">
          <div class="px-5 py-3 border-b border-slate-100">
            <h2 class="text-sm font-semibold text-slate-900">Histórico do suporte</h2>
            <p class="text-[11px] text-slate-500 mt-0.5">
              O que o super admin fez com este usuário. Não se apaga nem se altera.
            </p>
          </div>
          <div v-if="!user.auditoria.length" class="px-5 py-6 text-sm text-slate-500">Nada registrado ainda.</div>
          <ul v-else class="divide-y divide-slate-100">
            <li v-for="a in user.auditoria" :key="a.id" class="px-5 py-3 text-sm">
              <div class="flex flex-wrap items-baseline gap-x-2">
                <span class="font-medium text-slate-900">{{ acaoLabels[a.acao] ?? a.acao }}</span>
                <span class="text-xs text-slate-500">{{ formatDateTimeBR(a.createdAt) }} · {{ a.adminNome ?? 'super admin' }}</span>
              </div>
              <p v-if="resumoDetalhes(a.acao, a.detalhes)" class="text-xs text-slate-600 mt-0.5">
                {{ resumoDetalhes(a.acao, a.detalhes) }}
              </p>
            </li>
          </ul>
        </div>
      </template>
    </div>
  </div>
</template>
