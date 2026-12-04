import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { server } from '../test/setup'
import { mockMe, renderApp } from '../test/utils'
import { part, teamDetail } from './fixtures'

// нативная «Назад» Telegram: видна ли и последний обработчик — чтобы нажать её из теста
const back = vi.hoisted(() => ({ handler: null as null | (() => void), show: vi.fn(), hide: vi.fn() }))
// внутри ли Telegram (BackLink только вне его); по умолчанию — нет, как в jsdom
const isTMA = vi.hoisted(() => vi.fn(() => false))
vi.mock('@telegram-apps/sdk-react', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isTMA,
  backButton: {
    mount: Object.assign(vi.fn(), { isAvailable: () => false }),
    show: { ifAvailable: back.show },
    hide: { ifAvailable: back.hide },
    onClick: {
      ifAvailable: vi.fn((cb: () => void) => {
        back.handler = cb
        return [true, () => {}]
      }),
    },
  },
}))

beforeEach(() => {
  mockMe()
  server.use(
    http.get('*/api/participations/7', () => HttpResponse.json(part)),
    http.get('*/api/teams/1', () => HttpResponse.json(teamDetail)),
  )
})

/** Открыть шторку статуса со строки «Статус» (её имя — «Статус» и значение-чип). */
async function openStatus() {
  await userEvent.click(await screen.findByRole('button', { name: /^Статус/ }))
  return screen.findByRole('dialog', { name: 'Статус участия' })
}

test('status_sheet_offers_only_next_statuses', async () => {
  // сервер разрешил из «рассматриваем» только «участвуем» — шторка не дорисовывает своих переходов
  server.use(
    http.get('*/api/participations/7', () =>
      HttpResponse.json({ ...part, status: 'considering', next_statuses: ['participating'] }),
    ),
  )
  renderApp('/p/7/manage')
  const sheet = await openStatus()
  expect(within(sheet).getAllByRole('radio')).toHaveLength(2)
  expect(within(sheet).getByRole('radio', { name: /^Рассматриваем/ })).toHaveAttribute('aria-checked', 'true')
  expect(within(sheet).getByRole('radio', { name: /^Участвуем/ })).toHaveAttribute('aria-checked', 'false')
  expect(within(sheet).queryByRole('radio', { name: /^Предложен/ })).toBeNull()
  expect(within(sheet).queryByRole('radio', { name: /^Не участвуем/ })).toBeNull()
})

test('status_row_static_without_next_statuses', async () => {
  // переходов нет (или поле не пришло) — строка «Статус» только показывает чип
  server.use(http.get('*/api/participations/7', () => HttpResponse.json({ ...part, next_statuses: [] })))
  renderApp('/p/7/manage')
  await screen.findByRole('button', { name: /^Состав на хак/ })
  expect(screen.queryByRole('button', { name: /^Статус/ })).toBeNull()
  expect(screen.getByText('участвуем')).toBeInTheDocument()
})

test('set_proposed_from_considering', async () => {
  let status: unknown
  server.use(
    http.get('*/api/participations/7', () =>
      HttpResponse.json({ ...part, status: 'considering', next_statuses: ['proposed', 'participating', 'declined'] }),
    ),
    http.post('*/api/participations/7/status', async ({ request }) => {
      status = await request.json()
      return HttpResponse.json({ ...part, status: 'proposed', next_statuses: ['participating', 'declined'] })
    }),
  )
  renderApp('/p/7/manage')
  const sheet = await openStatus()
  expect(within(sheet).getAllByRole('radio')).toHaveLength(4)
  expect(within(sheet).getByRole('radio', { name: /^Рассматриваем/ })).toHaveAttribute('aria-checked', 'true')
  expect(within(sheet).getByText('Команда присматривается к хаку.')).toBeInTheDocument()
  expect(
    within(sheet).getByText('Хак обсуждают в команде. Спросить всех можно постом с опросом — ниже, в «Пост в чат команды».'),
  ).toBeInTheDocument()
  await userEvent.click(within(sheet).getByRole('radio', { name: /^Предложен/ }))
  await waitFor(() => expect(status).toEqual({ status: 'proposed' }))
  expect(await screen.findByText('Статус: предложен')).toBeInTheDocument()
  // не разрушительно — без подтверждения
  expect(screen.queryByRole('alertdialog')).toBeNull()
  await waitFor(() => expect(screen.getByRole('button', { name: /^Статус/ })).toHaveTextContent('предложен'))
})

