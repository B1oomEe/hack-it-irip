import { sdk } from './sdk'

const PHONES = new Set(['ios', 'android', 'android_x'])

/** Платформа клиента Telegram; без launch params — пустая строка (считаем десктопом). */
function platform(): string {
  if (!sdk) return ''
  try {
    return sdk.retrieveLaunchParams().tgWebAppPlatform
  } catch {
    return ''
  }
}

/**
 * Mini App на весь экран: на телефоне — fullscreen (кнопки Telegram рисуются поверх,
 * отступ под них — `--app-top` в index.css), на десктопе и в старых клиентах — на всю
 * высоту (`expand`). CSS-переменные отступов `--tg-viewport-*` — через bindCssVars.
 * Вне Telegram — no-op.
 */
export async function initViewport(): Promise<void> {
  if (!sdk) return
  try {
    if (!sdk.viewport.mount.isAvailable()) return
    await sdk.viewport.mount()
    sdk.viewport.bindCssVars.ifAvailable()
    if (PHONES.has(platform()) && sdk.viewport.requestFullscreen.isAvailable()) {
      if (!sdk.viewport.isFullscreen()) await sdk.viewport.requestFullscreen()
      return
    }
    sdk.viewport.expand.ifAvailable()
  } catch (e) {
    console.warn('Полноэкранный режим недоступен', e)
    try {
      sdk.viewport.expand.ifAvailable()
    } catch {
      /* viewport не смонтирован */
    }
  }
}
