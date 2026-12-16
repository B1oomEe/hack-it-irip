import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { server } from '../test/setup'
import { mockMe, renderApp } from '../test/utils'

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

const hack = {
  id: 5, status: 'pool', title: 'Хакатон Бета', organizer: 'Бета', description: '', format: 'online',
  location: '', website: '', registration_url: '', starts_on: '2026-11-01', ends_on: '2026-11-02',
  prize: '', team_size: '', tags: [], banner_url: '', links: [],
}
const part = {
  id: 7, can_manage: false, cases: [], finished_at: null, hackathon: hack, notes: [],
  outcome_place: null, outcome_stage_id: null, participating_since: null, polls: [],
  roster: [
    { user: { id: 10, display_name: 'Иван', username: 'ivan' }, has_started_bot: true },
    { user: { id: 11, display_name: 'Пётр', username: null }, has_started_bot: false },
  ],
  stages: [
    {
      id: 1, title: 'Отборочный', sort: 0, is_post_results: false, starts_on: null, ends_on: null,
      events: [
        {
          id: 100, title: 'Регистрация', kind: 'personal', action_url: null, assignee: null,
          base_event_id: 1, cancelled_at: null, opens_at: null, due_at: '2026-11-12T20:59:00Z',
          overridden: false, sort: 0, stage_id: 1,
          statuses: [
            { state_id: 55, done_at: '2026-11-10T10:00:00Z', has_started_bot: true, user: { id: 10, display_name: 'Иван', username: 'ivan' } },
            { state_id: 56, done_at: null, has_started_bot: false, user: { id: 11, display_name: 'Пётр', username: null } },
          ],
        },
      ],
    },
  ],
  status: 'participating',
  team: { id: 1, name: 'Команда А', captain_id: 10, has_chat: true },
}

function setup() {
  mockMe()
  server.use(http.get('*/api/participations/7', () => HttpResponse.json(part)))
}

test('shows_who_checked_and_not_started', async () => {
  setup()
  renderApp('/p/7')
  expect(await screen.findByText('Регистрация')).toBeInTheDocument()
  // люди — в раскрытии строки события, свёрнуто — счётчиком
  expect(screen.getByText('личное, 1 из 2 отметились')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: /Регистрация/ }))
  expect(screen.getByLabelText('Иван: отметился')).toBeInTheDocument()
  const petr = screen.getByLabelText('Пётр: не отметился')
  expect(petr).toBeInTheDocument()
  expect(within(petr.closest('li')!).getByText(/не запустил бота/)).toBeInTheDocument()
  expect(screen.getByText(/12 ноя, 23:59/)).toBeInTheDocument()
})

test('mark_done_calls_api', async () => {
  mockMe({ user: { id: 11, display_name: 'Пётр', has_started_bot: false, username: null } })
  server.use(http.get('*/api/participations/7', () => HttpResponse.json(part)))
  let hit = false
  server.use(
    http.post('*/api/actions/56/done', () => {
      hit = true
      return HttpResponse.json({ state_id: 56, done_at: '2026-11-11T10:00:00Z', snoozed_until: null })
    }),
  )
  renderApp('/p/7')
  await userEvent.click(await screen.findByRole('checkbox', { name: 'Отметить: Регистрация' }))
  await waitFor(() => expect(hit).toBe(true))
})

