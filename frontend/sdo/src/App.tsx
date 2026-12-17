import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { HashRouter, Link, Route, Routes, useLocation, useParams } from 'react-router-dom'
import { ApiError, cardUrl, read, type Detail } from './api'
import { Catalog } from './Catalog'
import { Event } from './Event'
import { Header } from './Header'

function Card() {
  const { id = '' } = useParams()
  const { search } = useLocation()
  const valid = /^\d+$/.test(id)
  const query = useQuery({
    queryKey: ['card', id], enabled: valid,
    queryFn: ({ signal }) => read<Detail>(cardUrl(id), signal),
  })
  const hidden = !valid || (query.error instanceof ApiError && [404, 422].includes(query.error.status))
  const show = query.isSuccess && !hidden
  return <main tabIndex={-1}>
    <nav className="crumbs" aria-label="Путь">
      <Link to={'/' + search}>К каталогу</Link>
      <span aria-hidden="true">/</span> Хакатоны
      {valid && <button className="quiet" disabled={query.isFetching} onClick={() => query.refetch()}>
        Обновить
      </button>}
    </nav>
    {hidden ? <h1>Хакатон недоступен</h1>
      : query.isError ? <p role="alert">Не удалось загрузить карточку. <button onClick={() => query.refetch()}>Повторить</button></p>
      : query.isPending ? <p role="status">Загрузка…</p>
      : show && <Event key={id} event={query.data} />}
  </main>
}

function Pages() {
  const { pathname, search } = useLocation()
  const position = useRef<{ id: number, search: string, top: number } | null>(null)
  function remember(id: number) {
    position.current = { id, search, top: window.scrollY }
  }
  // При обоих способах возврата ждём повторного чтения каталога. Не меняем
  // фокус при последующих обновлениях или если анонса больше нет в выдаче.
  const restore = useCallback(() => {
    const saved = position.current
    position.current = null
    if (!saved || saved.search !== search) return
    const link = document.getElementById(`event-${saved.id}`)
    if (!link) return
    link.focus({ preventScroll: true })
    document.documentElement.scrollTop = saved.top
  }, [search])
  useLayoutEffect(() => {
    document.querySelector<HTMLElement>('main')?.focus()
  }, [pathname])
  return <Routes>
    <Route path="/" element={<Catalog onOpen={remember} onReady={restore} />} />
    <Route path="/:id" element={<Card />} />
    <Route path="*" element={<main tabIndex={-1}><Link to="/">К каталогу</Link><h1>Страница не найдена</h1></main>} />
  </Routes>
}

export function App() {
  const [client] = useState(() => new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  }))
  return <QueryClientProvider client={client}>
    <Header />
    <HashRouter><Pages /></HashRouter>
  </QueryClientProvider>
}
