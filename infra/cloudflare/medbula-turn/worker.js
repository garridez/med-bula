/**
 * medbula-turn: entrega credenciais de TURN da Cloudflare para a sala de
 * vídeo do med.bula (teleconsulta).
 *
 * O token da chave TURN mora só aqui (segredo TURN_KEY_API_TOKEN do Worker,
 * gravado pela API na criação; ninguém o viu). O navegador traz um tíquete de
 * 2 minutos que o backend do med.bula emitiu para uma sala aberta; o Worker
 * confere o tíquete no backend (uso único) e só então gera credenciais de
 * 4 horas, marcadas com a sala.
 *
 * Variáveis: MEDBULA_API (https://api-med.bula.com.br), ORIGENS (lista
 * separada por vírgula), TURN_KEY_ID. Segredo: TURN_KEY_API_TOKEN.
 * Fonte no repo: infra/cloudflare/medbula-turn/worker.js. Publicado pela API
 * da Cloudflare (ver infra/cloudflare/medbula-turn/README.md).
 */
const TTL = 4 * 3600

function resposta(corpo, status, cors) {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors },
  })
}

export default {
  async fetch(request, env) {
    const origens = String(env.ORIGENS || 'https://med.bula.com.br').split(',').map((o) => o.trim())
    const origem = request.headers.get('Origin') || ''
    const cors = {
      'Access-Control-Allow-Origin': origens.includes(origem) ? origem : origens[0],
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    }
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
    const url = new URL(request.url)
    if (url.pathname === '/saude') return resposta({ ok: true, turn: !!env.TURN_KEY_ID && !!env.TURN_KEY_API_TOKEN }, 200, cors)
    if (request.method !== 'POST' || url.pathname !== '/ice') return resposta({ erro: 'não encontrado' }, 404, cors)
    if (origem && !origens.includes(origem)) return resposta({ erro: 'origem não permitida' }, 403, cors)

    let tiquete = ''
    try {
      tiquete = String((await request.json()).tiquete || '')
    } catch {
      tiquete = ''
    }
    if (!/^[A-Za-z0-9_-]{30,40}$/.test(tiquete)) return resposta({ erro: 'tíquete inválido' }, 400, cors)

    const conf = await fetch(`${env.MEDBULA_API}/api/public/turn/conferir`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': 'medbula-turn' },
      body: JSON.stringify({ tiquete }),
    })
    if (!conf.ok) return resposta({ erro: 'tíquete recusado' }, 403, cors)
    const sala = await conf.json()

    const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl: TTL, customIdentifier: `sala-${sala.sala}-${sala.quem}` }),
    })
    if (!r.ok) return resposta({ erro: 'TURN indisponível' }, 502, cors)
    const d = await r.json()
    const lista = Array.isArray(d.iceServers) ? d.iceServers : [d.iceServers]
    // Navegadores recusam TURN na porta 53.
    const iceServers = lista
      .filter(Boolean)
      .map((s) => ({ ...s, urls: (Array.isArray(s.urls) ? s.urls : [s.urls]).filter((u) => !/:53(\?|$)/.test(u)) }))
    return resposta({ iceServers, ttl: TTL }, 200, cors)
  },
}