describe('event_go_button', () => {
  // «прошло ли событие» зависит от «сегодня»: подменяем только Date, чтобы не зависли findBy* и msw
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-01T12:00:00+03:00'))
  })
  afterEach(() => vi.useRealTimers())

  const withEvent = (patch: Record<string, unknown>) => {
    const ev = { ...part.stages[0].events[0], ...patch }
    const p = { ...part, stages: [{ ...part.stages[0], events: [ev] }] }
    mockMe()
    server.use(http.get('*/api/participations/7', () => HttpResponse.json(p)))
  }

  test('event_with_action_url_shows_go_button', async () => {
    withEvent({ action_url: 'https://reg.example/form' })
    renderApp('/p/7')
    const go = await screen.findByRole('link', { name: /^Перейти/ })
    expect(go).toHaveAttribute('href', 'https://reg.example/form')
    expect(go).toHaveAccessibleName('Перейти: Регистрация')
    expect(go).toHaveAttribute('target', '_blank')
    expect(go).toHaveAttribute('rel', 'noopener')
    expect(go).toHaveTextContent('Перейти ↗')
    // пробел перед стрелкой неразрывный: обычный в начале flex-элемента схлопнулся бы в «Перейти↗»
    expect(go.textContent).toBe('Перейти\u00a0↗')
    // кнопка — в строке действий; в раскрытой строке рядом с «Предложить другую дату»
    await userEvent.click(screen.getByRole('button', { name: /Регистрация/ }))
    const row = screen.getByRole('button', { name: 'Предложить другую дату' }).parentElement!
    expect(within(row).getByRole('link', { name: /^Перейти/ })).toBe(go)
  })

  test('event_title_is_not_a_link', async () => {
    withEvent({ action_url: 'https://reg.example/form' })
    renderApp('/p/7')
    const title = await screen.findByText('Регистрация')
    expect(title.closest('a')).toBeNull()
    expect(screen.getAllByRole('link', { name: /Регистрация/ })).toHaveLength(1)
  })

  test('cancelled_event_has_no_go_button', async () => {
    withEvent({ action_url: 'https://reg.example/form', cancelled_at: '2026-10-30T10:00:00Z' })
    renderApp('/p/7')
    await screen.findByText('Регистрация')
    expect(screen.queryByRole('link', { name: /^Перейти/ })).not.toBeInTheDocument()
  })

  test('past_event_has_no_go_button', async () => {
    withEvent({ action_url: 'https://reg.example/form', due_at: '2026-10-31T20:59:00Z' })
    renderApp('/p/7')
    await screen.findByText('Регистрация')
    await userEvent.click(screen.getByRole('button', { name: /Регистрация/ }))
    expect(screen.getByRole('button', { name: 'Предложить другую дату' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /^Перейти/ })).not.toBeInTheDocument()
  })
})

test('not_found_has_back_and_way_out', async () => {
  mockMe()
  back.show.mockClear()
  server.use(
    http.get('*/api/participations/9', () => HttpResponse.json({ detail: 'Участие не найдено' }, { status: 404 })),
    http.get('*/api/teams', () => HttpResponse.json([])),
  )
  renderApp('/p/9')
  expect(await screen.findByRole('alert')).toHaveTextContent('Участие не найдено')
  expect(screen.getByRole('heading', { name: 'Не удалось загрузить участие' })).toBeInTheDocument()
  // не тупик: нативная «Назад» видна, а на экране — выход к командам
  expect(back.show).toHaveBeenCalled()
  expect(screen.getByRole('link', { name: 'Назад' })).toHaveAttribute('href', '/teams')
  // прямой заход (истории нет) — «Назад» ведёт к командам
  act(() => back.handler!())
  expect(await screen.findByRole('heading', { name: 'Мои команды' })).toBeInTheDocument()
})

