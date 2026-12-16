import { sdk } from './sdk'
import { useEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { getScheme, onSchemeChange } from '../theme'
import { isTopSheet, sheetsOpen } from './sheetStack'

/**
 * Hex-дубли токенов для SDK (oklch он не понимает).
 * scrim — --color-bg под --color-scrim при покое затемнения шторки (opacity 0.4, см. Sheet),
 * смешение в sRGB, как у браузера: bg·0.6 + scrim·0.4, по каналам с округлением.
 * bg — --color-bg в sRGB (OKLCH → sRGB, по каналам с округлением).
 *   light: bg = oklch(96.4% 0.004 262) = #f2f3f6 (242,243,246),
 *          scrim = oklch(16% 0.012 262) = #0a0d13 (10,13,19)
 *          → (149.2,151,155.2) = #95979b
 *   dark:  bg = oklch(12% 0.008 262) = #050608 (5,6,8), scrim = oklch(4% 0.005 262) = #000000
 *          → (3,3.6,4.8) = #030405
 * Старые значения (#f6f7f9/#98999d, #06070a/#040406) этой формулой воспроизводятся точно.
 */
export const TG_HEX = {
  light: { bg: '#f2f3f6', scrim: '#95979b' },
  dark: { bg: '#050608', scrim: '#030405' },
} as const

/** Шапка Telegram всегда цвета фона экрана, под открытой шторкой — затемнённого (спека §1.1):
 *  полоса «Дел» больше не заходит под статус-бар, своего цвета шапки у экранов нет. */
type Header = 'bg' | 'scrim'

const stack: { header: Header }[] = []

/**
 * Эффективный цвет шапки: открытая шторка ('scrim') главнее фона.
 * Порядок монтирования не важен: вложенный экран кладёт себя раньше родителя.
 */
export function currentHeader(): Header {
  return stack.some((e) => e.header === 'scrim') ? 'scrim' : 'bg'
}

/** Красит шапку, фон и нижнюю панель Telegram. Вне Telegram — no-op. */
export function applyChrome(): void {
  if (!sdk) return
  const s = getScheme()
  try {
    sdk.miniApp.setHeaderColor.ifAvailable(TG_HEX[s][currentHeader()])
    sdk.miniApp.setBackgroundColor.ifAvailable(TG_HEX[s].bg)
    sdk.miniApp.setBottomBarColor.ifAvailable(TG_HEX[s].bg)
  } catch (e) {
    console.warn('Цвета Telegram недоступны', e)
  }
}

// Одна подписка на смену схемы на всё приложение, сколько бы держателей её ни просили.
let holders = 0
let offScheme: (() => void) | null = null

function holdSchemeSync(): () => void {
  if (holders++ === 0) offScheme = onSchemeChange(applyChrome)
  let released = false
  return () => {
    if (released) return
    released = true
    if (--holders === 0) {
      offScheme?.()
      offScheme = null
    }
  }
}

/** Корень приложения: начальная раскраска и перекраска при смене схемы, даже без экранов с хуком. */
export function useSchemeChrome(): void {
  useEffect(() => {
    // дочерние эффекты уже положили свой цвет в стек
    applyChrome()
    return holdSchemeSync()
  }, [])
}

/** Экран объявляет цвет шапки; побеждает последний смонтированный, при размонтировании — предыдущий. */
export function useTelegramChrome(opts: { header: Header }): void {
  const { header } = opts
  useEffect(() => {
    const release = holdSchemeSync()
    const entry = { header }
    stack.push(entry)
    applyChrome()
    return () => {
      stack.splice(stack.indexOf(entry), 1)
      applyChrome()
      release()
    }
  }, [header])
}

/** Без истории (первый экран) «Назад» ведёт к родителю, иначе — на шаг назад. */
export function backTarget(locationKey: string, parentTo: string): -1 | string {
  return locationKey === 'default' ? parentTo : -1
}

/** Сколько смонтированных экранов сейчас держат кнопку показанной. */
let shownBy = 0

/**
 * Нативная кнопка «Назад»: null — скрыть (корневые вкладки).
 * Уходя, экран прячет кнопку, если её никто не подхватил: экран под шторкой
 * (Пул) остаётся смонтированным и свой эффект сам не перезапустит.
 * Telegram зовёт всех подписчиков разом: пока открыта шторка, срабатывает только обработчик
 * верхней (`sheet` — её id в `lib/sheetStack`), экран под ней и нижние шторки молчат.
 */
export function useBackButton(parentTo: string | null, onBack?: () => void, sheet?: string): void {
  const navigate = useNavigate()
  const { key } = useLocation()
  useEffect(() => {
    if (!sdk) return
    try {
      if (parentTo === null) {
        sdk.backButton.hide.ifAvailable()
        return
      }
      sdk.backButton.show.ifAvailable()
      const off = sdk.backButton.onClick.ifAvailable(() => {
        if (sheetsOpen() > 0 && (sheet === undefined || !isTopSheet(sheet))) return
        if (onBack) onBack()
        else {
          const to = backTarget(key, parentTo)
          if (typeof to === 'number') navigate(to)
          else navigate(to, { replace: true })
        }
      })
      // считаем только после подписки: бросил onClick — уборки не будет, и счётчик не должен расти
      shownBy++
      return () => {
        shownBy--
        try {
          if (off[0]) off[1]()
        } catch {
          /* кнопка уже размонтирована */
        }
        // прячем после коммита: при переходе экран→экран новый эффект успеет показать её снова, без мигания
        queueMicrotask(() => {
          if (shownBy > 0) return
          try {
            sdk.backButton.hide.ifAvailable()
          } catch {
            /* вне Telegram */
          }
        })
      }
    } catch (e) {
      console.warn('Кнопка «Назад» недоступна', e)
    }
  }, [parentTo, onBack, sheet, key, navigate])
}

/**
 * Подтверждение закрытия Mini App («Изменения могут не сохраниться»): включаем, пока
 * решение ждёт отправки. Компонент монтируется при первой надобности. Вне Telegram — no-op.
 */
export function setClosingConfirmation(on: boolean): void {
  if (!sdk) return
  try {
    if (!sdk.closingBehavior.isMounted()) sdk.closingBehavior.mount.ifAvailable()
    if (on) sdk.closingBehavior.enableConfirmation.ifAvailable()
    else sdk.closingBehavior.disableConfirmation.ifAvailable()
  } catch {
    /* вне Telegram или SDK не инициализирован */
  }
}

/** Открыт ли мини-апп внутри Telegram. Без мемо: окружение в тестах меняется между вызовами. */
export function isInTelegram(): boolean {
  try {
    return sdk?.isTMA() ?? false
  } catch {
    return false
  }
}

/** Закрыть мини-апп (экран «Сессия устарела»). Вне Telegram — no-op. */
export function closeMiniApp(): void {
  if (!sdk) return
  try {
    sdk.miniApp.close.ifAvailable()
  } catch {
    /* вне Telegram или SDK не инициализирован */
  }
}

/** Ссылка t.me — средствами Telegram (мини-апп закроется), иначе — обычным окном. */
export function openTgLink(url: string): void {
  if (!sdk) return
  try {
    if (sdk.openTelegramLink.ifAvailable(url)[0]) return
  } catch {
    /* не t.me, SDK не инициализирован — откроем окном */
  }
  window.open(url, '_blank', 'noopener,noreferrer')
}

/**
 * Мини-апп снова на экране: вкладка стала видимой (`visibilitychange`) или Telegram вернул
 * мини-апп из фона (`miniApp.isActive` → true; в WebView после выбора группы для бота
 * `visibilitychange` может не прийти). Колбэк — последний переданный, подписка одна.
 */
export function useOnReturn(onReturn: () => void): void {
  const cb = useRef(onReturn)
  useEffect(() => {
    cb.current = onReturn
  })
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'visible') cb.current()
    }
    document.addEventListener('visibilitychange', onVisibility)
    let offActive: (() => void) | undefined
    try {
      offActive = sdk?.miniApp.isActive.sub((now, prev) => {
        if (now && !prev) cb.current()
      })
    } catch {
      /* вне Telegram или SDK не инициализирован */
    }
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      offActive?.()
    }
  }, [])
}
