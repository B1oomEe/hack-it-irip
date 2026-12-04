import { fireEvent, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import type { CalEvent, CalHack, CalTeam, CalView } from '../lib/calendar'
import { server } from '../test/setup'
import { mockMe, renderApp } from '../test/utils'
import { part, teamDetail } from './fixtures'

// нативная «Назад» Telegram: запоминаем последний обработчик, чтобы нажать её из теста
const back = vi.hoisted(() => ({ handler: null as null | (() => void) }))
vi.mock('@telegram-apps/sdk-react', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  backButton: {
    mount: Object.assign(vi.fn(), { isAvailable: () => false }),
    show: { ifAvailable: vi.fn() },
    hide: { ifAvailable: vi.fn() },
    onClick: {
      ifAvailable: vi.fn((cb: () => void) => {
        back.handler = cb
        return [true, () => {}]
      }),
    },
  },
}))

const A: CalTeam = { id: 1, name: 'Команда А', color: 0 }
const B: CalTeam = { id: 2, name: 'Команда Б', color: 3 }

const hk = (over: Partial<CalHack> & Pick<CalHack, 'participation_id' | 'title'>): CalHack => ({
  hack_id: over.participation_id, team_id: 1, status: 'participating', starts_on: null, ends_on: null, stages: [],
  ...over,
})
const ev = (over: Partial<CalEvent> & Pick<CalEvent, 'team_event_id' | 'title' | 'due_at'>): CalEvent => ({
  participation_id: 7, team_id: 1, kind: 'team', opens_at: null, action_url: null, ...over,
})

const PRORYV = hk({
  participation_id: 7, title: 'Цифровой прорыв', starts_on: '2026-11-05', ends_on: '2026-11-08',
  stages: [
    { title: 'Отбор', starts_on: '2026-11-05', ends_on: '2026-11-06' },
    { title: 'Финал', starts_on: '2026-11-07', ends_on: '2026-11-08' },
  ],
})
const LCT = hk({ participation_id: 8, team_id: 2, title: 'ЛЦТ', status: 'considering', starts_on: '2026-11-14', ends_on: '2026-11-16' })
const WINTER = hk({ participation_id: 9, title: 'Зимний хак', status: 'proposed', starts_on: '2026-12-10', ends_on: '2026-12-12' })

const SUBMIT = ev({
  team_event_id: 101, title: 'Сдать решение отбора', due_at: '2026-11-05T15:00:00Z', action_url: 'https://ex.com/submit',
})
const WINTER_REG = ev({ team_event_id: 103, participation_id: 9, title: 'Регистрация на зимний', due_at: '2026-11-20T20:59:00Z' })

const VIEW: CalView = { teams: [A, B], hacks: [PRORYV, LCT, WINTER], events: [SUBMIT, WINTER_REG] }

/** Ответ календаря и последние параметры запроса. */
function mockCalendar(view: CalView = VIEW) {
  const asked: { start: string | null; end: string | null }[] = []
  server.use(
    http.get('*/api/me/calendar', ({ request }) => {
      const q = new URL(request.url).searchParams
      asked.push({ start: q.get('start'), end: q.get('end') })
      return HttpResponse.json(view)
    }),
  )
  return asked
}

const dayList = (name: string) => screen.findByRole('region', { name })
const day = (name: string | RegExp) => screen.getByRole('button', { name })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-01T12:00:00+03:00'))
  back.handler = null
  mockMe({ teams: [{ id: 1, is_captain: true, name: 'Команда А' }, { id: 2, is_captain: false, name: 'Команда Б' }] })
})
afterEach(() => {
  vi.useRealTimers()
})

