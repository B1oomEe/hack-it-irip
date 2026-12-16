import { isDemo } from '../demo/session'
import { type QueryKey, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api/client'
import { ApiError, ERROR_TEXT, kindOfStatus } from '../api/error'
import { useOnReturn } from './telegram'

export { ApiError, ERROR_TEXT } from '../api/error'
export type { ErrorKind } from '../api/error'

/** Текст ошибки от сервера: `detail` строкой или первая ошибка валидации FastAPI; иначе `fallback`. */
export function errorText(error: unknown, fallback: string): string {
  const detail = (error as { detail?: unknown } | null | undefined)?.detail
  if (typeof detail === 'string' && detail.trim()) return detail
  if (Array.isArray(detail)) {
    const msg = (detail[0] as { msg?: unknown } | undefined)?.msg
    if (typeof msg === 'string' && msg.trim()) return msg
  }
  return fallback
}

/**
 * Бросает `ApiError`, если ответ не 2xx: `message` — текст сервера, если он есть, иначе `message`
 * (как раньше — экраны с `error.message` не меняются); иначе возвращает данные.
 */
export function unwrap<T>(r: { data?: T; error?: unknown; response: Response }, message: string): T {
  if (!r.response.ok || r.error) {
    const { status } = r.response
    throw new ApiError(errorText(r.error, message), {
      status,
      detail: errorText(r.error, '') || null,
      kind: kindOfStatus(status),
    })
  }
  return r.data as T
}

const RU = /[а-яё]/i

/**
 * Текст ошибки для человека. Текст сервера — только русский и только там, где он про данные
 * (нет доступа, не нашли, конфликт, неверные данные) или про сбой внешнего источника (502);
 * иначе — общий текст вида. `Internal Server Error` и английский `detail` наружу не выходят.
 */
export function humanError(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.kind === 'network') return ERROR_TEXT.network
    const aboutData = e.kind === 'forbidden' || e.kind === 'notFound' || e.kind === 'conflict' || e.kind === 'invalid'
    if (e.detail && RU.test(e.detail) && (aboutData || e.status === 502)) return e.detail
    return e.kind === 'conflict' ? ERROR_TEXT.invalid : ERROR_TEXT[e.kind]
  }
  if (e instanceof Error && RU.test(e.message)) return e.message
  return ERROR_TEXT.server
}

/** Повторять запрос один раз и только при сбое сети или сервера; 4xx — сразу ошибка. */
export function shouldRetry(failureCount: number, e: unknown): boolean {
  return failureCount < 1 && e instanceof ApiError && (e.kind === 'network' || e.kind === 'server')
}

export const RETRY_DELAY_MS = 800

const SA_KEY = 'hk:sa'

/** Суперадмин ли по прошлому ответу `/me` — чтобы вкладка «Админка» не появлялась с задержкой. */
export function readSaCache(): boolean {
  if (isDemo) return false
  try {
    return localStorage.getItem(SA_KEY) === '1'
  } catch {
    return false
  }
}

function writeSaCache(isSuperadmin: boolean) {
  if (isDemo) return
  try {
    if (isSuperadmin) localStorage.setItem(SA_KEY, '1')
    else localStorage.removeItem(SA_KEY)
  } catch {
    /* без хранилища вкладка просто дождётся /me */
  }
}

export function useMe() {
  return useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      const me = unwrap(await api.GET('/api/me'), 'Не удалось загрузить профиль')
      writeSaCache(me.is_superadmin)
      return me
    },
    staleTime: 60_000,
  })
}

/**
 * Перезапросить данные, когда пользователь вернулся в мини-апп (`useOnReturn`): например,
 * команду после привязки чата в Telegram. Перезапрос по фокусу TanStack Query уже в пути —
 * не перебиваем его вторым запросом (`cancelRefetch: false`).
 */
export function useRefetchOnReturn(...keys: QueryKey[]): void {
  const qc = useQueryClient()
  useOnReturn(() => {
    for (const queryKey of keys) void qc.invalidateQueries({ queryKey }, { cancelRefetch: false })
  })
}
