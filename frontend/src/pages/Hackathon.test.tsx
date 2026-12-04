import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { server } from '../test/setup'
import { mockMe, renderApp } from '../test/utils'
import { haptic } from '../lib/haptics'
import { hack, part } from './fixtures'

const detail = (over: Record<string, unknown> = {}) => ({
  ...hack,
  registration_deadline: '2026-11-20T20:59:00Z',
  registration_source: 'hack',
  registration_closes_at: '2026-11-20T23:59',
  submitted_by: 1,
  my_participations: [],
  cases: [],
  stages: [],
  ...over,
})

function mockHack(over: Record<string, unknown> = {}) {
  mockMe()
  server.use(http.get('*/api/hackathons/5', () => HttpResponse.json(detail(over))))
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-01T12:00:00+03:00'))
})
afterEach(() => {
  vi.useRealTimers()
})

const facts = () => screen.getByRole('list', { name: 'О хакатоне' })
const factTexts = () => within(facts()).getAllByRole('listitem').map((li) => li.textContent)

test('hack_facts_are_labeled_rows', async () => {
  mockHack({ prize: '1 000 000 ₽', team_size: '2–5 человек' })
  renderApp('/hackathons/5')
  await screen.findByRole('heading', { name: 'Хакатон Бета' })
  // пустое «Место» не рисуется; «Название» — только у длинного названия
  expect(factTexts()).toEqual([
    'ОрганизаторБета',
    'Форматонлайн',
    'Даты1 ноя – 2 ноя',
    'Регистрация до20 ноя, 23:59',
    'Призовой фонд1 000 000 ₽',
    'Команда2–5 человек',
  ])
  const label = within(facts()).getByText('Организатор')
  expect(label).toHaveClass('whitespace-nowrap', 'text-muted', 'w-32')
  // до регистрации больше трёх дней — обычный текст, не дедлайн
  expect(within(facts()).getByText('20 ноя, 23:59')).not.toHaveClass('text-accent-text')
  // прежние предложения-строки ушли
  expect(screen.queryByText(/Призовой фонд:/)).toBeNull()
  expect(screen.queryByText(/Размер команды/)).toBeNull()
})

test('hack_registration_fact_is_deadline_when_soon', async () => {
  mockHack({ registration_deadline: '2026-11-03T20:59:00Z' })
  renderApp('/hackathons/5')
  await screen.findByRole('heading', { name: 'Хакатон Бета' })
  expect(within(facts()).getByText('3 ноя, 23:59')).toHaveClass('text-accent-text')
})

test('hack_description_collapses', async () => {
  // jsdom не верстает: текст «не влезает» в шесть строк
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.hasAttribute('data-description') ? 300 : 0
  })
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.hasAttribute('data-description') ? 144 : 0
  })
  mockHack({ description: 'Очень длинное описание хакатона. '.repeat(20).trim() })
  renderApp('/hackathons/5')
  await screen.findByRole('heading', { name: 'Хакатон Бета' })
  const text = document.querySelector('[data-description]') as HTMLElement
  expect(text).toHaveClass('line-clamp-6')
  const more = await screen.findByRole('button', { name: 'Показать полностью' })
  expect(more).toHaveAttribute('aria-expanded', 'false')
  await userEvent.click(more)
  expect(text).not.toHaveClass('line-clamp-6')
  expect(screen.queryByRole('button', { name: 'Показать полностью' })).toBeNull()
  vi.restoreAllMocks()
})