test('return_from_declined_in_manage', async () => {
  let status: unknown
  server.use(
    http.get('*/api/participations/7', () =>
      HttpResponse.json({ ...part, status: 'declined', next_statuses: ['proposed', 'participating'] }),
    ),
    http.post('*/api/participations/7/status', async ({ request }) => {
      status = await request.json()
      return HttpResponse.json({ ...part, status: 'participating' })
    }),
  )
  renderApp('/p/7/manage')
  const sheet = await openStatus()
  // текущий и разрешённые из «не участвуем»: «Предложен» и «Участвуем», без «Рассматриваем»
  expect(within(sheet).getAllByRole('radio')).toHaveLength(3)
  expect(within(sheet).getByRole('radio', { name: /^Не участвуем/ })).toHaveAttribute('aria-checked', 'true')
  expect(within(sheet).getByRole('radio', { name: /^Предложен/ })).toHaveAttribute('aria-checked', 'false')
  expect(within(sheet).queryByRole('radio', { name: /^Рассматриваем/ })).toBeNull()
  expect(within(sheet).getByText('У состава появятся дела и напоминания. Если чат привязан — объявим в чате.')).toBeInTheDocument()
  await userEvent.click(within(sheet).getByRole('radio', { name: /^Участвуем/ }))
  await waitFor(() => expect(status).toEqual({ status: 'participating' }))
  expect(await screen.findByText('Статус: участвуем')).toBeInTheDocument()
  // старых кнопок статуса нет
  expect(screen.queryByRole('button', { name: 'Сразу участвуем' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Вернуть в рассмотрение' })).toBeNull()
})

test('decline_from_participating_asks_confirm', async () => {
  let status: unknown
  server.use(
    http.post('*/api/participations/7/status', async ({ request }) => {
      status = await request.json()
      return HttpResponse.json({ ...part, status: 'declined', next_statuses: ['proposed', 'participating'] })
    }),
  )
  renderApp('/p/7/manage')
  const sheet = await openStatus()
  expect(within(sheet).getAllByRole('radio')).toHaveLength(2)
  await userEvent.click(within(sheet).getByRole('radio', { name: /^Не участвуем/ }))
  const confirm = await screen.findByRole('alertdialog', { name: 'Снять участие?' })
  expect(
    within(confirm).getByText(
      'Дела и напоминания по этому хаку перестанут приходить всему составу. Вернуть участие можно в любой момент.',
    ),
  ).toBeInTheDocument()
  expect(status).toBeUndefined()
  await userEvent.click(within(confirm).getByRole('button', { name: 'Снять участие' }))
  await waitFor(() => expect(status).toEqual({ status: 'declined' }))
  expect(await screen.findByText('Статус: не участвуем')).toBeInTheDocument()
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
})

test('decline_confirm_cancel_sends_nothing', async () => {
  let hits = 0
  server.use(http.post('*/api/participations/7/status', () => { hits += 1; return HttpResponse.json(part) }))
  renderApp('/p/7/manage')
  const sheet = await openStatus()
  await userEvent.click(within(sheet).getByRole('radio', { name: /^Не участвуем/ }))
  const confirm = await screen.findByRole('alertdialog', { name: 'Снять участие?' })
  await userEvent.click(within(confirm).getByRole('button', { name: 'Отмена' }))
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  expect(hits).toBe(0)
})

test('roster_sheet_saves_only_when_changed', async () => {
  let roster: unknown
  server.use(
    http.patch('*/api/participations/7', async ({ request }) => {
      roster = await request.json()
      return HttpResponse.json(part)
    }),
  )
  renderApp('/p/7/manage')
  const row = await screen.findByRole('button', { name: /^Состав на хак/ })
  await waitFor(() => expect(row).toHaveTextContent('1 из 2'))
  // кнопок «Сохранить состав»/«Сохранить кейсы» на экране больше нет
  expect(screen.queryByRole('button', { name: 'Сохранить состав' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Сохранить кейсы' })).toBeNull()
  await userEvent.click(row)
  const sheet = await screen.findByRole('dialog', { name: 'Состав на хак' })
  const save = within(sheet).getByRole('button', { name: 'Сохранить' })
  expect(save).toBeDisabled()
  expect(within(sheet).getByRole('checkbox', { name: /^Иван/ })).toHaveAttribute('aria-checked', 'true')
  const petr = within(sheet).getByRole('checkbox', { name: /^Пётр/ })
  expect(petr).toHaveAttribute('aria-checked', 'false')
  await userEvent.click(petr)
  expect(save).toBeEnabled()
  // вернули как было — снова нечего сохранять
  await userEvent.click(petr)
  expect(save).toBeDisabled()
  await userEvent.click(petr)
  await userEvent.click(save)
  await waitFor(() => expect(roster).toEqual({ roster: [10, 11] }))
  expect(await screen.findByText('Сохранено')).toBeInTheDocument()
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(screen.queryByText('Не сохранять изменения?')).toBeNull()
})

test('roster_sheet_dirty_close_asks', async () => {
  renderApp('/p/7/manage')
  await userEvent.click(await screen.findByRole('button', { name: /^Состав на хак/ }))
  const sheet = await screen.findByRole('dialog', { name: 'Состав на хак' })
  await userEvent.click(within(sheet).getByRole('checkbox', { name: /^Пётр/ }))
  await userEvent.click(within(sheet).getByRole('button', { name: 'Отмена' }))
  expect(await screen.findByRole('alertdialog', { name: 'Не сохранять изменения?' })).toBeInTheDocument()
})

test('cases_sheet_saves', async () => {
  let body: unknown
  server.use(
    http.patch('*/api/participations/7', async ({ request }) => {
      body = await request.json()
      return HttpResponse.json({ ...part, cases: [{ ...part.cases[0], selected: true }] })
    }),
  )
  renderApp('/p/7/manage')
  const row = await screen.findByRole('button', { name: /^Кейсы/ })
  expect(row).toHaveTextContent('не выбраны')
  await userEvent.click(row)
  const sheet = await screen.findByRole('dialog', { name: 'Кейсы' })
  const save = within(sheet).getByRole('button', { name: 'Сохранить' })
  expect(save).toBeDisabled()
  await userEvent.click(within(sheet).getByRole('checkbox', { name: /^Кейс 1/ }))
  await userEvent.click(save)
  await waitFor(() => expect(body).toEqual({ case_ids: [1] }))
  expect(await screen.findByText('Сохранено')).toBeInTheDocument()
  await waitFor(() => expect(screen.getByRole('button', { name: /^Кейсы/ })).toHaveTextContent('Кейс 1'))
})

test('no_cases_row_without_cases', async () => {
  server.use(http.get('*/api/participations/7', () => HttpResponse.json({ ...part, cases: [] })))
  renderApp('/p/7/manage')
  expect(await screen.findByRole('button', { name: /^Состав на хак/ })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /^Кейсы/ })).toBeNull()
})

test('not_captain_sees_empty_state', async () => {
  server.use(http.get('*/api/participations/7', () => HttpResponse.json({ ...part, can_manage: false })))
  renderApp('/p/7/manage')
  expect(await screen.findByRole('heading', { name: 'Управлять участием может только капитан.' })).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'К участию' })).toHaveAttribute('href', '/p/7')
  expect(screen.queryByRole('button', { name: /^Статус/ })).toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
})

const inherited = {
  id: 100, title: 'Регистрация', kind: 'personal', action_url: null, assignee: null, base_event_id: 1,
  cancelled_at: null, opens_at: null, due_at: '2026-11-12T20:59:00Z', overridden: false, sort: 0, stage_id: 1, statuses: [],
}
const own = {
  ...inherited, id: 101, title: 'Питч', base_event_id: null, kind: 'team',
  assignee: { id: 10, display_name: 'Иван', username: 'ivan' },
}
const moved = { ...inherited, id: 102, title: 'Анкета', overridden: true }
const final = { id: 2, title: 'Финал', sort: 1, is_post_results: false, starts_on: null, ends_on: null, events: [] }

/** Участие с ивентами в первом этапе (и, по желанию, вторым этапом «Финал»). */
function withEvents(events: unknown[], extra: Record<string, unknown> = {}) {
  const v = { ...part, stages: [{ ...part.stages[0], events }], ...extra }
  server.use(http.get('*/api/participations/7', () => HttpResponse.json(v)))
  return v
}

/** «Сегодня» — 1 ноября 2026 (сетка дат открывается на ноябре). */
function today() {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-01T12:00:00+03:00'))
}

afterEach(() => {
  vi.useRealTimers()
})

/** Выбрать в поле-дате день и время пресетом. */
async function pickDate(sheet: HTMLElement, label: string, day: string, time: string) {
  await userEvent.click(within(sheet).getByRole('button', { name: label }))
  const dlg = await screen.findByRole('dialog', { name: label })
  await userEvent.click(within(dlg).getByRole('button', { name: day }))
  const sw = within(dlg).getByRole('switch', { name: 'Со временем' })
  if (sw.getAttribute('aria-checked') === 'false') await userEvent.click(sw)
  await userEvent.click(within(dlg).getByRole('button', { name: time }))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Готово' }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: label })).toBeNull())
}

/** Выбрать вариант в поле-выборе (`SelectField` → `SelectSheet`). */
async function pickOption(sheet: HTMLElement, label: string, option: RegExp) {
  await userEvent.click(within(sheet).getByRole('button', { name: label }))
  const dlg = await screen.findByRole('dialog', { name: label })
  await userEvent.click(within(dlg).getByRole('radio', { name: option }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: label })).toBeNull())
}

