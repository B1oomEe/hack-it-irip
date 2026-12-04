import { formatCountdown, isHot, isOverdue, nearestFuture, regChip, snoozeTarget, splitCountdown, timeLeft } from './deadline'

const now = new Date('2026-10-30T12:00:00+03:00')
test('split_countdown', () => {
  expect(splitCountdown(((1 * 24 + 23) * 3600 + 41 * 60 + 5) * 1000)).toEqual({ days: 1, hms: '23:41:05' })
  expect(splitCountdown(-5)).toEqual({ days: 0, hms: '00:00:00' })
})
test.each([
  ['2026-10-31T12:00:00+03:00', '1 день'], ['2026-11-01T12:00:00+03:00', '2 дня'],
  ['2026-11-04T12:00:00+03:00', '5 дней'], ['2026-11-20T12:00:00+03:00', '21 день'],
  ['2026-10-30T17:30:00+03:00', '5 ч'], ['2026-10-30T12:40:00+03:00', '40 мин'],
  ['2026-10-30T12:00:20+03:00', '1 мин'],
])('time_left %s', (due, s) => expect(timeLeft(due, now)).toBe(s))
test('hot_under_48h_only', () => {
  expect(isHot('2026-11-01T11:59:00+03:00', now)).toBe(true)
  expect(isHot('2026-11-01T12:00:00+03:00', now)).toBe(false)
  expect(isHot('2026-10-30T11:00:00+03:00', now)).toBe(false)
})
test('overdue', () => expect(isOverdue('2026-10-30T11:59:59+03:00', now)).toBe(true))
test('nearest_future_skips_overdue_and_null', () => {
  const items = [
    { id: 1, due_at: '2026-10-29T10:00:00+03:00' }, { id: 2, due_at: null },
    { id: 3, due_at: '2026-11-03T12:00:00+03:00' }, { id: 4, due_at: '2026-11-01T23:59:00+03:00' },
  ]
  expect(nearestFuture(items, now)?.id).toBe(4)
  expect(nearestFuture(items, new Date('2026-11-02T00:00:00+03:00'))?.id).toBe(3)
  expect(nearestFuture([{ due_at: null }], now)).toBeNull()
})

const HOUR = 3600_000
const regNow = new Date('2026-11-01T12:00:00+03:00')
const after = (ms: number) => new Date(regNow.getTime() + ms).toISOString()
test('reg_chip_thresholds', () => {
  const chip = (dl: string | null, status = 'pool') => regChip({ status, registration_deadline: dl }, regNow)
  expect(chip(after((2 * 24 + 23) * HOUR))).toEqual({ text: 'закрывается скоро', tone: 'deadline' })
  expect(chip(after(3 * 24 * HOUR))).toEqual({ text: 'закрывается скоро', tone: 'deadline' })
  expect(chip(after((3 * 24 + 1) * HOUR))).toEqual({ text: 'регистрация до 4 ноя', tone: 'neutral' })
  expect(chip(null)).toEqual({ text: 'сроки не указаны', tone: 'muted' })
  expect(regChip({ status: 'pool' }, regNow)).toEqual({ text: 'сроки не указаны', tone: 'muted' })
  // архив важнее дедлайна, даже будущего
  expect(chip(after(10 * 24 * HOUR), 'archived')).toEqual({ text: 'в архиве', tone: 'muted' })
  expect(chip(null, 'archived')).toEqual({ text: 'в архиве', tone: 'muted' })
})
test('reg_chip_day_after_midnight_msk', () => {
  // 22:30 UTC — уже 01:30 следующего дня по Москве
  expect(regChip({ status: 'pool', registration_deadline: '2026-11-04T22:30:00Z' }, regNow)).toEqual({
    text: 'регистрация до 5 ноя',
    tone: 'neutral',
  })
})
test('reg_chip_soon_is_deadline_tone', () => {
  // и прошедший дедлайн, пока воркер не унёс хак в архив
  for (const ms of [HOUR, -HOUR]) {
    expect(regChip({ status: 'pool', registration_deadline: after(ms) }, regNow).tone).toBe('deadline')
  }
})
test('reg_chip_short_says_do_day', () => {
  const h = { status: 'pool', registration_deadline: '2026-11-09T20:59:00Z' }
  expect(regChip(h, regNow, true)).toEqual({ text: 'до 9 ноя', tone: 'neutral' })
  // по умолчанию — полный текст (шторка хака)
  expect(regChip(h, regNow).text).toBe('регистрация до 9 ноя')
  // короткий вид меняет только дату; прочие статусы те же
  expect(regChip({ status: 'pool', registration_deadline: null }, regNow, true).text).toBe('сроки не указаны')
  expect(regChip({ status: 'pool', registration_deadline: after(HOUR) }, regNow, true).text).toBe('закрывается скоро')
})

test('format_countdown_hides_zero_days', () => {
  expect(formatCountdown((2 * 86400 + 4 * 3600 + 15 * 60 + 15) * 1000)).toBe('2д 04:15:15')
  expect(formatCountdown((2 * 3600 + 15 * 60 + 15) * 1000)).toBe('02:15:15')
  expect(formatCountdown(-1)).toBe('00:00:00')
})

test('snooze_target_follows_backend_20h_msk', () => {
  // как actions.snooze: до 20:00 МСК — до вечера, с 20:00 — до утра
  expect(snoozeTarget(new Date('2026-10-30T19:59:00+03:00'))).toBe('evening')
  expect(snoozeTarget(new Date('2026-10-30T20:00:00+03:00'))).toBe('morning')
  expect(snoozeTarget(new Date('2026-10-30T23:30:00+03:00'))).toBe('morning')
  expect(snoozeTarget(new Date('2026-10-31T00:30:00+03:00'))).toBe('evening')
})
