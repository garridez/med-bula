<template>
  <div>
    <NuxtLayout>
      <NuxtPage />
    </NuxtLayout>
    <ClientOnly>
      <DialogosGlobais />
      <AtendimentoVigia />
    </ClientOnly>
  </div>
</template>
