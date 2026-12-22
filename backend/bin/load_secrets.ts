/*
|--------------------------------------------------------------------------
| Segredos do AWS Secrets Manager -> variáveis de ambiente
|--------------------------------------------------------------------------
| Roda no docker-entrypoint.sh ANTES de qualquer `node ace` (por isso é um
| script solto, sem Adonis: o Adonis nem sobe sem APP_KEY e DB_USER).
|
| Lê SECRETS_MANAGER_MAP e imprime linhas `export NOME='valor'` no stdout,
| que o entrypoint aplica com eval. Nenhum valor vai para log: no stderr
| saem só os NOMES.
|
|   SECRETS_MANAGER_MAP="APP_KEY=med-bula/app-key#value,
|                        DB_USER=med-bula/aurora-master#username,
|                        DB_PASSWORD=med-bula/aurora-master#password,
|                        ?VIDAAS_CLIENT_SECRET=med-bula/vidaas#client_secret"
|
|   VAR=segredo#chave   o segredo é um JSON; pega a chave indicada
|   VAR=segredo         o segredo é texto puro
|   ?VAR=...            opcional: se o segredo ou a chave não existir, segue
|
| Regras:
|  - Variável que já chegou preenchida pelo ambiente (painel do Coolify)
|    NÃO é sobrescrita.
|  - Item obrigatório que falha derruba o boot (exit 1): melhor não subir
|    do que subir sem a senha do banco.
|  - Credencial: papel (IAM role) da instância EC2. Sem chave de acesso.
|  - Exporta também SECRETS_ORIGEM ("VAR:painel,VAR:segredo,VAR:ausente:motivo"),
|    só com nomes, para a tela /admin/integridade dizer de onde veio cada valor.
|--------------------------------------------------------------------------
*/
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager'

type Item = { envVar: string; secretId: string; jsonKey: string | null; optional: boolean }

function parseMap(raw: string): Item[] {
  return raw
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      const optional = entry.startsWith('?')
      const body = optional ? entry.slice(1) : entry
      const eq = body.indexOf('=')
      if (eq < 1) throw new Error(`item inválido em SECRETS_MANAGER_MAP: "${entry}"`)

      const envVar = body.slice(0, eq).trim()
      const ref = body.slice(eq + 1).trim()
      if (!/^[A-Z_][A-Z0-9_]*$/.test(envVar)) throw new Error(`nome de variável inválido: "${envVar}"`)
      if (!ref) throw new Error(`segredo vazio para ${envVar}`)

      const hash = ref.indexOf('#')
      return {
        envVar,
        secretId: hash === -1 ? ref : ref.slice(0, hash),
        jsonKey: hash === -1 ? null : ref.slice(hash + 1),
        optional,
      }
    })
}

/** Aspas simples de shell: o único caractere especial é a própria aspa. */
function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

async function main() {
  const raw = process.env.SECRETS_MANAGER_MAP ?? ''
  const items = parseMap(raw)
  if (items.length === 0) return

  const region = process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION
  if (!region) throw new Error('defina AWS_REGION para ler o Secrets Manager')

  const client = new SecretsManagerClient({ region })
  const cache = new Map<string, Promise<string>>()
  const fetchSecret = (id: string) => {
    if (!cache.has(id)) {
      cache.set(
        id,
        client.send(new GetSecretValueCommand({ SecretId: id })).then((res) => {
          if (typeof res.SecretString !== 'string') throw new Error('segredo sem SecretString')
          return res.SecretString
        })
      )
    }
    return cache.get(id)!
  }

  const lines: string[] = []
  const falhas: string[] = []
  // Só nomes e motivo curto: nenhum valor.
  const origens: string[] = []
  const motivoCurto = (e: any) =>
    String(e?.name && e.name !== 'Error' ? e.name : /ausente ou vazia/.test(String(e?.message)) ? 'chave' : 'erro')
      .replace(/[^A-Za-z0-9_.-]/g, '')
      .slice(0, 40) || 'erro'

  for (const item of items) {
    const origem = item.jsonKey ? `${item.secretId}#${item.jsonKey}` : item.secretId

    if (process.env[item.envVar]) {
      console.error(`   = ${item.envVar}: já definido no ambiente, mantido`)
      origens.push(`${item.envVar}:painel`)
      continue
    }

    try {
      const secret = await fetchSecret(item.secretId)
      let value: unknown = secret
      if (item.jsonKey) {
        value = (JSON.parse(secret) as Record<string, unknown>)[item.jsonKey]
        if (value === undefined || value === null || value === '') {
          throw new Error(`chave "${item.jsonKey}" ausente ou vazia`)
        }
      }
      const text = String(value)
      if (/[\r\n\0]/.test(text)) throw new Error('valor com quebra de linha')

      lines.push(`export ${item.envVar}=${shellQuote(text)}`)
      origens.push(`${item.envVar}:segredo`)
      console.error(`   ✓ ${item.envVar} <- ${origem}`)
    } catch (error: any) {
      const motivo = `${error?.name ?? 'Erro'}: ${error?.message ?? error}`
      if (item.optional) {
        origens.push(`${item.envVar}:ausente:${motivoCurto(error)}`)
        console.error(`   - ${item.envVar}: opcional, não carregado (${motivo})`)
      } else {
        falhas.push(`${item.envVar} <- ${origem} (${motivo})`)
      }
    }
  }

  if (falhas.length > 0) {
    for (const f of falhas) console.error(`   ✗ ${f}`)
    throw new Error(
      'segredo obrigatório não carregado. Confira o nome do segredo, a região e se o papel ' +
        'da instância tem secretsmanager:GetSecretValue (e hop limit 2 no metadata da EC2).'
    )
  }

  lines.push(`export SECRETS_ORIGEM=${shellQuote(origens.join(','))}`)
  process.stdout.write(lines.join('\n') + '\n')
}

main().catch((error) => {
  console.error(`❌ load_secrets: ${error?.message ?? error}`)
  process.exit(1)
})