test('participation_overline_is_team_back_link_only_outside_telegram', async () => {
  setup()
  const { unmount } = renderApp('/p/7')
  expect(await screen.findByRole('link', { name: 'Команда А' })).toHaveAttribute('href', '/teams/1')
  unmount()
  // в Telegram «Назад» — только нативная кнопка; команда — надзаголовок, не ссылка
  isTMA.mockReturnValue(true)
  try {
    renderApp('/p/7')
    expect(await screen.findByRole('heading', { name: 'Хакатон Бета' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Команда А' })).toBeNull()
    expect(screen.getByText('Команда А').closest('p')).not.toBeNull()
  } finally {
    isTMA.mockReturnValue(false)
  }
})

const withPart = (patch: Record<string, unknown>, me: Parameters<typeof mockMe>[0] = {}) => {
  mockMe(me)
  server.use(http.get('*/api/participations/7', () => HttpResponse.json({ ...part, ...patch })))
}

test('participation_rows_replace_underlined_links', async () => {
  withPart(
    { can_manage: true },
    { teams: [{ id: 1, is_captain: true, name: 'Команда А', color: 3 } as never] },
  )
  renderApp('/p/7')
  await screen.findByRole('heading', { name: 'Хакатон Бета' })
  // надзаголовок — точка цвета команды и её название
  const over = screen.getByText('Команда А', { selector: 'p span' }).closest('p')!
  expect((over.querySelector('[data-dot]') as HTMLElement).style.background).toBe('var(--color-team-3)')
  // статус — чип рядом с датами, без подписи «Статус»
  expect(screen.getByText('участвуем')).toBeInTheDocument()
  expect(screen.queryByText('Статус')).toBeNull()
  // «О хакатоне» и «Управление участием» — строки группы с шевроном, не подчёркнутые ссылки
  const about = screen.getByRole('link', { name: 'О хакатоне' })
  expect(about).toHaveAttribute('href', '/hackathons/5')
  const manage = screen.getByRole('link', { name: 'Управление участием' })
  expect(manage).toHaveAttribute('href', '/p/7/manage')
  for (const a of [about, manage]) {
    expect(a.className).not.toMatch(/(^|\s)underline/)
    expect(a.querySelector('[data-chevron]')).not.toBeNull()
    expect(a.closest('ul')).toBe(about.closest('ul'))
  }
  // состав — строки с аватаром; «не запустил бота» — подзаголовком, капитан — справа
  const roster = screen.getByRole('list', { name: 'Состав' })
  const rows = within(roster).getAllByRole('listitem')
  expect(rows).toHaveLength(2)
  expect(rows[0]).toHaveTextContent('капитан')
  expect(rows[0].querySelector('[data-avatar]')).not.toBeNull()
  expect(rows[1]).toHaveTextContent(/не запустил бота/)
})

test('return_from_declined_to_participating', async () => {
  let status: unknown
  withPart({ status: 'declined', can_manage: true, next_statuses: ['proposed', 'participating'] })
  server.use(
    http.post('*/api/participations/7/status', async ({ request }) => {
      status = await request.json()
      return HttpResponse.json({ ...part, can_manage: true, status: 'participating', next_statuses: ['declined'] })
    }),
  )
  renderApp('/p/7')
  await userEvent.click(await screen.findByRole('button', { name: 'Изменить статус' }))
  const sheet = await screen.findByRole('dialog', { name: 'Статус участия' })
  // шторка поверх участия: экран под ней тот же, не «Управление участием»
  expect(screen.getByRole('heading', { name: 'Хакатон Бета' })).toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: 'Управление участием' })).toBeNull()
  expect(within(sheet).getAllByRole('radio')).toHaveLength(3)
  expect(within(sheet).getByRole('radio', { name: /^Не участвуем/ })).toHaveAttribute('aria-checked', 'true')
  expect(within(sheet).queryByRole('radio', { name: /^Рассматриваем/ })).toBeNull()
  await userEvent.click(within(sheet).getByRole('radio', { name: /^Участвуем/ }))
  await waitFor(() => expect(status).toEqual({ status: 'participating' }))
  expect(await screen.findByText('Статус: участвуем')).toBeInTheDocument()
  // вернулись — пояснение «не участвует» ушло, чип — «участвуем»
  await waitFor(() => expect(screen.queryByText('Команда не участвует в этом хаке.')).toBeNull())
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Статус участия' })).toBeNull())
  expect(screen.getByText('участвуем')).toBeInTheDocument()
})

