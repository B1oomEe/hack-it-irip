/**
 * Ошибка запроса к API. Живёт отдельно от `lib/api.ts`: её бросает и обёртка `fetch`
 * клиента (сбой сети), а `lib/api.ts` сам импортирует клиент — без цикла импортов.
 * Экраны берут её из `lib/api.ts` (там реэкспорт).
 */

export type ErrorKind = 'network' | 'auth' | 'forbidden' | 'notFound' | 'conflict' | 'invalid' | 'server'

/** Тексты для человека по виду ошибки (спека §5). */
export const ERROR_TEXT = {
  network: 'Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.',
  server: 'Сервер не ответил. Попробуйте ещё раз через минуту.',
  notFound: 'Не нашли — возможно, это удалили или ссылка устарела.',
  forbidden: 'Нет доступа.',
  invalid: 'Не получилось. Проверьте данные и попробуйте ещё раз.',
  auth: 'Сессия устарела. Закройте мини-апп и откройте его снова из бота.',
} as const

export class ApiError extends Error {
  /** HTTP-статус; 0 — ответа не было (сеть). */
  readonly status: number
  /** Текст сервера (`detail` или первая ошибка валидации), как пришёл; нет — null. */
  readonly detail: string | null
  readonly kind: ErrorKind

  constructor(message: string, opts: { status: number; detail: string | null; kind: ErrorKind }) {
    super(message)
    this.name = 'ApiError'
    this.status = opts.status
    this.detail = opts.detail
    this.kind = opts.kind
  }
}

/** Вид ошибки по статусу: базовый `DomainError` бэкенда — 400 с русским `detail`, прочие 4xx — тоже `invalid`. */
export function kindOfStatus(status: number): ErrorKind {
  if (status === 401) return 'auth'
  if (status === 403) return 'forbidden'
  if (status === 404) return 'notFound'
  if (status === 409) return 'conflict'
  if (status >= 400 && status < 500) return 'invalid'
  return 'server'
}

/** Сбой самого `fetch` (нет сети, CORS, обрыв) — `ApiError` вида `network`. */
export function networkError(): ApiError {
  return new ApiError(ERROR_TEXT.network, { status: 0, detail: null, kind: 'network' })
}
