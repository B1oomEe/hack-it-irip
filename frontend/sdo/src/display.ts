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
  // location — свободный текст. Не принимаем первое слово адреса или название
  // площадки за город. Уточнение «г.» может стоять и после страны/региона.
  const parts = location.split(/[,;\n]/).map(part => part.trim())
  const marked = /^(?:[Гг]\.|[Гг]ород\s)\s*([А-ЯЁ][а-яё-]+(?:[ -][А-ЯЁ][а-яё-]+)*)$/
  const cities = parts.map(part => marked.exec(part)?.[1]).filter(Boolean)
  if (!cities.length && /^(Москва|Санкт-Петербург)$/.test(parts[0])) cities.push(parts[0])
  const city = cities.length === 1 ? cities[0] : null
  return [formatLabel(format), city].filter(Boolean).join(', ')
}

export function venue(event: Summary) {
  return [formatLabel(event.format), event.location].filter(Boolean).join(' · ')
}