test('participation_member_has_no_manage_row', async () => {
  withPart({ can_manage: false })
  renderApp('/p/7')
  await screen.findByRole('link', { name: 'О хакатоне' })
  expect(screen.queryByRole('link', { name: 'Управление участием' })).toBeNull()
})

test('participation_status_explainer_for_declined', async () => {
  withPart({ status: 'declined', can_manage: true, next_statuses: ['proposed', 'participating'] })
  const { unmount } = renderApp('/p/7')
  expect(await screen.findByText('Команда не участвует в этом хаке.')).toBeInTheDocument()
  expect(screen.getByText('не участвуем')).toBeInTheDocument()
  // капитану — «Изменить статус»: шторка статуса прямо здесь, не ссылка на управление
  expect(screen.getByRole('button', { name: 'Изменить статус' })).toBeInTheDocument()
  expect(screen.queryByRole('link', { name: 'Изменить статус' })).toBeNull()
  unmount()

  // участнику — только пояснение
  withPart({ status: 'declined', can_manage: false })
  const second = renderApp('/p/7')
  expect(await screen.findByText('Команда не участвует в этом хаке.')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Изменить статус' })).toBeNull()
  second.unmount()

  withPart({ status: 'considering' })
  const third = renderApp('/p/7')
  expect(
    await screen.findByText('Команда присматривается к хаку. Капитан решит, предлагать ли его всем.'),
  ).toBeInTheDocument()
  third.unmount()

  withPart({ status: 'proposed' })
  const fourth = renderApp('/p/7')
  expect(await screen.findByText('Хак предложен команде — решаем, участвуем ли.')).toBeInTheDocument()
  fourth.unmount()

  // у «участвуем» пояснения нет
  withPart({ status: 'participating' })
  renderApp('/p/7')
  await screen.findByRole('heading', { name: 'Хакатон Бета' })
  expect(screen.queryByText(/Команда (не участвует|присматривается)/)).toBeNull()
  expect(screen.queryByText(/Хак предложен команде/)).toBeNull()
})

test('participation_finished_hero', async () => {
  withPart({ status: 'finished', outcome_place: 2, finished_at: '2026-11-20T15:00:00Z' })
  const { unmount } = renderApp('/p/7')
  const hero = await screen.findByRole('list', { name: 'Итог' })
  expect(within(hero).getByText('2 место')).toHaveClass('text-title-2')
  expect(hero).toHaveTextContent('20 ноя, 18:00')
  unmount()

  withPart({ status: 'finished', outcome_stage_id: 1, finished_at: '2026-11-20T15:00:00Z' })
  const second = renderApp('/p/7')
  expect(await screen.findByText('Дошли до этапа «Отборочный»')).toHaveClass('text-title-2')
  second.unmount()

  withPart({ status: 'finished', finished_at: null })
  renderApp('/p/7')
  const bare = await screen.findByRole('list', { name: 'Итог' })
  expect(within(bare).getByText('Завершено')).toBeInTheDocument()
})

test('participation_cases_and_polls_are_rows', async () => {
  withPart({
    cases: [
      { id: 1, title: 'Кейс Сбер', description: '', prize: '', selected: true, track: 'Финтех' },
      { id: 2, title: 'Кейс ВТБ', description: '', prize: '', selected: false, track: '' },
    ],
    polls: [
      {
        id: 3, kind: 'interest',
        options: [
          { index: 0, case_id: null, label: 'Участвую', voters: [{ id: 10, display_name: 'Иван', username: 'ivan' }, { id: 11, display_name: 'Пётр', username: null }] },
          { index: 1, case_id: null, label: 'Пас', voters: [] },
        ],
      },
    ],
  })
  renderApp('/p/7')
  const cases = await screen.findByRole('list', { name: 'Кейс' })
  expect(within(cases).getAllByRole('listitem')).toHaveLength(1)
  expect(cases).toHaveTextContent('Кейс Сбер')
  expect(cases).toHaveTextContent('Финтех')
  const poll = screen.getByRole('list', { name: 'Опрос: участвуем?' })
  const [yes, no] = within(poll).getAllByRole('listitem')
  expect(yes).toHaveTextContent('Участвую')
  expect(yes).toHaveTextContent('Иван, Пётр')
  expect(yes).toHaveTextContent('2')
  expect(no).toHaveTextContent('0')
})

test('participation_about_opens_sheet', async () => {
  withPart({})
  server.use(
    http.get('*/api/hackathons/5', () =>
      HttpResponse.json({
        ...part.hackathon, registration_deadline: null, registration_source: 'none', registration_closes_at: null,
        submitted_by: 1, my_participations: [], cases: [], stages: [],
      }),
    ),
  )
  renderApp('/p/7')
  await userEvent.click(await screen.findByRole('link', { name: 'О хакатоне' }))
  // хак — шторкой поверх участия: экран участия под ней не размонтирован
  const dlg = await screen.findByRole('dialog', { name: 'Хакатон' })
  expect(await within(dlg).findByRole('heading', { name: 'Хакатон Бета' })).toBeInTheDocument()
  expect(screen.getByText('Регистрация')).toBeInTheDocument()
  expect(screen.getAllByRole('heading', { name: 'Хакатон Бета' })).toHaveLength(2)
})

test('participation_loading_shows_skeleton', async () => {
  mockMe()
  server.use(http.get('*/api/participations/7', () => new Promise(() => {})))
  renderApp('/p/7')
  expect(await screen.findByText('Загрузка…')).toBeInTheDocument()
  expect(document.querySelector('[aria-busy="true"] [data-skeleton-row]')).not.toBeNull()
})

test('participation_stages_are_timeline_with_event_rows', async () => {
  withPart({ can_manage: true })
  renderApp('/p/7')
  const stages = await screen.findByRole('list', { name: 'Этапы' })
  expect(within(stages).getByRole('heading', { name: 'Отборочный' })).toBeInTheDocument()
  // событие — строка таймлайна с моей галочкой и кнопкой-раскрытием
  const toggle = within(stages).getByRole('button', { name: /Регистрация/ })
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  expect(within(stages).getByRole('checkbox', { name: 'Отметить: Регистрация' })).toBeInTheDocument()
  // «Предложить дату» больше не висит под каждым событием
  expect(screen.queryByRole('button', { name: /Предложить/ })).toBeNull()
  // капитан в раскрытии — «Изменить дату»
  await userEvent.click(toggle)
  expect(within(stages).getByRole('button', { name: 'Изменить дату' })).toBeInTheDocument()
})

test('captain_change_date_opens_event_sheet', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-01T12:00:00+03:00'))
  try {
    withPart({ can_manage: true })
    let body: Record<string, unknown> | undefined
    server.use(
      http.patch('*/api/team-events/100', async ({ request }) => {
        body = (await request.json()) as typeof body
        return HttpResponse.json({ ...part, can_manage: true })
      }),
    )
    renderApp('/p/7')
    const stages = await screen.findByRole('list', { name: 'Этапы' })
    await userEvent.click(within(stages).getByRole('button', { name: /Регистрация/ }))
    await userEvent.click(within(stages).getByRole('button', { name: 'Изменить дату' }))
    // шторка ивента — прямо поверх участия, экран остался
    const sheet = await screen.findByRole('dialog', { name: 'Ивент' })
    expect(screen.getByRole('heading', { name: 'Хакатон Бета' })).toBeInTheDocument()
    expect(within(sheet).getByText('Из расписания хака — название не меняется')).toBeInTheDocument()
    await userEvent.click(within(sheet).getByRole('button', { name: 'Дедлайн' }))
    const dlg = await screen.findByRole('dialog', { name: 'Дедлайн' })
    await userEvent.click(within(dlg).getByRole('button', { name: '14 ноября' }))
    await userEvent.click(within(dlg).getByRole('button', { name: '18:00' }))
    await userEvent.click(within(dlg).getByRole('button', { name: 'Готово' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Дедлайн' })).toBeNull())
    await userEvent.click(within(sheet).getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(body?.due_at).toBe('2026-11-14T18:00:00+03:00'))
    expect(await screen.findByText('Сохранено')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Управление участием' })).toBeNull()
  } finally {
    vi.useRealTimers()
  }
}, 15_000)

test('late_joiner_hint_shown', async () => {
  // вступил после конца регистрации — на платформу хакатона добавляет капитан (Task 39a)
  withPart({ late_joiner: true })
  const { unmount } = renderApp('/p/7')
  const hint = await screen.findByText(
    'Ты присоединился после регистрации — попроси капитана добавить тебя на платформе',
  )
  expect(hint).toBeInTheDocument()
  expect(hint.closest('[class*="accent"], [class*="danger"]')).toBeNull() // не ошибка, без красного
  unmount()

  withPart({ late_joiner: false })
  renderApp('/p/7')
  await screen.findByRole('heading', { name: 'Хакатон Бета' })
  expect(screen.queryByText(/присоединился после регистрации/)).toBeNull()
})

const sampleCase = { id: 8, title: 'Город', selected: false, description: '', prize: '', track: '' }

test('captain_opens_existing_picker_when_no_case_selected', async () => {
  withPart({ cases: [sampleCase], can_manage: true })
  server.use(http.get('*/api/teams/1', () => HttpResponse.json({ members: [] })))
  renderApp('/p/7')
  await userEvent.click(await screen.findByRole('link', { name: 'Выбрать кейс' }))
  const picker = await screen.findByRole('dialog', { name: 'Кейсы' })
  expect(within(picker).getByRole('checkbox', { name: 'Город' })).toHaveAttribute('aria-checked', 'false')
})

test('member_without_case_gets_hint_not_implicit_first_case', async () => {
  withPart({ cases: [sampleCase] }, { user: { id: 11, display_name: 'Пётр', username: '', has_started_bot: true } })
  renderApp('/p/7')
  const group = await screen.findByRole('list', { name: 'Кейс' })
  expect(group).toHaveTextContent(/капитан/i)
  expect(within(group).queryByRole('button')).toBeNull()
  expect(within(group).queryByRole('link')).toBeNull()
})

test('member_reopens_selected_case_with_fresh_materials_and_back_returns_to_participation', async () => {
  withPart({ cases: [{ ...sampleCase, selected: true }, { ...sampleCase, id: 9, title: 'Лес', selected: true }] },
    { user: { id: 11, display_name: 'Пётр', username: '', has_started_bot: true } })
  let title = 'Видео'
  server.use(http.get('*/api/participations/7/cases/:caseId/submission', ({ params }) => HttpResponse.json({
    can_manage: false, can_confirm: false, read_only_reason: null, assignees: [], confirmed_at: null, confirmed_by: null,
    revision: 1, total: 1, ready_count: 0, items: [{ id: 1, title: params.caseId === '8' ? title : 'План',
      assignee: { id: 11, display_name: 'Пётр' }, url: null, can_edit_link: true }],
  })))
  renderApp('/p/7')
  for (const [name, material] of [['Город', 'Видео'], ['Лес', 'План'], ['Город', 'Демо']]) {
    await userEvent.click(await screen.findByRole('button', { name: new RegExp(name) }))
    const sheet = await screen.findByRole('dialog', { name: 'Материалы к сдаче' })
    expect(await within(sheet).findByText(material)).toBeInTheDocument()
    if (material !== 'Видео') expect(within(sheet).queryByText('Видео')).toBeNull()
    act(() => back.handler!())
    await waitFor(() => expect(sheet).not.toBeInTheDocument())
    title = 'Демо'
  }
  expect(screen.getByText('Хакатон Бета')).toBeInTheDocument()
}, 15_000)
