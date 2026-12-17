import { FORMAT_LABEL, formatDay, isoToMskLocal } from '../../src/lib/format'
import type { Summary } from './api'

function day(date: string) {
  return `${formatDay(date)} ${date.slice(0, 4)}`
}

export function period({ starts_on: start, ends_on: end }: Pick<Summary, 'starts_on' | 'ends_on'>) {
  if (start && end) return start === end ? day(start) : `${day(start)} – ${day(end)}`
  if (start) return `Начало: ${day(start)}`
  if (end) return `Окончание: ${day(end)}`
  return 'Даты не указаны'
}

export function venue(event: Summary) {
  return [event.format && FORMAT_LABEL[event.format], event.location].filter(Boolean).join(' · ') || 'Формат не указан'
}

export function deadline(event: Summary) {
  if (!event.registration_deadline) return 'Срок регистрации не указан'
  const [date, time] = isoToMskLocal(event.registration_deadline).split('T')
  return `Регистрация до ${day(date)}, ${time} МСК`
}
