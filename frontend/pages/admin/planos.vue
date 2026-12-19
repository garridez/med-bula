<script setup lang="ts">
/**
 * Catálogo de planos da landing (super_admin).
 *
 * Só o que a landing mostra em "Preço". A mensalidade de cada clínica é
 * gravada nela (clinics.monthly_fee) na contratação: mudar o preço aqui não
 * muda o de quem já assina.
 */
import {
  usePlanosAdmin,
  precoPartes,
  PERIODO_CURTO,
  type Plano,
  type PlanoForm,
} from '~/composables/useLanding'

definePageMeta({ layout: 'default' })

const api = usePlanosAdmin()
const planos = ref<Plano[]>([])
const carregando = ref(true)
const erro = ref('')

async function carregar() {
  carregando.value = true
  erro.value = ''
  try {
    planos.value = (await api.list()).data
  } catch (e) {
    erro.value = mensagemErro(e, 'Não foi possível carregar os planos.')
  } finally {
    carregando.value = false
  }
}
onMounted(carregar)

// ---------- Formulário ----------
const aberto = ref(false)
const editandoId = ref<number | null>(null)
const salvando = ref(false)
const erroForm = ref('')
const form = reactive({
  name: '',
  description: '',
  preco: null as number | null,
  period: 'mensal' as Plano['period'],
  priceNote: '',
  itens: '',
  sortOrder: 0 as number | null,
  isActive: true,
  highlighted: false,
})

function novo() {
  editandoId.value = null
  Object.assign(form, {
    name: '',
    description: '',
    preco: null,
    period: 'mensal',
    priceNote: '',
    itens: '',
    sortOrder: planos.value.length + 1,
    isActive: true,
    highlighted: false,
  })
  erroForm.value = ''
  aberto.value = true
}

function editar(p: Plano) {
  editandoId.value = p.id
  Object.assign(form, {
    name: p.name,
    description: p.description ?? '',
    preco: p.priceCents / 100,
    period: p.period,
    priceNote: p.priceNote ?? '',
    itens: p.features.join('\n'),
    sortOrder: p.sortOrder ?? 0,
    isActive: p.isActive ?? true,
    highlighted: p.highlighted,
  })
  erroForm.value = ''
  aberto.value = true
}

const itensLista = computed(() =>
  form.itens
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
)

async function salvar() {
  erroForm.value = ''
  if (form.name.trim().length < 2) {
    erroForm.value = 'Dê um nome ao plano.'
    return
  }
  if (form.preco == null) {
    erroForm.value = 'Informe o preço.'
    return
  }
  const body: PlanoForm = {
    name: form.name.trim(),
    description: form.description.trim() || null,
    priceCents: Math.round(form.preco * 100),
    period: form.period,
    priceNote: form.priceNote.trim() || null,
    features: itensLista.value,
    highlighted: form.highlighted,
    isActive: form.isActive,
    sortOrder: form.sortOrder ?? 0,
  }
  salvando.value = true
  try {
    if (editandoId.value) await api.update(editandoId.value, body)
    else await api.create(body)
    aberto.value = false
    await carregar()
  } catch (e) {
    erroForm.value = mensagemErro(e)
  } finally {
    salvando.value = false
  }
}

async function excluir(p: Plano) {
  if (!confirm(`Excluir o plano "${p.name}"? Ele sai da landing. Quem já assina não é afetado.`)) return
  try {
    await api.remove(p.id)
    await carregar()
  } catch (e) {
    erro.value = mensagemErro(e, 'Não foi possível excluir.')
  }
}

const ativos = computed(() => planos.value.filter((p) => p.isActive).length)
</script>

