import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import type { components } from '../api/schema'
import { haptic } from '../lib/haptics'
import { server } from '../test/setup'
import { mockMe, renderApp } from '../test/utils'

type ReviewCard = components['schemas']['ReviewCard']

// подтверждение закрытия Mini App — подменяем только closingBehavior, остальной SDK настоящий
const closing = vi.hoisted(() => ({
  isMounted: vi.fn(() => true),
  mount: { ifAvailable: vi.fn() },
  enableConfirmation: { ifAvailable: vi.fn() },
  disableConfirmation: { ifAvailable: vi.fn() },
}))
vi.mock('@telegram-apps/sdk-react', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  closingBehavior: closing,
}))

const ready = (over: Partial<ReviewCard> = {}): ReviewCard => ({
  hack: {
    id: 7, title: 'Хак Икс', organizer: 'Сбер', description: 'Описание', starts_on: '2026-11-12', ends_on: '2026-11-14',
    format: 'online', location: 'Москва', prize: '1 000 000 ₽', team_size: '2–5', registration_url: '', website: '',
    banner_url: '', tags: [], status: 'review', links: [],
  },
  source_url: 'https://www.example.ru/hack',
  submitted_by: { id: 20, display_name: 'Аня', username: 'anya' },
  brief_status: 'ready',
  brief: {
    summary: 'Командный хак про ИИ-агентов для банка.', audience: 'Бэкендерам и ML', highlights: ['Менторы из индустрии'],
    red_flags: [], verdict: 'take', verdict_reason: 'Близко к нашему стеку', registration_closes_at: null,
  },
  brief_error: '',
  facts: {
    registration_closes_at: '2026-11-10T23:59', registration_source: 'event', starts_on: '2026-11-12', ends_on: '2026-11-14',
    duration_days: 3,
    timeline: [
      { label: 'Конец регистрации', at: '2026-11-10T23:59', kind: 'registration' },
      { label: 'Старт', at: '2026-11-12', kind: 'start' },
      { label: 'Финиш', at: '2026-11-14', kind: 'end' },
    ],
    flags: ['Нет ссылки на регистрацию'],
  },
  flags: ['Нет ссылки на регистрацию'],
  duplicates: [{ id: 3, title: 'Старый хак' }],
  stage_count: 2,
  case_count: 3,
  ...over,
})

function setup(cards: ReviewCard[]) {
  mockMe({ is_superadmin: true })
  server.use(
    http.get('*/api/users', () => HttpResponse.json([])),
    http.get('*/api/hackathons', () => HttpResponse.json([])),
    http.get('*/api/review', () => HttpResponse.json(cards)),
  )
}

/** Перехват POST решения: тело последнего запроса и число запросов. */
function captureReview(status = 204, detail?: string) {
  const got: { bodies: unknown[] } = { bodies: [] }
  server.use(
    http.post('*/api/hackathons/7/review', async ({ request }) => {
      got.bodies.push(await request.json())
      return status === 204 ? new HttpResponse(null, { status }) : HttpResponse.json({ detail }, { status })
    }),
  )
  return got
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ shouldAdvanceTime: true })
  vi.setSystemTime(new Date('2026-10-30T12:00:00+03:00'))
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

const user = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime })

