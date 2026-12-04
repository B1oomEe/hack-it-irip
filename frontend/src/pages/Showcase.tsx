import { useQuery } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { useParams } from 'react-router-dom'
import { api } from '../api/client'
import type { components } from '../api/schema'
import { EmptyState, ErrorState, ListSkeleton } from '../components/feedback'
import { IconSearch, IconShowcase } from '../components/icons'
import { Avatar, List, Row, SearchField, TeamDot } from '../components/list'
import Medals, { MedalDots } from '../components/Medals'
import { BackLink, DetailTitle, ScreenTitle, Segmented } from '../components/ui'
import { unwrap, useMe } from '../lib/api'
import { formatDay, plural } from '../lib/format'
import { medalCounts } from '../lib/medals'
import { SEARCH_MIN, matches } from '../lib/search'
import { useBackButton } from '../lib/telegram'

type Stats = components['schemas']['Showcase']
type HistoryItem = components['schemas']['HistoryItem']

const TITLE = 'Витрина'
const EMPTY = {
  title: 'Витрина пуста',
  text: 'Здесь появятся команды и их результаты после первого завершённого хака.',
}
const NO_HISTORY = 'Завершённых хаков пока нет.'
const NOT_FOUND = { title: 'Ничего не нашли', text: 'Попробуйте другое слово.' }
const HACKATHONS: [string, string, string] = ['хакатон', 'хакатона', 'хакатонов']
const PRIZES: [string, string, string] = ['призовой', 'призовых', 'призовых']

/** Карточка на `surface` с контуром `edge` — как группа `List`: в тёмной схеме не сливается с фоном. */
const SURFACE = 'rounded-(--radius-card) bg-surface outline outline-edge -outline-offset-1'

function outcome(h: HistoryItem): string {
  if (h.place) return `${h.place} место`
  if (h.reached_final) return 'финал'
  return h.stage_title ? `вылет на этапе «${h.stage_title}»` : 'завершили'
}

function Counter({ label, value }: { label: string; value: number }) {
  return (
    <div aria-label={`${label}: ${value}`}>
      <div aria-hidden="true" data-num className="text-title-1">
        {value}
      </div>
      <div aria-hidden="true" className="mt-1 text-footnote text-muted">
        {label}
      </div>
    </div>
  )
}

function Stats({ s }: { s: Stats }) {
  return (
    <>
      <div className={`mt-4 grid grid-cols-3 gap-3 px-4 py-3.5 ${SURFACE}`}>
        <Counter label="Хакатонов" value={s.hackathons} />
        <Counter label="Финалов" value={s.finals} />
        <Counter label="Призовых" value={s.prizes} />
      </div>
      <div data-medals-card className={`mt-3 px-4 ${SURFACE}`}>
        <Medals counts={medalCounts(s.medals)} />
      </div>
      <List
        title="История"
        empty={s.history.length === 0 && <p className="m-0 px-1 text-subhead text-muted">{NO_HISTORY}</p>}
      >
        {s.history.map((h) => (
          <Row
            key={h.participation_id}
            title={h.hack_title}
            subtitle={
              <span className="flex flex-wrap gap-x-3">
                <span>{h.team_name}</span>
                <time data-num dateTime={h.date}>
                  {formatDay(h.date)}
                </time>
              </span>
            }
            trailing={<span className="max-w-40 text-ink-2 break-words">{outcome(h)}</span>}
          />
        ))}
      </List>
    </>
  )
}

/** Витрина команды или участника: счётчики, медали карточкой, «История» группой строк. */
export function ShowcaseDetail({ kind }: { kind: 'teams' | 'users' }) {
  useBackButton('/showcase')
  const id = Number(useParams().id)
  const { data, isPending, error, refetch } = useQuery({
    queryKey: ['showcase', kind, id],
    queryFn: async () =>
      kind === 'teams'
        ? unwrap(await api.GET('/api/showcase/teams/{team_id}', { params: { path: { team_id: id } } }), 'Не удалось загрузить витрину')
        : unwrap(await api.GET('/api/showcase/users/{user_id}', { params: { path: { user_id: id } } }), 'Не удалось загрузить витрину'),
  })
  let body
  if (isPending) body = <ListSkeleton rows={3} />
  // сбой фонового перезапроса при уже показанной витрине — экран остаётся
  else if (!data)
    body = <ErrorState title="Не удалось загрузить витрину" error={error} onRetry={() => void refetch()} backTo="/showcase" />
  else body = <Stats s={data} />
  return (
    <section>
      <BackLink to="/showcase">{TITLE}</BackLink>
      {/* имя команды или человека; пока витрина грузится (или сервер без `title`) — прежний текст */}
      <DetailTitle>{data?.title || (kind === 'teams' ? 'Витрина команды' : 'Витрина участника')}</DetailTitle>
      {body}
    </section>
  )
}

