<script setup lang="ts">
/**
 * Mostra um PDF como imagens, uma por página (pdf.js no navegador).
 *
 * Por que não <iframe>: o navegador interno do WhatsApp (e de Instagram,
 * Facebook) não mostra PDF dentro da página, e o Safari do iPhone mostra só a
 * primeira página. Imagem funciona em qualquer navegador, todas as páginas
 * aparecem e a impressão sai da própria página (window.print).
 *
 * O pdf.js só é baixado aqui, quando o documento abre.
 */
const props = defineProps<{ url: string }>()
const emit = defineEmits<{ falhou: []; pronto: [paginas: number] }>()

const paginas = ref<string[]>([])
const carregando = ref(true)
let geracao = 0

function liberar() {
  for (const u of paginas.value) URL.revokeObjectURL(u)
  paginas.value = []
}

async function renderizar(url: string) {
  const minha = ++geracao
  liberar()
  carregando.value = true
  try {
    const r = await fetch(url, { credentials: 'omit' })
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    const dados = new Uint8Array(await r.arrayBuffer())

    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
    const worker = (await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')).default
    pdfjs.GlobalWorkerOptions.workerSrc = worker

    const doc = await pdfjs.getDocument({ data: dados, isEvalSupported: false }).promise
    const urls: string[] = []
    try {
      for (let n = 1; n <= doc.numPages; n++) {
        const pagina = await doc.getPage(n)
        const base = pagina.getViewport({ scale: 1 })
        // ~1600 px de largura: nítido na tela do celular e na impressão.
        const vp = pagina.getViewport({ scale: Math.min(3, 1600 / base.width) })
        const canvas = document.createElement('canvas')
        canvas.width = Math.floor(vp.width)
        canvas.height = Math.floor(vp.height)
        const ctx = canvas.getContext('2d')
        if (!ctx) throw new Error('canvas')
        ctx.fillStyle = '#fff'
        ctx.fillRect(0, 0, canvas.width, canvas.height)
        await pagina.render({ canvasContext: ctx, viewport: vp }).promise
        const blob = await new Promise<Blob>((ok, erro) =>
          canvas.toBlob((b) => (b ? ok(b) : erro(new Error('toBlob'))), 'image/png')
        )
        urls.push(URL.createObjectURL(blob))
        canvas.width = 0
        canvas.height = 0
      }
    } finally {
      await doc.destroy()
    }

    if (minha !== geracao) {
      for (const u of urls) URL.revokeObjectURL(u)
      return
    }
    paginas.value = urls
    emit('pronto', urls.length)
  } catch {
    if (minha === geracao) emit('falhou')
  } finally {
    if (minha === geracao) carregando.value = false
  }
}

onMounted(() => renderizar(props.url))
watch(
  () => props.url,
  (u) => renderizar(u)
)
onBeforeUnmount(() => {
  geracao++
  liberar()
})

defineExpose({ recarregar: () => renderizar(props.url) })
</script>

<template>
  <div class="pdf-paginas">
    <div
      v-if="carregando && !paginas.length"
      class="flex items-center justify-center px-6 text-center text-sm text-slate-600"
      style="min-height: 50vh"
      role="status"
    >
      Carregando o documento…
    </div>
    <img
      v-for="(src, i) in paginas"
      :key="src"
      :src="src"
      :alt="`Página ${i + 1} de ${paginas.length}`"
      class="pdf-pagina block w-full h-auto bg-white"
    />
  </div>
</template>

<style scoped>
.pdf-pagina + .pdf-pagina {
  border-top: 8px solid rgb(241 245 249);
}
@media print {
  .pdf-pagina + .pdf-pagina {
    border-top: 0;
  }
  .pdf-pagina {
    break-after: page;
    page-break-after: always;
  }
  .pdf-pagina:last-child {
    break-after: auto;
    page-break-after: auto;
  }
}
</style>