test('ready_brief_renders_dossier', async () => {
  setup([ready()])
  renderApp('/admin')
  expect(await screen.findByRole('heading', { name: 'Хак Икс' })).toBeInTheDocument()
  expect(screen.getByText('Брать')).toBeInTheDocument()
  expect(screen.getByText('Близко к нашему стеку')).toBeInTheDocument()
  expect(screen.getByText('Командный хак про ИИ-агентов для банка.')).toBeInTheDocument()
  expect(screen.getByText('Регистрация до 10 ноя')).toBeInTheDocument()
  expect(screen.getByText('11 дней')).toBeInTheDocument()
  expect(screen.getByText('Нет ссылки на регистрацию')).toBeInTheDocument()
  expect(screen.getByText('Похоже на уже добавленное:')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Старый хак' })).toHaveAttribute('href', '/hackathons/3')
  expect(screen.getByRole('link', { name: 'example.ru' })).toHaveAttribute('href', 'https://www.example.ru/hack')
  expect(screen.getByText('Автор: Аня')).toBeInTheDocument()
  expect(screen.getByText('2 этапа')).toBeInTheDocument()
  expect(screen.getByText('3 кейса')).toBeInTheDocument()
})

test.each([
  ['maybe', 'Подумать'],
  ['skip', 'Мимо'],
] as const)('verdict_%s_label', async (verdict, label) => {
  const c = ready()
  c.brief = { ...c.brief!, verdict }
  setup([c])
  renderApp('/admin')
  expect(await screen.findByText(label)).toBeInTheDocument()
})

test('pending_brief_shows_progress_and_code_facts', async () => {
  setup([ready({ brief_status: 'pending', brief: null })])
  renderApp('/admin')
  expect(await screen.findByText('ИИ собирает досье…')).toBeInTheDocument()
  expect(screen.getByText('Регистрация до 10 ноя')).toBeInTheDocument()
  expect(screen.getByText('Нет ссылки на регистрацию')).toBeInTheDocument()
  expect(screen.getByText('онлайн')).toBeInTheDocument()
  expect(screen.queryByText('Брать')).toBeNull()
})

test('failed_brief_offers_rebuild', async () => {
  setup([ready({ brief_status: 'failed', brief: null, brief_error: 'Таймаут модели' })])
  let rebuilt = false
  server.use(http.post('*/api/hackathons/7/brief', () => { rebuilt = true; return new HttpResponse(null, { status: 202 }) }))
  renderApp('/admin')
  expect(await screen.findByText('ИИ не справился')).toBeInTheDocument()
  expect(screen.getByText('ИИ не ответил вовремя')).toBeInTheDocument()
  expect(screen.queryByText('Таймаут модели')).toBeNull()
  await user().click(screen.getByRole('button', { name: 'Собрать заново' }))
  await waitFor(() => expect(rebuilt).toBe(true))
})

test('approve_waits_for_toast_then_posts', async () => {
  setup([ready()])
  const got = captureReview()
  const success = vi.spyOn(haptic, 'success')
  const tap = vi.spyOn(haptic, 'tap')
  renderApp('/admin')
  await user().click(await screen.findByRole('button', { name: 'Опубликовать' }))
  expect(await screen.findByText('Опубликовано «Хак Икс»')).toBeInTheDocument()
  expect(success).toHaveBeenCalledOnce()
  expect(tap).not.toHaveBeenCalled()
  expect(screen.queryByRole('heading', { name: 'Хак Икс' })).toBeNull()
  // до конца тоста — ни одного запроса
  await act(() => vi.advanceTimersByTimeAsync(3000))
  expect(got.bodies).toEqual([])
  await act(() => vi.advanceTimersByTimeAsync(1500))
  await waitFor(() => expect(got.bodies).toEqual([{ approve: true }]))
})

test('undo_brings_card_back_without_post', async () => {
  setup([ready()])
  const got = captureReview()
  renderApp('/admin')
  const u = user()
  await u.click(await screen.findByRole('button', { name: 'Отклонить' }))
  expect(await screen.findByText('Отклонено «Хак Икс»')).toBeInTheDocument()
  await u.click(screen.getByRole('button', { name: 'Вернуть' }))
  expect(await screen.findByRole('heading', { name: 'Хак Икс' })).toBeInTheDocument()
  await act(() => vi.advanceTimersByTimeAsync(5000))
  expect(got.bodies).toEqual([])
})

test('reject_posts_false_after_toast', async () => {
  setup([ready()])
  const got = captureReview()
  const snooze = vi.spyOn(haptic, 'snooze')
  renderApp('/admin')
  await user().click(await screen.findByRole('button', { name: 'Отклонить' }))
  expect(snooze).toHaveBeenCalledOnce()
  await act(() => vi.advanceTimersByTimeAsync(4500))
  await waitFor(() => expect(got.bodies).toEqual([{ approve: false }]))
})

test('swipe_left_rejects', async () => {
  setup([ready()])
  const got = captureReview()
  renderApp('/admin')
  const title = await screen.findByRole('heading', { name: 'Хак Икс' })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    { x: 0, y: 0, top: 0, left: 0, right: 300, bottom: 80, width: 300, height: 80, toJSON: () => ({}) } as DOMRect,
  )
  fireEvent.pointerDown(title, { pointerId: 1, button: 0, isPrimary: true, clientX: 250, clientY: 100 })
  fireEvent.pointerMove(title, { pointerId: 1, clientX: 240, clientY: 100 })
  fireEvent.pointerMove(title, { pointerId: 1, clientX: 60, clientY: 100 })
  fireEvent.pointerUp(title, { pointerId: 1, clientX: 60, clientY: 100 })
  expect(await screen.findByText('Отклонено «Хак Икс»')).toBeInTheDocument()
  await act(() => vi.advanceTimersByTimeAsync(4500))
  await waitFor(() => expect(got.bodies).toEqual([{ approve: false }]))
})

