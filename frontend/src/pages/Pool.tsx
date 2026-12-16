import { isDemo } from '../demo/session'
import { useQuery } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { api } from '../api/client'
import type { components } from '../api/schema'
import { EmptyState, ErrorState, PoolSkeleton } from '../components/feedback'
import { IconCalendar, IconGlobe, IconPlus, IconPool, IconSearch } from '../components/icons'
import { SearchField } from '../components/list'
import { Chip, PressLink, RegStatusChip, ScreenTitle, Segmented, buttonClass } from '../components/ui'
import { unwrap, useMe } from '../lib/api'
import { teamColor } from '../lib/calendar'
import { useNow } from '../lib/deadline'
import { FORMAT_LABEL, STATUS_LABEL, formatRange } from '../lib/format'
import { SEARCH_MIN, matches } from '../lib/search'
import { useBackButton } from '../lib/telegram'

type Hack = components['schemas']['HackSummary']
type TeamBrief = components['schemas']['TeamBrief']
type View = 'feed' | 'archive'
const VIEWS: readonly { value: View; label: string }[] = [
  { value: 'feed', label: 'Лента' },
  { value: 'archive', label: 'Архив' },
]

const ARCHIVE_NOTE = 'Регистрация на эти хаки закрыта. Если команда уже взяла хак, он остаётся у неё в «Делах».'
const FEED_EMPTY = {
  title: 'В пуле пока пусто',
  text: 'Новых хакатонов нет. Нашли интересный — предложите его по ссылке на анонс.',
}
const ARCHIVE_EMPTY = { title: 'В архиве пусто', text: 'Сюда попадают хаки, у которых закрылась регистрация.' }
const NOT_FOUND = { title: 'Ничего не нашли', text: 'Попробуйте другое слово.' }
/** Чипов команд на карточке, дальше — «+N». */
const TEAM_CHIPS_MAX = 2

export default function Pool() {
  useBackButton(null)
  const location = useLocation()
  const [view, setView] = useState<View>('feed')
  const [q, setQ] = useState('')
  const archive = view === 'archive'
  const status = archive ? 'archived' : 'pool'
  const { data, isPending, error, refetch } = useQuery({
    queryKey: ['hackathons', status],
    queryFn: async () =>
      unwrap(
        await api.GET('/api/hackathons', { params: { query: { status } } }),
        archive ? 'Не удалось загрузить архив' : 'Не удалось загрузить пул',
      ),
  })
  const now = useNow()
  // имя и цвет команды у «уже взят» — из /me; пока /me грузится, чипов нет
  const me = useMe()
  const teams = useMemo(() => new Map(me.data?.teams.map((t) => [t.id, t])), [me.data])

  // поиск — только когда поле видно: короткий список не фильтруется невидимым запросом
  const searchable = (data?.length ?? 0) > SEARCH_MIN
  const shown = data && searchable ? data.filter((h) => matches(q, h.title, h.organizer, ...h.tags)) : data

  const changeView = (v: View) => {
    setView(v)
    setQ('')
  }

  let body
  if (isPending) body = <PoolSkeleton />
  // сбой фонового перезапроса при уже показанной ленте — лента остаётся
  else if (!data)
    body = (
      <ErrorState
        title={archive ? 'Не удалось загрузить архив' : 'Не удалось загрузить пул'}
        error={error}
        onRetry={() => void refetch()}
      />
    )
  else if (data.length === 0)
    body = archive ? (
      <EmptyState icon={<IconPool />} {...ARCHIVE_EMPTY} />
    ) : (
      // без state: `/propose` и при прямом заходе — шторка над Пулом
      <EmptyState icon={<IconPool />} {...FEED_EMPTY} action={isDemo ? undefined : { label: 'Предложить хак', to: '/propose' }} />
    )
  else if (shown!.length === 0)
    body = (
      <EmptyState
        icon={<IconSearch />}
        {...NOT_FOUND}
        action={{ label: 'Сбросить поиск', variant: 'secondary', onClick: () => setQ('') }}
      />
    )
  else
    body = (
      <>
        {archive && <p className="m-0 mb-3 px-1 text-footnote text-muted">{ARCHIVE_NOTE}</p>}
        <ul className="m-0 grid list-none gap-2.5 p-0">
          {shown!.map((h) => (
            <HackCard key={h.id} hack={h} now={now} archive={archive} teams={teams} />
          ))}
        </ul>
      </>
    )

  return (
    <section>
      <div className="mt-1 mb-3.5 flex min-h-11 items-center justify-between gap-3">
        <ScreenTitle>Пул</ScreenTitle>
        {!archive && !isDemo && (
          // «Новый хак» — шторка над лентой (`/propose`), лента под ней не двигается
          <PressLink
            to="/propose"
            state={{ background: location }}
            className={`${buttonClass('primary', 'md')} shrink-0 no-underline`}
          >
            <span aria-hidden="true" className="inline-flex shrink-0 [&>svg]:size-5">
              <IconPlus />
            </span>
            Предложить
          </PressLink>
        )}
      </div>
      <Segmented<View> label="Вид" value={view} options={VIEWS} onChange={changeView} block />
      {searchable && (
        <div className="mt-2.5">
          <SearchField value={q} onChange={setQ} />
        </div>
      )}
      <div className="mt-3.5">{body}</div>
    </section>
  )
}

