import { isDemo } from '../demo/session'
import type { components } from '../api/schema'

const MONTHS = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек']

const msk = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Moscow', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

/** «12 ноя, 23:59» по Москве. */
export function formatMsk(iso: string | null | undefined): string {
  if (!iso) return ''
  const parts = Object.fromEntries(msk.formatToParts(new Date(iso)).map((p) => [p.type, p.value]))
  return `${Number(parts.day)} ${MONTHS[Number(parts.month) - 1]}, ${parts.hour}:${parts.minute}`
}

/** Дата без времени («2026-11-01») → «1 ноя». */
export function formatDay(day: string | null | undefined): string {
  if (!day) return ''
  const [, m, d] = day.slice(0, 10).split('-').map(Number)
  return `${d} ${MONTHS[m - 1]}`
}

const MONTHS_GEN = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
]
const WEEKDAYS = ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота']

/** Дата без времени («2026-11-05») → «5 ноября, четверг». День недели — у самой даты, без пояса. */
export function formatDayLong(day: string): string {
  const [y, m, d] = day.slice(0, 10).split('-').map(Number)
  return `${d} ${MONTHS_GEN[m - 1]}, ${WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]}`
}

const MSK_TIME = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Moscow', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
/** Момент → время по Москве, «18:00». */
export function formatMskTime(iso: string): string {
  return MSK_TIME.format(new Date(iso))
}

export function formatRange(a: string | null | undefined, b: string | null | undefined): string {
  if (a && b && a !== b) return `${formatDay(a)} – ${formatDay(b)}`
  return formatDay(a || b)
}

/** Значение datetime-local (московское время) → ISO с поясом. */
export function mskLocalToIso(local: string): string {
  return `${local}:00+03:00`
}

export const STATUS_LABEL: Record<string, string> = {
  considering: 'рассматриваем',
  proposed: 'предложен',
  participating: 'участвуем',
  declined: 'не участвуем',
  finished: 'завершён',
}

/** Тон чипа (спека §1.7): neutral — факт, strong — текущее активное, muted — прошлое и неактивное,
 *  deadline — только дедлайн, ai — метка «✦ ИИ». Сплошного красного чипа нет. */
export type ChipTone = 'neutral' | 'strong' | 'muted' | 'deadline' | 'ai'

type PartStatus = components['schemas']['PartStatus']

/** Тон чипа статуса участия: «участвуем» — strong, «завершён» и «не участвуем» — muted. */
export const STATUS_TONE: Record<PartStatus, ChipTone> = {
  considering: 'neutral',
  proposed: 'neutral',
  participating: 'strong',
  finished: 'muted',
  declined: 'muted',
}

export const FORMAT_LABEL: Record<string, string> = { online: 'онлайн', offline: 'офлайн', hybrid: 'гибрид' }

/** ISO → значение datetime-local по Москве (UTC+3, без перехода). */
export function isoToMskLocal(iso: string | null | undefined): string {
  if (!iso) return ''
  return new Date(new Date(iso).getTime() + 3 * 3600_000).toISOString().slice(0, 16)
}

const MSK_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit' })
/** Сегодняшняя дата по Москве, YYYY-MM-DD. */
export function mskTodayIso(now: Date = new Date()): string {
  return MSK_DAY.format(now)
}

/** Склонение по числу: plural(2, ['этап', 'этапа', 'этапов']) → «этапа». */
export function plural(n: number, [one, few, many]: [string, string, string]): string {
  const d = n % 10
  const dd = n % 100
  if (d === 1 && dd !== 11) return one
  if (d >= 2 && d <= 4 && (dd < 12 || dd > 14)) return few
  return many
}

/** «4 участника» — у команды: строки списка, экран команды, выбор команды в хаке. */
export function membersText(n: number): string {
  return `${n} ${plural(n, ['участник', 'участника', 'участников'])}`
}

/** Московская строка `YYYY-MM-DD` или `YYYY-MM-DDTHH:MM` → момент. Дата без времени — 23:59
 *  этого дня, а с dayStart — его начало (старт хака, начало этапа). */
export function mskLocalMoment(local: string, dayStart = false): Date {
  const v = local.length === 10 ? `${local}T${dayStart ? '00:00' : '23:59'}` : local.slice(0, 16)
  return new Date(mskLocalToIso(v))
}

/** Московская строка даты (с временем или без) → «10 ноя» или «10 ноя, 18:00». */
export function formatMskLocal(local: string): string {
  return local.length === 10 ? formatDay(local) : formatMsk(mskLocalToIso(local.slice(0, 16)))
}

const NOT_STARTED = 'не запустил бота — не получит напоминаний'

/** Подзаголовок участника в составе: «не запустил бота…» или «@username» — только если он не
 *  повторяет имя («katya_dev @katya_dev»). */
export function memberSubtitle(m: { display_name: string; username: string | null; has_started_bot: boolean }) {
  if (isDemo) return undefined
  if (!m.has_started_bot) return NOT_STARTED
  if (!m.username) return undefined
  const same = m.display_name.replace(/^@/, '').toLocaleLowerCase('ru') === m.username.toLocaleLowerCase('ru')
  return same ? undefined : `@${m.username}`
}

/** Адрес без схемы («github.com/team») — как https. */
export function withScheme(url: string): string {
  const s = url.trim()
  return /^[a-z][a-z\d+.-]*:/i.test(s) ? s : `https://${s}`
}