test('post_error_returns_card_with_alert', async () => {
  setup([ready()])
  captureReview(409, 'Хакатон уже не на ревью')
  renderApp('/admin')
  await user().click(await screen.findByRole('button', { name: 'Опубликовать' }))
  await act(() => vi.advanceTimersByTimeAsync(4500))
  expect(await screen.findByRole('alert')).toHaveTextContent('Хакатон уже не на ревью')
  expect(await screen.findByRole('heading', { name: 'Хак Икс' })).toBeInTheDocument()
})

test('new_decision_commits_previous_first', async () => {
  const second = ready({ hack: { ...ready().hack, id: 8, title: 'Хак Два' } })
  setup([ready(), second])
  const got = captureReview()
  let secondBody: unknown = null
  server.use(http.post('*/api/hackathons/8/review', async ({ request }) => {
    secondBody = await request.json()
    return new HttpResponse(null, { status: 204 })
  }))
  renderApp('/admin')
  const u = user()
  await u.click(await screen.findByRole('button', { name: 'Опубликовать' }))
  expect(await screen.findByRole('heading', { name: 'Хак Два' })).toBeInTheDocument()
  // за окном защиты от двойного тапа
  await act(() => vi.advanceTimersByTimeAsync(700))
  await u.click(screen.getByRole('button', { name: 'Отклонить' }))
  await waitFor(() => expect(got.bodies).toEqual([{ approve: true }]))
  expect(secondBody).toBeNull()
  expect(screen.getByText('Отклонено «Хак Два»')).toBeInTheDocument()
})

test('edit_opens_draft_form_in_sheet', async () => {
  setup([ready()])
  server.use(http.get('*/api/hackathons/7', () => HttpResponse.json({
    ...ready().hack, stages: [], cases: [], submitted_by: 20,
  })))
  renderApp('/admin')
  await user().click(await screen.findByRole('button', { name: 'Править' }))
  const dialog = await screen.findByRole('dialog')
  expect(await within(dialog).findByDisplayValue('Хак Икс')).toBeInTheDocument()
})

