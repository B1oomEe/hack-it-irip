import { sdk } from './lib/sdk'
import { initViewport } from './lib/viewport'

export type Scheme = 'light' | 'dark'

/** Hex-дубли --color-accent по схемам — для материалов WebGL (CSS-токены шейдер не читает). */
export const ACCENT_HEX: Record<Scheme, string> = { light: '#f24522', dark: '#fb5c39' }

const listeners = new Set<(s: Scheme) => void>()

export function getScheme(): Scheme {
  return document.documentElement.dataset.scheme === 'dark' ? 'dark' : 'light'
}

function applyScheme(scheme: Scheme): void {
  document.documentElement.dataset.scheme = scheme
  listeners.forEach((cb) => cb(scheme))
}

/** Подписка на смену схемы. Возвращает функцию отписки. */
export function onSchemeChange(cb: (s: Scheme) => void): () => void {
  listeners.add(cb)
  return () => {
    listeners.delete(cb)
  }
}

function initBrowserScheme(): void {
  // matchMedia нет (jsdom, старые WebView) — считаем схему светлой.
  if (typeof window.matchMedia !== 'function') {
    applyScheme('light')
    return
  }
  const read = (): Scheme => (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
  applyScheme(read())
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyScheme(read()))
}

function initTelegramScheme(): void {
  if (!sdk) return
  sdk.init()
  sdk.mountThemeParamsSync()
  sdk.mountMiniAppSync()
  applyScheme(sdk.miniApp.isDark() ? 'dark' : 'light')
  sdk.miniApp.isDark.sub((dark) => applyScheme(dark ? 'dark' : 'light'))

  try {
    if (sdk.swipeBehavior.mount.isAvailable()) {
      sdk.swipeBehavior.mount()
      sdk.swipeBehavior.disableVertical.ifAvailable()
    }
    if (sdk.backButton.mount.isAvailable()) sdk.backButton.mount()
  } catch (e) {
    console.warn('swipeBehavior/backButton недоступны', e)
  }
  void initViewport()
}

/** Выставляет data-scheme на <html>: из Telegram (miniApp.isDark) или из prefers-color-scheme. */
export function initTheme(): void {
  try {
    if (sdk?.isTMA()) {
      initTelegramScheme()
      return
    }
  } catch (e) {
    console.warn('Тема Telegram недоступна', e)
  }
  try {
    initBrowserScheme()
  } catch (e) {
    console.warn('prefers-color-scheme недоступен', e)
    applyScheme('light')
  }
}
