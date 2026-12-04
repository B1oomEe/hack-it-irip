import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { m, useReducedMotion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { api } from '../api/client'
import CalendarDay from '../components/CalendarDay'
import CalendarMonth from '../components/CalendarMonth'
import { CalendarSkeleton, EmptyState, ErrorState, InlineError } from '../components/feedback'
import { IconTeams } from '../components/icons'
import { unwrap } from '../lib/api'
import type { CalTeam } from '../lib/calendar'
import { eventDay, monthRange, teamColor } from '../lib/calendar'
import { mskTodayIso } from '../lib/format'
import { haptic } from '../lib/haptics'

const SPRING = { type: 'spring', stiffness: 600, damping: 22 } as const
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

/** Нет команд — то же пустое состояние, что у списка дел (спека §5): вид меняется под общей шапкой. */
export function NoTeamsState() {
  return (
    <EmptyState
      icon={<IconTeams />}
      title="Вы пока не в команде"
      text="Дела появятся, когда команда начнёт участвовать в хаке."
      action={{ label: 'Открыть команды', to: '/teams' }}
    />
  )
}

/** Справа ещё есть что прокрутить: пока да — ряд затухает у правого края. */
function useMoreToRight<E extends HTMLElement>() {
  const ref = useRef<E>(null)
  const [more, setMore] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const update = () => setMore(el.scrollLeft + el.clientWidth < el.scrollWidth - 1)
    update()
    el.addEventListener('scroll', update, { passive: true })
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    ro?.observe(el)
    return () => {
      el.removeEventListener('scroll', update)
      ro?.disconnect()
    }
  }, [])
  return [ref, more] as const
}

/** Чипы команд над сеткой: «Все команды» и по чипу на команду с точкой её цвета. Ряд прокручивается
 *  и затухает у правого края (маска), пока справа есть скрытые чипы, — а не обрезается. */
function TeamChips({ teams, value, onChange }: { teams: CalTeam[]; value: number | null; onChange: (id: number | null) => void }) {
  const reduced = useReducedMotion()
  const [ref, more] = useMoreToRight<HTMLDivElement>()
  const opts: { id: number | null; name: string; color?: number }[] = [
    { id: null, name: 'Все команды' },
    ...teams.map((t) => ({ id: t.id, name: t.name, color: t.color })),
  ]
  return (
    <div
      ref={ref}
      role="group"
      aria-label="Команды"
      data-fade={more || undefined}
      className="-mx-4 mb-3 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none] data-fade:mask-r-from-[calc(100%-3rem)] [&::-webkit-scrollbar]:hidden"
    >
      {opts.map((o) => {
        const on = o.id === value
        return (
          <m.button
            key={o.id ?? 'all'}
            type="button"
            aria-pressed={on}
            whileTap={reduced ? undefined : { scale: 0.96 }}
            transition={SPRING}
            className={`inline-flex min-h-11 shrink-0 items-center gap-2 rounded-(--radius-pill) px-4 text-subhead font-medium whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink ${
              on ? 'bg-ink text-bg' : 'bg-surface text-ink-2 shadow-(--shadow-lift)'
            }`}
            onClick={() => {
              if (on) return
              haptic.tick()
              onChange(o.id)
            }}
          >
            {o.color !== undefined && (
              <span aria-hidden="true" className="size-2.5 rounded-full" style={{ background: teamColor(o.color).fill }} />
            )}
            {o.name}
          </m.button>
        )
      })}
    </div>
  )
}

/** Календарь хаков и дел по командам пользователя. Состояние — в URL (`team`, `month`, `day`):
 *  «Назад» с экрана участия возвращает тот же месяц и день (Решение 8). */
export default function CalendarView() {
  const [params, setParams] = useSearchParams()
  const today = mskTodayIso()
  const monthParam = params.get('month') ?? ''
  const month = MONTH_RE.test(monthParam) ? monthParam : today.slice(0, 7)
  const [y, mo] = month.split('-').map(Number)
  const dayParam = params.get('day') ?? ''
  // без дня в URL: сегодня, если оно в этом месяце, иначе первое число
  const day = DAY_RE.test(dayParam) ? dayParam : today.startsWith(month) ? today : `${month}-01`
  const { start, end } = monthRange(y, mo)

  const { data, error, refetch } = useQuery({
    queryKey: ['my-calendar', start, end],
    queryFn: async () =>
      unwrap(await api.GET('/api/me/calendar', { params: { query: { start, end } } }), 'Не удалось загрузить календарь'),
    placeholderData: keepPreviousData,
  })

  const patch = (next: Record<string, string | null>) =>
    setParams(
      (cur) => {
        const p = new URLSearchParams(cur)
        for (const [k, v] of Object.entries(next)) {
          if (v === null) p.delete(k)
          else p.set(k, v)
        }
        return p
      },
      { replace: true },
    )

  if (!data) {
    if (error) return <ErrorState title="Не удалось загрузить календарь" error={error} onRetry={() => void refetch()} />
    return <CalendarSkeleton />
  }

  if (data.teams.length === 0) return <NoTeamsState />

  const teamParam = Number(params.get('team'))
  const single = data.teams.length === 1
  const team = single ? data.teams[0].id : (data.teams.find((t) => t.id === teamParam)?.id ?? null)
  const hacks = team === null ? data.hacks : data.hacks.filter((h) => h.team_id === team)
  const events = team === null ? data.events : data.events.filter((e) => e.team_id === team)
  const dueDays = new Set(events.map((e) => eventDay(e.due_at)))

  return (
    <div>
      {/* другой месяц не загрузился — на экране прежний, ошибка над ним */}
      {error && (
        <div className="mb-3">
          <InlineError error={error} />
        </div>
      )}
      {!single && <TeamChips teams={data.teams} value={team} onChange={(id) => patch({ team: id === null ? null : String(id) })} />}
      <CalendarMonth
        year={y}
        month={mo}
        hacks={hacks}
        teams={data.teams}
        dueDays={dueDays}
        today={today}
        selected={day}
        onSelect={(d) => patch({ day: d })}
        onMonth={(ny, nm) => {
          const key = `${ny}-${String(nm).padStart(2, '0')}`
          patch({ month: key, day: today.startsWith(key) ? today : `${key}-01` })
        }}
      />
      <CalendarDay day={day} hacks={hacks} events={events} teams={data.teams} showTeam={!single && team === null} />
    </div>
  )
}
