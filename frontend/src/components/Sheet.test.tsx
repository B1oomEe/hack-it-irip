import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { LazyMotion } from 'motion/react'
import { useState } from 'react'
import type { ReactNode } from 'react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import App from '../App'
import { ApiError } from '../lib/api'
import { haptic, resetHapticsForTest } from '../lib/haptics'
import motionFeatures from '../lib/motionFeatures'
import { releaseVelocity, resolveSheetRelease, SHEET_OPEN } from '../lib/sheet'
import { currentHeader, TG_HEX, useBackButton } from '../lib/telegram'
import { hack } from '../pages/fixtures'
import { server } from '../test/setup'
import { mockMe, renderApp } from '../test/utils'
import Sheet, { SheetFooter, useSheet } from './Sheet'
import { SheetHeader } from './sheets'

// Нативная кнопка «Назад» Telegram: запоминаем подписчиков, чтобы «нажать» её из теста.
const { backClicks, backShow, backHide, setHeader, sdkHaptic } = vi.hoisted(() => ({
  backClicks: new Set<() => void>(),
  backShow: vi.fn(),
  backHide: vi.fn(),
  setHeader: vi.fn(),
  // хаптика на уровне SDK: считаем каждый импульс, что ушёл в Telegram (tap, settle, tick — все)
  sdkHaptic: { impact: vi.fn(), notify: vi.fn(), select: vi.fn() },
}))
vi.mock(import('@telegram-apps/sdk-react'), async (orig) => ({
  ...(await orig()),
  backButton: {
    show: { ifAvailable: backShow },
    hide: { ifAvailable: backHide },
    onClick: {
      ifAvailable: (cb: () => void) => {
        backClicks.add(cb)
        return [true, () => backClicks.delete(cb)]
      },
    },
  } as never,
  // цвета Telegram: запоминаем, чем красили шапку
  miniApp: {
    setHeaderColor: { ifAvailable: setHeader },
    setBackgroundColor: { ifAvailable: vi.fn() },
    setBottomBarColor: { ifAvailable: vi.fn() },
  } as never,
  hapticFeedback: {
    impactOccurred: { ifAvailable: sdkHaptic.impact },
    notificationOccurred: { ifAvailable: sdkHaptic.notify },
    selectionChanged: { ifAvailable: sdkHaptic.select },
  } as never,
}))

const sdkHapticCalls = () =>
  sdkHaptic.impact.mock.calls.length + sdkHaptic.notify.mock.calls.length + sdkHaptic.select.mock.calls.length

// у детали хака есть кейсы и этапы — как в Gaps.test
const detail = { ...hack, cases: [], stages: [] }

function mockPool() {
  mockMe()
  server.use(
    http.get('*/api/hackathons', () => HttpResponse.json([hack])),
    http.get('*/api/hackathons/5', () => HttpResponse.json(detail)),
  )
}

async function openSheet() {
  mockPool()
  renderApp('/')
  const link = await screen.findByRole('link', { name: /Хакатон Бета/ })
  await userEvent.click(link)
  const dlg = await screen.findByRole('dialog', { name: 'Хакатон' })
  return { link, dlg }
}

beforeEach(() => {
  backClicks.clear()
  backShow.mockClear()
  backHide.mockClear()
  Object.values(sdkHaptic).forEach((f) => f.mockClear())
  resetHapticsForTest()
})

test('pool_link_opens_hackathon_in_sheet_over_pool', async () => {
  const { dlg } = await openSheet()
  expect(within(dlg).getByRole('heading', { name: 'Хакатон Бета' })).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: 'Пул', level: 1 })).toBeInTheDocument()
  expect(dlg).toHaveAttribute('aria-modal', 'true')
})