test('event_rows_grouped_by_stage_with_chips', async () => {
  withEvents([inherited, moved, own])
  renderApp('/p/7/manage')
  const events = await screen.findByRole('list', { name: 'Ивенты' })
  // подзаголовок этапа над строками
  expect(within(events).getByRole('heading', { name: 'Отборочный' })).toHaveClass('text-footnote', 'font-semibold')
  const reg = within(events).getByRole('button', { name: /^Регистрация/ })
  expect(reg).toHaveTextContent('до 12 ноя, 23:59')
  expect(within(reg).getByText('из хака')).toBeInTheDocument()
  expect(within(within(events).getByRole('button', { name: /^Анкета/ })).getByText('дата изменена')).toBeInTheDocument()
  const pitch = within(events).getByRole('button', { name: /^Питч/ })
  expect(pitch).toHaveTextContent('Иван')
  expect(within(pitch).queryByText('из хака')).toBeNull()
  // последняя строка — «＋ Добавить ивент»; старых кнопок «Изменить …»/«Удалить …» нет
  expect(within(events).getByRole('button', { name: 'Добавить ивент' })).toBeInTheDocument()
  expect(screen.queryByLabelText('Изменить Регистрация')).toBeNull()
  expect(screen.queryByLabelText('Удалить Питч')).toBeNull()
})

