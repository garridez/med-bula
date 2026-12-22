<script setup lang="ts">
import { useApi } from '~/composables/useApi'
import { useAuthStore } from '~/stores/auth'
import { duracaoCurta } from '~/composables/useAjuda'
import { mensagemErro } from '~/utils/erros'
import AjudaVideo from '~/components/AjudaVideo.vue'

/**
 * Central de ajuda, lado do suporte: perguntas que ficaram sem resposta (para
 * virar artigo ou vídeo) e o envio dos vídeos de cada artigo. Os artigos em
 * si vêm do repositório (database/dados/ajuda); aqui não se edita texto.
 */
definePageMeta({ layout: 'default' })
useHead({ title: 'Central de ajuda · Admin' })

interface ArtigoAdmin {
  slug: string
  titulo: string
  categoria: string
  ordem: number
  papeis: string[]
  ativo: boolean
  vistas: number
  util: number
  naoUtil: number
  temRoteiro: boolean
  video: { bytes: number; duracao: number | null; legenda: boolean; em: string } | null
  lacunas: number
}
interface Resumo {
  categorias: Array<{ id: string; nome: string }>
  artigos: ArtigoAdmin[]
  totais: { lacunasAbertas: number; perguntas30d: number; respondidas30d: number; foraDoEscopo30d: number }
  videoMaxBytes: number
}
interface Lacuna {
  id: number
  origem: 'chat' | 'artigo' | 'busca'
  situacao: string
  util: boolean | null
  escaladaEm: string | null
  pergunta: string | null
  resposta: string | null
  artigos: string[]
  papel: string
  tela: string | null
  criadoEm: string
  tratadaEm: string | null
  tratadaNota: string | null
  tratadaPor: string | null
  usuario: { nome: string; email: string; clinica: string | null } | null
}

const api = useApi()
const auth = useAuthStore()
const aviso = useAviso()
const confirmar = useConfirmar()
const { apiBase } = useRuntimeConfig().public
const route = useRoute()

const ABAS = [
  { id: 'lacunas', rotulo: 'Perguntas sem resposta' },
  { id: 'artigos', rotulo: 'Artigos e vídeos' },
] as const
type Aba = (typeof ABAS)[number]['id']
const aba = ref<Aba>(route.query.aba === 'artigos' ? 'artigos' : 'lacunas')

const resumo = ref<Resumo | null>(null)
const erro = ref('')
const lacunas = ref<Lacuna[]>([])
const verTratadas = ref(false)
const pagina = ref(1)
const temMais = ref(false)
const carregandoLacunas = ref(false)
const notas = reactive<Record<number, string>>({})
const vendoVideo = ref<string | null>(null)
const enviando = ref<string | null>(null)
const fila = ref<Array<{ slug: string; estado: 'esperando' | 'enviando' | 'ok' | 'erro'; detalhe?: string }>>([])

const tituloDe = computed(() => new Map((resumo.value?.artigos ?? []).map((a) => [a.slug, a.titulo])))
const nomeCategoria = computed(() => new Map((resumo.value?.categorias ?? []).map((c) => [c.id, c.nome])))
const semVideo = computed(() => (resumo.value?.artigos ?? []).filter((a) => a.ativo && a.temRoteiro && !a.video).length)

async function carregarResumo() {
  try {
    resumo.value = (await api.get<{ data: Resumo }>('/api/admin/ajuda')).data
  } catch (e) {
    erro.value = mensagemErro(e, 'Não foi possível carregar a central de ajuda.')
  }
}
async function carregarLacunas(mais = false) {
  carregandoLacunas.value = true
  try {
    const p = mais ? pagina.value + 1 : 1
    const r = await api.get<{ data: { linhas: Lacuna[]; temMais: boolean } }>(`/api/admin/ajuda/lacunas?tratadas=${verTratadas.value}&pagina=${p}`)
    lacunas.value = mais ? [...lacunas.value, ...r.data.linhas] : r.data.linhas
    pagina.value = p
    temMais.value = r.data.temMais
  } catch (e) {
    aviso.erro(mensagemErro(e, 'Não foi possível carregar as perguntas.'))
  } finally {
    carregandoLacunas.value = false
  }
}
watch(verTratadas, () => carregarLacunas())

function motivo(l: Lacuna): string {
  if (l.origem === 'busca') return 'Busca sem resultado'
  if (l.origem === 'artigo') return 'Artigo não ajudou'
  if (l.escaladaEm) return 'Foi ao suporte'
  if (l.util === false) return 'Não resolveu'
  return 'Sem resposta'
}
const PAPEL: Record<string, string> = { doctor: 'Médico', secretary: 'Secretária', admin: 'Administrador', super_admin: 'Suporte' }
const dataHora = (v: string) => new Date(v).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' })

