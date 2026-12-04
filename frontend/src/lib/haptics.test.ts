const { impact, notify, select } = vi.hoisted(() => {
  const mk = () => Object.assign(vi.fn(), { ifAvailable: vi.fn() })
  return { impact: mk(), notify: mk(), select: mk() }
})
vi.mock('@telegram-apps/sdk-react', () => ({
  hapticFeedback: { impactOccurred: impact, notificationOccurred: notify, selectionChanged: select },
}))
import { haptic, HAPTIC_DEDUP_MS, resetHapticsForTest } from './haptics'

beforeEach(() => {
  vi.clearAllMocks()
  // дедуп помнит последний импульс: без сброса соседние тесты попадут в одно окно 80 мс
  resetHapticsForTest()
})

test.each([
  ['tap', impact, 'light'], ['snooze', impact, 'medium'], ['settle', impact, 'soft'],
  ['undo', impact, 'rigid'], ['release', impact, 'soft'],
  ['success', notify, 'success'], ['error', notify, 'error'],
] as const)('haptic_%s', (name, fn, arg) => {
  haptic[name]()
  expect(fn.ifAvailable).toHaveBeenCalledWith(arg)
})

test('haptic_tick_is_selection', () => {
  haptic.tick()
  expect(select.ifAvailable).toHaveBeenCalledWith()
})

test('haptic_never_throws', () => {
  impact.ifAvailable.mockImplementationOnce(() => { throw new Error('no sdk') })
  expect(() => haptic.tap()).not.toThrow()
})

test('haptic_dedup_within_80ms', () => {
  vi.useFakeTimers({ toFake: ['performance'] })
  try {
    expect(HAPTIC_DEDUP_MS).toBe(80)
    haptic.tap()
    haptic.tap()
    expect(impact.ifAvailable).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(100)
    haptic.tap()
    expect(impact.ifAvailable).toHaveBeenCalledTimes(2)
  } finally {
    vi.useRealTimers()
  }
})

test('haptic_dedup_compares_only_with_last_impulse', () => {
  vi.useFakeTimers({ toFake: ['performance'] })
  try {
    // другой импульс между двумя одинаковыми — все три уходят: это не повтор
    haptic.tap()
    haptic.tick()
    haptic.tap()
    expect(impact.ifAvailable).toHaveBeenCalledTimes(2)
    expect(select.ifAvailable).toHaveBeenCalledOnce()
    // тот же вид, другой стиль — тоже не повтор
    haptic.snooze()
    expect(impact.ifAvailable).toHaveBeenLastCalledWith('medium')
    // settle и release — один и тот же мягкий импульс
    haptic.settle()
    haptic.release()
    expect(impact.ifAvailable).toHaveBeenCalledTimes(4)
  } finally {
    vi.useRealTimers()
  }
})

test('haptic_warn_uses_warning_notification', () => {
  haptic.warn()
  expect(notify.ifAvailable).toHaveBeenCalledWith('warning')
})
