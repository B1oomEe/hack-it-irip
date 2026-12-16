import { demoStorage } from '../demo/session'
/**
 * Какая вкладка подсвечена. На корне — он сам; на детальном экране — та, откуда пришли
 * (последний корень, где был пользователь); при заходе по ссылке из бота — по карте маршрутов.
 */
export const ROOTS = ['/', '/teams', '/my', '/showcase', '/admin'] as const

const KEY = demoStorage('hk:tab')

// модульная копия: sessionStorage может быть недоступен (приватный режим, запрет)
let remembered: string | null = null

const isRoot = (p: string): boolean => (ROOTS as readonly string[]).includes(p)

/** Забыть запомненную вкладку — для тестов (test/setup.ts чистит после каждого). */
export function resetTabsForTest() {
  remembered = null
}

function stored(): string | null {
  try {
    const v = sessionStorage.getItem(KEY)
    return v && isRoot(v) ? v : null
  } catch {
    return null
  }
}

const under = (p: string, root: string) => p === root || p.startsWith(`${root}/`)

/** Корень раздела, к которому относится путь. */
export function rootOf(pathname: string): string {
  if (isRoot(pathname)) return pathname
  if (under(pathname, '/hackathons') || under(pathname, '/propose')) return '/'
  if (under(pathname, '/teams') || under(pathname, '/p')) return '/teams'
  if (under(pathname, '/showcase')) return '/showcase'
  if (under(pathname, '/my')) return '/my'
  if (under(pathname, '/admin')) return '/admin'
  return '/'
}

/** Запомнить корень, на котором стоит пользователь; детальные пути не запоминаются. */
export function rememberRoot(pathname: string) {
  if (!isRoot(pathname)) return
  remembered = pathname
  try {
    sessionStorage.setItem(KEY, pathname)
  } catch {
    /* без хранилища — хватит модульной копии */
  }
}

/** Активная вкладка для пути. */
export function activeTab(pathname: string): string {
  if (isRoot(pathname)) return pathname
  return remembered ?? stored() ?? rootOf(pathname)
}
