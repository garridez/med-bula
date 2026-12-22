<template>
  <div>
    <NuxtLayout>
      <NuxtPage />
    </NuxtLayout>
    <ClientOnly>
      <DialogosGlobais />
      <AtendimentoVigia />
      <OfertasVigia />
      <AjudaPainel />
    </ClientOnly>
  </div>
</template>
