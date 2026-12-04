import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { teamColor } from '../lib/calendar'
import { haptic } from '../lib/haptics'
import { server } from '../test/setup'
import { mockMe, renderApp } from '../test/utils'

const a = (state_id: number, event_title: string, due_at: string | null) => ({
  state_id, event_title, due_at, action_url: null, hack_title: 'Хак', kind: 'personal',
  participation_id: 7, snoozed_until: null, team_name: 'Команда А',
})

// как в API: POST /done отдаёт ActionStateOut
const doneOut = (state_id: number) => ({ state_id, done_at: '2026-10-30T09:00:00Z', snoozed_until: null })

// в jsdom нет WebGL: секундомер на полосе честно остаётся постером, без шума «Not implemented»
const originalGetContext = HTMLCanvasElement.prototype.getContext
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-30T12:00:00+03:00'))
  HTMLCanvasElement.prototype.getContext = vi.fn(() => null) as never
})
afterEach(() => {
  vi.useRealTimers()
  HTMLCanvasElement.prototype.getContext = originalGetContext
})

test('lists_actions_sorted_by_due', async () => {
  mockMe()
  server.use(
    http.get('*/api/me/actions', () =>
      HttpResponse.json([
        a(1, 'Без срока', null),
        a(2, 'Поздно', '2026-11-20T10:00:00Z'),
        a(3, 'Рано', '2026-11-05T10:00:00Z'),
      ]),
    ),
  )
  renderApp('/my')
  // «Рано» — ещё и заголовок полосы (ближайший дедлайн); ждём именно карточку
  await screen.findByText('Рано', { selector: '[data-title]' })
  const titles = screen.getAllByRole('listitem').map((li) => li.querySelector('[data-title]')?.textContent)
  expect(titles).toEqual(['Рано', 'Поздно', 'Без срока'])
})

test('band_counts_to_nearest_future_skipping_overdue', async () => {
  mockMe()
  server.use(http.get('*/api/me/actions', () => HttpResponse.json([
    a(1, 'Просроченное', '2026-10-29T10:00:00+03:00'),
    a(2, 'Зарегистрироваться', '2026-11-01T23:59:00+03:00'),
  ])))
  renderApp('/my')
  // h1 экрана — «Дела»; ближайший дедлайн — заголовок полосы-карточки
  expect(await screen.findByRole('heading', { level: 2, name: 'Зарегистрироваться' })).toBeInTheDocument()
  expect(screen.getByText('просрочено')).toBeInTheDocument()
})

test('band_says_no_deadlines_when_only_overdue', async () => {
  mockMe()
  server.use(http.get('*/api/me/actions', () => HttpResponse.json([a(1, 'Старое', '2026-10-29T10:00:00+03:00')])))
  renderApp('/my')
  expect(await screen.findByText('Сроков нет')).toBeInTheDocument()
})