test('no_stages_shows_caption', async () => {
  withEvents([], { stages: [] })
  renderApp('/p/7/manage')
  expect(
    await screen.findByText('У хака нет этапов — свои ивенты добавить некуда. Попросите суперадмина поправить хак.'),
  ).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Добавить ивент' })).toBeNull()
})

test('add_event_from_manage', async () => {
  today()
  let ev: unknown
  server.use(
    http.post('*/api/participations/7/events', async ({ request }) => {
      ev = await request.json()
      return HttpResponse.json(part)
    }),
  )
  renderApp('/p/7/manage')
  await userEvent.click(await screen.findByRole('button', { name: 'Добавить ивент' }))
  const sheet = await screen.findByRole('dialog', { name: 'Новый ивент' })
  // без нативных контролов
  expect(sheet.querySelector('select, input[type="datetime-local"], input[type="radio"]')).toBeNull()
  const save = within(sheet).getByRole('button', { name: 'Сохранить' })
  expect(save).toBeDisabled()
  await userEvent.type(within(sheet).getByLabelText('Название'), 'Питч')
  expect(within(sheet).getByLabelText('Ссылка действия')).toHaveAttribute('placeholder', 'https://')
  await pickOption(sheet, 'Ответственный', /^Иван/)
  await pickDate(sheet, 'Дедлайн', '12 ноября', '18:00')
  await userEvent.click(save)
  await waitFor(() =>
    expect(ev).toEqual({
      stage_id: 1, title: 'Питч', kind: 'team', assignee_id: 10,
      due_at: '2026-11-12T18:00:00+03:00', opens_at: null, action_url: null,
    }),
  )
  expect(await screen.findByText('Сохранено')).toBeInTheDocument()
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(screen.queryByText('Не сохранять изменения?')).toBeNull()
}, 15_000)

