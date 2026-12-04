import type { components } from '../api/schema'
import { mskTodayIso } from './format'

export type CalView = components['schemas']['CalendarView']
export type CalHack = components['schemas']['CalendarHack']
export type CalEvent = components['schemas']['CalendarEvent']
export type CalTeam = components['schemas']['CalendarTeam']

export type PlacedBar = { hack: CalHack; lane: number; from: number; to: number; cutLeft: boolean; cutRight: boolean }

const DAY_MS = 86_400_000

/** Календарный день как полночь UTC: арифметика дней без поясов и перехода на летнее время. */
const utc = (day: string) => {
  const [y, m, d] = day.split('-').map(Number)
  return Date.UTC(y, m - 1, d)
}
const isoOf = (t: number) => {
  const d = new Date(t)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
}

/** День, сдвинутый на n дней. */
export function addDays(day: string, n: number): string {
  return isoOf(utc(day) + n * DAY_MS)
}

/** Сколько дней от a до b (b позже — положительное). */
export function daysBetween(a: string, b: string): number {
  return Math.round((utc(b) - utc(a)) / DAY_MS)
}

/** Недели месяца с понедельника, ISO-дни; первая и последняя — с хвостами соседних месяцев.
 *  `m` — номер месяца с 1 (как в `YYYY-MM`). */
export function monthWeeks(y: number, m: number): string[][] {
  const first = Date.UTC(y, m - 1, 1)
  const last = Date.UTC(y, m, 0)
  const start = first - ((new Date(first).getUTCDay() + 6) % 7) * DAY_MS
  const weeks: string[][] = []
  for (let t = start; t <= last; t += 7 * DAY_MS) {
    weeks.push(Array.from({ length: 7 }, (_, i) => isoOf(t + i * DAY_MS)))
  }
  return weeks
}

/** Первый и последний видимые дни сетки месяца — диапазон запроса календаря. */
export function monthRange(y: number, m: number): { start: string; end: string } {
  const weeks = monthWeeks(y, m)
  return { start: weeks[0][0], end: weeks[weeks.length - 1][6] }
}

/** День события по Москве: момент приходит в UTC, и `slice(0, 10)` дал бы не тот день после 21:00. */
export function eventDay(due_at: string): string {
  return mskTodayIso(new Date(due_at))
}

/** Даты хака или этапа: нет `ends_on` — однодневный по `starts_on` (и наоборот); нет дат — null. */
export function span(x: { starts_on: string | null; ends_on: string | null }): { s: string; e: string } | null {
  const s = x.starts_on ?? x.ends_on
  const e = x.ends_on ?? x.starts_on
  return s && e ? { s, e } : null
}

/** Идёт ли хак (этап) в этот день. */
export function runsOn(x: { starts_on: string | null; ends_on: string | null }, day: string): boolean {
  const r = span(x)
  return !!r && r.s <= day && day <= r.e
}

/** Плашки хаков в неделе: жадно по дорожкам — по началу, затем по длине ↓. Хак, которому не
 *  хватило `maxLanes` дорожек, не рисуется и считается в `hidden` («+N ещё»). */
export function layoutWeek(
  hacks: CalHack[],
  week: string[],
  maxLanes = 3,
): { placed: PlacedBar[]; hidden: number } {
  const lo = week[0]
  const hi = week[week.length - 1]
  const bars = hacks.flatMap((hack) => {
    const r = span(hack)
    if (!r || r.e < lo || r.s > hi) return []
    const from = r.s < lo ? 0 : daysBetween(lo, r.s)
    const to = r.e > hi ? week.length - 1 : daysBetween(lo, r.e)
    return [{ hack, from, to, cutLeft: r.s < lo, cutRight: r.e > hi }]
  })
  bars.sort((a, b) => a.from - b.from || b.to - b.from - (a.to - a.from))
  const lanes: number[] = [] // последний занятый день дорожки
  const placed: PlacedBar[] = []
  let hidden = 0
  for (const bar of bars) {
    let lane = lanes.findIndex((end) => end < bar.from)
    if (lane === -1 && lanes.length < maxLanes) lane = lanes.length
    if (lane === -1) {
      hidden++
      continue
    }
    lanes[lane] = bar.to
    placed.push({ ...bar, lane })
  }
  return { placed, hidden }
}

export const TEAM_COLORS = 8

/** CSS-переменные цвета команды (токены `--color-team-N` в index.css). */
export function teamColor(color: number): { fill: string; ink: string } {
  const i = ((color % TEAM_COLORS) + TEAM_COLORS) % TEAM_COLORS
  return { fill: `var(--color-team-${i})`, ink: `var(--color-team-${i}-ink)` }
}

/** Участие «решено»: плашка залита цветом команды; considering/proposed — обводка. */
export function isFilled(status: CalHack['status']): boolean {
  return status === 'participating' || status === 'finished'
}
