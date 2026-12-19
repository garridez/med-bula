<template>
  <div>
    <NuxtLayout>
      <NuxtPage />
    </NuxtLayout>
    <ClientOnly>
      <DialogosGlobais />
      <AtendimentoVigia />
      <OfertasVigia />
    </ClientOnly>
  </div>
</template>
