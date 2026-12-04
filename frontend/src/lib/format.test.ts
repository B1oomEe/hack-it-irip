import { expect, test } from 'vitest'
import { STATUS_TONE, formatMskLocal, mskLocalMoment, mskTodayIso, plural } from './format'

test('msk_today_rolls_over_at_msk_midnight', () => {
  expect(mskTodayIso(new Date('2026-10-30T22:30:00Z'))).toBe('2026-10-31')
  expect(mskTodayIso(new Date('2026-10-30T20:59:00Z'))).toBe('2026-10-30')
})

test('plural_and_msk_local', () => {
  expect([1, 2, 5, 11, 22].map((n) => plural(n, ['этап', 'этапа', 'этапов']))).toEqual(['этап', 'этапа', 'этапов', 'этапов', 'этапа'])
  expect(mskLocalMoment('2026-11-10').toISOString()).toBe('2026-11-10T20:59:00.000Z')
  expect(mskLocalMoment('2026-11-10', true).toISOString()).toBe('2026-11-09T21:00:00.000Z')
  expect(mskLocalMoment('2026-11-10T18:30').toISOString()).toBe('2026-11-10T15:30:00.000Z')
  expect(formatMskLocal('2026-11-10')).toBe('10 ноя')
  expect(formatMskLocal('2026-11-10T18:30')).toBe('10 ноя, 18:30')
})

test('status_tone_maps_statuses', () => {
  expect(STATUS_TONE).toEqual({
    considering: 'neutral',
    proposed: 'neutral',
    participating: 'strong',
    finished: 'muted',
    declined: 'muted',
  })
})