test('event_sheet_assignee_only_for_team_kind', async () => {
  let ev: Record<string, unknown> | undefined
  server.use(
    http.post('*/api/participations/7/events', async ({ request }) => {
      ev = (await request.json()) as typeof ev
      return HttpResponse.json(part)
    }),
  )
  renderApp('/p/7/manage')
  await userEvent.click(await screen.findByRole('button', { name: 'Добавить ивент' }))
  const sheet = await screen.findByRole('dialog', { name: 'Новый ивент' })
  expect(within(sheet).getByRole('button', { name: 'Ответственный' })).toHaveAccessibleDescription(
    'По умолчанию — капитан или первый из состава',
  )
  // у типа — описания вариантов (спека §5)
  await userEvent.click(within(sheet).getByRole('button', { name: 'Тип' }))
  const kinds = await screen.findByRole('dialog', { name: 'Тип' })
  expect(within(kinds).getByText('Галочка у каждого из состава')).toBeInTheDocument()
  expect(within(kinds).getByText('Одна галочка у ответственного')).toBeInTheDocument()
  expect(within(kinds).getByText('Просто дата, без галочек')).toBeInTheDocument()
  await userEvent.click(within(kinds).getByRole('radio', { name: /^Личное/ }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Тип' })).toBeNull())
  expect(within(sheet).queryByRole('button', { name: 'Ответственный' })).toBeNull()
  await userEvent.type(within(sheet).getByLabelText('Название'), 'Анкета')
  await userEvent.click(within(sheet).getByRole('button', { name: 'Сохранить' }))
  await waitFor(() => expect(ev?.kind).toBe('personal'))
  expect(ev?.assignee_id).toBeNull()
})

test('event_sheet_inherited_title_readonly', async () => {
  today()
  const v = withEvents([inherited, own])
  let body: Record<string, unknown> | undefined
  server.use(
    http.patch('*/api/team-events/100', async ({ request }) => {
      body = (await request.json()) as typeof body
      return HttpResponse.json(v)
    }),
  )
  renderApp('/p/7/manage')
  await userEvent.click(await screen.findByRole('button', { name: /^Регистрация/ }))
  const sheet = await screen.findByRole('dialog', { name: 'Ивент' })
  // название — строка только для чтения с подписью, а не поле
  expect(within(sheet).queryByRole('textbox', { name: 'Название' })).toBeNull()
  expect(within(sheet).getByText('Регистрация')).toBeInTheDocument()
  expect(within(sheet).getByText('Из расписания хака — название не меняется')).toBeInTheDocument()
  // этап и тип — только у нового; удалить унаследованный нельзя
  expect(within(sheet).queryByRole('button', { name: 'Этап' })).toBeNull()
  expect(within(sheet).queryByRole('button', { name: 'Тип' })).toBeNull()
  expect(within(sheet).queryByRole('button', { name: 'Удалить ивент' })).toBeNull()
  // личное — без ответственного
  expect(within(sheet).queryByRole('button', { name: 'Ответственный' })).toBeNull()
  const save = within(sheet).getByRole('button', { name: 'Сохранить' })
  expect(save).toBeDisabled()
  await pickDate(sheet, 'Дедлайн', '13 ноября', '10:00')
  await userEvent.click(save)
  await waitFor(() => expect(body?.due_at).toBe('2026-11-13T10:00:00+03:00'))
  expect(body).not.toHaveProperty('title')
  expect(body).not.toHaveProperty('action_url')
}, 15_000)

test('event_sheet_dirty_close_asks', async () => {
  withEvents([own])
  renderApp('/p/7/manage')
  await userEvent.click(await screen.findByRole('button', { name: /^Питч/ }))
  const sheet = await screen.findByRole('dialog', { name: 'Ивент' })
  const title = within(sheet).getByLabelText('Название')
  expect(title).toHaveValue('Питч')
  await userEvent.type(title, ' жюри')
  await userEvent.click(within(sheet).getByRole('button', { name: 'Отмена' }))
  expect(await screen.findByRole('alertdialog', { name: 'Не сохранять изменения?' })).toBeInTheDocument()
})

test('delete_custom_event_with_undo', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  withEvents([own])
  let gone = 0
  server.use(http.delete('*/api/team-events/101', () => { gone += 1; return new HttpResponse(null, { status: 204 }) }))
  renderApp('/p/7/manage')
  await user.click(await screen.findByRole('button', { name: /^Питч/ }))
  const sheet = await screen.findByRole('dialog', { name: 'Ивент' })
  await user.click(within(sheet).getByRole('button', { name: 'Удалить ивент' }))
  // шторка закрылась, строка ушла, тост «Вернуть»; запрос — когда тост закроется сам
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(screen.queryByRole('button', { name: /^Питч/ })).toBeNull()
  expect(screen.getByText('Ивент удалён')).toBeInTheDocument()
  expect(gone).toBe(0)
  await user.click(screen.getByRole('button', { name: 'Вернуть' }))
  expect(await screen.findByRole('button', { name: /^Питч/ })).toBeInTheDocument()
  await act(() => vi.advanceTimersByTimeAsync(6000))
  expect(gone).toBe(0)
})

test('delete_own_event', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  withEvents([own])
  let gone = 0
  server.use(http.delete('*/api/team-events/101', () => { gone += 1; return new HttpResponse(null, { status: 204 }) }))
  renderApp('/p/7/manage')
  await user.click(await screen.findByRole('button', { name: /^Питч/ }))
  await user.click(within(await screen.findByRole('dialog', { name: 'Ивент' })).getByRole('button', { name: 'Удалить ивент' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(gone).toBe(0)
  await act(() => vi.advanceTimersByTimeAsync(5100))
  await waitFor(() => expect(gone).toBe(1))
})

/** Открыть шторку завершения со строки «Завершить участие». */
async function openFinish() {
  await userEvent.click(await screen.findByRole('button', { name: 'Завершить участие' }))
  return screen.findByRole('dialog', { name: 'Завершить участие' })
}

test('finish_place_via_stepper', async () => {
  const hits: unknown[] = []
  server.use(
    http.post('*/api/participations/7/finish', async ({ request }) => {
      hits.push(await request.json())
      return HttpResponse.json({ ...part, status: 'finished', outcome_place: 2 })
    }),
  )
  renderApp('/p/7/manage')
  const sheet = await openFinish()
  // без нативного числа и выпадающего списка
  expect(sheet.querySelector('select, input[type="number"]')).toBeNull()
  expect(within(sheet).getByRole('button', { name: 'Заняли место' })).toHaveAttribute('aria-pressed', 'true')
  expect(within(sheet).getByRole('spinbutton', { name: 'Место' })).toHaveValue('1')
  expect(
    within(sheet).getByText('Итог попадёт в Витрину, за 1–3 место бот поздравит команду в чате. Отменить завершение нельзя.'),
  ).toBeInTheDocument()
  await userEvent.click(within(sheet).getByRole('button', { name: 'Увеличить' }))
  await userEvent.click(within(sheet).getByRole('button', { name: 'Завершить: 2 место' }))
  await waitFor(() => expect(hits).toEqual([{ place: 2 }]))
  expect(await screen.findByText('Участие завершено')).toBeInTheDocument()
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  // завершено — группы «Итог» больше нет
  expect(screen.queryByRole('button', { name: 'Завершить участие' })).toBeNull()
})

test('finish_stage_via_select', async () => {
  const hits: unknown[] = []
  withEvents([], { stages: [part.stages[0], final] })
  server.use(
    http.post('*/api/participations/7/finish', async ({ request }) => {
      hits.push(await request.json())
      return HttpResponse.json({ ...part, status: 'finished', outcome_stage_id: 2 })
    }),
  )
  renderApp('/p/7/manage')
  const sheet = await openFinish()
  await userEvent.click(within(sheet).getByRole('button', { name: 'Дошли до этапа' }))
  expect(within(sheet).queryByRole('spinbutton')).toBeNull()
  expect(
    within(sheet).getByText('Итог попадёт в Витрину, ивенты следующих этапов отменятся. Отменить завершение нельзя.'),
  ).toBeInTheDocument()
  await pickOption(sheet, 'Этап', /^Финал/)
  await userEvent.click(within(sheet).getByRole('button', { name: 'Завершить: этап «Финал»' }))
  await waitFor(() => expect(hits).toEqual([{ stage_id: 2 }]))
})

test('finish_button_label_has_outcome', async () => {
  withEvents([], { stages: [part.stages[0], final] })
  renderApp('/p/7/manage')
  const sheet = await openFinish()
  const footer = sheet.querySelector('[data-sheet-footer]') as HTMLElement
  expect(within(footer).getByRole('button')).toHaveTextContent('Завершить: 1 место')
  await userEvent.click(within(sheet).getByRole('button', { name: 'Дошли до этапа' }))
  expect(within(footer).getByRole('button')).toHaveTextContent(/^Завершить: этап «(Отборочный|Финал)»$/)
  await userEvent.click(within(sheet).getByRole('button', { name: 'Заняли место' }))
  await userEvent.click(within(sheet).getByRole('button', { name: 'Увеличить' }))
  await userEvent.click(within(sheet).getByRole('button', { name: 'Увеличить' }))
  expect(within(footer).getByRole('button')).toHaveTextContent('Завершить: 3 место')
})

test('finish_without_stages_disables_stage_segment', async () => {
  withEvents([], { stages: [] })
  renderApp('/p/7/manage')
  const sheet = await openFinish()
  expect(within(sheet).getByRole('button', { name: 'Дошли до этапа' })).toHaveAttribute('aria-disabled', 'true')
})

test('finish_group_only_when_participating', async () => {
  withEvents([], { status: 'considering' })
  renderApp('/p/7/manage')
  expect(await screen.findByRole('button', { name: /^Статус/ })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Завершить участие' })).toBeNull()
})

test('post_row_says_chat_not_bound', async () => {
  withEvents([], { team: { ...part.team, has_chat: false } })
  renderApp('/p/7/manage')
  const posts = await screen.findByRole('list', { name: 'Пост в чат команды' })
  expect(within(posts).getByRole('button', { name: /^Пост с опросом/ })).toHaveTextContent('чат не привязан')
})

const BIND = 'https://t.me/hackit_bot?startgroup=bind-1'

test('post_row_without_chat_opens_chat_sheet', async () => {
  withEvents([], { team: { ...part.team, has_chat: false } })
  server.use(http.get('*/api/teams/1', () => HttpResponse.json({ ...teamDetail, has_chat: false, bind_url: BIND })))
  renderApp('/p/7/manage')
  const posts = await screen.findByRole('list', { name: 'Пост в чат команды' })
  await userEvent.click(within(posts).getByRole('button', { name: /^Пост с опросом/ }))
  const sheet = await screen.findByRole('dialog', { name: 'Чат команды' })
  expect(await within(sheet).findByRole('button', { name: 'Добавить бота в чат' })).toBeInTheDocument()
  expect(screen.queryByRole('dialog', { name: 'Пост с опросом' })).toBeNull()
})

test('post_row_with_chat_opens_post_sheet', async () => {
  renderApp('/p/7/manage')
  const posts = await screen.findByRole('list', { name: 'Пост в чат команды' })
  await userEvent.click(within(posts).getByRole('button', { name: /^Пост с опросом/ }))
  expect(await screen.findByRole('dialog', { name: 'Пост с опросом' })).toBeInTheDocument()
  expect(screen.queryByRole('dialog', { name: 'Чат команды' })).toBeNull()
})

test('post_row_refetches_chat_on_visible', async () => {
  let bound = false
  server.use(
    http.get('*/api/participations/7', () => HttpResponse.json({ ...part, team: { ...part.team, has_chat: bound } })),
    http.get('*/api/teams/1', () => HttpResponse.json({ ...teamDetail, has_chat: bound, bind_url: BIND })),
  )
  renderApp('/p/7/manage')
  const posts = await screen.findByRole('list', { name: 'Пост в чат команды' })
  const row = within(posts).getByRole('button', { name: /^Пост с опросом/ })
  expect(row).toHaveTextContent('чат не привязан')
  bound = true
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await waitFor(() => expect(row).not.toHaveTextContent('чат не привязан'))
})

test('forbidden_has_back_and_way_out', async () => {
  back.show.mockClear()
  server.use(
    http.get('*/api/participations/9', () => HttpResponse.json({ detail: 'Нет доступа к участию' }, { status: 403 })),
    http.get('*/api/teams', () => HttpResponse.json([])),
  )
  renderApp('/p/9/manage')
  expect(await screen.findByRole('alert')).toHaveTextContent('Нет доступа к участию')
  expect(back.show).toHaveBeenCalled()
  expect(screen.getByRole('link', { name: 'Назад' })).toHaveAttribute('href', '/teams')
  // нативная «Назад» с прямого захода — к командам, а не к тому же недоступному участию
  act(() => back.handler!())
  expect(await screen.findByRole('heading', { name: 'Мои команды' })).toBeInTheDocument()
})

test('manage_overline_is_hack_no_back_link_in_telegram', async () => {
  isTMA.mockReturnValue(true)
  try {
    renderApp('/p/7/manage')
    expect(await screen.findByRole('heading', { name: 'Управление участием' })).toBeInTheDocument()
    expect(await screen.findByText('Хакатон Бета')).toBeInTheDocument()
    expect(screen.getByText('Хакатон Бета').closest('p')).not.toBeNull()
    expect(screen.queryByRole('link', { name: 'Хакатон Бета' })).toBeNull()
  } finally {
    isTMA.mockReturnValue(false)
  }
})
