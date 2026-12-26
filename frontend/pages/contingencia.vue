<script setup lang="ts">
/**
 * "Feito sem conexão": o que o modo contingência deixou para alguém decidir
 * (claude/medbula-contingencia-modelo.md, seções 5.3 e 6), o que o servidor
 * recusou e os computadores com o modo contingência.
 */
import { useAuthStore } from '~/stores/auth'
import { mensagemErro } from '~/utils/erros'
import { formatDateTimeBR } from '~/utils/format'

definePageMeta({ layout: 'default' })

const api = useApi()
const auth = useAuthStore()
const c = useContingencia()
const aviso = useAviso()
const confirmar = useConfirmar()
const instalacao = useInstalarApp()
async function instalarApp() {
  if (await instalacao.instalar()) aviso.sucesso('med.bula instalado. Abra pelo ícone na área de trabalho ou no menu Iniciar.')
}

interface Pendencia {
  id: number
  tipo: string
  para: 'medico' | 'secretaria'
  alvoTipo: string
  alvoId: string
  detalhe: Record<string, any>
  criadaEm: string
  consulta: { em: string; status: string } | null
  paciente: string | null
  resolucoes: string[]
}
interface Detalhe {
  bloco?: string
  noAparelho?: unknown
  noRegistro?: unknown
  escritoEm?: string
  registroFinalizado?: boolean
}
interface Aparelho {
  id: string
  nome: string
  usuario: string
  criadoEm: string
  ultimoContatoEm: string | null
  filaPendente: number
  revogadoEm: string | null
}

const TITULOS: Record<string, string> = {
  bloco_editado_nos_dois: 'Trecho do prontuário escrito em dois lugares',
  prontuario_finalizado: 'Texto escrito sem conexão depois de o prontuário ser finalizado',
  horario_ocupado: 'Encaixe num horário que já estava marcado',
  consulta_mudou: 'A consulta mudou no servidor enquanto este computador estava sem conexão',
  paciente_cpf_existe: 'Paciente cadastrado sem conexão já existia com o mesmo CPF',
  paciente_possivel_duplicado: 'Paciente novo parecido com um que já existe',
  finalizar_pendente: 'Consulta finalizada sem conexão espera a sua conferência',
}
const EXPLICA: Record<string, string> = {
  bloco_editado_nos_dois: 'Outro computador mexeu no mesmo trecho. Nada se perdeu: escolha qual texto fica no prontuário.',
  prontuario_finalizado: 'O prontuário já estava fechado quando o texto chegou. Ele pode entrar como adendo, com a hora em que foi escrito.',
  horario_ocupado: 'As duas consultas existem. Confira com o paciente e remarque uma se precisar.',
  consulta_mudou: 'O que foi feito sem conexão não foi aplicado, porque a consulta tinha mudado.',
  paciente_cpf_existe: 'O cadastro do servidor foi mantido e as consultas foram ligadas a ele. Confira os campos que vieram diferentes.',
  paciente_possivel_duplicado: 'Os dois cadastros existem. Confira se são a mesma pessoa.',
  finalizar_pendente: 'A consulta espera porque há trecho do prontuário para conferir. Resolva os outros itens dela e finalize.',
}
const CAMPOS: Record<string, string> = {
  fullName: 'nome',
  phone: 'telefone',
  email: 'e-mail',
  zipcode: 'CEP',
  address: 'endereço',
  city: 'cidade',
  state: 'estado',
  gender: 'sexo',
  birthDate: 'nascimento',
}
const STATUS: Record<string, string> = {
  scheduled: 'agendada',
  confirmed: 'confirmada',
  in_progress: 'em atendimento',
  completed: 'realizada',
  cancelled: 'cancelada',
  no_show: 'falta',
  expired: 'expirada',
}

function rotuloDaResolucao(tipo: string, r: string): string {
  if (r === 'aplicada') return 'Usar o texto escrito sem conexão'
  if (r === 'mantida') {
    if (tipo === 'bloco_editado_nos_dois') return 'Manter o que está no prontuário'
    if (tipo === 'finalizar_pendente') return 'Deixar em atendimento'
    return 'Só guardar'
  }
  if (r === 'adendo') return 'Registrar como adendo'
  if (r === 'conferido') return 'Conferido'
  if (r === 'remarcada') return 'Remarquei'
  if (r === 'separado') return 'São pessoas diferentes'
  if (r === 'finalizada') return 'Finalizar agora'
  return r
}

