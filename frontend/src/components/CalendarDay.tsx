import { useId } from 'react'
import type { ComponentProps } from 'react'
import { Link } from 'react-router-dom'
import type { CalEvent, CalHack, CalTeam } from '../lib/calendar'
import { daysBetween, eventDay, runsOn, span, teamColor } from '../lib/calendar'
import { useNow } from '../lib/deadline'
import { STATUS_LABEL, STATUS_TONE, formatDayLong, formatMskTime, formatRange } from '../lib/format'
import ActionLink from './ActionLink'
import { List, Row } from './list'
import { Chip, usePressHaptic } from './ui'

type Props = {
  day: string
  hacks: CalHack[]
  events: CalEvent[]
  teams: CalTeam[]
  /** «Все команды» при двух и больше командах: у строки хака — название команды. */
  showTeam: boolean
}

/** Ссылка строки события: хаптика на касании, нажатие — подложка `fill-press`, как у `Row`. */
function EventLink({ onPointerDown, onPointerMove, onPointerUp, onPointerCancel, ...props }: ComponentProps<typeof Link>) {
  const press = usePressHaptic({ onPointerDown, onPointerMove, onPointerUp, onPointerCancel })
  return <Link {...props} {...press} />
}

/** Строка события под строкой хака: название, «до 18:00» и «Перейти ↗». Вся строка — ссылка на
 *  участие; «Перейти» — соседка ссылки поверх её правого края, не вложенный интерактив. Текст
 *  начинается там же, где название хака (после полоски цвета команды). */
function EventRow({ e, now }: { e: CalEvent; now: Date }) {
  const time = formatMskTime(e.due_at)
  // как в EventItem: прошедшему событию внешняя ссылка уже не нужна
  const go = e.action_url && Date.parse(e.due_at) >= now.getTime() ? e.action_url : null
  return (
    <li className="relative">
      <EventLink
        to={`/p/${e.participation_id}`}
        aria-label={`${e.title}, до ${time}`}
        className="flex pl-8 text-inherit no-underline transition-colors duration-(--dur-micro) active:bg-fill-press motion-reduce:transition-none focus-visible:-outline-offset-2"
      >
        <span className={`flex min-h-13 min-w-0 flex-1 flex-col justify-center border-t border-rule py-2.5 ${go ? 'pr-32' : 'pr-4'}`}>
          <span className="line-clamp-2 text-body text-ink">{e.title}</span>
          <span data-num className="text-footnote font-semibold text-accent-text">
            до {time}
          </span>
        </span>
      </EventLink>
      {go && (
        <span className="absolute top-1/2 right-4 -translate-y-1/2">
          <ActionLink href={go} title={e.title} />
        </span>
      )}
    </li>
  )
}

/** Список выбранного дня: хаки, идущие в этот день или со сроком события в этот день, — по группе
 *  на хак: строка хака (полоска цвета команды, даты, этап, статус) и под ней строки его событий. */
export default function CalendarDay({ day, hacks, events, teams, showTeam }: Props) {
  const titleId = useId()
  const now = useNow()
  const teamOf = new Map(teams.map((t) => [t.id, t]))
  const due = events
    .filter((e) => eventDay(e.due_at) === day)
    .sort((a, b) => Date.parse(a.due_at) - Date.parse(b.due_at))
  const withEvent = new Set(due.map((e) => e.participation_id))
  const here = hacks.filter((h) => runsOn(h, day) || withEvent.has(h.participation_id))

  return (
    <section aria-labelledby={titleId} className="mt-6">
      <h2 id={titleId} className="m-0 text-title-3">
        {formatDayLong(day)}
      </h2>
      {here.length === 0 && <p className="mt-2 mb-0 text-subhead text-muted">В этот день у команды ничего нет.</p>}
      {/* группы плотнее, чем разделы экрана: у List свой отступ сверху */}
      <div className="mt-3 grid gap-3 [&>section]:mt-0">
        {here.map((h) => {
          const team = teamOf.get(h.team_id)
          const r = span(h)
          const stage = runsOn(h, day) ? h.stages.find((st) => runsOn(st, day)) : undefined
          const before = r && day < r.s ? daysBetween(day, r.s) : 0
          // мета через запятую, не через «·» (Hallmark)
          const meta = [
            formatRange(h.starts_on, h.ends_on),
            stage && `этап: ${stage.title}`,
            before > 0 && `до старта ${before} дн.`,
          ]
            .filter(Boolean)
            .join(', ')
          const evs = due.filter((e) => e.participation_id === h.participation_id)
          return (
            <List key={h.participation_id} aria-label={h.title}>
              <Row
                to={`/p/${h.participation_id}`}
                leading={
                  <span
                    data-stripe
                    aria-hidden="true"
                    className="h-9 w-1 rounded-full"
                    style={{ background: teamColor(team?.color ?? 0).fill }}
                  />
                }
                title={h.title}
                subtitle={
                  showTeam && team ? (
                    <>
                      <span className="text-ink-2">{team.name}</span>
                      {meta && (
                        <>
                          {', '}
                          <span>{meta}</span>
                        </>
                      )}
                    </>
                  ) : (
                    meta || undefined
                  )
                }
                trailing={<Chip tone={STATUS_TONE[h.status]}>{STATUS_LABEL[h.status]}</Chip>}
              />
              {evs.map((e) => (
                <EventRow key={e.team_event_id} e={e} now={now} />
              ))}
            </List>
          )
        })}
      </div>
    </section>
  )
}