/** Карточка хака — вся ссылка: название, организатор, ряд меты (регистрация, даты, формат),
 *  а если хак уже у моих команд — их чипы «{команда}: {статус}» (до двух, дальше «+N»). */
function HackCard({
  hack: h,
  now,
  archive,
  teams,
}: {
  hack: Hack
  now: Date
  archive: boolean
  teams: ReadonlyMap<number, TeamBrief>
}) {
  const location = useLocation()
  const range = formatRange(h.starts_on, h.ends_on)
  // команда не из /me (вышел, а пул ещё не перечитан) — без имени не рисуем
  const mine = (h.my_participations ?? []).flatMap((p) => {
    const team = teams.get(p.team_id)
    return team ? [{ team, status: p.status }] : []
  })
  const rest = mine.length - TEAM_CHIPS_MAX
  return (
    // min-w-0: длинный организатор в одну строку (`truncate`) не распирает колонку сетки
    <li className="min-w-0">
      <PressLink
        to={`/hackathons/${h.id}`}
        state={{ background: location }}
        className="block rounded-(--radius-card) bg-surface px-4 py-3.5 text-ink no-underline shadow-(--shadow-lift)"
      >
        <div className={`line-clamp-2 text-headline break-words ${archive ? 'text-ink-2' : ''}`}>{h.title}</div>
        {h.organizer && <div className="mt-0.5 truncate text-subhead text-muted">{h.organizer}</div>}
        <div className="mt-2.5 flex flex-wrap items-center gap-x-3.5 gap-y-1.5 text-subhead text-muted">
          <RegStatusChip hack={h} now={now} short />
          {range && (
            <span data-num className="inline-flex items-center gap-1.5 tabular-nums">
              <IconCalendar className="size-4 shrink-0" />
              {range}
            </span>
          )}
          {h.format && (
            <span className="inline-flex items-center gap-1.5">
              <IconGlobe className="size-4 shrink-0" />
              {FORMAT_LABEL[h.format]}
            </span>
          )}
        </div>
        {mine.length > 0 && (
          <div className="mt-2 flex min-w-0 flex-wrap gap-1.5">
            {mine.slice(0, TEAM_CHIPS_MAX).map(({ team, status }) => (
              <Chip key={team.id} dot={teamColor(team.color ?? 0).fill}>
                {/* длинное название — многоточием, статус остаётся виден */}
                <span className="max-w-44 truncate">{`${team.name}: `}</span>
                <span className="shrink-0">{STATUS_LABEL[status]}</span>
              </Chip>
            ))}
            {rest > 0 && <Chip>+{rest}</Chip>}
          </div>
        )}
      </PressLink>
    </li>
  )
}