function textoDe(v: unknown): string {
  if (v == null || v === '') return '(vazio)'
  if (typeof v === 'string') return v
  if (Array.isArray(v)) return v.map((x: any) => (x?.code ? `${x.code} ${x.description ?? ''}`.trim() : textoDe(x))).join('; ')
  if (typeof v === 'object') {
    return Object.entries(v as Record<string, unknown>)
      .filter(([, x]) => x != null && x !== '')
      .map(([k, x]) => `${k}: ${x}`)
      .join(' · ') || '(vazio)'
  }
  return String(v)
}

const pendencias = ref<Pendencia[]>([])
const detalhes = reactive<Record<number, Detalhe | null>>({})
const recusadas = ref<Awaited<ReturnType<typeof c.operacoesRecusadas>>>([])
const aparelhos = ref<Aparelho[]>([])
const carregando = ref(true)
const resolvendo = ref<number | null>(null)
const semServidor = ref(false)

async function carregar() {
  carregando.value = true
  recusadas.value = await c.operacoesRecusadas()
  try {
    const [p, a] = await Promise.all([
      api.get<{ data: Pendencia[] }>('/api/contingencia/pendencias'),
      api.get<{ data: Aparelho[] }>('/api/contingencia/aparelhos'),
    ])
    pendencias.value = p.data
    aparelhos.value = a.data
    semServidor.value = false
    for (const x of p.data) {
      if ((x.tipo === 'bloco_editado_nos_dois' || x.tipo === 'prontuario_finalizado') && auth.isDoctor) void verDetalhe(x.id)
    }
  } catch {
    semServidor.value = true
  } finally {
    carregando.value = false
  }
}

async function verDetalhe(id: number) {
  try {
    detalhes[id] = (await api.get<{ data: Detalhe }>(`/api/contingencia/pendencias/${id}`)).data
  } catch {
    detalhes[id] = null
  }
}

async function resolver(p: Pendencia, resolucao: string) {
  resolvendo.value = p.id
  try {
    await api.post(`/api/contingencia/pendencias/${p.id}/resolver`, { resolucao })
    pendencias.value = pendencias.value.filter((x) => x.id !== p.id)
    aviso.sucesso('Resolvido.')
    void c.atualizarPendencias()
    // Finalizar depende dos trechos da mesma consulta: a lista pode ter mudado.
    if (p.tipo !== 'finalizar_pendente') void carregar()
  } catch (e: any) {
    aviso.erro(mensagemErro(e, 'Não foi possível resolver.'))
  } finally {
    resolvendo.value = null
  }
}

async function entendi(seq: number) {
  await c.marcarVisto(seq)
  recusadas.value = recusadas.value.filter((r) => r.seq !== seq)
}

async function revogar(a: Aparelho) {
  const ok = await confirmar({
    titulo: `Desligar "${a.nome}" do modo contingência?`,
    mensagem:
      a.filaPendente > 0
        ? `Este computador tem ${a.filaPendente} ${a.filaPendente === 1 ? 'alteração' : 'alterações'} que ainda não ${a.filaPendente === 1 ? 'chegou' : 'chegaram'} ao servidor. Desligar apaga tudo o que está guardado nele, inclusive isso, na próxima vez que ele se conectar. Não dá para desfazer.`
        : 'Na próxima vez que se conectar, ele apaga o que guardou para usar sem conexão. Para voltar a usar, é só entrar de novo nele. Não dá para desfazer.',
    confirmar: 'Desligar',
    perigo: true,
  })
  if (!ok) return
  try {
    await api.delete(`/api/contingencia/aparelhos/${a.id}`)
    aviso.sucesso('Computador desligado do modo contingência.')
    void carregar()
  } catch (e: any) {
    aviso.erro(mensagemErro(e, 'Não foi possível desligar.'))
  }
}

onMounted(carregar)
watch(() => c.estado.value, (e) => e === 'online' && void carregar())
</script>

