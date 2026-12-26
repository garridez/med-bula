import { useAuthStore } from '~/stores/auth'
import { useContingencia } from '~/composables/useContingencia'

type FetchOptions = Parameters<typeof $fetch>[1]

export function useApi() {
  const auth = useAuthStore()
  const { apiBase } = useRuntimeConfig().public

  async function call<T = unknown>(path: string, opts: FetchOptions = {}): Promise<T> {
    const headers: Record<string, string> = {
      ...(opts?.headers as Record<string, string>),
    }
    if (auth.token) {
      headers.Authorization = `Bearer ${auth.token}`
    }
    const rede = (caminho: string) => $fetch<T>(`${apiBase}${caminho}`, { ...opts, headers }) as Promise<T>
    if (import.meta.server) return rede(path)
    // Sem servidor, o modo contingência responde com o que está neste computador.
    const metodo = String(opts?.method ?? 'GET').toUpperCase()
    return useContingencia().interceptar<T>(metodo, path, (opts as any)?.body, rede)
  }

  return {
    get: <T = unknown>(path: string, opts?: FetchOptions) =>
      call<T>(path, { ...opts, method: 'GET' }),
    post: <T = unknown>(path: string, body?: unknown, opts?: FetchOptions) =>
      call<T>(path, { ...opts, method: 'POST', body: body as any }),
    put: <T = unknown>(path: string, body?: unknown, opts?: FetchOptions) =>
      call<T>(path, { ...opts, method: 'PUT', body: body as any }),
    patch: <T = unknown>(path: string, body?: unknown, opts?: FetchOptions) =>
      call<T>(path, { ...opts, method: 'PATCH', body: body as any }),
    delete: <T = unknown>(path: string, opts?: FetchOptions) =>
      call<T>(path, { ...opts, method: 'DELETE' }),
  }
}
