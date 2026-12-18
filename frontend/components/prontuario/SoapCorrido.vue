<script setup lang="ts">
import { soapCorrido, type RegistroLegivel } from '~/utils/prontuario'
import type { Adendo } from '~/composables/useMedicalRecords'

/**
 * O registro lido como SOAP corrido: S, O, A, P na ordem, cada bloco extra
 * debaixo da sua letra, com o nome que tinha quando foi escrito.
 */
const props = defineProps<{
  registro: RegistroLegivel | null | undefined
  adendos?: Array<Pick<Adendo, 'id' | 'texto' | 'createdAt'> & { doctor?: { fullName: string } | null }> | null
  compacto?: boolean
}>()
const secoes = computed(() => soapCorrido(props.registro))
const quando = (iso: string) =>
  new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
</script>

<template>
  <div :class="compacto ? 'space-y-2 text-xs' : 'space-y-4 text-[14.5px]'">
    <p v-if="!secoes.length && !adendos?.length" class="text-slate-500 italic" :class="compacto ? 'text-[11px]' : 'text-sm'">Sem prontuário registrado.</p>
    <section v-for="s in secoes" :key="s.titulo">
      <h4 class="font-extrabold text-slate-900 flex items-center gap-2" :class="compacto ? 'text-[11px] mb-0.5' : 'text-[13px] mb-1'">
        <span v-if="s.letra" class="rounded-md bg-marinho-900 text-white font-extrabold flex items-center justify-center" :class="compacto ? 'w-4 h-4 text-[10px]' : 'w-5 h-5 text-[11px]'" aria-hidden="true">{{ s.letra }}</span>
        {{ s.titulo }}
      </h4>
      <div v-for="(item, i) in s.itens" :key="i" :class="compacto ? 'mb-1' : 'mb-1.5'">
        <p class="text-slate-800 whitespace-pre-wrap leading-relaxed"><span v-if="item.rotulo" class="font-bold text-slate-600">{{ item.rotulo }}: </span>{{ item.texto }}</p>
      </div>
    </section>
    <section v-if="adendos?.length" class="border-t border-slate-200" :class="compacto ? 'pt-2' : 'pt-3'">
      <h4 class="font-extrabold text-slate-900" :class="compacto ? 'text-[11px] mb-1' : 'text-[13px] mb-1.5'">Adendos</h4>
      <div v-for="a in adendos" :key="a.id" :class="compacto ? 'mb-1.5' : 'mb-2.5'">
        <p class="text-slate-600 font-semibold" :class="compacto ? 'text-[10.5px]' : 'text-[12.5px]'">{{ quando(a.createdAt) }}<template v-if="a.doctor?.fullName"> · {{ a.doctor.fullName }}</template></p>
        <p class="text-slate-800 whitespace-pre-wrap leading-relaxed">{{ a.texto }}</p>
      </div>
    </section>
  </div>
</template>
