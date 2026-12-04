import { addDays } from './calendar'
import { validEventDate } from './draft'
import { formatDayLong, formatMskLocal } from './format'

/**
 * Значения пикеров даты — строки МСК, как в черновике и формах: день `YYYY-MM-DD` (сервер
 * понимает как 23:59 этого дня) или день и время `YYYY-MM-DDTHH:MM`. Моменты API (ISO с поясом)
 * переводятся на входе и выходе `isoToMskLocal` / `mskLocalToIso`.
 */

/** Чипы быстрого выбора времени в `DateTimeSheet`. */
export const TIME_PRESETS = ['10:00', '12:00', '18:00', '23:59'] as const

/** Время, которое подставляется, когда к дню добавляют время: так сервер и читает день без него. */
export const DAY_END = '23:59'

const EMPTY = 'не указано'

/** Разобрать значение: `{ day, time }` (`time` null — только день). Пусто или неразборчиво
 *  (строка от ИИ, 30 февраля, 24:00) — null. */
export function parseLocal(v: string | null | undefined): { day: string; time: string | null } | null {
  if (!v || !validEventDate(v)) return null
  const [day, time = null] = v.split('T')
  // `Date.parse` молча переносит 30 февраля на 2 марта — такой день в сетке не найти
  if (addDays(day, 0) !== day) return null
  return { day, time }
}

/** Собрать значение из дня и времени (`null` — только день). */
export function buildLocal(day: string, time: string | null): string {
  return time ? `${day}T${time}` : day
}

/** По-человечески: «15 ноя, 23:59», «15 ноя», «не указано»; неразборчивое — как есть. */
export function displayLocal(v: string | null | undefined): string {
  if (!v) return EMPTY
  return parseLocal(v) ? formatMskLocal(v) : v
}

/** День для имени кнопки сетки: «15 ноября». */
export function dayLabel(day: string): string {
  return formatDayLong(day).split(',')[0]
}

const clampPart = (s: string, max: number) => {
  const n = Number(s.replace(/\D/g, '').slice(0, 2) || '0')
  return String(Math.min(n, max)).padStart(2, '0')
}

/** Часы и минуты из полей «ЧЧ» и «ММ» → «ЧЧ:ММ»: только цифры, в пределах суток,
 *  с ведущим нулём (`clampTime('7', '5')` → «07:05»). */
export function clampTime(h: string, m: string): string {
  return `${clampPart(h, 23)}:${clampPart(m, 59)}`
}