/** Команды: точка цвета — у своих (`/me`), подзаголовок со склонением, справа медали точками. */
function TeamsList() {
  const me = useMe()
  const colors = useMemo(() => new Map(me.data?.teams.map((t) => [t.id, t.color ?? 0])), [me.data])
  const teams = useQuery({
    queryKey: ['showcase', 'teams'],
    queryFn: async () => unwrap(await api.GET('/api/showcase/teams'), 'Не удалось загрузить витрины'),
  })
  if (teams.isPending) return <ListSkeleton />
  if (teams.error)
    return <ErrorState title="Не удалось загрузить витрину" error={teams.error} onRetry={() => void teams.refetch()} />
  if (teams.data.length === 0) return <EmptyState icon={<IconShowcase />} {...EMPTY} />
  // своя команда с точкой, чужая без: пустое место под точку — названия в группе на одной линии
  const anyDot = teams.data.some((t) => colors.has(t.team_id))
  return (
    <List aria-label="Команды">
      {teams.data.map((t) => {
        const color = colors.get(t.team_id)
        return (
          <Row
            key={t.team_id}
            to={`/showcase/teams/${t.team_id}`}
            leading={
              color !== undefined ? <TeamDot color={color} /> : anyDot ? <span aria-hidden="true" className="size-2.5" /> : undefined
            }
            title={t.name}
            subtitle={
              <span className="flex flex-wrap gap-x-3">
                <span>
                  {t.hackathons} {plural(t.hackathons, HACKATHONS)}
                </span>
                <span>
                  {t.prizes} {plural(t.prizes, PRIZES)}
                </span>
              </span>
            }
            trailing={<MedalDots medals={t.medals} />}
          />
        )
      })}
    </List>
  )
}

/** Люди: группа строк с аватаром и `@username`, поиск — когда людей больше `SEARCH_MIN`. */
function PeopleList() {
  const [q, setQ] = useState('')
  const users = useQuery({
    queryKey: ['users'],
    queryFn: async () => unwrap(await api.GET('/api/users'), 'Не удалось загрузить людей'),
  })
  if (users.isPending) return <ListSkeleton avatar />
  if (users.error)
    return <ErrorState title="Не удалось загрузить людей" error={users.error} onRetry={() => void users.refetch()} />
  if (users.data.length === 0) return <EmptyState icon={<IconShowcase />} {...EMPTY} />
  // поиск — только когда поле видно: короткий список не фильтруется невидимым запросом
  const searchable = users.data.length > SEARCH_MIN
  const shown = searchable ? users.data.filter((u) => matches(q, u.display_name, u.username)) : users.data
  return (
    <List
      aria-label="Люди"
      search={searchable && <SearchField value={q} onChange={setQ} />}
      empty={
        shown.length === 0 && (
          <EmptyState
            icon={<IconSearch />}
            {...NOT_FOUND}
            action={{ label: 'Сбросить поиск', variant: 'secondary', onClick: () => setQ('') }}
          />
        )
      }
    >
      {shown.map((u) => (
        <Row
          key={u.id}
          to={`/showcase/users/${u.id}`}
          leading={<Avatar name={u.display_name} />}
          title={u.display_name}
          // имя по умолчанию — сам username: второй раз его не показываем
          subtitle={u.username && u.display_name.replace(/^@/, '') !== u.username ? `@${u.username}` : undefined}
        />
      ))}
    </List>
  )
}

const KINDS = [
  { value: 'teams', label: 'Команды' },
  { value: 'users', label: 'Люди' },
] as const

export default function Showcase() {
  useBackButton(null)
  const [kind, setKind] = useState<'teams' | 'users'>('teams')
  return (
    <section>
      <div className="mt-1 mb-3.5 flex min-h-11 items-center">
        <ScreenTitle>{TITLE}</ScreenTitle>
      </div>
      <Segmented<'teams' | 'users'> label="Что показывать" value={kind} options={KINDS} onChange={setKind} block />
      {kind === 'teams' ? <TeamsList /> : <PeopleList />}
    </section>
  )
}
