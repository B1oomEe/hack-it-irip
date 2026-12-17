import { useQuery } from '@tanstack/react-query'
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import { catalog, read, type Page, type Summary } from './api'
import { deadline, listVenue, period } from './display'

const mobile = window.matchMedia?.('(max-width: 640px)')
function subscribe(listener: () => void) {
  mobile?.addEventListener('change', listener)
  return () => mobile?.removeEventListener('change', listener)
}

const size = 20
const palettes = [
  ['#ffd16a', '#ec9c37', '#fff1be'], ['#d66e9e', '#a8427d', '#ffc1d2'],
  ['#61c2bc', '#208c94', '#a0ebd9'], ['#7698dc', '#3e5fb2', '#bfcff3'],
  ['#ab8ada', '#754cb4', '#ddd1f5'],
]

function Cover({ id }: { id: number }) {
  const [base, deep, light] = palettes[id % palettes.length]
  return <svg className="cover" viewBox="0 0 232 80" aria-hidden="true" preserveAspectRatio="xMidYMid slice">
    <rect width="232" height="80" fill={base} />
    <g transform={id % 2 ? 'translate(232 0) scale(-1 1)' : undefined}>
      <path d="M0 80V0h91L11 80zM126 80l80-80h26v80z" fill={deep} />
      {id % 3 === 0
        ? <path d="M0 47 76 0 43 80H0zm109 33 49-80h42zM211 0l21 71V0z" fill={light} />
        : id % 3 === 1
          ? <g fill="none" stroke={light} strokeWidth="22"><circle cx="29" cy="79" r="47" /><circle cx="186" cy="1" r="38" /></g>
          : <path fill={light} d="M-30 0h38l80 80H50zm91 0h14l80 80h-14zm93 80 80-80v31l-49 49z" />}
      <path d="M88 0 8 80h27l80-80zm62 0-80 80h16l80-80z" fill="#fff" opacity=".21" />
    </g>
  </svg>
}

function Listing({ event, search, onOpen }: { event: Summary, search: string, onOpen: () => void }) {
  const due = deadline(event.registration_deadline)
  return <li>
    <Cover id={event.id} />
    <div className="listing">
      <Link id={`event-${event.id}`} to={`/${event.id}${search}`} onClick={e => {
        if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) onOpen()
      }}>{event.title}</Link>
      <div className="facts">
        <div className="meta">
          {event.organizer.trim() && <span className="organizer">{event.organizer}</span>}
          <span>{listVenue(event)}</span>
        </div>
        <span className="deadline">{due
          ? <>Регистрация до <strong>{due}</strong></>
          : 'Срок регистрации не указан'}</span>
        <span className="period">
          {event.starts_on && event.ends_on && <span>Проведение: </span>}
          {period(event)}
        </span>
      </div>
    </div>
  </li>
}

export function Catalog({ onOpen, onReady }: { onOpen: (id: number) => void, onReady: () => void }) {
  const searchFirst = useSyncExternalStore(subscribe, () => mobile?.matches)
  const { search } = useLocation()
  const [params, setParams] = useSearchParams()
  const q = params.get('q') ?? ''
  const input = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    // Включая сброс и переходы по истории с тем же q и другим фильтром.
    if (input.current) input.current.value = q
  }, [q, search])
  const format = params.get('format') ?? ''
  const sort = params.get('sort') ?? 'deadline'
  const offset = Number(params.get('offset')) || 0
  const query = new URLSearchParams({ q, sort, limit: String(size), offset: String(offset) })
  if (format) query.set('format', format)
  const url = `${catalog}?${query}`
  const { data, isPending, isFetching, isError, refetch } = useQuery({
    queryKey: ['catalog', url], queryFn: ({ signal }) => read<Page>(url, signal),
  })
  useEffect(() => {
    if (!isPending) onReady()
  }, [isPending, onReady])

  const filtered = Boolean(q || format || offset)
  function update(patch: Record<string, string>) {
    const next = new URLSearchParams({ q, format, sort, ...patch })
    if (!next.get('q')) next.delete('q')
    if (!next.get('format')) next.delete('format')
    setParams(next)
  }
  function applyFilters(patch: Record<string, string> = {}) {
    update({ q: input.current?.value.trim() ?? q, ...patch })
  }
  const formatSelect = <select aria-label="Формат" value={format} onChange={e => applyFilters({ format: e.target.value })}>
    <option value="">Все форматы</option>
    <option value="online">Онлайн</option><option value="offline">Офлайн</option>
    <option value="hybrid">Гибрид</option>
  </select>
  return <main tabIndex={-1}>
    <h1>Хакатоны</h1>
    <div className="heading">
      <h2>Опубликованные анонсы</h2>
      <button className="quiet" disabled={isFetching} onClick={() => refetch()}>Обновить</button>
    </div>
    <form className="filters" role="search" onSubmit={e => {
      e.preventDefault()
      applyFilters()
    }}>
      {!searchFirst && formatSelect}
      <div className="search">
        <input ref={input} type="search" name="q" maxLength={120} placeholder="Поиск" aria-label="Название или организатор" />
        <button aria-label="Найти">
          <svg width="19" height="19" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <circle cx="8" cy="8" r="5.5" /><path d="m12 12 5 5" />
          </svg>
        </button>
      </div>
      {searchFirst && formatSelect}
      <select aria-label="Сортировка" value={sort} onChange={e => applyFilters({ sort: e.target.value })}>
        <option value="deadline">По сроку регистрации</option><option value="title">По названию</option>
      </select>
      {(filtered || sort !== 'deadline') && <button type="button" className="quiet" onClick={() => setParams({})}>Сбросить фильтры</button>}
    </form>
    {isError ? <p role="alert">Не удалось загрузить каталог. <button onClick={() => refetch()}>Повторить</button></p>
      : isPending ? <p role="status">Загрузка…</p> : <>
        {isFetching && <span role="status">Обновление…</span>}
        {!data.items.length ? <p role="status">{data.total ? 'На этой странице больше нет анонсов'
          : filtered ? 'По вашему запросу ничего не найдено' : 'Опубликованных хакатонов пока нет'}</p>
          : <ul className="results">
            {data.items.map(event => <Listing key={event.id} event={event} search={search} onOpen={() => onOpen(event.id)} />)}
          </ul>}
        <nav className="pager" aria-label="Страницы">
          <span>Всего: {data.total}</span>
          {offset > 0 && <button onClick={() => update({ offset: String(Math.max(0, offset - size)) })}>Назад</button>}
          {offset + size < data.total && <button onClick={() => update({ offset: String(offset + size) })}>Далее</button>}
        </nav>
      </>}
  </main>
}
