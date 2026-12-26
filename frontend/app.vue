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
      <ContingenciaCofre />
    </ClientOnly>
  </div>
</template>