test('hack_short_description_has_no_more_button', async () => {
  mockHack({ description: 'Короткое описание.' })
  renderApp('/hackathons/5')
  expect(await screen.findByText('Короткое описание.')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Показать полностью' })).toBeNull()
})

test('hack_links_are_rows_with_ext', async () => {
  mockHack({
    website: 'https://beta.example/',
    registration_url: 'https://reg.example/form',
    links: [{ label: 'Положение', url: 'https://beta.example/rules.pdf' }, { label: '', url: 'https://t.me/beta' }],
  })
  renderApp('/hackathons/5')
  const list = await screen.findByRole('list', { name: 'Ссылки' })
  const links = within(list).getAllByRole('link')
  expect(links.map((a) => a.getAttribute('href'))).toEqual([
    'https://beta.example/',
    'https://reg.example/form',
    'https://beta.example/rules.pdf',
    'https://t.me/beta',
  ])
  expect(within(list).getByRole('link', { name: 'Сайт' })).toHaveAttribute('target', '_blank')
  expect(within(list).getByRole('link', { name: 'Регистрация' })).toBeInTheDocument()
  expect(within(list).getByRole('link', { name: 'Положение' })).toBeInTheDocument()
  expect(within(list).getByRole('link', { name: 'https://t.me/beta' })).toBeInTheDocument()
  // строка, а не пилюля: значок ↗ и домен подзаголовком
  for (const a of links) expect(a.querySelector('[data-external]')).not.toBeNull()
  expect(within(list).getByText('reg.example')).toBeInTheDocument()
})

test('hack_cases_are_rows_with_track_and_prize', async () => {
  mockHack({
    cases: [
      { id: 1, title: 'Прогноз пассажиропотока', track: 'Транспорт', description: 'Модель загрузки станций.', prize: '1 000 000 ₽' },
      { id: 2, title: 'Ассистент для МФЦ', track: '', description: '', prize: '' },
    ],
  })
  renderApp('/hackathons/5')
  const list = await screen.findByRole('list', { name: 'Кейсы' })
  const rows = within(list).getAllByRole('listitem')
  expect(rows).toHaveLength(2)
  expect(within(rows[0]).getByText('Трек: Транспорт')).toBeInTheDocument()
  expect(within(rows[0]).getByText('Модель загрузки станций.')).toBeInTheDocument()
  expect(within(rows[0]).getByText('1 000 000 ₽')).toBeInTheDocument()
  expect(screen.queryByText(/Приз:/)).toBeNull()
  expect(rows[1].textContent).toBe('Ассистент для МФЦ')
})

test('hack_stages_render_as_timeline', async () => {
  mockHack({
    stages: [
      {
        id: 1, title: 'Онлайн-разработка', starts_on: '2026-10-31', ends_on: '2026-11-19', is_post_results: false,
        events: [{ id: 2, title: 'Сдать MVP', kind: 'team', due_at: '2026-11-15T20:59:00Z', opens_at: null, action_url: null }],
      },
    ],
  })
  renderApp('/hackathons/5')
  const timeline = await screen.findByRole('list', { name: 'Этапы' })
  expect(within(timeline).getByRole('listitem', { current: 'step' })).toHaveTextContent('Онлайн-разработка')
  expect(within(timeline).getByText('до 15 ноя, 23:59')).toHaveClass('whitespace-nowrap')
})

test('hack_has_no_start_footer_line', async () => {
  mockHack()
  renderApp('/hackathons/5')
  await screen.findByRole('heading', { name: 'Хакатон Бета' })
  expect(screen.queryByText(/Старт:/)).toBeNull()
})

test('hack_long_title_clamped', async () => {
  // как на снимке аудита 33-hack-longtitle: длиннее 80 знаков
  const title =
    'Всероссийский хакатон по разработке цифровых сервисов для умного города «Город будущего — 2026»'
  mockHack({ title })
  renderApp('/hackathons/5')
  const heading = await screen.findByRole('heading', { name: title, level: 1 })
  expect(heading).toHaveClass('line-clamp-4', 'text-title-1')
  // полное название — первым фактом
  expect(factTexts()[0]).toBe(`Название${title}`)
})

test('hack_short_title_has_no_title_fact', async () => {
  mockHack()
  renderApp('/hackathons/5')
  await screen.findByRole('heading', { name: 'Хакатон Бета' })
  expect(within(facts()).queryByText('Название')).toBeNull()
})

test('hack_not_found_shows_error_state', async () => {
  mockMe()
  server.use(http.get('*/api/hackathons/5', () => HttpResponse.json({ detail: 'Not Found' }, { status: 404 })))
  renderApp('/hackathons/5')
  expect(await screen.findByRole('heading', { name: 'Не удалось загрузить хакатон' })).toBeInTheDocument()
  expect(screen.getByText('Не нашли — возможно, это удалили или ссылка устарела.')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Назад' })).toHaveAttribute('href', '/')
})

test('hack_loading_shows_detail_skeleton', async () => {
  mockMe()
  server.use(http.get('*/api/hackathons/5', () => new Promise<Response>(() => {})))
  renderApp('/hackathons/5')
  expect(await screen.findByText('Загрузка…')).toBeInTheDocument()
  expect(document.querySelector('[aria-busy="true"] [data-skeleton]')).not.toBeNull()
})

// ── Футер «Взять в команду» (Task 17) ──

const TWO_CAPTAIN_TEAMS = [
  { id: 1, is_captain: true, name: 'Команда А', color: 0 },
  { id: 2, is_captain: true, name: 'Команда Б', color: 1 },
]
const WOLVES_MEMBER = [{ id: 1, is_captain: false, name: 'Байтовые волки', color: 2 }]
const A_MEMBER = [{ id: 1, is_captain: false, name: 'Команда А', color: 0 }]

test('take_single_team_button_in_footer', async () => {
  mockHack()
  renderApp('/hackathons/5')
  const take = await screen.findByRole('button', { name: 'Взять в команду' })
  // экран целиком: закреплённый низ над таббаром
  const footer = document.querySelector('[data-screen-footer]') as HTMLElement
  expect(footer).toContainElement(take)
  expect(within(footer).getByText('В команду «Команда А»')).toBeInTheDocument()
  expect(take).toHaveClass('bg-action')
  // нативного выбора больше нет
  expect(screen.queryByRole('combobox')).toBeNull()
})

test('take_multi_team_opens_picker', async () => {
  mockHack()
  mockMe({ teams: TWO_CAPTAIN_TEAMS })
  let posted = 0
  server.use(
    http.post('*/api/teams/:tid/participations', ({ params }) => {
      posted = Number(params.tid)
      return HttpResponse.json(part)
    }),
    http.get('*/api/participations/7', () => HttpResponse.json(part)),
  )
  renderApp('/hackathons/5')
  await userEvent.click(await screen.findByRole('button', { name: 'Взять в команду…' }))
  const picker = await screen.findByRole('dialog', { name: 'Какой команде?' })
  const options = within(picker).getAllByRole('radio')
  expect(options.map((o) => o.textContent)).toEqual(['Команда А', 'Команда Б'])
  // у варианта — точка цвета команды
  expect(options[1].querySelector('[data-dot]')).not.toBeNull()
  await userEvent.click(within(picker).getByRole('radio', { name: 'Команда Б' }))
  await waitFor(() => expect(posted).toBe(2))
})

test('take_picker_shows_members_count', async () => {
  mockHack()
  mockMe({
    teams: [
      { id: 1, is_captain: true, name: 'Ночные кодеры', color: 0, members_count: 5, active_count: 0 },
      { id: 2, is_captain: true, name: 'Сибирский кластер', color: 1, members_count: 3, active_count: 1 },
    ],
  })
  renderApp('/hackathons/5')
  await userEvent.click(await screen.findByRole('button', { name: 'Взять в команду…' }))
  const picker = await screen.findByRole('dialog', { name: 'Какой команде?' })
  // подзаголовок варианта — «{n} участник/участника/участников»
  expect(within(picker).getByRole('radio', { name: /Ночные кодеры/ })).toHaveTextContent('5 участников')
  expect(within(picker).getByRole('radio', { name: /Сибирский кластер/ })).toHaveTextContent('3 участника')
})

test('take_picker_disables_taken_team', async () => {
  mockHack({ my_participations: [{ participation_id: 7, team_id: 1, status: 'considering' }] })
  mockMe({ teams: TWO_CAPTAIN_TEAMS })
  let posted = 0
  server.use(
    http.post('*/api/teams/:tid/participations', () => {
      posted += 1
      return HttpResponse.json(part)
    }),
    http.get('*/api/participations/7', () => HttpResponse.json(part)),
  )
  renderApp('/hackathons/5')
  await userEvent.click(await screen.findByRole('button', { name: 'Взять в команду…' }))
  const picker = await screen.findByRole('dialog', { name: 'Какой команде?' })
  const taken = within(picker).getByRole('radio', { name: /Команда А/ })
  expect(taken).toHaveAttribute('aria-disabled', 'true')
  expect(taken).toHaveTextContent('уже взяли')
  expect(within(picker).getByRole('radio', { name: 'Команда Б' })).not.toHaveAttribute('aria-disabled')
  // тап по взявшей — открыть её участие, без запроса «взять»
  await userEvent.click(taken)
  expect(await screen.findByRole('button', { name: 'Добавить заметку' })).toBeInTheDocument()
  expect(posted).toBe(0)
})

test('take_footer_open_participation_when_taken', async () => {
  mockHack({ my_participations: [{ participation_id: 7, team_id: 1, status: 'participating' }] })
  renderApp('/hackathons/5')
  const open = await screen.findByRole('link', { name: 'Открыть участие' })
  expect(open).toHaveAttribute('href', '/p/7')
  expect(document.querySelector('[data-screen-footer]')).toContainElement(open)
  expect(open).not.toHaveClass('bg-action')
  expect(screen.queryByRole('button', { name: /Взять в команду/ })).toBeNull()
})

test('take_footer_all_teams_taken_opens_picker_of_participations', async () => {
  mockHack({
    my_participations: [
      { participation_id: 7, team_id: 1, status: 'participating' },
      { participation_id: 8, team_id: 2, status: 'considering' },
    ],
  })
  mockMe({ teams: TWO_CAPTAIN_TEAMS })
  server.use(http.get('*/api/participations/8', () => HttpResponse.json({ ...part, id: 8 })))
  renderApp('/hackathons/5')
  await userEvent.click(await screen.findByRole('button', { name: 'Открыть участие…' }))
  const picker = await screen.findByRole('dialog', { name: 'Участие какой команды?' })
  await userEvent.click(within(picker).getByRole('radio', { name: /Команда Б/ }))
  expect(await screen.findByRole('button', { name: 'Добавить заметку' })).toBeInTheDocument()
})

test('hack_shows_in_work_row_for_member', async () => {
  // не капитан: строка «В работе у» видна всем участникам команды
  mockHack({ my_participations: [{ participation_id: 7, team_id: 1, status: 'participating' }] })
  mockMe({ teams: WOLVES_MEMBER })
  renderApp('/hackathons/5')
  const row = await screen.findByRole('link', { name: /В работе у «Байтовые волки»/ })
  expect(row).toHaveAttribute('href', '/p/7')
  expect(within(row).getByText('участвуем')).toHaveClass('bg-ink')
  expect(row.querySelector('[data-dot]')).not.toBeNull()
  expect(row.querySelector('[data-chevron]')).not.toBeNull()
  // под заголовком, до фактов
  const heading = screen.getByRole('heading', { name: 'Хакатон Бета' })
  expect(heading.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(row.compareDocumentPosition(facts()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  // не капитан — футера нет, и подписи «может капитан» тоже: хак уже у команды
  expect(document.querySelector('[data-screen-footer]')).toBeNull()
  expect(screen.queryByText('Взять хак в команду может капитан.')).toBeNull()
})

test('take_archived_shows_note_no_button', async () => {
  mockHack({ status: 'archived' })
  renderApp('/hackathons/5')
  const note = await screen.findByText('Регистрация закрыта — хак в архиве. Взять его уже нельзя.')
  expect(document.querySelector('[data-screen-footer]')).toContainElement(note)
  expect(screen.queryByRole('button', { name: /Взять в команду/ })).toBeNull()
})

test('take_not_captain_shows_hint', async () => {
  mockHack({ description: 'Описание.' })
  mockMe({ teams: A_MEMBER })
  renderApp('/hackathons/5')
  const hint = await screen.findByText('Взять хак в команду может капитан.')
  expect(document.querySelector('[data-screen-footer]')).toBeNull()
  // в конце содержимого — после описания
  const desc = screen.getByText('Описание.')
  expect(desc.compareDocumentPosition(hint) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(screen.queryByRole('button', { name: /Взять в команду/ })).toBeNull()
})

test('take_conflict_shows_toast', async () => {
  let taken = false
  mockMe()
  server.use(
    http.get('*/api/hackathons/5', () =>
      HttpResponse.json(detail({ my_participations: taken ? [{ participation_id: 7, team_id: 1, status: 'considering' }] : [] })),
    ),
    http.post('*/api/teams/1/participations', () => {
      taken = true
      return HttpResponse.json({ detail: 'Команда уже взяла этот хакатон' }, { status: 409 })
    }),
  )
  renderApp('/hackathons/5')
  await userEvent.click(await screen.findByRole('button', { name: 'Взять в команду' }))
  expect(await screen.findByText('Команда уже взяла этот хак')).toBeInTheDocument()
  expect(await screen.findByRole('link', { name: 'Открыть участие' })).toHaveAttribute('href', '/p/7')
  // сырой текст сервера не показываем
  expect(screen.queryByText('Команда уже взяла этот хакатон')).toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
})

test('take_other_error_shows_in_footer', async () => {
  mockHack()
  server.use(http.post('*/api/teams/1/participations', () => HttpResponse.json({ detail: 'boom' }, { status: 500 })))
  renderApp('/hackathons/5')
  await userEvent.click(await screen.findByRole('button', { name: 'Взять в команду' }))
  const footer = document.querySelector('[data-screen-footer]') as HTMLElement
  expect(await within(footer).findByText('Сервер не ответил. Попробуйте ещё раз через минуту.')).toBeInTheDocument()
})

test('take_success_navigates_and_toasts', async () => {
  const success = vi.spyOn(haptic, 'success')
  mockHack()
  server.use(
    http.post('*/api/teams/1/participations', () => HttpResponse.json(part)),
    http.get('*/api/participations/7', () => HttpResponse.json(part)),
  )
  renderApp('/hackathons/5')
  await userEvent.click(await screen.findByRole('button', { name: 'Взять в команду' }))
  expect(await screen.findByText('Хак у команды «Команда А»')).toBeInTheDocument()
  expect(await screen.findByRole('button', { name: 'Добавить заметку' })).toBeInTheDocument()
  expect(success).toHaveBeenCalledTimes(1)
  success.mockRestore()
})
