vi.mock('@telegram-apps/sdk-react', () => ({ isTMA: () => false }))
import { getScheme, initTheme, onSchemeChange } from './theme'

function mockPrefersDark(dark: boolean) {
  const handlers: Array<() => void> = []
  vi.stubGlobal('matchMedia', (q: string) => ({
    matches: q.includes('dark') ? dark : false,
    media: q,
    addEventListener: (_: string, h: () => void) => handlers.push(h),
    removeEventListener: (_: string, h: () => void) => {
      const i = handlers.indexOf(h)
      if (i >= 0) handlers.splice(i, 1)
    },
  }))
  return handlers
}

test('outside_tma_scheme_follows_prefers_color_scheme', () => {
  mockPrefersDark(true)
  initTheme()
  expect(document.documentElement.dataset.scheme).toBe('dark')
  expect(getScheme()).toBe('dark')
})

test('outside_tma_light_by_default', () => {
  mockPrefersDark(false)
  initTheme()
  expect(document.documentElement.dataset.scheme).toBe('light')
})

test('outside_tma_without_matchmedia_is_light', () => {
  vi.stubGlobal('matchMedia', undefined)
  initTheme()
  expect(getScheme()).toBe('light')
})

test('on_scheme_change_unsubscribes', () => {
  const handlers = mockPrefersDark(false)
  initTheme()
  const cb = vi.fn()
  const off = onSchemeChange(cb)
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('dark'), media: q }))
  handlers.forEach((h) => h())
  expect(cb).toHaveBeenCalledWith('dark')
  expect(document.documentElement.dataset.scheme).toBe('dark')
  off()
  cb.mockClear()
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: !q.includes('dark'), media: q }))
  handlers.forEach((h) => h())
  expect(cb).not.toHaveBeenCalled()
})
