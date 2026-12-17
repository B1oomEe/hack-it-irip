import { FORMAT_LABEL } from '../../src/lib/format'
import type { Detail, Summary } from './api'

const moscow = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Moscow', day: 'numeric', month: 'long', year: 'numeric',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

function dateParts(iso: string) {
  const parts = moscow.formatToParts(new Date(iso))
  const { day, month, year, hour, minute } = Object.fromEntries(parts.map(p => [p.type, p.value]))
  const dayMonth = `${day}\u00a0${month}`
  return { day, dayMonth, full: `${dayMonth} ${year}`, time: `${hour}:${minute}\u00a0МСК` }
}

export function period({ starts_on: start, ends_on: end }: Pick<Summary, 'starts_on' | 'ends_on'>) {
  if (!start) return end ? `Окончание: ${dateParts(end).full}` : 'Даты не указаны'
  const from = dateParts(start)
  if (!end) return `Начало: ${from.full}`
  if (start === end) return from.full
  const to = dateParts(end)
  if (start.slice(0, 7) === end.slice(0, 7)) return `${from.day}–${to.full}`
  const sameYear = start.slice(0, 4) === end.slice(0, 4)
  return `${sameYear ? from.dayMonth : from.full} – ${to.full}`
}

export function deadline(iso: Summary['registration_deadline']) {
  if (!iso) return null
  const { full, time } = dateParts(iso)
  return iso.length === 10 ? full : `${full}, ${time}`
}

export function stagePeriod(stage: Detail['stages'][number], due: string | null) {
  if (due && !stage.starts_on && !stage.ends_on && /^регистрация$/i.test(stage.title.trim())) {
    return `до ${due}`
  }
  return period(stage)
}

function formatLabel(format: Summary['format']) {
  if (!format) return 'Формат не указан'
  const label = FORMAT_LABEL[format]
  return label[0].toUpperCase() + label.slice(1)
}

export function listVenue({ format, location }: Pick<Summary, 'format' | 'location'>) {
  // В location может быть и название площадки. Без явного «г.» не принимаем
  // произвольное первое слово за город.
  const first = location.split(/[,;\n]/, 1)[0].trim()
  const city = /^(?:[Гг]\.|[Гг]ород\s)\s*([А-ЯЁ][а-яё-]+(?:[ -][А-ЯЁ][а-яё-]+)*)$/.exec(first)?.[1]
    ?? (/^(Москва|Санкт-Петербург)$/.test(first) ? first : null)
  return [formatLabel(format), city].filter(Boolean).join(', ')
}

export function venue(event: Summary) {
  return [formatLabel(event.format), event.location].filter(Boolean).join(' · ')
}
