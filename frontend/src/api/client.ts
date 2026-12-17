import { isDemo, demoHeaders, checkSession } from '../demo/session'
import { sdk } from '../lib/sdk'
import createClient, { type Middleware } from 'openapi-fetch'
import { networkError } from './error'
import type { paths } from './schema'

/** initData: из Telegram; вне Telegram (разработка) — из VITE_DEV_INIT_DATA. */
export function getInitDataRaw(): string | undefined {
  if (!sdk) return undefined
  try {
    if (sdk.isTMA()) return sdk.retrieveRawInitData() ?? undefined
  } catch {
    // нет launch params — падаем на dev-значение
  }
  return import.meta.env.VITE_DEV_INIT_DATA || undefined
}

/** Заголовок авторизации API (`tma <initData>`); без initData — пусто. */
export function authHeaders(): Record<string, string> {
  if (isDemo) return demoHeaders()
  const initDataRaw = getInitDataRaw()
  return initDataRaw ? { Authorization: `tma ${initDataRaw}` } : {}
}

const auth: Middleware = {
  onRequest({ request }) {
    for (const [k, v] of Object.entries(authHeaders())) request.headers.set(k, v)
    return request
  },
}

const baseUrl = (): string => isDemo ? `${window.location.origin}/demo` : import.meta.env.VITE_API_URL ?? window.location.origin

/**
 * Запрос, который должен пережить закрытие Mini App: fetch с keepalive уходит синхронно,
 * без промежуточных await (middleware openapi-fetch асинхронны). `body` — JSON, если есть.
 */
export function fetchKeepalive(method: string, path: string, body?: unknown): Promise<Response> {
  const json = body !== undefined
  const result = globalThis.fetch(`${baseUrl()}${path}`, {
    method,
    keepalive: true,
    headers: { ...(json ? { 'Content-Type': 'application/json' } : {}), ...authHeaders() },
    body: json ? JSON.stringify(body) : undefined,
  })
  return isDemo ? result.then(checkSession) : result
}

/** Решение ревью, которое должно пережить закрытие Mini App. */
export function postReviewKeepalive(hackId: number, approve: boolean): Promise<Response> {
  return fetchKeepalive('POST', `/api/hackathons/${hackId}/review`, { approve })
}

/** Сбой fetch — `ApiError` вида `network`; отмена запроса (`AbortError`) — как есть. */
async function fetchOrNetworkError(request: Request): Promise<Response> {
  try {
    // fetch берём в момент запроса (иначе тесты с msw не подменят его)
    if (!isDemo) return await globalThis.fetch(request)
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(20_000)])
    return checkSession(await globalThis.fetch(request, { signal }))
  } catch (e) {
    if (e instanceof Error && e.name === 'AbortError') throw e
    if (request.signal.aborted) throw e
    throw networkError()
  }
}

export const api = createClient<paths>({ baseUrl: baseUrl(), fetch: fetchOrNetworkError })
api.use(auth)