<template>
  <div class="max-w-5xl mx-auto px-4 sm:px-6 py-6 space-y-8" data-pagina-contingencia>
    <div class="space-y-1.5">
      <h1 class="text-2xl font-extrabold tracking-tight text-slate-900">Feito sem conexão</h1>
      <p class="text-[15px] text-slate-600">
        Quando o servidor não responde, o med.bula continua neste computador e envia tudo quando a conexão volta. Aqui
        fica o que precisa de alguém decidir.
      </p>
    </div>

    <p v-if="semServidor" class="rounded-xl bg-amber-50 border border-amber-200 text-amber-900 p-3 text-[14px]">
      Sem conexão com o servidor agora. As pendências aparecem quando ela voltar.
    </p>

    <section class="space-y-3">
      <h2 class="text-lg font-bold text-slate-900">Para resolver</h2>
      <p v-if="carregando" class="text-slate-500 text-[14px]">Carregando…</p>
      <p v-else-if="!pendencias.length && !semServidor" class="text-slate-500 text-[14px]" data-sem-pendencias>
        Nada para resolver.
      </p>
      <article
        v-for="p in pendencias"
        :key="p.id"
        class="card p-4 sm:p-5 space-y-3"
        :data-pendencia="p.tipo"
      >
        <div class="space-y-1">
          <h3 class="font-bold text-slate-900 text-[15px]">{{ TITULOS[p.tipo] ?? p.tipo }}</h3>
          <p class="text-[13px] text-slate-600">
            <span v-if="p.paciente">{{ p.paciente }}</span>
            <span v-if="p.consulta"> · consulta de {{ formatDateTimeBR(p.consulta.em) }} ({{ STATUS[p.consulta.status] ?? p.consulta.status }})</span>
            <span> · chegou em {{ formatDateTimeBR(p.criadaEm) }}</span>
          </p>
          <p class="text-[14px] text-slate-700">{{ EXPLICA[p.tipo] }}</p>
          <p v-if="p.tipo === 'paciente_cpf_existe' && p.detalhe?.campos?.length" class="text-[13px] text-slate-600">
            Campos diferentes: {{ p.detalhe.campos.map((x: string) => CAMPOS[x] ?? x).join(', ') }}.
          </p>
          <p v-if="p.tipo === 'consulta_mudou' && p.detalhe?.noServidor" class="text-[13px] text-slate-600">
            No servidor: {{ STATUS[p.detalhe.noServidor] ?? p.detalhe.noServidor }}. Feito sem conexão:
            {{ STATUS[p.detalhe.noAparelho] ?? p.detalhe.noAparelho }}.
          </p>
        </div>

        <div v-if="detalhes[p.id]" class="grid sm:grid-cols-2 gap-3" data-pendencia-textos>
          <div class="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <p class="text-[12px] font-semibold text-slate-500 mb-1">No prontuário agora</p>
            <p class="text-[14px] text-slate-800 whitespace-pre-wrap" data-no-registro>{{ textoDe(detalhes[p.id]?.noRegistro) }}</p>
          </div>
          <div class="rounded-xl border border-amber-200 bg-amber-50 p-3">
            <p class="text-[12px] font-semibold text-amber-800 mb-1">
              Escrito sem conexão<template v-if="detalhes[p.id]?.escritoEm"> em {{ formatDateTimeBR(detalhes[p.id]!.escritoEm!) }}</template>
            </p>
            <p class="text-[14px] text-slate-800 whitespace-pre-wrap" data-no-aparelho>{{ textoDe(detalhes[p.id]?.noAparelho) }}</p>
          </div>
        </div>

        <div class="flex flex-wrap gap-2">
          <button
            v-for="(r, i) in p.resolucoes"
            :key="r"
            type="button"
            :class="i === 0 ? 'btn-primary' : 'btn-secondary'"
            :disabled="resolvendo === p.id"
            :data-resolver="r"
            @click="resolver(p, r)"
          >
            {{ rotuloDaResolucao(p.tipo, r) }}
          </button>
          <NuxtLink
            v-if="p.alvoTipo === 'consulta' && auth.isDoctor"
            :to="`/consulta/${p.alvoId}`"
            class="btn-secondary"
          >Abrir a consulta</NuxtLink>
        </div>
      </article>
    </section>

    <section v-if="recusadas.length" class="space-y-3" data-recusadas>
      <h2 class="text-lg font-bold text-slate-900">Não entrou no servidor</h2>
      <p class="text-[14px] text-slate-600">
        O servidor recusou o que foi feito neste computador sem conexão. O motivo está em cada item.
      </p>
      <article v-for="r in recusadas" :key="r.seq" class="card p-4 flex flex-wrap items-start gap-3" data-recusada>
        <div class="flex-1 min-w-[16rem] space-y-0.5">
          <p class="font-semibold text-slate-900 text-[15px]">{{ r.nome }}<template v-if="r.paciente"> · {{ r.paciente }}</template></p>
          <p class="text-[14px] text-slate-700">{{ r.mensagem || r.motivo }}</p>
          <p class="text-[12.5px] text-slate-500">Feito em {{ formatDateTimeBR(r.feitaEm) }}</p>
        </div>
        <button type="button" class="btn-secondary" @click="entendi(r.seq)">Entendi</button>
      </article>
    </section>

    <section class="space-y-3" data-secao-instalar>
      <h2 class="text-lg font-bold text-slate-900">Neste computador</h2>
      <div class="card p-4 sm:p-5 flex flex-wrap items-center gap-3">
        <div class="flex-1 min-w-[16rem] space-y-1">
          <p class="font-semibold text-slate-900 text-[15px]">Instalar o med.bula</p>
          <p class="text-[14px] text-slate-600">
            Ícone na área de trabalho e janela própria, que abre mesmo sem conexão. O que fica guardado é o mesmo do navegador.
          </p>
        </div>
        <ClientOnly>
          <button v-if="instalacao.podeInstalar.value" type="button" class="btn-primary" data-instalar-pagina @click="instalarApp">Instalar</button>
          <span v-else-if="instalacao.instalado.value" class="text-[14px] font-semibold text-emerald-700">Instalado</span>
          <span v-else class="text-[13px] text-slate-500 max-w-[18rem]">Abra o med.bula no Chrome ou no Edge para instalar.</span>
        </ClientOnly>
      </div>
      <ClientOnly>
        <IaDesteComputador v-if="auth.isDoctor" />
      </ClientOnly>
    </section>

    <section class="space-y-3">
      <h2 class="text-lg font-bold text-slate-900">Computadores com o modo contingência</h2>
      <p class="text-[14px] text-slate-600">
        Cada computador em que alguém entra no med.bula guarda, cifrado, o que precisa para trabalhar sem conexão por até
        30 dias. Sair da conta apaga. Desligue o computador que foi perdido ou que não é mais usado.
      </p>
      <div v-if="aparelhos.length" class="card divide-y divide-slate-100">
        <div v-for="a in aparelhos" :key="a.id" class="p-4 flex flex-wrap items-center gap-3" data-aparelho>
          <div class="flex-1 min-w-[14rem]">
            <p class="font-semibold text-slate-900 text-[15px]">
              {{ a.nome }}
              <span v-if="a.id === c.aparelhoAtual()" class="ml-1 text-[12px] font-semibold text-bula-700">este computador</span>
            </p>
            <p class="text-[13px] text-slate-600">
              {{ a.usuario }} · desde {{ formatDateTimeBR(a.criadoEm) }}
              <template v-if="a.ultimoContatoEm"> · último contato {{ formatDateTimeBR(a.ultimoContatoEm) }}</template>
              <template v-if="a.filaPendente"> · {{ a.filaPendente }} {{ a.filaPendente === 1 ? 'item esperando' : 'itens esperando' }}</template>
            </p>
          </div>
          <span v-if="a.revogadoEm" class="text-[13px] font-semibold text-slate-500">Desligado</span>
          <button v-else type="button" class="btn-secondary" data-revogar @click="revogar(a)">Desligar</button>
        </div>
      </div>
      <p v-else-if="!carregando && !semServidor" class="text-slate-500 text-[14px]">Nenhum computador ainda.</p>
    </section>
  </div>
</template>
