import { Fragment } from 'react'
import type { ReactNode } from 'react'
import { runsOn, span } from '../lib/calendar'
import { formatMsk, formatRange } from '../lib/format'
import { Row } from './list'
import { Chip } from './ui'

const NOW = 'сейчас'
const POST_RESULTS = 'после итогов'

type TimelineEvent = { id?: number | null; title: string; due_at?: string | null }

type TimelineStage<E extends TimelineEvent> = {
  id?: number | null
  title: string
  starts_on?: string | null
  ends_on?: string | null
  is_post_results?: boolean
  events?: E[]
}

type StageTimelineProps<E extends TimelineEvent, S extends TimelineStage<E>> = {
  stages: S[]
  /** Сегодня по Москве, `YYYY-MM-DD` (`mskTodayIso(now)`). */
  today: string
  /** Своя строка события (экран участия): возвращает `<li>` — обычно `Row`. По умолчанию —
   *  название и «до 15 ноя, 23:59» одним неразрывным куском. */
  renderEvent?: (event: E, stage: S) => ReactNode
}

/** Строка события по умолчанию: название, ниже срок без переноса внутри даты. */
function EventRow({ event }: { event: TimelineEvent }) {
  return (
    <Row
      title={event.title}
      subtitle={
        event.due_at ? (
          <span data-num className="whitespace-nowrap">
            до {formatMsk(event.due_at)}
          </span>
        ) : undefined
      }
    />
  )
}

/**
 * Этапы хака вертикальным таймлайном (спека, «Хакатон»): точка и линия слева, этап — заголовок
 * и даты, события — группой строк под ним. Текущий этап (сегодня в его датах) — точка `bg-ink`
 * и чип «сейчас» (`aria-current="step"`), прошедшие — приглушены.
 */
export function StageTimeline<E extends TimelineEvent, S extends TimelineStage<E>>({
  stages,
  today,
  renderEvent,
}: StageTimelineProps<E, S>) {
  if (stages.length === 0) return null
  return (
    <ol aria-label="Этапы" className="m-0 grid list-none gap-5 p-0">
      {stages.map((s, i) => {
        const dates = span({ starts_on: s.starts_on ?? null, ends_on: s.ends_on ?? null })
        const current = runsOn({ starts_on: s.starts_on ?? null, ends_on: s.ends_on ?? null }, today)
        const past = !current && dates !== null && dates.e < today
        const events = s.events ?? []
        const when = s.is_post_results ? POST_RESULTS : dates ? formatRange(s.starts_on, s.ends_on) : ''
        return (
          <li
            key={s.id ?? `${i}-${s.title}`}
            data-stage
            aria-current={current ? 'step' : undefined}
            className="relative pl-6.5"
          >
            {/* линия до следующего этапа — для глаз */}
            {i < stages.length - 1 && (
              <span aria-hidden="true" className="absolute top-5 -bottom-5 left-1.25 w-0.5 rounded-full bg-rule" />
            )}
            <span
              data-stage-dot
              aria-hidden="true"
              className={`absolute top-1.5 left-0 size-3 rounded-full border-2 ${
                current ? 'border-ink bg-ink' : past ? 'border-rule bg-rule' : 'border-rule bg-bg'
              }`}
            />
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <h3 className={`m-0 text-headline ${past ? 'text-muted' : ''}`}>{s.title}</h3>
              {when && (
                <span data-num className="text-subhead whitespace-nowrap text-muted">
                  {when}
                </span>
              )}
              {current && <Chip>{NOW}</Chip>}
            </div>
            {events.length > 0 && (
              <ul className="m-0 mt-2 list-none overflow-hidden rounded-(--radius-card) bg-surface p-0 outline outline-edge -outline-offset-1">
                {events.map((e, j) => (
                  <Fragment key={e.id ?? `${j}-${e.title}`}>
                    {renderEvent ? renderEvent(e, s) : <EventRow event={e} />}
                  </Fragment>
                ))}
              </ul>
            )}
          </li>
        )
      })}
    </ol>
  )
}

export default StageTimeline