<template>
  <div class="px-4 py-5 sm:p-6 lg:p-8">
    <div class="max-w-5xl mx-auto">
      <div class="flex flex-wrap items-start justify-between gap-4 mb-6">
        <div>
          <h1 class="page-title">Planos</h1>
          <p class="text-sm text-slate-500 mt-0.5">
            O que a landing mostra em Preço. Mudar aqui não muda a mensalidade de quem já assina.
          </p>
        </div>
        <div class="flex gap-2">
          <a href="/?ver=1#preco" target="_blank" rel="noopener" class="btn btn-secondary">Ver na landing</a>
          <button type="button" class="btn btn-primary" @click="novo">+ Novo plano</button>
        </div>
      </div>

      <p v-if="erro" class="mb-4 rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700" role="alert">{{ erro }}</p>

      <div v-if="carregando" class="py-20 text-center text-sm text-slate-500">Carregando…</div>

      <div v-else-if="planos.length === 0" class="card p-10 text-center">
        <h2 class="section-title">Nenhum plano cadastrado</h2>
        <p class="mt-2 text-sm text-slate-500">Sem plano ativo, a landing mostra "Preço sob medida" e o botão de contato.</p>
        <button type="button" class="btn btn-primary mt-6" @click="novo">Cadastrar o primeiro plano</button>
      </div>

      <template v-else>
        <p v-if="ativos === 0" class="mb-4 rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-800">
          Nenhum plano ativo: a landing está mostrando "Preço sob medida".
        </p>
        <div class="grid gap-4">
          <article v-for="p in planos" :key="p.id" class="card p-5 flex flex-wrap items-start gap-5" :class="p.isActive ? '' : 'opacity-60'">
            <div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-center gap-2">
                <h2 class="text-lg font-extrabold text-marinho-900">{{ p.name }}</h2>
                <span class="badge" :class="p.isActive ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'">
                  {{ p.isActive ? 'Na landing' : 'Oculto' }}
                </span>
                <span v-if="p.highlighted" class="badge bg-bula-50 text-bula-700">Destaque</span>
                <span class="text-xs text-slate-400">ordem {{ p.sortOrder }}</span>
              </div>
              <p v-if="p.description" class="mt-1 text-sm text-slate-600">{{ p.description }}</p>
              <p class="mt-2 text-sm text-slate-500">{{ p.features.length }} {{ p.features.length === 1 ? 'item' : 'itens' }}<template v-if="p.features.length">: {{ p.features.slice(0, 3).join(' · ') }}<template v-if="p.features.length > 3"> …</template></template></p>
            </div>
            <div class="text-right">
              <div class="text-2xl font-extrabold text-marinho-900">
                R$ {{ precoPartes(p.priceCents).reais }}<span class="text-base">,{{ precoPartes(p.priceCents).centavos }}</span>
                <span class="text-sm font-semibold text-slate-500">{{ PERIODO_CURTO[p.period] }}</span>
              </div>
              <p v-if="p.priceNote" class="text-xs text-slate-500">{{ p.priceNote }}</p>
              <div class="mt-3 flex justify-end gap-2">
                <button type="button" class="btn btn-secondary !min-h-[36px] !px-3 text-sm" @click="editar(p)">Editar</button>
                <button type="button" class="btn btn-ghost !min-h-[36px] !px-3 text-sm text-red-600 hover:bg-red-50" @click="excluir(p)">Excluir</button>
              </div>
            </div>
          </article>
        </div>
      </template>
    </div>

    <Modal :open="aberto" :title="editandoId ? 'Editar plano' : 'Novo plano'" size="lg" @close="aberto = false">
      <form class="p-6 space-y-4" novalidate @submit.prevent="salvar">
        <div class="grid sm:grid-cols-[1fr_180px] gap-4">
          <div>
            <label for="pl-nome" class="label">Nome</label>
            <input id="pl-nome" v-model="form.name" class="input" maxlength="80" placeholder="Consultório" />
          </div>
          <div>
            <label for="pl-ordem" class="label">Ordem na landing</label>
            <CampoNumero id="pl-ordem" v-model="form.sortOrder" :inteiros="3" class="input" />
          </div>
        </div>
        <div>
          <label for="pl-desc" class="label">Descrição <span class="font-normal text-slate-400">(opcional)</span></label>
          <input id="pl-desc" v-model="form.description" class="input" maxlength="255" placeholder="Tudo o que o consultório precisa" />
        </div>
        <div class="grid sm:grid-cols-3 gap-4">
          <div>
            <label for="pl-preco" class="label">Preço (R$)</label>
            <CampoNumero id="pl-preco" v-model="form.preco" :casas="2" :inteiros="6" moeda class="input" />
          </div>
          <div>
            <label for="pl-periodo" class="label">Cobrança</label>
            <select id="pl-periodo" v-model="form.period" class="input">
              <option value="mensal">Mensal</option>
              <option value="anual">Anual</option>
            </select>
          </div>
          <div>
            <label for="pl-nota" class="label">Linha abaixo do preço</label>
            <input id="pl-nota" v-model="form.priceNote" class="input" maxlength="120" placeholder="por médico · sem fidelidade" />
          </div>
        </div>
        <div>
          <label for="pl-itens" class="label">O que está incluso <span class="font-normal text-slate-400">(um por linha)</span></label>
          <textarea id="pl-itens" v-model="form.itens" rows="8" class="input" placeholder="Agenda e prontuário&#10;Receitas com assinatura ICP-Brasil&#10;Teleconsulta ilimitada" />
          <p class="mt-1 text-xs text-slate-500">{{ itensLista.length }} {{ itensLista.length === 1 ? 'item' : 'itens' }} · até 30</p>
        </div>
        <div class="flex flex-wrap gap-6">
          <label class="flex items-center gap-2 text-sm font-semibold text-slate-700">
            <input v-model="form.isActive" type="checkbox" class="h-4 w-4 rounded border-slate-300 text-bula-500" />
            Mostrar na landing
          </label>
          <label class="flex items-center gap-2 text-sm font-semibold text-slate-700">
            <input v-model="form.highlighted" type="checkbox" class="h-4 w-4 rounded border-slate-300 text-bula-500" />
            Destacar ("Mais escolhido", quando houver mais de um)
          </label>
        </div>
        <p v-if="erroForm" class="rounded-xl bg-red-50 px-4 py-2.5 text-sm text-red-700" role="alert">{{ erroForm }}</p>
        <div class="flex justify-end gap-2 pt-2">
          <button type="button" class="btn btn-secondary" @click="aberto = false">Cancelar</button>
          <button type="submit" class="btn btn-primary" :disabled="salvando">{{ salvando ? 'Salvando…' : 'Salvar' }}</button>
        </div>
      </form>
    </Modal>
  </div>
</template>