test('done_shows_undo_toast_and_undo_posts', async () => {
  mockMe()
  let undone = false
  server.use(
    http.get('*/api/me/actions', () => HttpResponse.json([a(5, 'Скачать сертификат', null)])),
    http.post('*/api/actions/5/done', () => HttpResponse.json(doneOut(5))),
    http.post('*/api/actions/5/undo', () => { undone = true; return new HttpResponse(null, { status: 204 }) }),
  )
  renderApp('/my')
  await userEvent.click(await screen.findByRole('checkbox', { name: 'Отметить: Скачать сертификат' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Вернуть' }))
  await waitFor(() => expect(undone).toBe(true))
})

test('done_error_keeps_card_and_shows_alert_without_toast', async () => {
  mockMe()
  server.use(
    http.get('*/api/me/actions', () => HttpResponse.json([a(5, 'Скачать сертификат', null)])),
    http.post('*/api/actions/5/done', () => HttpResponse.json({ detail: 'Нет прав на эту отметку' }, { status: 403 })),
  )
  renderApp('/my')
  await userEvent.click(await screen.findByRole('checkbox', { name: 'Отметить: Скачать сертификат' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Нет прав на эту отметку')
  expect(screen.queryByRole('button', { name: 'Вернуть' })).toBeNull()
  expect(screen.getByText('Скачать сертификат')).toBeInTheDocument()
})

// --- свайп: строка возвращается, если «Сделано» не закрепилось ---

const WIDTH = 300
function swipeRight(el: HTMLElement) {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    { x: 0, y: 0, top: 0, left: 0, right: WIDTH, bottom: 80, width: WIDTH, height: 80, toJSON: () => ({}) } as DOMRect,
  )
  const pts: Array<[number, number]> = [[10, 100], [20, 101], [80, 102], [160, 102]]
  fireEvent.pointerDown(el, { pointerId: 1, button: 0, isPrimary: true, clientX: pts[0][0], clientY: pts[0][1] })
  for (const [x, y] of pts.slice(1)) fireEvent.pointerMove(el, { pointerId: 1, clientX: x, clientY: y })
  fireEvent.pointerUp(el, { pointerId: 1, clientX: 160, clientY: 102 })
}
const rowOf = (title: string) => screen.getByText(title, { selector: '[data-title]' }).closest('li') as HTMLElement

test('swipe_done_error_brings_row_back', async () => {
  mockMe()
  let posted = false
  server.use(
    http.get('*/api/me/actions', () => HttpResponse.json([a(5, 'Скачать сертификат', null)])),
    http.post('*/api/actions/5/done', () => { posted = true; return HttpResponse.json({ detail: 'Нет прав на эту отметку' }, { status: 403 }) }),
  )
  renderApp('/my')
  swipeRight(await screen.findByText('Скачать сертификат'))
  await waitFor(() => expect(posted).toBe(true), { timeout: 3000 })
  expect(await screen.findByRole('alert')).toHaveTextContent('Нет прав на эту отметку')
  await waitFor(() => expect(rowOf('Скачать сертификат')).not.toHaveAttribute('aria-hidden'))
  expect(rowOf('Скачать сертификат')).not.toHaveAttribute('data-gone')
  expect(screen.getByRole('checkbox', { name: 'Отметить: Скачать сертификат' })).toBeEnabled()
  vi.restoreAllMocks()
})

test('swipe_done_then_undo_brings_row_back', async () => {
  mockMe()
  let undone = false
  server.use(
    http.get('*/api/me/actions', () => HttpResponse.json([a(5, 'Скачать сертификат', null)])),
    http.post('*/api/actions/5/done', () => HttpResponse.json(doneOut(5))),
    http.post('*/api/actions/5/undo', () => { undone = true; return new HttpResponse(null, { status: 204 }) }),
  )
  renderApp('/my')
  swipeRight(await screen.findByText('Скачать сертификат'))
  const undo = await screen.findByRole('button', { name: 'Вернуть' }, { timeout: 3000 })
  // строка улетела и спрятана, пока «Сделано» в силе
  expect(rowOf('Скачать сертификат')).toHaveAttribute('aria-hidden', 'true')
  await userEvent.click(undo)
  await waitFor(() => expect(undone).toBe(true))
  await waitFor(() => expect(rowOf('Скачать сертификат')).not.toHaveAttribute('aria-hidden'))
  vi.restoreAllMocks()
})

test('second_done_replaces_toast', async () => {
  mockMe()
  server.use(
    http.get('*/api/me/actions', () => HttpResponse.json([a(5, 'Первое', null), a(6, 'Второе', null)])),
    http.post('*/api/actions/:id/done', ({ params }) => HttpResponse.json(doneOut(Number(params.id)))),
  )
  renderApp('/my')
  await userEvent.click(await screen.findByRole('checkbox', { name: 'Отметить: Первое' }))
  await screen.findByRole('button', { name: 'Вернуть' })
  await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Отметить: Второе' })).toBeEnabled())
  await userEvent.click(screen.getByRole('checkbox', { name: 'Отметить: Второе' }))
  await waitFor(() => expect(screen.getAllByRole('status')).toHaveLength(1))
  expect(screen.getAllByRole('button', { name: 'Вернуть' })).toHaveLength(1)
})

const openMenu = async (title: string) => {
  await userEvent.click(await screen.findByRole('button', { name: `Ещё: ${title}` }))
  return within(await screen.findByRole('dialog', { name: title }))
}

test('snooze_button_posts_and_shows_chip_after_refetch', async () => {
  mockMe()
  let snoozed = false
  server.use(
    http.get('*/api/me/actions', () => HttpResponse.json([
      { ...a(5, 'Скачать сертификат', null), snoozed_until: snoozed ? '2026-10-30T20:00:00+03:00' : null },
    ])),
    http.post('*/api/actions/5/snooze', () => { snoozed = true; return HttpResponse.json({ snoozed_until: '2026-10-30T20:00:00+03:00' }) }),
  )
  renderApp('/my')
  // большой кнопки «До вечера» в карточке больше нет — только меню «⋯» и свайп
  await screen.findByText('Скачать сертификат', { selector: '[data-title]' })
  expect(screen.queryByRole('button', { name: 'До вечера' })).toBeNull()
  const menu = await openMenu('Скачать сертификат')
  await userEvent.click(menu.getByRole('button', { name: 'Отложить до вечера' }))
  const chip = await screen.findByText('отложено до 30 окт, 20:00')
  // прошлое и неактивное — muted, не красный
  expect(chip.closest('span')).toHaveClass('text-muted')
})

test('snooze_via_menu', async () => {
  mockMe()
  let posted = 0
  server.use(
    http.get('*/api/me/actions', () => HttpResponse.json([a(5, 'Скачать сертификат', null)])),
    http.post('*/api/actions/5/snooze', () => { posted++; return HttpResponse.json({ snoozed_until: '2026-10-30T20:00:00+03:00' }) }),
  )
  renderApp('/my')
  const menu = await openMenu('Скачать сертификат')
  expect(menu.getByRole('button', { name: 'Открыть участие' })).toBeInTheDocument()
  await userEvent.click(menu.getByRole('button', { name: 'Отложить до вечера' }))
  await waitFor(() => expect(posted).toBe(1))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

test('snooze_error_is_toast_not_inline', async () => {
  // ошибка действия в карточке — тост-ошибка (спека §1.8), а не плашка над списком
  mockMe()
  server.use(
    http.get('*/api/me/actions', () => HttpResponse.json([a(5, 'Скачать сертификат', null)])),
    http.post('*/api/actions/5/snooze', () => HttpResponse.json({ detail: 'Нельзя отложить это дело' }, { status: 409 })),
  )
  renderApp('/my')
  const menu = await openMenu('Скачать сертификат')
  await userEvent.click(menu.getByRole('button', { name: 'Отложить до вечера' }))
  const alert = await screen.findByRole('alert')
  expect(alert).toHaveTextContent('Нельзя отложить это дело')
  expect(alert.closest('[aria-live="assertive"]')).not.toBeNull()
  expect(screen.getAllByRole('alert')).toHaveLength(1)
})

test('menu_opens_participation', async () => {
  mockMe()
  server.use(http.get('*/api/me/actions', () => HttpResponse.json([a(5, 'Скачать сертификат', null)])))
  server.use(http.get('*/api/participations/7', () => HttpResponse.json({ detail: 'Нет' }, { status: 404 })))
  renderApp('/my')
  const menu = await openMenu('Скачать сертификат')
  await userEvent.click(menu.getByRole('button', { name: 'Открыть участие' }))
  expect(await screen.findByText('Не удалось загрузить участие')).toBeInTheDocument()
})

test('snooze_label_after_20_is_morning', async () => {
  vi.setSystemTime(new Date('2026-10-30T20:30:00+03:00'))
  mockMe()
  server.use(http.get('*/api/me/actions', () => HttpResponse.json([a(5, 'Скачать сертификат', null)])))
  renderApp('/my')
  const menu = await openMenu('Скачать сертификат')
  expect(menu.getByRole('button', { name: 'Отложить до утра' })).toBeInTheDocument()
  expect(menu.queryByRole('button', { name: 'Отложить до вечера' })).toBeNull()
})

test('snooze_via_menu_buzzes_once', async () => {
  const tap = vi.spyOn(haptic, 'tap')
  const snooze = vi.spyOn(haptic, 'snooze')
  try {
    mockMe()
    let posted = false
    server.use(
      http.get('*/api/me/actions', () => HttpResponse.json([a(5, 'Скачать сертификат', null)])),
      http.post('*/api/actions/5/snooze', () => { posted = true; return HttpResponse.json({ snoozed_until: '2026-10-30T20:00:00+03:00' }) }),
    )
    renderApp('/my')
    const menu = await openMenu('Скачать сертификат')
    // «tap» открытия меню — отдельный жест; пункт «Отложить» своего «tap» не даёт
    tap.mockClear()
    await userEvent.click(menu.getByRole('button', { name: 'Отложить до вечера' }))
    await waitFor(() => expect(posted).toBe(true))
    expect(snooze).toHaveBeenCalledOnce()
    expect(tap).not.toHaveBeenCalled()
  } finally {
    vi.restoreAllMocks()
  }
})

test('checkbox_stays_checked_after_done_until_item_leaves_and_undo_clears_it', async () => {
  mockMe()
  let gets = 0
  server.use(
    // бэкенд ещё отдаёт дело (реплика отстала): второй ответ помечен ссылкой, чтобы дождаться его рендера
    http.get('*/api/me/actions', () => {
      gets++
      return HttpResponse.json([{ ...a(5, 'Скачать сертификат', null), action_url: gets > 1 ? 'https://x.example' : null }])
    }),
    http.post('*/api/actions/5/done', () => HttpResponse.json(doneOut(5))),
    http.post('*/api/actions/5/undo', () => new HttpResponse(null, { status: 204 })),
  )
  renderApp('/my')
  await userEvent.click(await screen.findByRole('checkbox', { name: 'Отметить: Скачать сертификат' }))
  const undo = await screen.findByRole('button', { name: 'Вернуть' })
  await screen.findByRole('link', { name: /^Перейти/ })
  const box = screen.getByRole('checkbox', { name: 'Отметить: Скачать сертификат' })
  expect(box).toBeChecked()
  expect(box).toBeDisabled()
  await userEvent.click(undo)
  await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Отметить: Скачать сертификат' })).not.toBeChecked())
  expect(screen.getByRole('checkbox', { name: 'Отметить: Скачать сертификат' })).toBeEnabled()
})

test('pending_done_locks_only_its_row', async () => {
  mockMe()
  let release: () => void = () => {}
  const gate = new Promise<void>((r) => { release = r })
  server.use(
    http.get('*/api/me/actions', () => HttpResponse.json([a(5, 'Первое', null), a(6, 'Второе', null)])),
    http.post('*/api/actions/:id/done', async ({ params }) => {
      await gate
      return HttpResponse.json(doneOut(Number(params.id)))
    }),
  )
  renderApp('/my')
  await userEvent.click(await screen.findByRole('checkbox', { name: 'Отметить: Первое' }))
  expect(screen.getByRole('checkbox', { name: 'Отметить: Первое' })).toBeDisabled()
  expect(screen.getByRole('checkbox', { name: 'Отметить: Первое' })).toBeChecked()
  expect(screen.getByRole('checkbox', { name: 'Отметить: Второе' })).toBeEnabled()
  release()
  await screen.findByRole('button', { name: 'Вернуть' })
})

test('my_actions_go_button', async () => {
  mockMe()
  server.use(
    http.get('*/api/me/actions', () =>
      HttpResponse.json([{ ...a(5, 'Скачать сертификат', '2026-11-05T10:00:00Z'), action_url: 'https://x.example' }]),
    ),
  )
  renderApp('/my')
  const go = await screen.findByRole('link', { name: 'Перейти: Скачать сертификат' })
  expect(go).toHaveAttribute('href', 'https://x.example')
  expect(go).toHaveAttribute('target', '_blank')
  expect(go).toHaveAttribute('rel', 'noopener')
  expect(go).toHaveTextContent('Перейти ↗')
})

// --- одна шапка, пустые состояния, подсказка свайпа, подзаголовок карточки ---

test('my_header_same_in_list_and_calendar', async () => {
  mockMe()
  server.use(
    http.get('*/api/me/actions', () => HttpResponse.json([a(5, 'Скачать сертификат', '2026-11-05T10:00:00Z')])),
    http.get('*/api/me/calendar', () => HttpResponse.json({ teams: [], hacks: [], events: [] })),
  )
  renderApp('/my')
  const title = await screen.findByRole('heading', { level: 1, name: 'Дела' })
  const views = screen.getByRole('group', { name: 'Вид' })
  // полоса — карточка под переключателем, а не во всю ширину над ним
  const band = await screen.findByRole('heading', { level: 2, name: 'Скачать сертификат' })
  expect(views.compareDocumentPosition(band) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  await userEvent.click(within(views).getByRole('button', { name: 'Календарь' }))
  await waitFor(() => expect(within(views).getByRole('button', { name: 'Календарь' })).toHaveAttribute('aria-pressed', 'true'))
  // тот же заголовок и тот же переключатель — вид меняется под ними
  expect(screen.getByRole('heading', { level: 1, name: 'Дела' })).toBe(title)
  expect(screen.getByRole('group', { name: 'Вид' })).toBe(views)
  expect(screen.queryByRole('heading', { level: 1, name: 'Мои дела' })).toBeNull()
})

test('countdown_hides_zero_days', async () => {
  mockMe()
  server.use(http.get('*/api/me/actions', () => HttpResponse.json([a(5, 'Анкета', '2026-10-30T14:15:15+03:00')])))
  renderApp('/my')
  expect(await screen.findByText('02:15:15')).toBeInTheDocument()
  expect(screen.queryByText(/0д/)).toBeNull()
})

test('swipe_hint_toast_once', async () => {
  mockMe()
  server.use(http.get('*/api/me/actions', () => HttpResponse.json([a(5, 'Скачать сертификат', null)])))
  const first = renderApp('/my')
  expect(await screen.findByText('Смахните дело вправо — готово, влево — отложить.')).toBeInTheDocument()
  // постоянной подписи больше нет
  expect(screen.queryByText('свайп вправо: готово')).toBeNull()
  expect(localStorage.getItem('hk:swipe-hint')).toBe('1')
  first.unmount()
  renderApp('/my')
  await screen.findByText('Скачать сертификат', { selector: '[data-title]' })
  expect(screen.queryByText('Смахните дело вправо — готово, влево — отложить.')).toBeNull()
})

test('swipe_hint_not_shown_without_actions', async () => {
  mockMe()
  server.use(http.get('*/api/me/actions', () => HttpResponse.json([])))
  renderApp('/my')
  expect(await screen.findByRole('heading', { name: 'Дел нет' })).toBeInTheDocument()
  expect(screen.queryByText('Смахните дело вправо — готово, влево — отложить.')).toBeNull()
  expect(localStorage.getItem('hk:swipe-hint')).toBeNull()
})

test('my_empty_without_teams_links_teams', async () => {
  mockMe({ teams: [] })
  server.use(http.get('*/api/me/actions', () => HttpResponse.json([])))
  renderApp('/my')
  expect(await screen.findByRole('heading', { name: 'Вы пока не в команде' })).toBeInTheDocument()
  expect(screen.getByText('Дела появятся, когда команда начнёт участвовать в хаке.')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Открыть команды' })).toHaveAttribute('href', '/teams')
  expect(screen.queryByRole('heading', { name: 'Дел нет' })).toBeNull()
})

test('my_empty_with_team_says_no_actions', async () => {
  mockMe()
  server.use(http.get('*/api/me/actions', () => HttpResponse.json([])))
  renderApp('/my')
  expect(await screen.findByRole('heading', { name: 'Дел нет' })).toBeInTheDocument()
  expect(screen.getByText('Когда команда участвует в хаке, здесь появятся сроки и задачи.')).toBeInTheDocument()
  expect(screen.queryByRole('link', { name: 'Открыть команды' })).toBeNull()
})

test('my_load_error_offers_retry', async () => {
  mockMe()
  server.use(http.get('*/api/me/actions', () => HttpResponse.json({ detail: 'x' }, { status: 500 })))
  renderApp('/my')
  expect(await screen.findByText('Не удалось загрузить дела')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument()
  // шапка на месте и при ошибке
  expect(screen.getByRole('heading', { level: 1, name: 'Дела' })).toBeInTheDocument()
})

test('my_card_subtitle_one_line_with_team_dot', async () => {
  // цвет — поле TeamBrief из /me (в общем ME его нет)
  const teams = [{ id: 1, is_captain: true, name: 'Команда А', color: 3 }]
  mockMe({ teams })
  server.use(
    http.get('*/api/me/actions', () => HttpResponse.json([
      { ...a(5, 'Скачать сертификат', null), hack_title: 'Лидеры цифровой трансформации 2026' },
      { ...a(6, 'Скачать сертификат', null), team_name: 'Чужая', hack_title: 'Лидеры цифровой трансформации 2026' },
    ])),
  )
  renderApp('/my')
  await screen.findAllByText('Скачать сертификат', { selector: '[data-title]' })
  const subs = await screen.findAllByText(/^(Команда А|Чужая), Лидеры цифровой трансформации 2026$/)
  expect(subs).toHaveLength(2)
  const [mine, other] = subs
  // одна строка с многоточием, а не ссылка в три строки
  expect(mine).toHaveClass('truncate')
  expect(mine.closest('a')).toBeNull()
  const dot = await waitFor(() => {
    const d = mine.parentElement?.querySelector<HTMLElement>('[data-dot]')
    expect(d).not.toBeNull()
    return d as HTMLElement
  })
  expect(dot.style.background).toBe(teamColor(3).fill)
  // команды нет в /me — без точки, но строка та же
  expect(other.parentElement?.querySelector('[data-dot]')).toBeNull()
})
