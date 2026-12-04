import { useEffect, useState } from 'react'
import { formatDay, mskTodayIso } from './format'
import type { ChipTone } from './format'

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

const pad = (n: number) => String(n).padStart(2, '0')

export function splitCountdown(ms: number): { days: number; hms: string } {
  if (ms <= 0) return { days: 0, hms: '00:00:00' }
  const total = Math.floor(ms / 1000)
  const days = Math.floor(total / 86400)
  const rest = total % 86400
  return {
    days,
    hms: `${pad(Math.floor(rest / 3600))}:${pad(Math.floor((rest % 3600) / 60))}:${pad(rest % 60)}`,
  }
}

/** Отсчёт полосы: «2д 04:15:15»; меньше суток — «02:15:15», без «0д». */
export function formatCountdown(ms: number): string {
  const { days, hms } = splitCountdown(ms)
  return days > 0 ? `${days}д ${hms}` : hms
}

/** Докуда отложит `snooze` (как в `domain/actions.py`): до 20:00 МСК — до вечера, после — до утра.
 *  Москва без перехода на летнее время — сдвиг всегда +3 ч. */
export function snoozeTarget(now: Date): 'evening' | 'morning' {
  return (now.getUTCHours() + 3) % 24 < 20 ? 'evening' : 'morning'
}

function dayWord(n: number): string {
  if (n % 10 === 1 && n % 100 !== 11) return 'день'
  if (n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14)) return 'дня'
  return 'дней'
}

export function timeLeft(dueIso: string, now: Date): string {
  const diff = new Date(dueIso).getTime() - now.getTime()
  if (diff >= DAY) {
    const d = Math.floor(diff / DAY)
    return `${d} ${dayWord(d)}`
  }
  if (diff >= HOUR) return `${Math.floor(diff / HOUR)} ч`
  return `${Math.max(1, Math.floor(diff / MIN))} мин`
}

export function isOverdue(dueIso: string, now: Date): boolean {
  return new Date(dueIso).getTime() <= now.getTime()
}

export function isHot(dueIso: string, now: Date): boolean {
  const diff = new Date(dueIso).getTime() - now.getTime()
  return diff > 0 && diff < 2 * DAY
}

/** Текущий момент для render, обновляется раз в `everyMs` (чипы сроков не застывают в открытом Пуле). */
export function useNow(everyMs = 60_000): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), everyMs)
    return () => window.clearInterval(t)
  }, [everyMs])
  return now
}

/** Порог «закрывается скоро» для дедлайна регистрации хака. */
export const CLOSING_SOON_DAYS = 3

export type RegChip = { text: string; tone: Extract<ChipTone, 'deadline' | 'neutral' | 'muted'> }

/** Статус регистрации хака для чипа: архив важнее дедлайна; без дедлайна — «сроки не указаны».
 *  Дедлайн ≤ 3 дней — «закрывается скоро» (и прошедший, пока воркер не унёс хак в архив).
 *  `short` — для карточки Пула: «до 9 ноя» вместо «регистрация до 9 ноя». */
export function regChip(
  h: { status: string; registration_deadline?: string | null },
  now: Date,
  short = false,
): RegChip {
  if (h.status === 'archived') return { text: 'в архиве', tone: 'muted' }
  if (!h.registration_deadline) return { text: 'сроки не указаны', tone: 'muted' }
  const due = new Date(h.registration_deadline)
  if (due.getTime() - now.getTime() <= CLOSING_SOON_DAYS * DAY) return { text: 'закрывается скоро', tone: 'deadline' }
  const day = formatDay(mskTodayIso(due))
  return { text: short ? `до ${day}` : `регистрация до ${day}`, tone: 'neutral' }
}

export function nearestFuture<T extends { due_at: string | null }>(items: T[], now: Date): T | null {
  let best: T | null = null
  let bestMs = Infinity
  for (const it of items) {
    if (!it.due_at) continue
    const ms = new Date(it.due_at).getTime()
    if (ms > now.getTime() && ms < bestMs) {
      best = it
      bestMs = ms
    }
  }
  return best
}
