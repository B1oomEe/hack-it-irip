import type { components } from '../api/schema'

export type Draft = components['schemas']['HackathonDraft']
export type StageD = components['schemas']['StageDraft']
export type EventD = components['schemas']['EventDraft']
export type CaseD = components['schemas']['CaseDraft']
export type LinkD = components['schemas']['LinkDraft']
type HackathonDetail = components['schemas']['HackathonDetail']

/** Даты черновика — строки МСК: `YYYY-MM-DD` (= 23:59) или `YYYY-MM-DDTHH:MM`. */
export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/
export const DAY_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/

export const MAIN_STAGE = 'Основной этап'

/** Пустой черновик для ручного ввода (источник — ссылка на анонс). */
export function emptyDraft(sourceUrl: string): Draft {
  return {
    title: '', organizer: '', description: '', format: null, location: '', website: sourceUrl,
    registration_url: '', starts_on: '', ends_on: '', prize: '', team_size: '', tags: [],
    banner_url: null, links: [], cases: [], stages: [{ title: MAIN_STAGE, is_post_results: false, events: [] }],
    registration_closes_at: '',
  }
}

/** Карточка хака с сервера → черновик для DraftForm (пустые даты — пустые строки). */
export function hackToDraft(h: HackathonDetail): Draft {
  return {
    title: h.title, organizer: h.organizer, description: h.description, location: h.location, website: h.website,
    registration_url: h.registration_url, prize: h.prize, team_size: h.team_size, format: h.format,
    starts_on: h.starts_on ?? '', ends_on: h.ends_on ?? '', banner_url: h.banner_url, tags: h.tags,
    links: h.links, cases: h.cases, stages: h.stages,
    // собственный дедлайн хака: без него PUT суперадмина стёр бы поле
    registration_closes_at: h.registration_closes_at ?? '',
  }
}

function validDay(v: string): boolean {
  return DAY_RE.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`))
}

/** Дата ивента пригодна для сервера: пусто, `YYYY-MM-DD` или `YYYY-MM-DDTHH:MM`. */
export function validEventDate(v: string | null | undefined): boolean {
  if (!v) return true
  if (DAY_RE.test(v)) return validDay(v)
  if (!DAY_TIME_RE.test(v)) return false
  const [day, time] = v.split('T')
  const [hh, mm] = time.split(':').map(Number)
  return validDay(day) && hh < 24 && mm < 60
}

/** Сравнимый момент: дата без времени = 23:59 этого дня (как на сервере). */
function moment(v: string): string {
  return DAY_RE.test(v) ? `${v}T23:59` : v
}

/** У ивента «доступно с» позже дедлайна (обе даты разборчивы). */
export function opensAfterDue(e: Pick<EventD, 'opens_at' | 'due_at'>): boolean {
  return !!e.opens_at && !!e.due_at && validEventDate(e.opens_at) && validEventDate(e.due_at) && moment(e.opens_at) > moment(e.due_at)
}

/** Без названия черновик не уходит: текст и под полем, и у кнопки отправки. */
export const NEED_TITLE = 'Укажите название хакатона'

/** Ошибка черновика по-русски (первая найденная) или null. */
export function validateDraft(d: Draft): string | null {
  if (!d.title.trim()) return NEED_TITLE
  for (const [v, what] of [[d.starts_on, 'начала'], [d.ends_on, 'конца']] as const) {
    if (v && !validDay(v)) return `Некорректная дата ${what} хакатона: «${v}». Нужен формат ГГГГ-ММ-ДД`
  }
  if (!validEventDate(d.registration_closes_at)) {
    return `Некорректная дата конца регистрации: «${d.registration_closes_at}». Выберите дату заново или очистите поле`
  }
  for (const l of d.links ?? []) {
    if (!l.url.trim()) return 'У ссылки не указан адрес'
  }
  for (const c of d.cases ?? []) {
    if (!c.title.trim()) return 'У кейса не указано название'
  }
  for (const s of d.stages ?? []) {
    if (!s.title.trim()) return 'У этапа не указано название'
    for (const v of [s.starts_on, s.ends_on]) {
      if (v && !validDay(v)) return `Некорректная дата этапа «${s.title}»: «${v}». Нужен формат ГГГГ-ММ-ДД`
    }
    for (const e of s.events ?? []) {
      if (!e.title.trim()) return `У ивента в этапе «${s.title}» не указано название`
      for (const v of [e.opens_at, e.due_at]) {
        if (!validEventDate(v)) return `Некорректная дата ивента «${e.title}»: «${v}». Выберите дату заново или очистите поле`
      }
      if (opensAfterDue(e)) {
        return `У ивента «${e.title}» начало позже дедлайна`
      }
    }
  }
  return null
}