async function tratar(l: Lacuna) {
  try {
    await api.post(`/api/admin/ajuda/lacunas/${l.id}/tratar`, { nota: notas[l.id]?.trim() || undefined })
    lacunas.value = lacunas.value.filter((x) => x.id !== l.id)
    if (resumo.value) resumo.value.totais.lacunasAbertas = Math.max(0, resumo.value.totais.lacunasAbertas - 1)
    aviso.sucesso('Marcada como tratada.')
  } catch (e) {
    aviso.erro(mensagemErro(e, 'Não foi possível marcar.'))
  }
}
async function reabrir(l: Lacuna) {
  try {
    await api.delete(`/api/admin/ajuda/lacunas/${l.id}/tratar`)
    lacunas.value = lacunas.value.filter((x) => x.id !== l.id)
    aviso.sucesso('Reaberta.')
  } catch (e) {
    aviso.erro(mensagemErro(e, 'Não foi possível reabrir.'))
  }
}

// ------------------------------------------------------------- vídeos
async function enviarUm(slug: string, video: File, legenda?: File | null) {
  const f = new FormData()
  f.append('video', video)
  if (legenda) f.append('legenda', legenda)
  const r = await fetch(`${apiBase}/api/admin/ajuda/videos/${slug}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${auth.token}`, Accept: 'application/json' },
    body: f,
  })
  const corpo = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(corpo?.error || `Erro ${r.status}`)
  return corpo.data
}

const arquivoVideo = reactive<Record<string, File | null>>({})
const arquivoLegenda = reactive<Record<string, File | null>>({})

async function enviarDoArtigo(a: ArtigoAdmin) {
  const v = arquivoVideo[a.slug]
  if (!v) return
  enviando.value = a.slug
  try {
    await enviarUm(a.slug, v, arquivoLegenda[a.slug])
    arquivoVideo[a.slug] = null
    arquivoLegenda[a.slug] = null
    aviso.sucesso(`Vídeo de "${a.titulo}" enviado.`)
    await carregarResumo()
  } catch (e: any) {
    aviso.erro(e?.message || 'Não foi possível enviar o vídeo.')
  } finally {
    enviando.value = null
  }
}

/** Vários de uma vez: cada <slug>.mp4 vai para o artigo de mesmo nome, com o <slug>.vtt se vier junto. */
async function enviarVarios(ev: Event) {
  const input = ev.target as HTMLInputElement
  const arquivos = [...(input.files ?? [])]
  input.value = ''
  const slugs = new Set((resumo.value?.artigos ?? []).map((a) => a.slug))
  const videos = arquivos.filter((f) => f.name.toLowerCase().endsWith('.mp4'))
  const legendas = new Map(arquivos.filter((f) => f.name.toLowerCase().endsWith('.vtt')).map((f) => [f.name.slice(0, -4), f]))
  fila.value = videos.map((v) => {
    const slug = v.name.slice(0, -4)
    return slugs.has(slug) ? { slug, estado: 'esperando' as const } : { slug, estado: 'erro' as const, detalhe: 'Nenhum artigo com este nome' }
  })
  for (const item of fila.value) {
    if (item.estado !== 'esperando') continue
    item.estado = 'enviando'
    try {
      await enviarUm(item.slug, videos.find((v) => v.name.slice(0, -4) === item.slug)!, legendas.get(item.slug))
      item.estado = 'ok'
    } catch (e: any) {
      item.estado = 'erro'
      item.detalhe = e?.message
    }
  }
  await carregarResumo()
}

async function retirar(a: ArtigoAdmin) {
  if (!(await confirmar({ titulo: `Tirar o vídeo de "${a.titulo}"?`, mensagem: 'O artigo continua no ar, sem o vídeo. O arquivo fica guardado.', confirmar: 'Tirar o vídeo', perigo: true }))) return
  try {
    await api.delete(`/api/admin/ajuda/videos/${a.slug}`)
    if (vendoVideo.value === a.slug) vendoVideo.value = null
    await carregarResumo()
  } catch (e) {
    aviso.erro(mensagemErro(e, 'Não foi possível tirar o vídeo.'))
  }
}

const mb = (b: number) => `${(b / 1024 / 1024).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} MB`

watch(aba, (a) => {
  if (a === 'lacunas' && !lacunas.value.length) carregarLacunas()
})
onMounted(async () => {
  await carregarResumo()
  if (aba.value === 'lacunas') await carregarLacunas()
})
</script>

