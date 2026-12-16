/**
 * Transição animada (View Transitions) só entre a landing (/) e o login.
 * O resto do app navega como sempre: a marca "voa" do cabeçalho da landing
 * para o topo do login (classe vt-marca nos dois lados, CSS em main.css).
 */
export default defineNuxtRouteMiddleware((to, from) => {
  const ponta = (caminho: string) => caminho === '/' || caminho === '/login'
  to.meta.viewTransition = to.path !== from.path && ponta(to.path) && ponta(from.path)
})