test('deep_link_opens_hackathon_full_screen', async () => {
  mockMe()
  server.use(http.get('*/api/hackathons/5', () => HttpResponse.json(detail)))
  renderApp('/hackathons/5')
  expect(await screen.findByRole('heading', { name: 'Хакатон Бета' })).toBeInTheDocument()
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('escape_closes_sheet', async () => {
  await openSheet()
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(screen.getByRole('heading', { name: 'Пул', level: 1 })).toBeInTheDocument()
})

test('backdrop_click_closes_sheet', async () => {
  await openSheet()
  const backdrop = document.querySelector('[data-sheet-backdrop]')
  expect(backdrop).not.toBeNull()
  fireEvent.click(backdrop!)
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(screen.getByRole('heading', { name: 'Пул', level: 1 })).toBeInTheDocument()
})

test('focus_moves_into_sheet_and_returns_to_opener', async () => {
  const { link, dlg } = await openSheet()
  await waitFor(() => expect(dlg.contains(document.activeElement)).toBe(true))
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(link).toHaveFocus()
})

test('tab_stays_inside_sheet', async () => {
  mockMe()
  server.use(
    http.get('*/api/hackathons', () => HttpResponse.json([hack])),
    http.get('*/api/hackathons/5', () =>
      HttpResponse.json({ ...detail, website: 'https://a.example', registration_url: 'https://b.example' }),
    ),
  )
  renderApp('/')
  await userEvent.click(await screen.findByRole('link', { name: /Хакатон Бета/ }))
  const dlg = await screen.findByRole('dialog', { name: 'Хакатон' })
  await within(dlg).findByRole('link', { name: 'Регистрация' })
  for (let i = 0; i < 6; i++) {
    await userEvent.tab()
    expect(dlg.contains(document.activeElement)).toBe(true)
  }
  for (let i = 0; i < 6; i++) {
    await userEvent.tab({ shift: true })
    expect(dlg.contains(document.activeElement)).toBe(true)
  }
})

test('telegram_back_button_closes_sheet_and_pool_hides_it', async () => {
  await openSheet()
  // у Пула кнопки нет, подписчик один — шторка
  expect(backClicks.size).toBe(1)
  expect(backShow).toHaveBeenCalled()
  backHide.mockClear()
  act(() => [...backClicks][0]())
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(screen.getByRole('heading', { name: 'Пул', level: 1 })).toBeInTheDocument()
  // шторка ушла — кнопка спрятана и без подписчиков
  expect(backClicks.size).toBe(0)
  expect(backHide).toHaveBeenCalled()
})

test('pool_stays_mounted_under_sheet', async () => {
  let poolFetches = 0
  mockMe()
  server.use(
    http.get('*/api/hackathons', () => {
      poolFetches++
      return HttpResponse.json([hack])
    }),
    http.get('*/api/hackathons/5', () => HttpResponse.json(detail)),
  )
  renderApp('/')
  const heading = await screen.findByRole('heading', { name: 'Пул', level: 1 })
  await userEvent.click(await screen.findByRole('link', { name: /Хакатон Бета/ }))
  await screen.findByRole('dialog', { name: 'Хакатон' })
  expect(screen.getByRole('heading', { name: 'Пул', level: 1 })).toBe(heading)
  expect(poolFetches).toBe(1)
})

test('sheet_release_rules', () => {
  const vh = 800 // открыта — y 80, закрыть — ниже 80 + 0.25·720 = 260
  expect(SHEET_OPEN).toBe(0.9)
  expect(resolveSheetRelease(270, 0, vh, 'open')).toBe('closed')
  expect(resolveSheetRelease(200, 0, vh, 'open')).toBe('open')
  expect(resolveSheetRelease(100, 700, vh, 'open')).toBe('closed')
  expect(resolveSheetRelease(30, 700, vh, 'full')).toBe('open')
  expect(resolveSheetRelease(100, -700, vh, 'open')).toBe('full')
  expect(resolveSheetRelease(30, 0, vh, 'open')).toBe('full')
  expect(resolveSheetRelease(50, 0, vh, 'full')).toBe('open')
})

/** Приложение с загруженными фичами motion (в main.tsx они ленивые): пружины и жесты живые. */
function renderAppWithMotion(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <LazyMotion features={motionFeatures} strict>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[path]}>
          <App />
        </MemoryRouter>
      </QueryClientProvider>
    </LazyMotion>,
  )
}

test('sheet_opens_at_90_percent', async () => {
  mockPool()
  renderAppWithMotion('/')
  await userEvent.click(await screen.findByRole('link', { name: /Хакатон Бета/ }))
  const dlg = await screen.findByRole('dialog', { name: 'Хакатон' })
  // въезжает до 90% высоты: сдвиг панели — 10% вьюпорта
  const want = window.innerHeight * 0.1
  await waitFor(() => expect(parseFloat(/translateY\(([-\d.]+)px\)/.exec(dlg.style.transform)?.[1] ?? 'NaN')).toBeCloseTo(want, 0))
  expect(dlg.querySelector('[data-sheet-scroll]')).toHaveAttribute('data-sheet-scroll', 'open')
})

