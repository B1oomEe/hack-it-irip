import { retrieveLaunchParams, viewport } from '@telegram-apps/sdk-react'

const PHONES = new Set(['ios', 'android', 'android_x'])

/** Платформа клиента Telegram; без launch params — пустая строка (считаем десктопом). */
function platform(): string {
  try {
    return retrieveLaunchParams().tgWebAppPlatform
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
  try {
    if (!viewport.mount.isAvailable()) return
    await viewport.mount()
    viewport.bindCssVars.ifAvailable()
    if (PHONES.has(platform()) && viewport.requestFullscreen.isAvailable()) {
      if (!viewport.isFullscreen()) await viewport.requestFullscreen()
      return
    }
    viewport.expand.ifAvailable()
  } catch (e) {
    console.warn('Полноэкранный режим недоступен', e)
    try {
      viewport.expand.ifAvailable()
    } catch {
      /* viewport не смонтирован */
    }
  }
}
