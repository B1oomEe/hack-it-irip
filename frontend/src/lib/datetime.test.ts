import { expect, test } from 'vitest'
import { TIME_PRESETS, buildLocal, clampTime, dayLabel, displayLocal, parseLocal } from './datetime'

test('datetime_display_human', () => {
  expect(displayLocal('2026-11-15T23:59')).toBe('15 ноя, 23:59')
  expect(displayLocal('2026-11-15')).toBe('15 ноя')
  expect(displayLocal('2026-11-05T09:30')).toBe('5 ноя, 09:30')
  expect(displayLocal('')).toBe('не указано')
  expect(displayLocal(null)).toBe('не указано')
  expect(displayLocal(undefined)).toBe('не указано')
  // неразборчивая строка от ИИ — как есть, не «Invalid Date»
  expect(displayLocal('середина ноября')).toBe('середина ноября')
  expect(displayLocal('2026-13-40')).toBe('2026-13-40')
  expect(displayLocal('2026-11-15T25:00')).toBe('2026-11-15T25:00')
  expect(dayLabel('2026-11-15')).toBe('15 ноября')
  expect(dayLabel('2026-10-26')).toBe('26 октября')
})

test('datetime_build_and_parse_roundtrip', () => {
  expect(parseLocal('2026-11-15T23:59')).toEqual({ day: '2026-11-15', time: '23:59' })
  expect(parseLocal('2026-11-15')).toEqual({ day: '2026-11-15', time: null })
  for (const bad of ['', null, undefined, 'завтра', '2026-02-30', '2026-11-15T24:00', '2026-11-15T10:60', '15.11.2026']) {
    expect(parseLocal(bad)).toBeNull()
  }
  expect(buildLocal('2026-11-15', '23:59')).toBe('2026-11-15T23:59')
  expect(buildLocal('2026-11-15', null)).toBe('2026-11-15')
  for (const v of ['2026-11-15T23:59', '2026-11-15', '2026-01-01T00:00']) {
    const p = parseLocal(v)
    expect(p).not.toBeNull()
    expect(buildLocal(p!.day, p!.time)).toBe(v)
  }
  expect(TIME_PRESETS).toEqual(['10:00', '12:00', '18:00', '23:59'])
})

test('datetime_clamp_time', () => {
  expect(clampTime('7', '5')).toBe('07:05')
  expect(clampTime('23', '59')).toBe('23:59')
  expect(clampTime('', '')).toBe('00:00')
  expect(clampTime('29', '75')).toBe('23:59')
  expect(clampTime('1a', 'x3')).toBe('01:03')
})