test('edit_sheet_saves_from_pinned_footer', async () => {
  setup([ready()])
  let body: { draft: { title: string } } | null = null
  server.use(
    http.get('*/api/hackathons/7', () => HttpResponse.json({ ...ready().hack, stages: [], cases: [], submitted_by: 20 })),
    http.put('*/api/hackathons/7', async ({ request }) => {
      body = (await request.json()) as typeof body
      return HttpResponse.json({ ...ready().hack, stages: [], cases: [], submitted_by: 20 })
    }),
  )
  renderApp('/admin')
  await user().click(await screen.findByRole('button', { name: 'Править' }))
  const dialog = await screen.findByRole('dialog', { name: 'Правка хакатона' })
  const title = await within(dialog).findByLabelText('Название')
  const footer = dialog.querySelector('[data-sheet-footer]') as HTMLElement
  const save = within(footer).getByRole('button', { name: 'Сохранить' })

  // ошибка проверки — у закреплённой кнопки, запрос не уходит
  await user().clear(title)
  await user().click(save)
  expect(within(footer).getByRole('alert')).toHaveTextContent('Укажите название хакатона')
  expect(body).toBeNull()

  await user().type(title, 'Хак Игрек')
  await user().click(save)
  await waitFor(() => expect(body?.draft.title).toBe('Хак Игрек'))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

test('deck_actions_fit_narrow_screen', async () => {
  setup([ready()])
  renderApp('/admin')
  const publish = await screen.findByRole('button', { name: 'Опубликовать' })
  const row = publish.parentElement!
  expect(row).toHaveAttribute('data-deck-actions')
  // решения — две равные колонки, сжимаемые ниже ширины текста (min-w-0); без колонки auto под «Править»,
  // из-за которой на 390px «Опубликовать» уезжала за край
  expect(row).toHaveClass('grid', 'grid-cols-2')
  expect(row.className).not.toMatch(/grid-cols-\[/)
  expect(publish).toHaveClass('min-w-0')
  expect(within(row).getByRole('button', { name: 'Отклонить' })).toHaveClass('min-w-0')
  expect(within(row).getByRole('button', { name: 'Править' })).toHaveClass('col-span-2')
})

test('empty_queue', async () => {
  setup([])
  renderApp('/admin')
  expect(await screen.findByText('Очередь пуста')).toBeInTheDocument()
})

test('leaving_with_open_toast_commits', async () => {
  setup([ready()])
  const got = captureReview()
  const { unmount } = renderApp('/admin')
  await user().click(await screen.findByRole('button', { name: 'Опубликовать' }))
  expect(await screen.findByText('Опубликовано «Хак Икс»')).toBeInTheDocument()
  expect(got.bodies).toEqual([])
  unmount()
  await waitFor(() => expect(got.bodies).toEqual([{ approve: true }]))
})

test('polls_while_brief_pending', async () => {
  mockMe({ is_superadmin: true })
  let calls = 0
  server.use(
    http.get('*/api/users', () => HttpResponse.json([])),
    http.get('*/api/hackathons', () => HttpResponse.json([])),
    http.get('*/api/review', () => {
      calls++
      return HttpResponse.json([calls === 1 ? ready({ brief_status: 'pending', brief: null }) : ready()])
    }),
  )
  renderApp('/admin')
  expect(await screen.findByText('ИИ собирает досье…')).toBeInTheDocument()
  await act(() => vi.advanceTimersByTimeAsync(5100))
  expect(await screen.findByText('Брать')).toBeInTheDocument()
  // досье готово — опрос остановился
  await act(() => vi.advanceTimersByTimeAsync(11000))
  expect(calls).toBe(2)
})

test('failed_brief_unparsable_answer_reason', async () => {
  setup([ready({ brief_status: 'failed', brief: null, brief_error: 'ответ не по схеме досье' })])
  renderApp('/admin')
  expect(await screen.findByText('ИИ вернул неразборчивый ответ')).toBeInTheDocument()
  expect(screen.queryByText('ответ не по схеме досье')).toBeNull()
})

test('stale_brief_shows_rebuild_indicator_over_dimmed_old_text', async () => {
  mockMe({ is_superadmin: true })
  let calls = 0
  server.use(
    http.get('*/api/users', () => HttpResponse.json([])),
    http.get('*/api/hackathons', () => HttpResponse.json([])),
    http.get('*/api/review', () => {
      calls++
      // хак правили: сервер отдаёт pending, но со старым досье
      return HttpResponse.json([calls === 1 ? ready({ brief_status: 'pending' }) : ready()])
    }),
  )
  renderApp('/admin')
  expect(await screen.findByText('ИИ пересобирает досье…')).toBeInTheDocument()
  const old = screen.getByText('Командный хак про ИИ-агентов для банка.')
  expect(old.closest('.opacity-50')).not.toBeNull()
  expect(screen.queryByText('ИИ собирает досье…')).toBeNull()
  await act(() => vi.advanceTimersByTimeAsync(5100))
  await waitFor(() => expect(screen.queryByText('ИИ пересобирает досье…')).toBeNull())
  expect(screen.getByText('Брать')).toBeInTheDocument()
  expect(screen.getByText('Командный хак про ИИ-агентов для банка.').closest('.opacity-50')).toBeNull()
})

test('double_tap_decides_only_first_card', async () => {
  const second = ready({ hack: { ...ready().hack, id: 8, title: 'Хак Два' } })
  setup([ready(), second])
  const got = captureReview()
  let secondBody: unknown = null
  server.use(http.post('*/api/hackathons/8/review', async ({ request }) => {
    secondBody = await request.json()
    return new HttpResponse(null, { status: 204 })
  }))
  renderApp('/admin')
  const u = user()
  await u.click(await screen.findByRole('button', { name: 'Опубликовать' }))
  await u.click(screen.getByRole('button', { name: 'Опубликовать' }))
  expect(await screen.findByText('Опубликовано «Хак Икс»')).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: 'Хак Два' })).toBeInTheDocument()
  expect(screen.queryByText('Опубликовано «Хак Два»')).toBeNull()
  expect(got.bodies).toEqual([])
  // за окном — второе решение проходит и коммитит первое
  await act(() => vi.advanceTimersByTimeAsync(700))
  await u.click(screen.getByRole('button', { name: 'Опубликовать' }))
  expect(await screen.findByText('Опубликовано «Хак Два»')).toBeInTheDocument()
  await waitFor(() => expect(got.bodies).toEqual([{ approve: true }]))
  expect(secondBody).toBeNull()
})

