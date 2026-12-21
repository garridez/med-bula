/** Freio de força bruta no login (SÓ TESTE). */
const API = process.env.API || 'http://127.0.0.1:3399'
const post = async (email: string, password: string) =>
  (await fetch(`${API}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) })).status
let falhas = 0
const ck = (n: string, ok: boolean, x = '') => { console.log((ok ? '  OK    ' : '  FALHA ') + n + (x ? ` -> ${x}` : '')); if (!ok) falhas++ }
async function main() {
  const certo = process.env.ADMIN_SENHA!, email = process.env.ADMIN_EMAIL!
  const st: number[] = []
  for (let i = 0; i < 8; i++) st.push(await post(email, 'senha-errada-' + i))
  ck('8 senhas erradas: 401', st.every((s) => s === 401), st.join(','))
  ck('a 9ª tentativa, mesmo com a senha certa: 429', (await post(email, certo)) === 429)
  ck('outro e-mail no mesmo IP continua entrando', (await post('ninguem@teste.local', 'qualquer-coisa')) === 401)
}
main().finally(() => { console.log(falhas ? 'FALHOU' : 'ok'); process.exit(falhas ? 1 : 0) })
