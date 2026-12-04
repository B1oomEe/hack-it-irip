import { expect, test } from 'vitest'
import type { CalHack } from './calendar'
import { daysBetween, eventDay, layoutWeek, monthRange, monthWeeks } from './calendar'
import { formatDayLong, formatMskTime } from './format'

const h = (id: number, starts_on: string | null, ends_on: string | null): CalHack => ({
  participation_id: id, hack_id: id, team_id: 1, title: `Хак ${id}`, status: 'participating',
  starts_on, ends_on, stages: [],
})

// неделя 2–8 ноября 2026 (пн–вс)
const WEEK = monthWeeks(2026, 11)[1]

test('month_weeks_start_on_monday_with_neighbour_tails', () => {
  const weeks = monthWeeks(2026, 11)
  expect(weeks).toHaveLength(6)
  expect(weeks[0][0]).toBe('2026-10-26')
  expect(weeks[0][6]).toBe('2026-11-01')
  expect(weeks[5][6]).toBe('2026-12-06')
  expect(weeks.every((w) => w.length === 7)).toBe(true)
  expect(monthRange(2026, 11)).toEqual({ start: '2026-10-26', end: '2026-12-06' })
  // февраль 2027 начинается в понедельник: без хвоста слева
  expect(monthWeeks(2027, 2)[0][0]).toBe('2027-02-01')
})

test('layout_week_cuts_and_lanes', () => {
  expect(WEEK[0]).toBe('2026-11-02')
  const long = h(1, '2026-11-03', '2026-11-21')
  const short = h(2, '2026-11-04', '2026-11-05')
  const { placed, hidden } = layoutWeek([short, long], WEEK)
  expect(hidden).toBe(0)
  expect(placed.find((p) => p.hack === long)).toMatchObject({ lane: 0, from: 1, to: 6, cutLeft: false, cutRight: true })
  expect(placed.find((p) => p.hack === short)).toMatchObject({ lane: 1, from: 2, to: 3, cutLeft: false, cutRight: false })

  // начался раньше недели: обрезан слева; однодневный без ends_on — по starts_on
  const before = h(3, '2026-10-30', '2026-11-03')
  const oneDay = h(4, '2026-11-06', null)
  const r = layoutWeek([before, oneDay, h(5, null, null), h(6, '2026-11-10', '2026-11-12')], WEEK)
  expect(r.placed).toHaveLength(2)
  expect(r.placed[0]).toMatchObject({ hack: before, lane: 0, from: 0, to: 1, cutLeft: true, cutRight: false })
  // свободная дорожка переиспользуется
  expect(r.placed[1]).toMatchObject({ hack: oneDay, lane: 0, from: 4, to: 4 })
})

test('layout_week_hides_over_max', () => {
  const hacks = [
    h(1, '2026-11-03', '2026-11-05'),
    h(2, '2026-11-03', '2026-11-06'),
    h(3, '2026-11-04', '2026-11-05'),
    h(4, '2026-11-05', '2026-11-07'),
  ]
  const { placed, hidden } = layoutWeek(hacks, WEEK)
  expect(placed).toHaveLength(3)
  expect(hidden).toBe(1)
  // сортировка по началу, затем по длине ↓
  expect(placed.map((p) => [p.hack.participation_id, p.lane])).toEqual([[2, 0], [1, 1], [3, 2]])
  expect(layoutWeek(hacks, WEEK, 4).hidden).toBe(0)
})

test('event_day_is_msk_day_not_utc', () => {
  expect(eventDay('2026-11-04T22:30:00Z')).toBe('2026-11-05')
  expect(eventDay('2026-11-04T20:59:00Z')).toBe('2026-11-04')
  expect(daysBetween('2026-11-20', '2026-12-10')).toBe(20)
  expect(daysBetween('2026-11-05', '2026-11-05')).toBe(0)
})

test('format_day_long_and_msk_time', () => {
  expect(formatDayLong('2026-11-05')).toBe('5 ноября, четверг')
  expect(formatDayLong('2026-11-01')).toBe('1 ноября, воскресенье')
  expect(formatDayLong('2027-03-08')).toBe('8 марта, понедельник')
  expect(formatMskTime('2026-11-05T15:00:00Z')).toBe('18:00')
  expect(formatMskTime('2026-11-04T22:30:00Z')).toBe('01:30')
})
