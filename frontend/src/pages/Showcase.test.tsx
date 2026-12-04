import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { server } from '../test/setup'
import { mockMe, renderApp } from '../test/utils'

const card = (team_id: number, name: string, hackathons: number, prizes: number, medals: Record<string, number>) => ({
  team_id, name, hackathons, prizes, medals,
})

test('medal_counts', async () => {
  mockMe()
  server.use(
    http.get('*/api/showcase/teams/3', () =>
      HttpResponse.json({
        hackathons: 5, finals: 3, prizes: 3, medals: { gold: 2, silver: 0, bronze: 1 },
        history: [
          { date: '2026-10-01', hack_id: 1, hack_title: 'Хак 1', participation_id: 1, place: 1,
            reached_final: true, stage_title: null, team_id: 3, team_name: 'Т' },
          { date: '2026-09-01', hack_id: 2, hack_title: 'Хак 2', participation_id: 2, place: null,
            reached_final: false, stage_title: 'Отборочный', team_id: 3, team_name: 'Т' },
        ],
      }),
    ),
  )
  renderApp('/showcase/teams/3')
  expect(await screen.findByLabelText('Медали, 1 место: 2')).toBeInTheDocument()
  expect(screen.getByLabelText('Медали, 2 место: 0')).toBeInTheDocument()
  expect(screen.getByLabelText('Медали, 3 место: 1')).toBeInTheDocument()
  expect(screen.getByLabelText('Хакатонов: 5')).toBeInTheDocument()
  expect(screen.getByLabelText('Финалов: 3')).toBeInTheDocument()
  expect(screen.getByText('1 место')).toBeInTheDocument()
  expect(screen.getByText('вылет на этапе «Отборочный»')).toBeInTheDocument()
})

test('showcase_detail_medals_on_surface_history_rows', async () => {
  mockMe()
  server.use(
    http.get('*/api/showcase/teams/3', () =>
      HttpResponse.json({
        hackathons: 1, finals: 1, prizes: 1, medals: { gold: 1 },
        history: [
          { date: '2026-09-24', hack_id: 1, hack_title: 'Цифровой прорыв', participation_id: 1, place: 1,
            reached_final: true, stage_title: null, team_id: 3, team_name: 'Байтовые волки' },
        ],
      }),
    ),
  )
  renderApp('/showcase/teams/3')
  const gold = await screen.findByRole('img', { name: 'Медали, 1 место: 1' })
  // медали — карточкой на surface с контуром: в тёмной схеме не сливаются с фоном
  const medalsCard = gold.closest('[data-medals-card]')
  expect(medalsCard).toHaveClass('bg-surface', 'outline-edge')
  // отсутствующие в ответе ключи медалей — ноль, а не «undefined»
  expect(screen.getByRole('img', { name: 'Медали, 2 место: 0' })).toBeInTheDocument()
  // «История» — группа строк: хак, подзаголовок команда и дата, справа итог
  const history = screen.getByRole('list', { name: 'История' })
  const row = within(history).getByRole('listitem')
  expect(row).toHaveTextContent('Цифровой прорыв')
  expect(row).toHaveTextContent('Байтовые волки')
  expect(row).toHaveTextContent('24 сен')
  expect(row).toHaveTextContent('1 место')
  expect(row.textContent).not.toContain('·')
  // крупные числа — ступень шкалы, не сырой размер
  expect(screen.getByLabelText('Хакатонов: 1').innerHTML).not.toMatch(/text-\[\d+px\]/)
})

