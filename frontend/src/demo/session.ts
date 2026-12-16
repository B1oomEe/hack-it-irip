/** Режим документа фиксируется до импорта SDK и создания клиента API. */
export const isDemo = /^\/demo(?:\/|$)/.test(window.location.pathname)
export const demoStorage = (key: string) => isDemo ? `demo:${key}` : key

export type Profile = 'vera' | 'maxim'
export type Entry = {
  profile: Profile
  key: string
  part_id: number
  case_id: number
  expires_at: string
}

const STORAGE = 'demo:profile'
const END = 'demo:expired'
const RESET = 'demo:reset'
const BASE = '/demo/api'
const OFFLINE = 'Демо сейчас недоступно. Проверьте соединение и попробуйте ещё раз.'

// Только один вход на документ. При смене профиля будет новый документ и QueryClient:
// старые таймеры, keepalive и ответы не получат полномочия нового профиля.
let active: Entry | undefined

export function storedKey(): string | null {
  try { return sessionStorage.getItem(STORAGE) } catch { return null }
}

function remember(key: string | null) {
  try {
    if (key) sessionStorage.setItem(STORAGE, key)
    else sessionStorage.removeItem(STORAGE)
  } catch { /* при недоступном хранилище выбор повторится при F5 */ }
}

export function demoHeaders(): Record<string, string> {
  if (!active) throw new Error('Сначала выберите учебный профиль')
  return { 'X-Demo-Profile': active.key }
}

function expire() {
  active = undefined
  remember(null)
  window.dispatchEvent(new Event(END))
}

export function checkSession(response: Response) {
  if (active && response.status === 401) expire()
  return response
}

export function watchSession(entry: Entry, onEnd: () => void) {
  const timer = window.setTimeout(expire, Math.max(0, Date.parse(entry.expires_at) - Date.now()))
  const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(RESET) : null
  if (channel) channel.onmessage = expire
  const onShow = (e: PageTransitionEvent) => { if (e.persisted) window.location.reload() }
  window.addEventListener(END, onEnd)
  window.addEventListener('pageshow', onShow)
  return () => {
    window.clearTimeout(timer)
    window.removeEventListener(END, onEnd)
    window.removeEventListener('pageshow', onShow)
    channel?.close()
  }
}

export function chooseAgain() {
  remember(null)
  window.location.replace('/demo/')
}

async function request(path: string, key?: string, body?: object): Promise<Response> {
  let response: Response
  try {
    response = await fetch(BASE + path, {
      method: body ? 'POST' : 'GET',
      credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(20_000),
      headers: {
        ...(body && { 'Content-Type': 'application/json' }),
        ...(key && { 'X-Demo-Profile': key }),
      },
      body: body && JSON.stringify(body),
    })
  } catch { throw new Error(OFFLINE) }
  if (response.status === 429) throw new Error('Слишком много запусков. Повторите через минуту.')
  if (response.status === 401) {
    expire()
    throw new Error('Сессия демо завершена. Выберите профиль заново.')
  }
  if (!response.ok || (response.status !== 204 && !response.headers.get('content-type')?.includes('application/json'))) {
    throw new Error(OFFLINE)
  }
  return response
}

async function readEntry(response: Response): Promise<Entry> {
  const entry = await response.json().catch(() => null)
  if (!entry?.key || !['vera', 'maxim'].includes(entry.profile) || !Number.isInteger(entry.part_id)
    || !Number.isInteger(entry.case_id) || !Number.isFinite(Date.parse(entry.expires_at))) throw new Error(OFFLINE)
  return entry
}

export async function restore(key: string): Promise<Entry> {
  const entry = await readEntry(await request('/session', key))
  active = entry
  remember(entry.key)
  return entry
}

export function enter(profile: Profile) {
  const start = async () => {
    const entry = await readEntry(await request('/session', undefined, { profile }))
    // Убедиться, что браузер принял HttpOnly cookie, до монтирования экранов.
    return restore(entry.key)
  }
  // Две одновременно открытые чистые вкладки должны использовать одну cookie.
  return navigator.locks ? navigator.locks.request('demo:enter', start) : start()
}

export async function resetDemo() {
  await request('/reset', active?.key, { confirm: true })
  if (typeof BroadcastChannel !== 'undefined') {
    const channel = new BroadcastChannel(RESET)
    channel.postMessage(null)
    channel.close()
  }
  chooseAgain()
}