function hide(kind: 'visibilitychange' | 'pagehide') {
  if (kind === 'pagehide') {
    window.dispatchEvent(new Event('pagehide'))
    return
  }
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
  try {
    document.dispatchEvent(new Event('visibilitychange'))
  } finally {
    delete (document as { visibilityState?: unknown }).visibilityState
  }
}

test.each(['visibilitychange', 'pagehide'] as const)('%s_commits_pending_decision_at_once', async (kind) => {
  vi.stubEnv('VITE_DEV_INIT_DATA', 'query_id=1')
  setup([ready()])
  const got: { bodies: unknown[]; auth: (string | null)[] } = { bodies: [], auth: [] }
  server.use(
    http.post('*/api/hackathons/7/review', async ({ request }) => {
      got.auth.push(request.headers.get('authorization'))
      got.bodies.push(await request.json())
      return new HttpResponse(null, { status: 204 })
    }),
  )
  renderApp('/admin')
  await user().click(await screen.findByRole('button', { name: 'Опубликовать' }))
  expect(await screen.findByText('Опубликовано «Хак Икс»')).toBeInTheDocument()
  expect(got.bodies).toEqual([])
  act(() => hide(kind))
  await waitFor(() => expect(got.bodies).toEqual([{ approve: true }]))
  expect(got.auth).toEqual(['tma query_id=1'])
  // решение ушло — «Вернуть» больше не предлагаем, тост не шлёт его второй раз
  await waitFor(() => expect(screen.queryByText('Опубликовано «Хак Икс»')).toBeNull())
  await act(() => vi.advanceTimersByTimeAsync(5000))
  expect(got.bodies).toHaveLength(1)
})

test('keepalive_helper_sends_review_with_auth', async () => {
  vi.stubEnv('VITE_DEV_INIT_DATA', 'query_id=1')
  const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }))
  const { postReviewKeepalive } = await import('../api/client')
  await postReviewKeepalive(7, false)
  const [url, init] = spy.mock.calls[0] as [string, RequestInit]
  expect(url).toMatch(/\/api\/hackathons\/7\/review$/)
  expect(init).toMatchObject({ method: 'POST', keepalive: true, body: JSON.stringify({ approve: false }) })
  expect(new Headers(init.headers).get('Authorization')).toBe('tma query_id=1')
})

test('closing_confirmation_on_while_decision_pending', async () => {
  setup([ready()])
  const got = captureReview()
  renderApp('/admin')
  const u = user()
  await u.click(await screen.findByRole('button', { name: 'Отклонить' }))
  expect(closing.enableConfirmation.ifAvailable).toHaveBeenCalledTimes(1)
  expect(closing.disableConfirmation.ifAvailable).not.toHaveBeenCalled()
  await u.click(screen.getByRole('button', { name: 'Вернуть' }))
  expect(closing.disableConfirmation.ifAvailable).toHaveBeenCalledTimes(1)
  await u.click(await screen.findByRole('button', { name: 'Опубликовать' }))
  expect(closing.enableConfirmation.ifAvailable).toHaveBeenCalledTimes(2)
  await act(() => vi.advanceTimersByTimeAsync(4500))
  await waitFor(() => expect(got.bodies).toEqual([{ approve: true }]))
  expect(closing.disableConfirmation.ifAvailable).toHaveBeenCalledTimes(2)
})

test('network_error_returns_card_with_offline_text_and_refetches', async () => {
  mockMe({ is_superadmin: true })
  let gets = 0
  server.use(
    http.get('*/api/users', () => HttpResponse.json([])),
    http.get('*/api/hackathons', () => HttpResponse.json([])),
    http.get('*/api/review', () => {
      gets++
      return HttpResponse.json([ready()])
    }),
    http.post('*/api/hackathons/7/review', () => HttpResponse.error()),
  )
  renderApp('/admin')
  await user().click(await screen.findByRole('button', { name: 'Опубликовать' }))
  await act(() => vi.advanceTimersByTimeAsync(4500))
  expect(await screen.findByRole('alert')).toHaveTextContent('Нет связи — решение не применено')
  expect(await screen.findByRole('heading', { name: 'Хак Икс' })).toBeInTheDocument()
  await waitFor(() => expect(gets).toBe(2))
})