test('sheet_open_content_scrolls', async () => {
  const settle = vi.spyOn(haptic, 'settle')
  try {
    mockPool()
    renderAppWithMotion('/')
    await userEvent.click(await screen.findByRole('link', { name: /Хакатон Бета/ }))
    const dlg = await screen.findByRole('dialog', { name: 'Хакатон' })
    await new Promise((r) => setTimeout(r, 600))
    const scroll = dlg.querySelector('[data-sheet-scroll]')!
    // на 90% содержимое читается прокруткой, как в полной высоте
    expect(scroll).toHaveClass('overflow-y-auto', 'touch-pan-y')
    const before = dlg.style.transform
    // палец вверх по содержимому — прокрутка, шторка стоит
    drag(scroll, [400, 380, 300, 200])
    await new Promise((r) => setTimeout(r, 300))
    expect(dlg.style.transform).toBe(before)
    expect(scroll).toHaveAttribute('data-sheet-scroll', 'open')
    expect(settle).not.toHaveBeenCalled()
    // у верха прокрутки вниз по содержимому — тянет шторку и закрывает
    drag(scroll, [300, 320, 700])
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  } finally {
    settle.mockRestore()
  }
})

test('pool_card_tap_single_haptic', async () => {
  mockPool()
  // с живыми жестами motion, как в приложении: whileTap и прочее не добавляют импульсов
  renderAppWithMotion('/')
  const link = await screen.findByRole('link', { name: /Хакатон Бета/ })
  // одно касание карточки хака: касание, отпускание, клик, въезд шторки
  await userEvent.click(link)
  await screen.findByRole('dialog', { name: 'Хакатон' })
  await new Promise((r) => setTimeout(r, 700))
  expect(sdkHapticCalls()).toBe(1)
  expect(sdkHaptic.impact).toHaveBeenCalledWith('light')
})

test('sheet_release_velocity_uses_last_100ms', () => {
  expect(releaseVelocity([{ t: 0, y: 0 }, { t: 400, y: 0 }, { t: 450, y: 30 }, { t: 500, y: 60 }])).toBe(600)
  expect(releaseVelocity([{ t: 10, y: 5 }])).toBe(0)
})

function drag(el: Element, ys: number[]) {
  const [y0, ...rest] = ys
  fireEvent.pointerDown(el, { pointerId: 1, button: 0, isPrimary: true, clientX: 0, clientY: y0 })
  for (const y of rest) fireEvent.pointerMove(el, { pointerId: 1, clientX: 0, clientY: y })
  fireEvent.pointerUp(el, { pointerId: 1, clientX: 0, clientY: ys[ys.length - 1] })
}

test('drag_handle_up_expands_with_one_settle_haptic', async () => {
  const settle = vi.spyOn(haptic, 'settle')
  try {
    const { dlg } = await openSheet()
    // въезд при открытии — без хаптики
    await new Promise((r) => setTimeout(r, 600))
    expect(settle).not.toHaveBeenCalled()
    expect(dlg.querySelector('[data-sheet-scroll]')).toHaveAttribute('data-sheet-scroll', 'open')
    drag(dlg.querySelector('[data-sheet-handle]')!, [400, 380, 200, 50])
    await waitFor(() => expect(settle).toHaveBeenCalledTimes(1))
    expect(dlg.querySelector('[data-sheet-scroll]')).toHaveAttribute('data-sheet-scroll', 'full')
  } finally {
    settle.mockRestore()
  }
})

test('drag_handle_down_past_threshold_closes', async () => {
  await openSheet()
  drag(document.querySelector('[data-sheet-handle]')!, [400, 420, 700])
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(screen.getByRole('heading', { name: 'Пул', level: 1 })).toBeInTheDocument()
})

test('open_sheet_paints_telegram_header_scrim_and_restores_on_close', async () => {
  await openSheet()
  expect(currentHeader()).toBe('scrim')
  expect(setHeader).toHaveBeenLastCalledWith(TG_HEX.light.scrim)
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(currentHeader()).toBe('bg')
  expect(setHeader).toHaveBeenLastCalledWith(TG_HEX.light.bg)
})

