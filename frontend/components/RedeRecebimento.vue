<script setup lang="ts">
import type { ModoRecebimento, Recebimento } from '~/composables/useRede'
import { resumoHorarios, situacaoRecebimento } from '~/utils/horarios'

/**
 * Cartão "Receber pedidos" do painel /rede: liga e desliga, o dia todo ou nos
 * meus horários. As faixas da semana ficam em /rede/horarios.
 */
const props = defineProps<{
  recebimento: Recebimento
  ocupado: boolean
  /** Antes da aprovação o cartão só deixa a preferência pronta. */
  ativo: boolean
}>()
const emit = defineEmits<{
  (e: 'alterar', body: { ligado?: boolean; modo?: ModoRecebimento }): void
  (e: 'pausar'): void
}>()

const situacao = computed(() => situacaoRecebimento(props.recebimento))
const resumo = computed(() => resumoHorarios(props.recebimento.horarios))
const temHorarios = computed(() => props.recebimento.horarios.length > 0)

function escolher(modo: ModoRecebimento) {
  if (modo === props.recebimento.modo) return
  // Sem faixas marcadas, "Nos meus horários" leva direto para marcar.
  if (modo === 'horarios' && !temHorarios.value) {
    navigateTo('/rede/horarios')
    return
  }
  emit('alterar', { modo })
}
</script>

<template>
  <section class="card p-5 sm:p-6 space-y-4" data-recebimento>
    <div class="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
      <div class="min-w-0 flex-1">
        <h2 class="text-lg font-extrabold text-marinho-900 flex items-center gap-2" data-recebimento-titulo>
          <span
            v-if="ativo"
            class="w-2.5 h-2.5 rounded-full shrink-0"
            :class="situacao.ok ? 'bg-emerald-500' : recebimento.motivo === 'em_consulta' ? 'bg-bula-500' : 'bg-slate-300'"
            aria-hidden="true"
          />
          {{ ativo ? situacao.titulo : 'Quando você quer receber pedidos' }}
        </h2>
        <p class="mt-1 text-[14px] leading-relaxed text-slate-600" data-recebimento-texto>
          {{ ativo ? situacao.texto : 'Assim que a sua participação for aprovada, os pedidos começam a chegar como você deixar aqui.' }}
        </p>
      </div>
      <label class="flex items-center gap-2.5 cursor-pointer select-none shrink-0">
        <span class="text-[13.5px] font-semibold text-slate-700">Receber pedidos</span>
        <button
          type="button"
          role="switch"
          :aria-checked="recebimento.ligado"
          aria-label="Receber pedidos"
          class="relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-60"
          :class="recebimento.ligado ? 'bg-emerald-600' : 'bg-slate-300'"
          :disabled="ocupado"
          data-recebimento-ligado
          @click="emit('alterar', { ligado: !recebimento.ligado })"
        >
          <span class="inline-block h-5 w-5 rounded-full bg-white shadow transition-transform" :class="recebimento.ligado ? 'translate-x-[22px]' : 'translate-x-0.5'" />
        </button>
      </label>
    </div>

    <div class="grid grid-cols-1 sm:grid-cols-2 gap-2" role="radiogroup" aria-label="Quando receber">
      <button
        v-for="op in [
          { modo: 'sempre' as const, titulo: 'O dia todo', texto: 'Qualquer hora, todos os dias.' },
          { modo: 'horarios' as const, titulo: 'Nos meus horários', texto: temHorarios ? resumo : 'Escolha os dias e as horas.' },
        ]"
        :key="op.modo"
        type="button"
        role="radio"
        :aria-checked="recebimento.modo === op.modo"
        class="text-left rounded-xl border p-3.5 transition-colors disabled:opacity-60"
        :class="recebimento.modo === op.modo ? 'border-bula-600 bg-bula-50/60 ring-1 ring-bula-600' : 'border-slate-200 hover:border-slate-300'"
        :disabled="ocupado"
        :data-recebimento-modo="op.modo"
        @click="escolher(op.modo)"
      >
        <span class="block text-[14.5px] font-bold text-slate-900">{{ op.titulo }}</span>
        <span class="block text-[13px] text-slate-600 mt-0.5 leading-snug">{{ op.texto }}</span>
      </button>
    </div>

    <div class="flex flex-wrap items-center justify-between gap-3">
      <NuxtLink to="/rede/horarios" class="btn-secondary h-10 inline-flex items-center" data-definir-horarios>Definir meus horários</NuxtLink>
      <button v-if="ativo" type="button" class="text-[13px] font-semibold text-slate-500 hover:text-slate-800" :disabled="ocupado" @click="emit('pausar')">
        Pausar participação
      </button>
    </div>
  </section>
</template>