<template>
  <div class="px-4 py-5 sm:p-6 lg:p-8">
    <div class="max-w-6xl mx-auto space-y-5">
      <div>
        <h1 class="page-title">Central de ajuda</h1>
        <p class="text-sm text-slate-500 mt-0.5">
          O que médicos e secretárias perguntaram e não acharam, e os vídeos de cada artigo. O texto dos artigos vem do repositório (database/dados/ajuda).
        </p>
      </div>

      <p v-if="erro" class="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700" role="alert">{{ erro }}</p>

      <div v-if="resumo" class="grid grid-cols-2 lg:grid-cols-4 gap-3" data-admin-ajuda-totais>
        <div class="card p-4">
          <p class="text-[12.5px] font-semibold text-slate-500">Sem resposta, abertas</p>
          <p class="mt-1 text-2xl font-extrabold" :class="resumo.totais.lacunasAbertas ? 'text-amber-700' : 'text-marinho-900'">{{ resumo.totais.lacunasAbertas }}</p>
        </div>
        <div class="card p-4">
          <p class="text-[12.5px] font-semibold text-slate-500">Perguntas no chat (30 dias)</p>
          <p class="mt-1 text-2xl font-extrabold text-marinho-900">{{ resumo.totais.perguntas30d }}</p>
        </div>
        <div class="card p-4">
          <p class="text-[12.5px] font-semibold text-slate-500">Respondidas pelos artigos</p>
          <p class="mt-1 text-2xl font-extrabold text-marinho-900">
            {{ resumo.totais.perguntas30d ? Math.round((resumo.totais.respondidas30d / resumo.totais.perguntas30d) * 100) : 0 }}%
          </p>
        </div>
        <div class="card p-4">
          <p class="text-[12.5px] font-semibold text-slate-500">Artigos sem o vídeo</p>
          <p class="mt-1 text-2xl font-extrabold" :class="semVideo ? 'text-amber-700' : 'text-marinho-900'">{{ semVideo }}</p>
        </div>
      </div>

      <div class="flex gap-1 border-b border-slate-200 overflow-x-auto" role="tablist">
        <button
          v-for="a in ABAS"
          :key="a.id"
          type="button"
          role="tab"
          :aria-selected="aba === a.id"
          class="px-4 h-11 -mb-px border-b-2 text-[14px] font-bold whitespace-nowrap"
          :class="aba === a.id ? 'border-bula-600 text-bula-700' : 'border-transparent text-slate-500 hover:text-slate-800'"
          @click="aba = a.id"
        >
          {{ a.rotulo }}
        </button>
      </div>

      <!-- Perguntas sem resposta -->
      <section v-if="aba === 'lacunas'" class="space-y-3" data-admin-ajuda-lacunas>
        <div class="flex flex-wrap gap-2">
          <button
            v-for="f in [{ v: false, r: 'Abertas' }, { v: true, r: 'Tratadas' }]"
            :key="String(f.v)"
            type="button"
            class="min-h-[36px] px-3.5 rounded-full border text-[13px] font-bold"
            :class="verTratadas === f.v ? 'bg-marinho-900 border-marinho-900 text-white' : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'"
            @click="verTratadas = f.v"
          >
            {{ f.r }}
          </button>
        </div>
        <p class="text-[13px] text-slate-600">
          Aparece aqui a pergunta que a ajuda não soube responder, a resposta marcada como "não resolveu", o que foi ao suporte, o artigo que não ajudou e a busca que não achou nada. O texto vem limpo (CPF, telefone e e-mail viram •••).
        </p>
        <div v-if="carregandoLacunas && !lacunas.length" class="h-24 rounded-xl bg-slate-100 animate-pulse" />
        <div v-else-if="!lacunas.length" class="card p-5 text-sm text-slate-600">{{ verTratadas ? 'Nada tratado ainda.' : 'Nenhuma pergunta esperando.' }}</div>
        <article v-for="l in lacunas" :key="l.id" class="card p-4 space-y-2.5" :data-lacuna="l.id">
          <div class="flex flex-wrap items-center gap-2">
            <span class="badge border bg-amber-50 text-amber-900 border-amber-200">{{ motivo(l) }}</span>
            <span class="text-[12.5px] text-slate-500">
              {{ dataHora(l.criadoEm) }} · {{ PAPEL[l.papel] ?? l.papel }}<template v-if="l.usuario"> · {{ l.usuario.nome }}<template v-if="l.usuario.clinica"> ({{ l.usuario.clinica }})</template></template>
              <template v-if="l.tela"> · tela {{ l.tela }}</template>
            </span>
          </div>
          <p class="text-[15px] font-semibold text-slate-900 whitespace-pre-line">{{ l.pergunta || (l.origem === 'artigo' ? '(sem comentário)' : '(texto apagado)') }}</p>
          <details v-if="l.resposta" class="text-[13.5px] text-slate-700">
            <summary class="cursor-pointer font-bold text-slate-600">Resposta que a ajuda deu</summary>
            <p class="mt-1.5 whitespace-pre-line">{{ l.resposta }}</p>
          </details>
          <p v-if="l.artigos.length" class="text-[12.5px] text-slate-600">
            Artigos: <NuxtLink v-for="(s, i) in l.artigos" :key="s" :to="`/ajuda/${s}`" target="_blank" class="font-bold text-bula-700 hover:underline">{{ tituloDe.get(s) ?? s }}{{ i < l.artigos.length - 1 ? ', ' : '' }}</NuxtLink>
          </p>
          <div v-if="!l.tratadaEm" class="flex flex-wrap items-center gap-2">
            <input v-model="notas[l.id]" type="text" maxlength="300" placeholder="Nota (opcional). Ex.: virou o artigo X" class="input flex-1 min-w-[200px] !h-9 !text-[13px]" />
            <a v-if="l.usuario?.email" :href="`mailto:${l.usuario.email}`" class="h-9 px-3 rounded-lg border border-slate-300 text-[13px] font-bold text-slate-700 hover:bg-slate-50 flex items-center">Responder por e-mail</a>
            <button type="button" class="h-9 px-3 rounded-lg bg-marinho-900 text-white text-[13px] font-bold" data-lacuna-tratar @click="tratar(l)">Marcar como tratada</button>
          </div>
          <div v-else class="flex flex-wrap items-center gap-2 text-[12.5px] text-slate-600">
            <span>Tratada em {{ dataHora(l.tratadaEm) }}<template v-if="l.tratadaPor"> por {{ l.tratadaPor }}</template><template v-if="l.tratadaNota">: {{ l.tratadaNota }}</template></span>
            <button type="button" class="h-8 px-2.5 rounded-lg border border-slate-300 text-[12.5px] font-bold text-slate-700 hover:bg-slate-50" @click="reabrir(l)">Reabrir</button>
          </div>
        </article>
        <button v-if="temMais" type="button" class="btn-secondary" :disabled="carregandoLacunas" @click="carregarLacunas(true)">Mostrar mais</button>
      </section>

      <!-- Artigos e vídeos -->
      <section v-if="aba === 'artigos' && resumo" class="space-y-4" data-admin-ajuda-artigos>
        <div class="card p-4 flex flex-wrap items-center gap-3 justify-between">
          <div class="text-[13.5px] text-slate-700">
            <p class="font-bold text-slate-900">Enviar vários vídeos</p>
            <p>Escolha os arquivos <kbd class="font-semibold">slug.mp4</kbd> e, se tiver, <kbd class="font-semibold">slug.vtt</kbd>. Cada um vai para o artigo de mesmo nome. Até {{ mb(resumo.videoMaxBytes) }} por vídeo.</p>
          </div>
          <label class="btn-primary cursor-pointer">
            Escolher arquivos
            <input type="file" accept=".mp4,.vtt,video/mp4,text/vtt" multiple class="sr-only" data-admin-ajuda-varios @change="enviarVarios" />
          </label>
        </div>
        <ul v-if="fila.length" class="card divide-y divide-slate-100" data-admin-ajuda-fila>
          <li v-for="f in fila" :key="f.slug" class="px-4 py-2 flex items-center gap-3 text-[13.5px]">
            <span class="flex-1 min-w-0 truncate font-semibold text-slate-800">{{ tituloDe.get(f.slug) ?? f.slug }}</span>
            <span :class="f.estado === 'ok' ? 'text-emerald-700' : f.estado === 'erro' ? 'text-red-700' : 'text-slate-500'" class="font-bold">
              {{ f.estado === 'ok' ? 'Enviado' : f.estado === 'erro' ? f.detalhe || 'Falhou' : f.estado === 'enviando' ? 'Enviando…' : 'Na fila' }}
            </span>
          </li>
        </ul>

        <div class="card overflow-x-auto">
          <table class="w-full text-[13.5px]">
            <thead class="text-left text-[12px] uppercase tracking-[0.06em] text-slate-500 border-b border-slate-200">
              <tr>
                <th class="px-4 py-2.5 font-bold">Artigo</th>
                <th class="px-3 py-2.5 font-bold text-right">Visitas</th>
                <th class="px-3 py-2.5 font-bold text-right">Ajudou</th>
                <th class="px-3 py-2.5 font-bold text-right">Abertas</th>
                <th class="px-4 py-2.5 font-bold">Vídeo</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              <template v-for="a in resumo.artigos" :key="a.slug">
                <tr :class="a.ativo ? '' : 'opacity-50'" :data-admin-artigo="a.slug">
                  <td class="px-4 py-3 align-top">
                    <NuxtLink :to="`/ajuda/${a.slug}`" target="_blank" class="font-bold text-slate-900 hover:underline">{{ a.titulo }}</NuxtLink>
                    <p class="text-[12px] text-slate-500">{{ nomeCategoria.get(a.categoria) ?? a.categoria }} · {{ a.slug }}<template v-if="!a.ativo"> · retirado do repositório</template></p>
                  </td>
                  <td class="px-3 py-3 align-top text-right tabular-nums">{{ a.vistas }}</td>
                  <td class="px-3 py-3 align-top text-right tabular-nums whitespace-nowrap">{{ a.util }} / <span :class="a.naoUtil ? 'text-amber-700 font-bold' : ''">{{ a.naoUtil }} não</span></td>
                  <td class="px-3 py-3 align-top text-right tabular-nums" :class="a.lacunas ? 'text-amber-700 font-bold' : ''">{{ a.lacunas }}</td>
                  <td class="px-4 py-3 align-top min-w-[260px]">
                    <div v-if="a.video" class="flex flex-wrap items-center gap-1.5">
                      <span class="text-[12.5px] text-slate-700">{{ duracaoCurta(a.video.duracao) }} · {{ mb(a.video.bytes) }}{{ a.video.legenda ? ' · legenda' : ' · sem legenda' }}</span>
                      <button type="button" class="h-8 px-2.5 rounded-lg border border-slate-300 text-[12.5px] font-bold text-slate-700 hover:bg-slate-50" @click="vendoVideo = vendoVideo === a.slug ? null : a.slug">{{ vendoVideo === a.slug ? 'Fechar' : 'Ver' }}</button>
                      <button type="button" class="h-8 px-2.5 rounded-lg border border-slate-300 text-[12.5px] font-bold text-red-700 hover:bg-red-50" @click="retirar(a)">Tirar</button>
                    </div>
                    <p v-else class="text-[12.5px]" :class="a.temRoteiro && a.ativo ? 'text-amber-700 font-bold' : 'text-slate-500'">{{ a.temRoteiro ? 'Falta o vídeo' : 'Sem vídeo (artigo só de texto)' }}</p>
                    <div class="mt-1.5 flex flex-wrap items-center gap-1.5">
                      <label class="h-8 px-2.5 rounded-lg border border-dashed border-slate-300 text-[12px] font-bold text-slate-700 hover:bg-slate-50 flex items-center cursor-pointer max-w-[160px]">
                        <span class="truncate">{{ arquivoVideo[a.slug]?.name ?? '.mp4' }}</span>
                        <input type="file" accept=".mp4,video/mp4" class="sr-only" @change="arquivoVideo[a.slug] = ($event.target as HTMLInputElement).files?.[0] ?? null" />
                      </label>
                      <label class="h-8 px-2.5 rounded-lg border border-dashed border-slate-300 text-[12px] font-bold text-slate-700 hover:bg-slate-50 flex items-center cursor-pointer max-w-[140px]">
                        <span class="truncate">{{ arquivoLegenda[a.slug]?.name ?? '.vtt (opcional)' }}</span>
                        <input type="file" accept=".vtt,text/vtt" class="sr-only" @change="arquivoLegenda[a.slug] = ($event.target as HTMLInputElement).files?.[0] ?? null" />
                      </label>
                      <button v-if="arquivoVideo[a.slug]" type="button" class="h-8 px-2.5 rounded-lg bg-marinho-900 text-white text-[12px] font-bold disabled:opacity-50" :disabled="enviando === a.slug" @click="enviarDoArtigo(a)">
                        {{ enviando === a.slug ? 'Enviando…' : a.video ? 'Trocar' : 'Enviar' }}
                      </button>
                    </div>
                  </td>
                </tr>
                <tr v-if="vendoVideo === a.slug">
                  <td colspan="5" class="px-4 pb-4">
                    <div class="max-w-xl"><AjudaVideo :slug="a.slug" :titulo="a.titulo" admin /></div>
                  </td>
                </tr>
              </template>
            </tbody>
          </table>
        </div>
      </section>
    </div>
  </div>
</template>
