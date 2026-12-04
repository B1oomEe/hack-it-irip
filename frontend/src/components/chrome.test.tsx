import { act, fireEvent, render, screen } from '@testing-library/react'
import { useRef, useState } from 'react'
import { AppTopBar, ScreenTitleProvider, useScreenTitle } from './chrome'
import { DetailTitle, ScreenTitle } from './ui'

type IOEntry = { isIntersecting: boolean; boundingClientRect: { top: number; bottom: number } }
type IOCallback = (entries: IOEntry[]) => void

/** Заглушка IntersectionObserver: запоминает колбэки и опции, чтобы тест «прокручивал» сам. */
function stubIO() {
  const observers: { cb: IOCallback; options?: IntersectionObserverInit; el?: Element }[] = []
  class FakeIO {
    rec: (typeof observers)[number]
    constructor(cb: IOCallback, options?: IntersectionObserverInit) {
      this.rec = { cb, options }
      observers.push(this.rec)
    }
    observe(el: Element) {
      this.rec.el = el
    }
    unobserve() {}
    disconnect() {
      observers.splice(observers.indexOf(this.rec), 1)
    }
  }
  vi.stubGlobal('IntersectionObserver', FakeIO)
  return observers
}

/** Высота щупа шапки: в jsdom offsetHeight всегда 0 — подменяем. */
function stubTopHeight(px: number) {
  return vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(() => px)
}

const out: IOEntry = { isIntersecting: false, boundingClientRect: { top: -60, bottom: -20 } }
const inView: IOEntry = { isIntersecting: true, boundingClientRect: { top: 100, bottom: 140 } }
const below: IOEntry = { isIntersecting: false, boundingClientRect: { top: 2000, bottom: 2040 } }

function Screen({ title }: { title: string | null }) {
  const ref = useRef<HTMLHeadingElement>(null)
  useScreenTitle(title, ref)
  return <h1 ref={ref}>{title ?? 'Без заголовка'}</h1>
}

const bar = () => screen.queryByTestId('app-top-bar')

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('top_bar_hidden_without_app_top', () => {
  stubTopHeight(0)
  render(
    <ScreenTitleProvider>
      <AppTopBar />
    </ScreenTitleProvider>,
  )
  expect(bar()).toBeNull()
})

test('top_bar_shows_when_app_top_measured', () => {
  stubTopHeight(92)
  render(
    <ScreenTitleProvider>
      <AppTopBar />
    </ScreenTitleProvider>,
  )
  expect(bar()).toBeInTheDocument()
  expect(bar()).toHaveClass('fixed', 'inset-x-0', 'top-0', 'z-20')
})

test('top_bar_marks_scrolled', () => {
  stubTopHeight(92)
  render(
    <ScreenTitleProvider>
      <AppTopBar />
    </ScreenTitleProvider>,
  )
  expect(bar()).not.toHaveAttribute('data-scrolled')
  Object.defineProperty(window, 'scrollY', { configurable: true, value: 120 })
  fireEvent.scroll(window)
  expect(bar()).toHaveAttribute('data-scrolled')
  Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 })
  fireEvent.scroll(window)
  expect(bar()).not.toHaveAttribute('data-scrolled')
})

test('compact_title_shows_when_title_scrolled_out', () => {
  const observers = stubIO()
  stubTopHeight(92)
  render(
    <ScreenTitleProvider>
      <AppTopBar />
      <Screen title="Пул" />
    </ScreenTitleProvider>,
  )
  const io = observers.at(-1)!
  // IO не понимает var(): отступ сверху — измеренная высота шапки в px
  expect(io.options?.rootMargin).toBe('-92px 0px 0px')
  expect(io.el).toBe(screen.getByRole('heading', { name: 'Пул' }))
  expect(bar()).not.toHaveTextContent('Пул')

  act(() => io.cb([out]))
  expect(bar()).toHaveTextContent('Пул')
  // компактный — дубль для глаз; основной h1 остаётся единственным заголовком
  expect(screen.getAllByRole('heading')).toHaveLength(1)

  act(() => io.cb([inView]))
  expect(bar()).not.toHaveTextContent('Пул')
})

test('compact_title_ignores_title_below_viewport', () => {
  const observers = stubIO()
  stubTopHeight(92)
  render(
    <ScreenTitleProvider>
      <AppTopBar />
      <Screen title="Пул" />
    </ScreenTitleProvider>,
  )
  act(() => observers.at(-1)!.cb([below]))
  expect(bar()).not.toHaveTextContent('Пул')
})

test('compact_title_last_mounted_wins_and_previous_returns', () => {
  const observers = stubIO()
  stubTopHeight(92)
  function Host() {
    const [inner, setInner] = useState(true)
    return (
      <ScreenTitleProvider>
        <AppTopBar />
        <Screen title="Команда" />
        {inner && <Screen title="Участие" />}
        <button onClick={() => setInner(false)}>закрыть</button>
      </ScreenTitleProvider>
    )
  }
  render(<Host />)
  const [outer, inner] = observers
  act(() => {
    outer.cb([out])
    inner.cb([out])
  })
  expect(bar()).toHaveTextContent('Участие')
  expect(bar()).not.toHaveTextContent('Команда')

  fireEvent.click(screen.getByRole('button', { name: 'закрыть' }))
  expect(bar()).toHaveTextContent('Команда')
})

test('screen_title_without_io_or_provider_renders', () => {
  // jsdom: IntersectionObserver нет — хук молча ничего не делает
  expect(typeof IntersectionObserver).toBe('undefined')
  stubTopHeight(92)
  render(
    <ScreenTitleProvider>
      <AppTopBar />
      <Screen title="Пул" />
    </ScreenTitleProvider>,
  )
  expect(screen.getByRole('heading', { name: 'Пул' })).toBeInTheDocument()

  // без провайдера — тоже без ошибок, даже с IO
  stubIO()
  render(<Screen title="Команды" />)
  expect(screen.getByRole('heading', { name: 'Команды' })).toBeInTheDocument()
})

test('screen_title_feeds_compact_title', () => {
  const observers = stubIO()
  stubTopHeight(92)
  render(
    <ScreenTitleProvider>
      <AppTopBar />
      <ScreenTitle>Пул</ScreenTitle>
    </ScreenTitleProvider>,
  )
  const io = observers.at(-1)!
  expect(io.el).toBe(screen.getByRole('heading', { level: 1, name: 'Пул' }))
  act(() => io.cb([out]))
  expect(bar()).toHaveTextContent('Пул')
})

test('screen_title_compact_overrides_and_non_text_children_are_silent', () => {
  const observers = stubIO()
  stubTopHeight(92)
  render(
    <ScreenTitleProvider>
      <AppTopBar />
      <ScreenTitle>
        {'Команда'}
        {' #3'}
      </ScreenTitle>
    </ScreenTitleProvider>,
  )
  // не строка и без compact — заголовок не объявляется
  expect(observers).toHaveLength(0)
  render(
    <ScreenTitleProvider>
      <AppTopBar />
      <DetailTitle compact="Волки">
        <span>Байтовые</span> волки
      </DetailTitle>
    </ScreenTitleProvider>,
  )
  act(() => observers.at(-1)!.cb([out]))
  expect(screen.getAllByTestId('app-top-bar').at(-1)).toHaveTextContent('Волки')
})
