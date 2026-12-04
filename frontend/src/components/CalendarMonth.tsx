import { m, useReducedMotion } from 'motion/react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import type { CalHack, CalTeam } from '../lib/calendar'
import { isFilled, layoutWeek, monthWeeks, span, teamColor } from '../lib/calendar'
import { STATUS_LABEL, formatDayLong } from '../lib/format'
import { haptic } from '../lib/haptics'
import { IconBack } from './icons'

const MONTH_NAMES = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь']
const WEEKDAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']
const SPRING = { type: 'spring', stiffness: 600, damping: 22 } as const
const MAX_LANES = 3

type Props = {
  year: number
  /** Месяц с 1. */
  month: number
  hacks: CalHack[]
  teams: CalTeam[]
  /** Дни (`YYYY-MM-DD` по Москве) со сроком события у видимых команд — красная точка. */
  dueDays: Set<string>
  today: string
  selected: string
  onSelect: (day: string) => void
  onMonth: (year: number, month: number) => void
}

/** Сетка месяца: неделя — строка, хак — плашка через дни цветом команды (без подписи команды). */
export default function CalendarMonth({ year, month, hacks, teams, dueDays, today, selected, onSelect, onMonth }: Props) {
  const reduced = useReducedMotion()
  const tap = reduced ? undefined : { scale: 0.96 }
  const [dir, setDir] = useState(1)
  const shift = (n: number) => {
    haptic.tick()
    setDir(n)
    const t = month - 1 + n
    onMonth(year + Math.floor(t / 12), (((t % 12) + 12) % 12) + 1)
  }
  const select = (day: string) => {
    if (day !== selected) haptic.tick()
    onSelect(day)
  }
  const teamOf = new Map(teams.map((t) => [t.id, t]))
  const monthKey = `${year}-${String(month).padStart(2, '0')}`
  const arrow =
    'inline-flex size-11 items-center justify-center rounded-full bg-surface text-ink shadow-(--shadow-lift) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink'

  return (
    <div>
      <div className="mb-3 flex items-center justify-between">
        <m.button type="button" className={arrow} aria-label="Предыдущий месяц" whileTap={tap} transition={SPRING} onClick={() => shift(-1)}>
          <IconBack width={20} height={20} />
        </m.button>
        <strong className="text-title-3">
          {MONTH_NAMES[month - 1]} <span className="tabular-nums">{year}</span>
        </strong>
        <m.button type="button" className={arrow} aria-label="Следующий месяц" whileTap={tap} transition={SPRING} onClick={() => shift(1)}>
          <IconBack width={20} height={20} className="-scale-x-100" />
        </m.button>
      </div>
      {/* въезд месяца — CSS по направлению листания: сетка видна и без фич motion */}
      <div
        key={monthKey}
        data-slide={dir > 0 ? 'next' : 'prev'}
        className={dir > 0 ? 'motion-safe:animate-slide-next' : 'motion-safe:animate-slide-prev'}
      >
        <div aria-hidden="true" className="mb-1 grid grid-cols-7 text-center text-footnote text-muted">
          {WEEKDAYS.map((d) => (
            <span key={d}>{d}</span>
          ))}
        </div>
        {monthWeeks(year, month).map((week) => {
          const { placed, hidden } = layoutWeek(hacks, week, MAX_LANES)
          const lanes = placed.reduce((n, p) => Math.max(n, p.lane + 1), 0)
          // «+N ещё» — к первому дню недели, где идёт скрытый хак
          const shown = new Set(placed.map((p) => p.hack))
          const firstHidden = hacks
            .filter((h) => !shown.has(h))
            .flatMap((h) => {
              const r = span(h)
              return r && r.e >= week[0] && r.s <= week[6] ? [r.s < week[0] ? week[0] : r.s] : []
            })
            .sort()[0]
          return (
            <div key={week[0]} className="grid grid-cols-7 content-start border-t border-rule pb-1">
              {week.map((day, i) => {
                const out = !day.startsWith(monthKey)
                const due = dueDays.has(day)
                const isToday = day === today
                const isSel = day === selected
                const pill = isSel
                  ? 'bg-ink text-bg font-bold'
                  : isToday
                    ? 'font-bold text-ink ring-[1.5px] ring-ink ring-inset'
                    : out
                      ? 'text-muted'
                      : 'text-ink'
                // зона нажатия — 44px в высоту и во всю колонку; число — в круге 32px, точка срока под ним
                return (
                  <button
                    key={day}
                    type="button"
                    style={{ gridColumn: i + 1, gridRow: 1 }}
                    className={`flex min-h-11 w-full min-w-0 flex-col items-center rounded-(--radius-inner) pt-0.5 text-subhead tabular-nums focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink ${out ? 'opacity-60' : ''}`}
                    aria-label={`${formatDayLong(day)}${due ? ', есть срок' : ''}`}
                    aria-pressed={isSel}
                    aria-current={isToday ? 'date' : undefined}
                    onClick={() => select(day)}
                  >
                    <span className={`inline-flex size-8 items-center justify-center rounded-full ${pill}`}>{Number(day.slice(8))}</span>
                    {due && <span data-due aria-hidden="true" className="mt-0.5 size-1.5 shrink-0 rounded-full bg-accent" />}
                  </button>
                )
              })}
              {placed.map(({ hack, lane, from, to, cutLeft, cutRight }) => {
                const team = teamOf.get(hack.team_id)
                const c = teamColor(team?.color ?? 0)
                const filled = isFilled(hack.status)
                return (
                  <Link
                    key={hack.participation_id}
                    to={`/p/${hack.participation_id}`}
                    aria-label={`${hack.title}, ${team?.name ?? 'команда'}, ${STATUS_LABEL[hack.status]}`}
                    style={{
                      gridColumn: `${from + 1} / ${to + 2}`,
                      gridRow: lane + 2,
                      ...(filled ? { background: c.fill, color: c.ink } : { borderColor: c.fill }),
                    }}
                    className={`mt-px block h-5 min-w-0 rounded-md px-1.5 text-[11px] leading-5 font-semibold ${
                      filled ? '' : 'border-[1.5px] bg-surface leading-[17px] text-ink'
                    } ${cutLeft ? 'rounded-l-none' : 'ml-0.5'} ${cutRight ? 'rounded-r-none' : 'mr-0.5'}`}
                  >
                    {/* длинное название затухает у края, а не режется «…» посреди слова; маска — на тексте,
                        чтобы заливка плашки оставалась сплошной */}
                    <span data-bar-title className="block overflow-hidden whitespace-nowrap mask-r-from-[calc(100%-1rem)]">
                      {hack.title}
                    </span>
                  </Link>
                )
              })}
              {hidden > 0 && firstHidden && (
                <button
                  type="button"
                  style={{ gridColumn: `${week.indexOf(firstHidden) + 1} / -1`, gridRow: lanes + 2 }}
                  className="mt-px min-h-6 justify-self-start rounded-(--radius-inner) px-1 text-left text-[11px] font-semibold text-ink-2 focus-visible:outline-2 focus-visible:outline-ink"
                  onClick={() => select(firstHidden)}
                >
                  +{hidden} ещё
                </button>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