test('cancelled_drag_settles_back_without_haptic', async () => {
  const settle = vi.spyOn(haptic, 'settle')
  try {
    const { dlg } = await openSheet()
    await new Promise((r) => setTimeout(r, 600))
    const handle = dlg.querySelector('[data-sheet-handle]')!
    fireEvent.pointerDown(handle, { pointerId: 1, button: 0, isPrimary: true, clientX: 0, clientY: 400 })
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 0, clientY: 380 })
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 0, clientY: 300 })
    // систему отобрала жест (входящий звонок, жест ОС) — это не действие пользователя
    fireEvent.pointerCancel(handle, { pointerId: 1, clientX: 0, clientY: 300 })
    await new Promise((r) => setTimeout(r, 600))
    expect(settle).not.toHaveBeenCalled()
    expect(dlg.querySelector('[data-sheet-scroll]')).toHaveAttribute('data-sheet-scroll', 'open')
  } finally {
    settle.mockRestore()
  }
})

test('sheet_primary_action_pinned_in_footer_above_open_offset', async () => {
  mockPool()
  renderAppWithMotion('/')
  await userEvent.click(await screen.findByRole('link', { name: /Хакатон Бета/ }))
  const dlg = await screen.findByRole('dialog', { name: 'Хакатон' })
  const take = await within(dlg).findByRole('button', { name: 'Взять в команду' })
  // главное действие — в закреплённом низе шторки, не в прокрутке
  const footer = dlg.querySelector('[data-sheet-footer]')!
  expect(footer).toContainElement(take)
  expect(dlg.querySelector('[data-sheet-scroll]')).not.toContainElement(take)
  // низ панели на «открыта» за краем экрана на 10% вьюпорта — футер поднят ровно на столько
  const offset = window.innerHeight * 0.1
  await waitFor(() => expect(parseFloat(/translateY\(([-\d.]+)px\)/.exec((footer as HTMLElement).style.transform)?.[1] ?? 'NaN')).toBeCloseTo(-offset, 0))
  // а прокрутка добирает тот же сдвиг снизу: последнее в содержимом не прячется за краем
  expect((dlg.querySelector('[data-sheet-scroll]') as HTMLElement).style.paddingBottom).toContain(`${Math.ceil(offset)}px`)
  // во всю высоту футер стоит у нижнего края (сдвиг 0); тянем, когда въезд закончился
  await new Promise((r) => setTimeout(r, 600))
  drag(dlg.querySelector('[data-sheet-handle]')!, [400, 380, 200, 50])
  await waitFor(() => expect(dlg.querySelector('[data-sheet-scroll]')).toHaveAttribute('data-sheet-scroll', 'full'))
  await waitFor(() => expect(Math.abs(parseFloat(/translateY\(([-\d.]+)px\)/.exec((footer as HTMLElement).style.transform)?.[1] ?? '0'))).toBeLessThan(1))
})

test('sheet_footer_hidden_without_action_and_full_screen_keeps_inline_action', async () => {
  // не капитан — действия нет, пустой футер не рисуется
  mockMe({ teams: [{ id: 1, is_captain: false, name: 'Команда А' }] })
  server.use(
    http.get('*/api/hackathons', () => HttpResponse.json([hack])),
    http.get('*/api/hackathons/5', () => HttpResponse.json(detail)),
  )
  const { unmount } = renderApp('/')
  await userEvent.click(await screen.findByRole('link', { name: /Хакатон Бета/ }))
  const dlg = await screen.findByRole('dialog', { name: 'Хакатон' })
  await within(dlg).findByRole('heading', { name: 'Хакатон Бета' })
  expect(dlg.querySelector('[data-sheet-footer]')).toBeEmptyDOMElement()
  unmount()

  // экран целиком: кнопка на месте, без шторки и её футера
  mockMe()
  renderApp('/hackathons/5')
  expect(await screen.findByRole('button', { name: 'Взять в команду' })).toBeInTheDocument()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.querySelector('[data-sheet-footer]')).toBeNull()
})

test('sheet_taken_hack_opens_participation_instead_of_take', async () => {
  mockMe()
  server.use(
    http.get('*/api/hackathons', () => HttpResponse.json([hack])),
    http.get('*/api/hackathons/5', () =>
      HttpResponse.json({ ...detail, my_participations: [{ participation_id: 7, team_id: 1, status: 'considering' }] }),
    ),
  )
  renderApp('/')
  await userEvent.click(await screen.findByRole('link', { name: /Хакатон Бета/ }))
  const dlg = await screen.findByRole('dialog', { name: 'Хакатон' })
  const open = await within(dlg).findByRole('link', { name: 'Открыть участие' })
  expect(open).toHaveAttribute('href', '/p/7')
  expect(dlg.querySelector('[data-sheet-footer]')).toContainElement(open)
  expect(within(dlg).queryByRole('button', { name: 'Взять в команду' })).toBeNull()
})