test('showcase_rows_with_medal_dots', async () => {
  mockMe({ teams: [{ id: 3, is_captain: false, name: 'Байтовые волки', color: 2 } as never] })
  server.use(
    http.get('*/api/showcase/teams', () =>
      HttpResponse.json([
        card(3, 'Байтовые волки', 2, 2, { gold: 1, silver: 1, bronze: 0 }),
        card(4, 'Ночные кодеры', 0, 0, { gold: 0, silver: 0, bronze: 0 }),
        card(5, 'Сибирский кластер', 5, 1, { bronze: 1 }),
      ]),
    ),
  )
  renderApp('/showcase')
  expect(await screen.findByRole('heading', { level: 1, name: 'Витрина' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Команды' })).toHaveAttribute('aria-pressed', 'true')

  const list = await screen.findByRole('list', { name: 'Команды' })
  const rows = within(list).getAllByRole('link')
  expect(rows).toHaveLength(3)

  const wolves = within(list).getByRole('link', { name: /Байтовые волки/ })
  expect(wolves).toHaveAttribute('href', '/showcase/teams/3')
  // своя команда — с точкой цвета, чужие — без
  expect(wolves.querySelector('[data-dot]')).not.toBeNull()
  expect(within(list).getByRole('link', { name: /Ночные кодеры/ }).querySelector('[data-dot]')).toBeNull()
  // подзаголовок — склонение, без «·»
  expect(within(wolves).getByText('2 хакатона')).toBeInTheDocument()
  expect(within(wolves).getByText('2 призовых')).toBeInTheDocument()
  expect(wolves.textContent).not.toContain('·')
  // медали — три точки, только ненулевые, с числами; подпись для чтения вслух
  const medals = within(wolves).getByRole('img', { name: 'Медали: золото 1, серебро 1, бронза 0' })
  expect(medals.querySelectorAll('[data-medal]')).toHaveLength(2)
  expect(wolves.querySelector('[data-chevron]')).not.toBeNull()

  const coders = within(list).getByRole('link', { name: /Ночные кодеры/ })
  expect(within(coders).getByText('0 хакатонов')).toBeInTheDocument()
  expect(within(coders).getByText('0 призовых')).toBeInTheDocument()
  // нет медалей — нет и счётчика
  expect(within(coders).queryByRole('img')).toBeNull()

  const siberia = within(list).getByRole('link', { name: /Сибирский кластер/ })
  expect(within(siberia).getByText('5 хакатонов')).toBeInTheDocument()
  expect(within(siberia).getByText('1 призовой')).toBeInTheDocument()
  // ключей нет в ответе — считаем нулём
  const bronze = within(siberia).getByRole('img', { name: 'Медали: золото 0, серебро 0, бронза 1' })
  expect(bronze.querySelectorAll('[data-medal]')).toHaveLength(1)
  expect(bronze).toHaveTextContent('1')

  // чипов «хакатонов: 2» больше нет
  expect(screen.queryByText(/хакатонов:/)).toBeNull()
})

const user = (id: number, display_name: string, username: string | null = null) => ({
  id, display_name, username, has_started_bot: true,
})

test('showcase_people_search', async () => {
  mockMe()
  const people = [
    user(1, 'Иван Петров', 'ivan'), user(2, 'Пётр Ёжиков', 'petr'), user(3, 'Анна Смирнова'),
    user(4, 'Олег Кузнецов'), user(5, 'Мария Соколова'), user(6, 'Дмитрий Орлов'),
    user(7, 'Елена Волкова'), user(8, 'Сергей Лебедев'), user(9, 'Ольга Козлова', 'olga'),
  ]
  server.use(
    http.get('*/api/showcase/teams', () => HttpResponse.json([])),
    http.get('*/api/users', () => HttpResponse.json(people)),
  )
  renderApp('/showcase')
  await userEvent.click(await screen.findByRole('button', { name: 'Люди' }))
  const list = await screen.findByRole('list', { name: 'Люди' })
  expect(within(list).getAllByRole('link')).toHaveLength(9)
  expect(within(list).getByRole('link', { name: /Иван Петров/ })).toHaveAttribute('href', '/showcase/users/1')

  const search = screen.getByRole('searchbox', { name: 'Поиск' })
  // без учёта регистра и «ё/е»
  await userEvent.type(search, 'ежик')
  expect(within(screen.getByRole('list', { name: 'Люди' })).getAllByRole('link')).toHaveLength(1)
  expect(screen.getByRole('link', { name: /Пётр Ёжиков/ })).toBeInTheDocument()

  // по @username
  await userEvent.clear(search)
  await userEvent.type(search, '@olga')
  expect(within(screen.getByRole('list', { name: 'Люди' })).getAllByRole('link')).toHaveLength(1)

  // ничего не нашли — пустое состояние со сбросом
  await userEvent.clear(search)
  await userEvent.type(search, 'зззз')
  expect(screen.getByRole('heading', { name: 'Ничего не нашли' })).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Сбросить поиск' }))
  expect(within(screen.getByRole('list', { name: 'Люди' })).getAllByRole('link')).toHaveLength(9)
})

test('showcase_people_short_list_without_search', async () => {
  mockMe()
  server.use(
    http.get('*/api/showcase/teams', () => HttpResponse.json([])),
    http.get('*/api/users', () => HttpResponse.json([user(1, 'Иван', 'ivan'), user(2, 'petr_dev', 'petr_dev')])),
  )
  renderApp('/showcase')
  await userEvent.click(await screen.findByRole('button', { name: 'Люди' }))
  expect(await screen.findByRole('list', { name: 'Люди' })).toBeInTheDocument()
  expect(screen.queryByRole('searchbox')).toBeNull()
  expect(screen.getByText('@ivan')).toBeInTheDocument()
  // имя совпадает с username — подзаголовок не повторяет его
  expect(screen.queryByText('@petr_dev')).toBeNull()
})

test('showcase_empty_state', async () => {
  mockMe()
  server.use(
    http.get('*/api/showcase/teams', () => HttpResponse.json([])),
    http.get('*/api/showcase/users/10', () =>
      HttpResponse.json({ hackathons: 0, finals: 0, prizes: 0, medals: {}, history: [] }),
    ),
  )
  const { unmount } = renderApp('/showcase')
  expect(await screen.findByRole('heading', { name: 'Витрина пуста' })).toBeInTheDocument()
  expect(
    screen.getByText('Здесь появятся команды и их результаты после первого завершённого хака.'),
  ).toBeInTheDocument()
  expect(screen.queryByRole('list', { name: 'Команды' })).toBeNull()
  unmount()

  renderApp('/showcase/users/10')
  expect(await screen.findByText('Завершённых хаков пока нет.')).toBeInTheDocument()
  expect(screen.queryByText('Пока пусто.')).toBeNull()
})

test('showcase_load_error_has_retry', async () => {
  mockMe()
  let calls = 0
  server.use(
    http.get('*/api/showcase/teams', () => {
      calls += 1
      return calls === 1
        ? HttpResponse.json({ detail: 'boom' }, { status: 500 })
        : HttpResponse.json([card(3, 'Байтовые волки', 1, 0, {})])
    }),
  )
  renderApp('/showcase')
  await userEvent.click(await screen.findByRole('button', { name: 'Повторить' }))
  expect(await screen.findByRole('link', { name: /Байтовые волки/ })).toBeInTheDocument()
})

test('showcase_detail_title_is_name', async () => {
  mockMe()
  const stats = { hackathons: 0, finals: 0, prizes: 0, medals: {}, history: [] }
  server.use(
    http.get('*/api/showcase/teams/3', () => HttpResponse.json({ ...stats, title: 'Байтовые волки' })),
    http.get('*/api/showcase/users/8', () => HttpResponse.json({ ...stats, title: 'Аня Соколова' })),
    http.get('*/api/showcase/teams/4', () => HttpResponse.json({ ...stats, title: '' })),
  )
  const team = renderApp('/showcase/teams/3')
  expect(await screen.findByRole('heading', { level: 1, name: 'Байтовые волки' })).toBeInTheDocument()
  expect(screen.queryByText('Витрина команды')).toBeNull()
  team.unmount()
  const user = renderApp('/showcase/users/8')
  expect(await screen.findByRole('heading', { level: 1, name: 'Аня Соколова' })).toBeInTheDocument()
  user.unmount()
  // пустое имя (старый сервер) — прежний текст
  renderApp('/showcase/teams/4')
  expect(await screen.findByText('Завершённых хаков пока нет.')).toBeInTheDocument()
  expect(screen.getByRole('heading', { level: 1, name: 'Витрина команды' })).toBeInTheDocument()
})