test('calendar_default_all_teams_with_chips', async () => {
  const asked = mockCalendar()
  renderApp('/my?view=calendar')
  const chips = await screen.findByRole('group', { name: 'Команды' })
  expect(within(chips).getByRole('button', { name: 'Все команды' })).toHaveAttribute('aria-pressed', 'true')
  expect(within(chips).getByRole('button', { name: 'Команда А' })).toHaveAttribute('aria-pressed', 'false')
  expect(within(chips).getByRole('button', { name: 'Команда Б' })).toBeInTheDocument()
  // видимые недели ноября: с понедельника 26 октября по воскресенье 6 декабря
  expect(asked.at(-1)).toEqual({ start: '2026-10-26', end: '2026-12-06' })
  expect(screen.getByRole('group', { name: 'Вид' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Календарь' })).toHaveAttribute('aria-pressed', 'true')
  // участвуем — заливка цветом команды, рассматриваем — обводка
  const proryv = screen.getByRole('link', { name: 'Цифровой прорыв, Команда А, участвуем' })
  expect(proryv.style.background).toBe('var(--color-team-0)')
  expect(proryv.style.color).toBe('var(--color-team-0-ink)')
  // 14–16 ноября: суббота — понедельник, плашка переходит на следующую неделю обрезанной
  const [lct, lctNext] = screen.getAllByRole('link', { name: 'ЛЦТ, Команда Б, рассматриваем' })
  expect(lctNext).toHaveTextContent(/^ЛЦТ$/)
  expect(lct.style.borderColor).toBe('var(--color-team-3)')
  expect(lct.style.background).toBe('')
  // в «Все команды» у карточки дня — название команды
  await userEvent.click(day('5 ноября, четверг, есть срок'))
  const list = await dayList('5 ноября, четверг')
  expect(within(list).getByText('Команда А')).toBeInTheDocument()
})

test('calendar_team_param_filters', async () => {
  mockCalendar()
  renderApp('/my?view=calendar&team=2')
  const chips = await screen.findByRole('group', { name: 'Команды' })
  expect(within(chips).getByRole('button', { name: 'Команда Б' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getAllByRole('link', { name: 'ЛЦТ, Команда Б, рассматриваем' })).toHaveLength(2)
  expect(screen.queryByRole('link', { name: /^Цифровой прорыв/ })).not.toBeInTheDocument()
  // срок команды А не красит день, когда выбрана Б
  expect(day('5 ноября, четверг')).toBeInTheDocument()
  // выбор «Все команды» возвращает всё
  await userEvent.click(within(chips).getByRole('button', { name: 'Все команды' }))
  expect(await screen.findByRole('link', { name: 'Цифровой прорыв, Команда А, участвуем' })).toBeInTheDocument()
})

test('calendar_single_team_no_chips', async () => {
  mockCalendar({ teams: [A], hacks: [PRORYV], events: [SUBMIT] })
  renderApp('/my?view=calendar')
  expect(await screen.findByRole('link', { name: 'Цифровой прорыв, Команда А, участвуем' })).toBeInTheDocument()
  expect(screen.queryByRole('group', { name: 'Команды' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Все команды' })).not.toBeInTheDocument()
  // одна команда — её название в списке дня не повторяется
  await userEvent.click(day('5 ноября, четверг, есть срок'))
  const list = await dayList('5 ноября, четверг')
  expect(within(list).queryByText('Команда А')).not.toBeInTheDocument()
})

test('calendar_no_teams_empty_state', async () => {
  mockCalendar({ teams: [], hacks: [], events: [] })
  renderApp('/my?view=calendar')
  // то же пустое состояние, что у списка дел (спека §5)
  expect(await screen.findByRole('heading', { name: 'Вы пока не в команде' })).toBeInTheDocument()
  expect(screen.getByText('Дела появятся, когда команда начнёт участвовать в хаке.')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Открыть команды' })).toHaveAttribute('href', '/teams')
  expect(screen.queryByRole('button', { name: 'Предыдущий месяц' })).not.toBeInTheDocument()
  // шапка «Дела» с переключателем остаётся
  expect(screen.getByRole('button', { name: 'Календарь' })).toHaveAttribute('aria-pressed', 'true')
})

test('calendar_load_error_state', async () => {
  server.use(http.get('*/api/me/calendar', () => HttpResponse.json({ detail: 'boom' }, { status: 500 })))
  renderApp('/my?view=calendar')
  expect(await screen.findByRole('heading', { name: 'Не удалось загрузить календарь' })).toBeInTheDocument()
  expect(screen.getByText('Сервер не ответил. Попробуйте ещё раз через минуту.')).toBeInTheDocument()
  // повтор доходит до сервера и показывает календарь
  mockCalendar()
  await userEvent.click(screen.getByRole('button', { name: 'Повторить' }))
  expect(await screen.findByText('Ноябрь')).toBeInTheDocument()
})

// чипы команд затухают у правого края, пока справа есть что прокрутить; докрутили — без маски
test('team_chips_fade_mask', async () => {
  const sw = vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockReturnValue(600)
  const cw = vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(358)
  try {
    mockCalendar()
    renderApp('/my?view=calendar')
    const chips = await screen.findByRole('group', { name: 'Команды' })
    expect(chips).toHaveAttribute('data-fade')
    expect(chips.className).toContain('data-fade:mask-r-from-')
    expect(chips).toHaveClass('overflow-x-auto')
    for (const b of within(chips).getAllByRole('button')) expect(b).toHaveClass('min-h-11')
    Object.defineProperty(chips, 'scrollLeft', { configurable: true, value: 242 })
    fireEvent.scroll(chips)
    expect(chips).not.toHaveAttribute('data-fade')
  } finally {
    sw.mockRestore()
    cw.mockRestore()
  }
})

// всё влезло — маски нет, последний чип не затухает
test('team_chips_no_fade_when_fit', async () => {
  mockCalendar()
  renderApp('/my?view=calendar')
  expect(await screen.findByRole('group', { name: 'Команды' })).not.toHaveAttribute('data-fade')
})

test('calendar_opens_on_today', async () => {
  mockCalendar()
  renderApp('/my?view=calendar')
  expect(await screen.findByText('Ноябрь')).toBeInTheDocument()
  const today = day('1 ноября, воскресенье')
  expect(today).toHaveAttribute('aria-current', 'date')
  expect(today).toHaveAttribute('aria-pressed', 'true')
  expect(day('2 ноября, понедельник')).toHaveAttribute('aria-pressed', 'false')
  expect(day('2 ноября, понедельник')).not.toHaveAttribute('aria-current')
  expect(await dayList('1 ноября, воскресенье')).toBeInTheDocument()
})

test('calendar_empty_day_text', async () => {
  mockCalendar()
  renderApp('/my?view=calendar')
  const list = await dayList('1 ноября, воскресенье')
  expect(within(list).getByText('В этот день у команды ничего нет.')).toBeInTheDocument()
  await userEvent.click(day('3 ноября, вторник'))
  expect(within(await dayList('3 ноября, вторник')).getByText('В этот день у команды ничего нет.')).toBeInTheDocument()
})

test('calendar_red_dot_on_event_day', async () => {
  mockCalendar()
  renderApp('/my?view=calendar')
  const due = await screen.findByRole('button', { name: '5 ноября, четверг, есть срок' })
  expect(due.querySelector('[data-due]')).toHaveAttribute('aria-hidden', 'true')
  expect(day('4 ноября, среда').querySelector('[data-due]')).toBeNull()
  // срок события хака за пределами сетки — тоже точка
  expect(day('20 ноября, пятница, есть срок')).toBeInTheDocument()
})

test('calendar_day_list_shows_event_with_go', async () => {
  mockCalendar()
  renderApp('/my?view=calendar')
  await userEvent.click(await screen.findByRole('button', { name: '5 ноября, четверг, есть срок' }))
  const list = await dayList('5 ноября, четверг')
  expect(day('5 ноября, четверг, есть срок')).toHaveAttribute('aria-pressed', 'true')
  // хак — строка-ссылка группы: полоска цвета команды, даты и этап без «·», статус чипом
  const row = within(list).getByRole('link', { name: /^Цифровой прорыв/ })
  expect(row).toHaveAttribute('href', '/p/7')
  expect(row.querySelector('[data-stripe]')).toHaveStyle({ background: 'var(--color-team-0)' })
  expect(within(row).getByText('5 ноя – 8 ноя, этап: Отбор')).toBeInTheDocument()
  expect(row).not.toHaveTextContent('·')
  expect(row.closest('ul')).toHaveAccessibleName('Цифровой прорыв')
  expect(within(list).getByText('участвуем')).toBeInTheDocument()
  const event = within(list).getByRole('link', { name: 'Сдать решение отбора, до 18:00' })
  expect(event).toHaveAttribute('href', '/p/7')
  const go = within(list).getByRole('link', { name: 'Перейти: Сдать решение отбора' })
  expect(go).toHaveAttribute('href', 'https://ex.com/submit')
  expect(go).toHaveAttribute('target', '_blank')
  // «Перейти» — отдельная ссылка, не вложенная в ссылку события
  expect(event.contains(go)).toBe(false)
  expect(go.parentElement?.closest('a')).toBeNull()
})

test('calendar_past_event_has_no_go_button', async () => {
  // срок прошёл (сейчас 1 ноября 12:00 МСК) — событие в списке дня есть, «Перейти» нет
  const past = ev({ team_event_id: 104, title: 'Ранняя заявка', due_at: '2026-11-01T06:00:00Z', action_url: 'https://ex.com/early' })
  mockCalendar({ teams: [A], hacks: [PRORYV], events: [past] })
  renderApp('/my?view=calendar')
  const list = await dayList('1 ноября, воскресенье')
  expect(within(list).getByRole('link', { name: 'Ранняя заявка, до 09:00' })).toBeInTheDocument()
  expect(within(list).queryByRole('link', { name: /^Перейти/ })).not.toBeInTheDocument()
})

test('calendar_event_after_midnight_msk_on_right_day', async () => {
  const late = ev({ team_event_id: 102, title: 'Ночная сдача', due_at: '2026-11-04T22:30:00Z' })
  mockCalendar({ teams: [A], hacks: [PRORYV], events: [late] })
  renderApp('/my?view=calendar')
  await userEvent.click(await screen.findByRole('button', { name: '5 ноября, четверг, есть срок' }))
  expect(day('4 ноября, среда')).toBeInTheDocument()
  const list = await dayList('5 ноября, четверг')
  expect(within(list).getByRole('link', { name: 'Ночная сдача, до 01:30' })).toBeInTheDocument()
})

test('calendar_day_list_event_of_offscreen_hack', async () => {
  mockCalendar()
  renderApp('/my?view=calendar')
  // декабрьский хак в ноябре на сетке не нарисован, но его срок — в списке дня
  await screen.findByText('Ноябрь')
  expect(screen.queryByRole('link', { name: /^Зимний хак,/ })).not.toBeInTheDocument()
  await userEvent.click(day('20 ноября, пятница, есть срок'))
  const list = await dayList('20 ноября, пятница')
  expect(within(list).getByRole('link', { name: /^Зимний хак/ })).toHaveAttribute('href', '/p/9')
  expect(within(list).getByText(/до старта 20 дн\./)).toBeInTheDocument()
  expect(within(list).getByText('предложен')).toBeInTheDocument()
  expect(within(list).getByRole('link', { name: 'Регистрация на зимний, до 23:59' })).toBeInTheDocument()
  expect(within(list).queryByRole('link', { name: /^Перейти/ })).not.toBeInTheDocument()
})

test('calendar_bar_has_team_in_label', async () => {
  mockCalendar()
  renderApp('/my?view=calendar')
  const bars = await screen.findAllByRole('link', { name: 'Цифровой прорыв, Команда А, участвуем' })
  // плашка без подписи команды: видно только название хака
  expect(bars[0]).toHaveTextContent('Цифровой прорыв')
  expect(bars[0]).not.toHaveTextContent('Команда А')
})

test('calendar_bar_opens_participation', async () => {
  mockCalendar()
  server.use(http.get('*/api/participations/7', () => HttpResponse.json(part)))
  renderApp('/my?view=calendar')
  await userEvent.click((await screen.findAllByRole('link', { name: 'Цифровой прорыв, Команда А, участвуем' }))[0])
  expect(await screen.findByRole('heading', { level: 1, name: 'Хакатон Бета' })).toBeInTheDocument()
})

test('calendar_event_tap_opens_participation', async () => {
  mockCalendar()
  server.use(http.get('*/api/participations/9', () => HttpResponse.json({ ...part, id: 9 })))
  renderApp('/my?view=calendar')
  await userEvent.click(await screen.findByRole('button', { name: '20 ноября, пятница, есть срок' }))
  const list = await dayList('20 ноября, пятница')
  await userEvent.click(within(list).getByRole('link', { name: 'Регистрация на зимний, до 23:59' }))
  expect(await screen.findByRole('heading', { level: 1, name: 'Хакатон Бета' })).toBeInTheDocument()
})

test('calendar_week_more_badge', async () => {
  // неделя 9–15 ноября: четыре пересекающихся хака, видно три
  const crowd = [
    hk({ participation_id: 21, title: 'Первый', starts_on: '2026-11-10', ends_on: '2026-11-12' }),
    hk({ participation_id: 22, title: 'Второй', starts_on: '2026-11-10', ends_on: '2026-11-13' }),
    hk({ participation_id: 23, title: 'Третий', starts_on: '2026-11-11', ends_on: '2026-11-12' }),
    hk({ participation_id: 24, title: 'Четвёртый', starts_on: '2026-11-12', ends_on: '2026-11-14' }),
  ]
  mockCalendar({ teams: [A], hacks: crowd, events: [] })
  renderApp('/my?view=calendar')
  await userEvent.click(await screen.findByRole('button', { name: '+1 ещё' }))
  const list = await dayList('12 ноября, четверг')
  expect(within(list).getByRole('link', { name: /^Четвёртый/ })).toBeInTheDocument()
  expect(screen.queryByRole('link', { name: /^Четвёртый,/ })).not.toBeInTheDocument()
})

test('calendar_back_restores_day', async () => {
  mockCalendar()
  server.use(http.get('*/api/participations/9', () => HttpResponse.json({ ...part, id: 9 })))
  renderApp('/my?view=calendar')
  await userEvent.click(await screen.findByRole('button', { name: 'Следующий месяц' }))
  expect(await screen.findByText('Декабрь')).toBeInTheDocument()
  await userEvent.click(day('11 декабря, пятница'))
  await dayList('11 декабря, пятница')
  await userEvent.click(screen.getByRole('link', { name: 'Зимний хак, Команда А, предложен' }))
  await screen.findByRole('heading', { level: 1, name: 'Хакатон Бета' })
  expect(back.handler).not.toBeNull()
  back.handler!()
  expect(await screen.findByText('Декабрь')).toBeInTheDocument()
  expect(await dayList('11 декабря, пятница')).toBeInTheDocument()
  expect(day('11 декабря, пятница')).toHaveAttribute('aria-pressed', 'true')
})

test('calendar_switches_from_list_and_back', async () => {
  mockCalendar()
  server.use(http.get('*/api/me/actions', () => HttpResponse.json([])))
  renderApp('/my')
  await userEvent.click(await screen.findByRole('button', { name: 'Календарь' }))
  expect(await dayList('1 ноября, воскресенье')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Список' }))
  expect(await screen.findByRole('heading', { name: 'Дел нет' })).toBeInTheDocument()
})

test('team_page_links_to_team_calendar', async () => {
  server.use(http.get('*/api/teams/1', () => HttpResponse.json(teamDetail)))
  renderApp('/teams/1')
  expect(await screen.findByRole('link', { name: 'Календарь команды' })).toHaveAttribute(
    'href',
    '/my?view=calendar&team=1',
  )
})