test('take_conflict_refetches_and_shows_open_participation', async () => {
  mockMe()
  let taken = false
  server.use(
    http.get('*/api/hackathons', () => HttpResponse.json([hack])),
    http.get('*/api/hackathons/5', () =>
      HttpResponse.json({
        ...detail,
        my_participations: taken ? [{ participation_id: 7, team_id: 1, status: 'participating' }] : [],
      }),
    ),
    http.post('*/api/teams/1/participations', () => {
      // взяли с другого устройства, пока шторка была открыта
      taken = true
      return HttpResponse.json({ detail: 'Команда уже взяла этот хакатон' }, { status: 409 })
    }),
  )
  renderApp('/')
  await userEvent.click(await screen.findByRole('link', { name: /Хакатон Бета/ }))
  const dlg = await screen.findByRole('dialog', { name: 'Хакатон' })
  await userEvent.click(await within(dlg).findByRole('button', { name: 'Взять в команду' }))
  expect(await within(dlg).findByRole('link', { name: 'Открыть участие' })).toHaveAttribute('href', '/p/7')
  expect(within(dlg).queryByRole('button', { name: 'Взять в команду' })).toBeNull()
})

test('take_offers_only_teams_without_this_hack', async () => {
  mockMe({
    teams: [
      { id: 1, is_captain: true, name: 'Команда А' },
      { id: 2, is_captain: true, name: 'Команда Б' },
    ],
  })
  let posted = 0
  server.use(
    http.get('*/api/hackathons/5', () =>
      HttpResponse.json({ ...detail, my_participations: [{ participation_id: 7, team_id: 1, status: 'considering' }] }),
    ),
    http.post('*/api/teams/:tid/participations', ({ params }) => {
      posted = Number(params.tid)
      return HttpResponse.json({ detail: 'стоп' }, { status: 400 })
    }),
  )
  renderApp('/hackathons/5')
  // взявшая команда — строкой «В работе у» под заголовком; в выборе она видна, но недоступна
  expect(await screen.findByRole('link', { name: /В работе у «Команда А»/ })).toHaveAttribute('href', '/p/7')
  expect(screen.queryByRole('combobox')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Взять в команду…' }))
  const picker = await screen.findByRole('dialog', { name: 'Какой команде?' })
  expect(within(picker).getByRole('radio', { name: /Команда А/ })).toHaveAttribute('aria-disabled', 'true')
  await userEvent.click(within(picker).getByRole('radio', { name: 'Команда Б' }))
  await waitFor(() => expect(posted).toBe(2))
})

test('archived_hack_explains_why_take_is_gone', async () => {
  mockMe()
  server.use(http.get('*/api/hackathons/5', () => HttpResponse.json({ ...detail, status: 'archived' })))
  renderApp('/hackathons/5')
  expect(await screen.findByText('Регистрация закрыта — хак в архиве. Взять его уже нельзя.')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Взять в команду' })).toBeNull()
})

// ── Стек вложенных шторок, размеры, программное закрытие, футер (Task 7) ──

const translateY = (el: Element | null) =>
  parseFloat(/translateY\(([-\d.]+)px\)/.exec((el as HTMLElement | null)?.style.transform ?? '')?.[1] ?? '0')

/** Шторка с кнопкой, открывающей вторую поверх. onClose каждой — шпион и размонтирование. */
function Nested({ onOuter, onInner }: { onOuter: () => void; onInner: () => void }) {
  const [outer, setOuter] = useState(true)
  const [inner, setInner] = useState(false)
  if (!outer) return null
  return (
    <Sheet
      label="Внешняя"
      onClose={() => {
        onOuter()
        setOuter(false)
      }}
    >
      <button type="button" onClick={() => setInner(true)}>
        Выбрать
      </button>
      {inner && (
        <Sheet
          label="Внутренняя"
          size="auto"
          onClose={() => {
            onInner()
            setInner(false)
          }}
        >
          <button type="button">Вариант</button>
        </Sheet>
      )}
    </Sheet>
  )
}

function renderUi(ui: ReactNode, path = '/') {
  return render(
    <LazyMotion features={motionFeatures} strict>
      <MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>
    </LazyMotion>,
  )
}

async function openNested() {
  const onOuter = vi.fn()
  const onInner = vi.fn()
  renderUi(<Nested onOuter={onOuter} onInner={onInner} />)
  const outer = await screen.findByRole('dialog', { name: 'Внешняя' })
  await userEvent.click(within(outer).getByRole('button', { name: 'Выбрать' }))
  const inner = await screen.findByRole('dialog', { name: 'Внутренняя' })
  return { onOuter, onInner, outer, inner }
}

test('nested_sheet_escape_closes_only_top', async () => {
  const { onOuter, onInner } = await openNested()
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Внутренняя' })).toBeNull())
  expect(onInner).toHaveBeenCalledTimes(1)
  // нижняя не уезжала следом: ждём дольше её анимации закрытия
  await new Promise((r) => setTimeout(r, 600))
  expect(onOuter).not.toHaveBeenCalled()
  expect(screen.getByRole('dialog', { name: 'Внешняя' })).toBeInTheDocument()
  // следующий Esc — уже нижней
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(onOuter).toHaveBeenCalledTimes(1))
})

test('nested_sheet_back_button_closes_only_top', async () => {
  const { onOuter, onInner } = await openNested()
  // Telegram зовёт всех подписчиков разом
  act(() => [...backClicks].forEach((cb) => cb()))
  await waitFor(() => expect(onInner).toHaveBeenCalledTimes(1))
  await new Promise((r) => setTimeout(r, 600))
  expect(onOuter).not.toHaveBeenCalled()
  expect(screen.getByRole('dialog', { name: 'Внешняя' })).toBeInTheDocument()
})

test('nested_sheet_focus_stays_in_top', async () => {
  const focus = vi.spyOn(HTMLElement.prototype, 'focus')
  try {
    const { outer, inner } = await openNested()
    expect(inner.contains(document.activeElement)).toBe(true)
    focus.mockClear()
    // фокус ушёл в нижнюю шторку — верхняя возвращает его к себе, и на этом всё
    act(() => within(outer).getByRole('button', { name: 'Выбрать' }).focus())
    expect(inner.contains(document.activeElement)).toBe(true)
    expect(focus.mock.calls.length).toBeLessThanOrEqual(3)
  } finally {
    focus.mockRestore()
  }
})

test('nested_sheet_scrim_drawn_once', async () => {
  await openNested()
  const backdrops = document.querySelectorAll('[data-sheet-backdrop]')
  expect(backdrops).toHaveLength(2)
  expect(document.querySelectorAll('[data-sheet-backdrop].bg-scrim')).toHaveLength(1)
  // прозрачный фон верхней ловит нажатие и закрывает только её
  fireEvent.click(backdrops[1])
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Внутренняя' })).toBeNull())
  expect(screen.getByRole('dialog', { name: 'Внешняя' })).toBeInTheDocument()
})

test('nested_sheet_drag_moves_only_top', async () => {
  const { onOuter, onInner, inner } = await openNested()
  await new Promise((r) => setTimeout(r, 600))
  // жест внутри верхней всплывает по дереву React и в нижнюю — та его не берёт
  drag(inner.querySelector('[data-sheet-scroll]')!, [300, 320, 700])
  await waitFor(() => expect(onInner).toHaveBeenCalledTimes(1))
  await new Promise((r) => setTimeout(r, 600))
  expect(onOuter).not.toHaveBeenCalled()
})

/** Экран со своей «Назад» (как TeamManage) и шторкой поверх. */
function ScreenWithSheet() {
  useBackButton('/teams/1')
  const [open, setOpen] = useState(true)
  const { pathname } = useLocation()
  return (
    <>
      <p>Маршрут: {pathname}</p>
      {open && (
        <Sheet label="Пригласить" onClose={() => setOpen(false)}>
          <p>Содержимое</p>
        </Sheet>
      )}
    </>
  )
}

test('sheet_over_screen_back_does_not_navigate', async () => {
  render(
    <MemoryRouter initialEntries={['/teams/1', '/teams/1/manage']} initialIndex={1}>
      <Routes>
        <Route path="/teams/1" element={<p>Команда</p>} />
        <Route path="/teams/1/manage" element={<ScreenWithSheet />} />
      </Routes>
    </MemoryRouter>,
  )
  await screen.findByRole('dialog', { name: 'Пригласить' })
  expect(backClicks.size).toBe(2)
  act(() => [...backClicks].forEach((cb) => cb()))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(screen.getByText('Маршрут: /teams/1/manage')).toBeInTheDocument()
  // шторки нет — «Назад» снова у экрана
  act(() => [...backClicks].forEach((cb) => cb()))
  expect(await screen.findByText('Команда')).toBeInTheDocument()
})

function SizedSheet({ size, onClose = () => {} }: { size?: 'tall' | 'full' | 'auto'; onClose?: () => void }) {
  return (
    <Sheet label="Размер" size={size} onClose={onClose}>
      <p>Содержимое</p>
      <SheetFooter>
        <button type="button">Готово</button>
      </SheetFooter>
    </Sheet>
  )
}

test('sheet_footer_follows_open_detent_by_transform', async () => {
  for (const size of ['tall', 'full', 'auto'] as const) {
    const { unmount } = renderUi(<SizedSheet size={size} />)
    const dlg = await screen.findByRole('dialog', { name: 'Размер' })
    const footer = dlg.querySelector('[data-sheet-footer]')!
    expect(footer).toContainElement(within(dlg).getByRole('button', { name: 'Готово' }))
    // tall: в точке «открыта» футер поднят на сдвиг панели; full и auto — у края панели (0)
    const want = size === 'tall' ? -window.innerHeight * 0.1 : 0
    await waitFor(() => expect(translateY(footer)).toBeCloseTo(want, 0))
    expect(footer).toHaveClass('bg-sheet')
    unmount()
  }
})

test('sheet_full_size_starts_at_full', async () => {
  renderUi(<SizedSheet size="full" />)
  const dlg = await screen.findByRole('dialog', { name: 'Размер' })
  expect(dlg.querySelector('[data-sheet-scroll]')).toHaveAttribute('data-sheet-scroll', 'full')
  await new Promise((r) => setTimeout(r, 600))
  expect(translateY(dlg)).toBeCloseTo(0, 0)
  // отступ прокрутки — только safe-area, без сдвига точки «открыта»
  const pad = (dlg.querySelector('[data-sheet-scroll]') as HTMLElement).style.paddingBottom
  expect(pad).toContain('var(--app-bottom)')
  expect(pad).not.toContain(`${Math.ceil(window.innerHeight * 0.1)}px`)
  expect(dlg).toHaveClass('bg-sheet')
})

test('sheet_auto_size_closes_on_drag_down', async () => {
  const onClose = vi.fn()
  renderUi(<SizedSheet size="auto" onClose={onClose} />)
  const dlg = await screen.findByRole('dialog', { name: 'Размер' })
  // по высоте содержимого: прижата к низу, не выше 90%
  expect(dlg.style.bottom).toBe('0px')
  expect(dlg.style.maxHeight).toContain('90%')
  expect(dlg.querySelector('[data-sheet-scroll]')).toHaveAttribute('data-sheet-scroll', 'open')
  await new Promise((r) => setTimeout(r, 600))
  expect(translateY(dlg)).toBeCloseTo(0, 0)
  drag(dlg.querySelector('[data-sheet-handle]')!, [400, 420, 700])
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
})

test('sheet_locked_ignores_escape_and_scrim', async () => {
  const onClose = vi.fn()
  renderUi(
    <Sheet label="Занято" locked onClose={onClose}>
      <p>Отправляем…</p>
    </Sheet>,
  )
  const dlg = await screen.findByRole('dialog', { name: 'Занято' })
  await userEvent.keyboard('{Escape}')
  fireEvent.click(document.querySelector('[data-sheet-backdrop]')!)
  act(() => [...backClicks].forEach((cb) => cb()))
  await new Promise((r) => setTimeout(r, 600))
  drag(dlg.querySelector('[data-sheet-handle]')!, [400, 420, 700])
  await new Promise((r) => setTimeout(r, 600))
  expect(onClose).not.toHaveBeenCalled()
  expect(screen.getByRole('dialog', { name: 'Занято' })).toBeInTheDocument()
})

function CloseFromInside() {
  const { close } = useSheet()
  return (
    <button type="button" onClick={close}>
      Выбрать и закрыть
    </button>
  )
}

test('use_sheet_close_animates_then_calls_onClose', async () => {
  const onClose = vi.fn()
  renderUi(
    <Sheet label="Выбор" size="auto" onClose={onClose}>
      <CloseFromInside />
    </Sheet>,
  )
  const dlg = await screen.findByRole('dialog', { name: 'Выбор' })
  await new Promise((r) => setTimeout(r, 600))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Выбрать и закрыть' }))
  // сначала уезжает — родитель ещё не размонтировал
  expect(onClose).not.toHaveBeenCalled()
  await waitFor(() => expect(translateY(dlg)).toBeGreaterThan(50))
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
})

test('sheet_header_cancel_closes', async () => {
  const onClose = vi.fn()
  renderUi(
    <Sheet label="Новый хак" size="full" onClose={onClose}>
      <SheetHeader title="Новый хак" />
    </Sheet>,
  )
  const dlg = await screen.findByRole('dialog', { name: 'Новый хак' })
  expect(within(dlg).getByRole('heading', { name: 'Новый хак' })).toBeInTheDocument()
  await userEvent.click(within(dlg).getByRole('button', { name: 'Отмена' }))
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
})

test('sheet_footer_outside_sheet_is_sticky', () => {
  render(
    <SheetFooter>
      <button type="button">Сохранить</button>
    </SheetFooter>,
  )
  const btn = screen.getByRole('button', { name: 'Сохранить' })
  const box = btn.closest('[data-screen-footer]') as HTMLElement
  expect(box).not.toBeNull()
  // над таббаром и safe-area, на фоне экрана; шторочного футера нет
  expect(box).toHaveClass('sticky', 'bg-bg')
  expect(box.style.bottom).toContain('var(--app-bottom)')
  expect(document.querySelector('[data-sheet-footer]')).toBeNull()
})

test('sheet_footer_shows_inline_error', async () => {
  const error = new ApiError('x', { status: 0, detail: null, kind: 'network' })
  renderUi(
    <Sheet label="Форма" onClose={() => {}}>
      <SheetFooter error={error}>
        <button type="button">Отправить</button>
      </SheetFooter>
    </Sheet>,
  )
  const dlg = await screen.findByRole('dialog', { name: 'Форма' })
  const footer = dlg.querySelector('[data-sheet-footer]')!
  const alert = within(footer as HTMLElement).getByRole('alert')
  expect(alert).toHaveTextContent('Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.')
  // ошибка над кнопкой
  const btn = within(footer as HTMLElement).getByRole('button', { name: 'Отправить' })
  expect(alert.compareDocumentPosition(btn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

/** Шторка-форма с несохранёнными правками. */
function DirtySheet({ onClose }: { onClose: () => void }) {
  const [open, setOpen] = useState(true)
  if (!open) return null
  return (
    <Sheet
      label="Ссылка"
      size="auto"
      dirty
      onClose={() => {
        onClose()
        setOpen(false)
      }}
    >
      <SheetHeader title="Ссылка" />
      <input aria-label="Адрес" defaultValue="https://x.example" />
    </Sheet>
  )
}

test('dirty_sheet_asks_before_close', async () => {
  const onClose = vi.fn()
  renderUi(<DirtySheet onClose={onClose} />)
  await screen.findByRole('dialog', { name: 'Ссылка' })
  fireEvent.click(document.querySelector('[data-sheet-backdrop]')!)
  const ask = await screen.findByRole('alertdialog', { name: 'Не сохранять изменения?' })
  expect(ask).toHaveAccessibleDescription('Правки в этой шторке пропадут.')
  expect(onClose).not.toHaveBeenCalled()
  // «Отмена» в шапке формы — тоже через вопрос; «Не сохранять» — закрыть форму
  await userEvent.click(within(ask).getByRole('button', { name: 'Не сохранять' }))
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(screen.queryByRole('alertdialog')).toBeNull()
})

test('dirty_sheet_keep_editing_stays_open', async () => {
  const onClose = vi.fn()
  renderUi(<DirtySheet onClose={onClose} />)
  const dlg = await screen.findByRole('dialog', { name: 'Ссылка' })
  await new Promise((r) => setTimeout(r, 600))
  // свайп за порог — вопрос, а форма возвращается на место
  drag(dlg.querySelector('[data-sheet-handle]')!, [400, 420, 700])
  const ask = await screen.findByRole('alertdialog', { name: 'Не сохранять изменения?' })
  await userEvent.click(within(ask).getByRole('button', { name: 'Продолжить правку' }))
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  await waitFor(() => expect(translateY(dlg)).toBeCloseTo(0, 0))
  expect(onClose).not.toHaveBeenCalled()
  expect(screen.getByRole('dialog', { name: 'Ссылка' })).toBeInTheDocument()
  expect(screen.getByLabelText('Адрес')).toHaveValue('https://x.example')
  // Esc и «Отмена» шапки — тоже вопрос, а не закрытие
  await userEvent.click(within(dlg).getByRole('button', { name: 'Отмена' }))
  expect(await screen.findByRole('alertdialog', { name: 'Не сохранять изменения?' })).toBeInTheDocument()
  // Esc закрывает только вопрос (он сверху)
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  await new Promise((r) => setTimeout(r, 600))
  expect(onClose).not.toHaveBeenCalled()
})
