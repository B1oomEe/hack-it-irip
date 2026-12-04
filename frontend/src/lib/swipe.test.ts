import { lockAxis, resolveSwipe, rubber } from './swipe'

test('lock_axis_waits_8px_then_picks_dominant', () => {
  expect(lockAxis(5, 3)).toBeNull()
  expect(lockAxis(4, 12)).toBe('y')
  expect(lockAxis(-12, 4)).toBe('x')
})
test('resolve_swipe_threshold_38_percent', () => {
  expect(resolveSwipe(0.38 * 300, 300)).toBe('done')
  expect(resolveSwipe(0.37 * 300, 300)).toBeNull()
  expect(resolveSwipe(-0.4 * 300, 300)).toBe('snooze')
})
test('rubber_resists_past_threshold', () => {
  expect(rubber(100, 300)).toBe(100)
  expect(rubber(214, 300)).toBeCloseTo(114 + 100 * 0.35)
  expect(rubber(-214, 300)).toBeCloseTo(-(114 + 100 * 0.35))
})
