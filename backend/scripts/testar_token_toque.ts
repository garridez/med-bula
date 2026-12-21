/** Token: last_used_at gravado no máximo a cada 60 s, segredo conferido antes (SÓ TESTE). */
import pg from 'pg'
const API = process.env.API || 'http://127.0.0.1:3399'
const pool = new pg.Pool({ host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 5432), user: process.env.DB_USER || 'postgres', password: process.env.DB_PASSWORD || undefined, database: process.env.DB_DATABASE })
let falhas = 0
const ck = (n: string, ok: boolean, x = '') => { console.log((ok ? '  OK    ' : '  FALHA ') + n + (x ? ` -> ${x}` : '')); if (!ok) falhas++ }
const me = async (t: string) => (await fetch(`${API}/api/auth/me`, { headers: { Authorization: `Bearer ${t}`, Accept: 'application/json' } })).status
async function main() {
  const l = await (await fetch(`${API}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_SENHA }) })).json() as any
  const tok = l.token as string
  const id = Number((await pool.query('SELECT max(id) AS m FROM auth_access_tokens')).rows[0].m)
  ck('primeira chamada: 200', (await me(tok)) === 200)
  const t1 = (await pool.query('SELECT last_used_at FROM auth_access_tokens WHERE id = $1', [id])).rows[0].last_used_at
  for (let i = 0; i < 5; i++) await me(tok)
  const t2 = (await pool.query('SELECT last_used_at FROM auth_access_tokens WHERE id = $1', [id])).rows[0].last_used_at
  ck('5 chamadas seguidas não regravam last_used_at', String(t1) === String(t2) && !!t1, `${t1} ${t2}`)
  await pool.query(`UPDATE auth_access_tokens SET last_used_at = now() - interval '2 minutes' WHERE id = $1`, [id])
  await me(tok)
  const t3 = (await pool.query(`SELECT last_used_at > now() - interval '5 seconds' AS novo FROM auth_access_tokens WHERE id = $1`, [id])).rows[0].novo
  ck('passado 1 minuto, grava de novo', t3 === true)
  const errado = tok.slice(0, -4) + 'zzzz'
  await pool.query(`UPDATE auth_access_tokens SET last_used_at = now() - interval '2 minutes' WHERE id = $1`, [id])
  ck('segredo errado: 401', (await me(errado)) === 401)
  const t4 = (await pool.query(`SELECT last_used_at < now() - interval '1 minute' AS velho FROM auth_access_tokens WHERE id = $1`, [id])).rows[0].velho
  ck('segredo errado não grava nada', t4 === true)
  await fetch(`${API}/api/auth/logout`, { method: 'POST', headers: { Authorization: `Bearer ${tok}` } })
  ck('depois de sair, o token não vale', (await me(tok)) === 401)
}
main().catch((e) => { console.error(e); falhas++ }).finally(async () => { await pool.end(); console.log(falhas ? 'FALHOU' : 'ok'); process.exit(falhas ? 1 : 0) })
