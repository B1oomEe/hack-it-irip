import type { ReactNode } from 'react'
import { backTarget } from './telegram'

test('back_target_without_history_goes_to_parent', () => {
  expect(backTarget('default', '/teams')).toBe('/teams')
})
test('back_target_with_history_goes_back', () => {
  expect(backTarget('abc123', '/teams')).toBe(-1)
})

import { act, render } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { vi } from 'vitest'
import { currentHeader, TG_HEX, useTelegramChrome } from './telegram'

const { setHeader, scheme, listeners, sdk } = vi.hoisted(() => ({
  sdk: { isTMA: vi.fn(() => false), close: vi.fn(() => [true]), openLink: vi.fn((): unknown[] => [true]) },
  setHeader: vi.fn(),
  scheme: { v: 'light' as 'light' | 'dark' },
  listeners: new Set<(s: 'light' | 'dark') => void>(),
}))
vi.mock('@telegram-apps/sdk-react', () => ({
  isTMA: sdk.isTMA,
  openTelegramLink: { ifAvailable: sdk.openLink },
  miniApp: {
    close: { ifAvailable: sdk.close },
    setHeaderColor: { ifAvailable: setHeader },
    setBackgroundColor: { ifAvailable: vi.fn() },
    setBottomBarColor: { ifAvailable: vi.fn() },
  },
  backButton: {},
}))
vi.mock('../theme', () => ({
  getScheme: () => scheme.v,
  onSchemeChange: (cb: (s: 'light' | 'dark') => void) => {
    listeners.add(cb)
    return () => listeners.delete(cb)
  },
}))

function Screen({ header, children }: { header: 'bg' | 'scrim'; children?: ReactNode }) {
  useTelegramChrome({ header })
  return <>{children}</>
}
const last = () => setHeader.mock.calls.at(-1)?.[0]

// Полосы «Дел» под статус-баром больше нет (спека §1.1): шапка — фон или затемнение под шторкой.
test('screen_header_is_bg', () => {
  const { unmount } = render(<MemoryRouter><Screen header="bg" /></MemoryRouter>)
  expect(currentHeader()).toBe('bg')
  expect(last()).toBe(TG_HEX.light.bg)
  unmount()
  expect(currentHeader()).toBe('bg')
})

// --- корень приложения держит одну подписку на смену схемы ---
import { useSchemeChrome } from './telegram'

function Root({ children }: { children?: ReactNode }) {
  useSchemeChrome()
  return <>{children}</>
}

test('scheme_change_reapplies_chrome_without_any_chrome_screen', () => {
  const { unmount } = render(<MemoryRouter><Root /></MemoryRouter>)
  expect(listeners.size).toBe(1)
  scheme.v = 'dark'
  act(() => listeners.forEach((cb) => cb('dark')))
  expect(currentHeader()).toBe('bg')
  expect(last()).toBe(TG_HEX.dark.bg)
  scheme.v = 'light'
  unmount()
  expect(listeners.size).toBe(0)
})

test('root_and_screen_share_one_scheme_subscriber', () => {
  const { unmount } = render(<MemoryRouter><Root><Screen header="bg" /></Root></MemoryRouter>)
  expect(listeners.size).toBe(1)
  unmount()
  expect(listeners.size).toBe(0)
})

// --- шторка: шапка цвета фона под затемнением ---

test('scrim_wins_over_bg_and_restores_on_close', () => {
  function Sheetish() {
    useTelegramChrome({ header: 'scrim' })
    return null
  }
  function Page({ open }: { open: boolean }) {
    return <Screen header="bg">{open && <Sheetish />}</Screen>
  }
  const { rerender, unmount } = render(<MemoryRouter><Page open /></MemoryRouter>)
  expect(currentHeader()).toBe('scrim')
  expect(last()).toBe(TG_HEX.light.scrim)
  rerender(<MemoryRouter><Page open={false} /></MemoryRouter>)
  expect(currentHeader()).toBe('bg')
  expect(last()).toBe(TG_HEX.light.bg)
  unmount()
})

// --- в Telegram ли мы, закрыть мини-апп, открыть ссылку Telegram ---
import { closeMiniApp, isInTelegram, openTgLink } from './telegram'

test('is_in_telegram_follows_isTMA_without_memo', () => {
  sdk.isTMA.mockReturnValueOnce(false)
  expect(isInTelegram()).toBe(false)
  sdk.isTMA.mockReturnValueOnce(true)
  expect(isInTelegram()).toBe(true)
})

test('is_in_telegram_false_when_isTMA_throws', () => {
  sdk.isTMA.mockImplementationOnce(() => {
    throw new Error('нет launch params')
  })
  expect(isInTelegram()).toBe(false)
})

test('close_mini_app_calls_sdk_and_survives_errors', () => {
  closeMiniApp()
  expect(sdk.close).toHaveBeenCalledTimes(1)
  sdk.close.mockImplementationOnce(() => {
    throw new Error('вне Telegram')
  })
  expect(() => closeMiniApp()).not.toThrow()
})

test('open_tg_link_uses_sdk_then_falls_back_to_window_open', () => {
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  openTgLink('https://t.me/hackit_bot?startgroup=bind-1')
  expect(sdk.openLink).toHaveBeenCalledWith('https://t.me/hackit_bot?startgroup=bind-1')
  expect(open).not.toHaveBeenCalled()
  // вне Telegram метод недоступен — обычное окно
  sdk.openLink.mockReturnValueOnce([false])
  openTgLink('https://t.me/x')
  expect(open).toHaveBeenCalledWith('https://t.me/x', '_blank', 'noopener,noreferrer')
  // SDK бросил (неверная ссылка, не инициализирован) — тоже окно
  sdk.openLink.mockImplementationOnce(() => {
    throw new Error('InvalidArguments')
  })
  openTgLink('https://t.me/y')
  expect(open).toHaveBeenLastCalledWith('https://t.me/y', '_blank', 'noopener,noreferrer')
  open.mockRestore()
})
