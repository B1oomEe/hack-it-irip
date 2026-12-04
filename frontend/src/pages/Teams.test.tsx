import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { haptic } from '../lib/haptics'
import { server } from '../test/setup'
import { mockMe, renderApp } from '../test/utils'
import { teamDetail } from './fixtures'

const inv = {
  id: 3, team_id: 9, team_name: 'Совы', created_at: '2026-11-10T09:00:00Z',
  captain: { id: 20, display_name: 'Аня', username: 'anya' },
}

/** Строка `listTeams`: `TeamRef` + счётчики (Task 38). */
const ref = (id: number, name: string) => ({
  id, name, captain_id: 99, has_chat: false, members_count: 3, active_count: 0,
})

/** Без приглашений и без чужих команд — по умолчанию. */
function mockLists({ invitations = [] as unknown[], teams = [] as unknown[] } = {}) {
  server.use(
    http.get('*/api/me/invitations', () => HttpResponse.json(invitations)),
    http.get('*/api/teams', () => HttpResponse.json(teams)),
  )
}

const listOf = (name: string) => screen.getByRole('list', { name })

test('my_invitations_accept', async () => {
  mockMe()
  let body: unknown
  server.use(
    http.get('*/api/teams', () => HttpResponse.json([])),
    http.get('*/api/me/invitations', () => HttpResponse.json(body ? [] : [inv])),
    http.post('*/api/invitations/3', async ({ request }) => { body = await request.json(); return new HttpResponse(null, { status: 204 }) }),
  )
  renderApp('/teams')
  expect(await screen.findByText(/зовёт Аня/)).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Принять приглашение в Совы' }))
  await waitFor(() => expect(body).toEqual({ accept: true }))
  await waitFor(() => expect(screen.queryByText(/зовёт Аня/)).toBeNull())
})

test('teams_title_and_create_sheet', async () => {
  mockMe()
  mockLists()
  renderApp('/teams')
  expect(await screen.findByRole('heading', { level: 1, name: 'Команды' })).toBeInTheDocument()
  expect(screen.queryByText('Мои команды', { selector: 'h1' })).toBeNull()
  // формы «Новая команда» на экране больше нет — только кнопка
  expect(screen.queryByRole('textbox')).toBeNull()
  const open = screen.getByRole('button', { name: 'Создать' })
  expect(open).toHaveClass('bg-fill')
  await userEvent.click(open)
  const sheet = await screen.findByRole('dialog', { name: 'Новая команда' })
  expect(within(sheet).getByRole('textbox', { name: 'Название' })).toBeInTheDocument()
  expect(
    within(sheet).getByText('Вы станете капитаном. Участников пригласите в управлении командой.'),
  ).toBeInTheDocument()
  const submit = within(sheet).getByRole('button', { name: 'Создать' })
  expect(submit).toHaveClass('bg-action')
  // пустое название не отправить
  expect(submit).toBeDisabled()
})

test('create_team_navigates_to_team', async () => {
  const success = vi.spyOn(haptic, 'success')
  mockMe()
  mockLists()
  let body: unknown
  server.use(
    http.post('*/api/teams', async ({ request }) => {
      body = await request.json()
      return HttpResponse.json(ref(1, 'Совы'))
    }),
    http.get('*/api/teams/1', () => HttpResponse.json({ ...teamDetail, name: 'Совы' })),
  )
  renderApp('/teams')
  await userEvent.click(await screen.findByRole('button', { name: 'Создать' }))
  const sheet = await screen.findByRole('dialog', { name: 'Новая команда' })
  await userEvent.type(within(sheet).getByRole('textbox', { name: 'Название' }), '  Совы ')
  await userEvent.click(within(sheet).getByRole('button', { name: 'Создать' }))
  await waitFor(() => expect(body).toEqual({ name: 'Совы' }))
  expect(await screen.findByText('Команда создана')).toBeInTheDocument()
  expect(await screen.findByRole('heading', { level: 1, name: 'Совы' })).toBeInTheDocument()
  expect(screen.queryByRole('dialog', { name: 'Новая команда' })).toBeNull()
  expect(success).toHaveBeenCalledTimes(1)
  success.mockRestore()
})

test('create_team_error_in_sheet', async () => {
  mockMe()
  mockLists()
  server.use(http.post('*/api/teams', () => HttpResponse.json({ detail: 'boom' }, { status: 500 })))
  renderApp('/teams')
  await userEvent.click(await screen.findByRole('button', { name: 'Создать' }))
  const sheet = await screen.findByRole('dialog', { name: 'Новая команда' })
  await userEvent.type(within(sheet).getByRole('textbox', { name: 'Название' }), 'Совы')
  await userEvent.click(within(sheet).getByRole('button', { name: 'Создать' }))
  expect(await within(sheet).findByRole('alert')).toHaveTextContent('Сервер не ответил')
  expect(screen.getByRole('dialog', { name: 'Новая команда' })).toBeInTheDocument()
})

test('invitations_first_with_accept_decline', async () => {
  mockMe()
  mockLists({ invitations: [inv] })
  let body: unknown
  server.use(
    http.post('*/api/invitations/3', async ({ request }) => {
      body = await request.json()
      return new HttpResponse(null, { status: 204 })
    }),
  )
  renderApp('/teams')
  const invites = await screen.findByRole('list', { name: 'Приглашения' })
  const mine = listOf('Мои команды')
  // приглашения — первой группой
  expect(invites.compareDocumentPosition(mine) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  const row = within(invites).getByRole('listitem')
  expect(within(row).getByText('Совы')).toBeInTheDocument()
  expect(within(row).getByText('зовёт Аня')).toBeInTheDocument()
  expect(within(row).getByRole('button', { name: 'Принять приглашение в Совы' })).toHaveClass('bg-action')
  const decline = within(row).getByRole('button', { name: 'Отклонить приглашение в Совы' })
  expect(decline).toHaveClass('bg-transparent')
  await userEvent.click(decline)
  await waitFor(() => expect(body).toEqual({ accept: false }))
})

test('my_teams_rows_dot_captain_chevron', async () => {
  mockMe({
    teams: [
      { id: 1, is_captain: true, name: 'Команда А', color: 2 },
      { id: 2, is_captain: false, name: 'Команда Б', color: 3 },
    ] as never,
  })
  mockLists()
  renderApp('/teams')
  await screen.findByRole('link', { name: /Команда А/ })
  const rows = within(listOf('Мои команды')).getAllByRole('link')
  expect(rows.map((r) => r.getAttribute('href'))).toEqual(['/teams/1', '/teams/2'])
  expect(rows[0]).toHaveTextContent('капитан')
  expect(rows[1]).not.toHaveTextContent('капитан')
  expect((rows[0].querySelector('[data-dot]') as HTMLElement).style.background).toBe('var(--color-team-2)')
  expect(rows[0].querySelector('[data-chevron]')).not.toBeNull()
})

test('all_teams_excludes_own', async () => {
  mockMe({ is_superadmin: true })
  mockLists({ teams: [ref(1, 'Команда А'), ref(4, 'Чужие')] })
  renderApp('/teams')
  expect(await screen.findByRole('heading', { name: 'Все команды' })).toBeInTheDocument()
  const all = listOf('Все команды')
  const rows = within(all).getAllByRole('link')
  expect(rows).toHaveLength(1)
  expect(rows[0]).toHaveAccessibleName(/^Чужие/)
  expect(rows[0]).toHaveAttribute('href', '/teams/4')
  // у `listTeams` нет цвета — без точки
  expect(rows[0].querySelector('[data-dot]')).toBeNull()
  expect(within(listOf('Мои команды')).getByRole('link', { name: /Команда А/ })).toBeInTheDocument()
})

test('all_teams_search_over_eight', async () => {
  mockMe({ is_superadmin: true })
  const names = ['Альфа', 'Бета', 'Гамма', 'Дельта', 'Ёжики', 'Зета', 'Эта', 'Тета', 'Йота']
  mockLists({ teams: names.map((n, i) => ref(10 + i, n)) })
  renderApp('/teams')
  await screen.findByRole('heading', { name: 'Все команды' })
  const search = await screen.findByRole('searchbox', { name: 'Поиск' })
  await userEvent.type(search, 'ежи')
  const found = within(listOf('Все команды')).getAllByRole('link')
  expect(found).toHaveLength(1)
  expect(found[0]).toHaveTextContent(/^Ёжики/)
  await userEvent.clear(search)
  await userEvent.type(search, 'нет такой')
  expect(screen.getByText('Ничего не нашли')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Сбросить поиск' }))
  expect(within(listOf('Все команды')).getAllByRole('link')).toHaveLength(9)
})

test('all_teams_no_search_up_to_eight', async () => {
  mockMe({ is_superadmin: true })
  mockLists({ teams: [ref(4, 'Чужие')] })
  renderApp('/teams')
  await screen.findByRole('heading', { name: 'Все команды' })
  expect(screen.queryByRole('searchbox')).toBeNull()
})

test('teams_empty_offers_create', async () => {
  mockMe({ teams: [] })
  mockLists()
  renderApp('/teams')
  expect(await screen.findByRole('heading', { name: 'Вы пока не в команде' })).toBeInTheDocument()
  expect(
    screen.getByText('Создайте свою или попросите капитана пригласить вас — приглашение придёт в бот и появится здесь.'),
  ).toBeInTheDocument()
  expect(screen.queryByRole('list', { name: 'Мои команды' })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Создать команду' }))
  expect(await screen.findByRole('dialog', { name: 'Новая команда' })).toBeInTheDocument()
})

test('teams_no_manage_link', async () => {
  mockMe({ is_superadmin: true })
  mockLists({ teams: [ref(4, 'Чужие')] })
  renderApp('/teams')
  await screen.findByRole('link', { name: /Чужие/ })
  expect(screen.queryByRole('link', { name: /Управление/ })).toBeNull()
  expect(screen.queryByText('управление')).toBeNull()
  expect(document.querySelector('a[href$="/manage"]')).toBeNull()
})

test('regular_user_has_no_all_teams', async () => {
  mockMe()
  server.use(http.get('*/api/me/invitations', () => HttpResponse.json([])))
  renderApp('/teams')
  await screen.findByText('Команда А')
  expect(screen.queryByRole('heading', { name: 'Все команды' })).toBeNull()
})

test('teams_loading_shows_list_skeleton', async () => {
  server.use(http.get('*/api/me', () => new Promise<Response>(() => {})))
  mockLists()
  renderApp('/teams')
  expect(await screen.findByRole('heading', { level: 1, name: 'Команды' })).toBeInTheDocument()
  expect(document.querySelector('[aria-busy="true"] [data-skeleton]')).not.toBeNull()
})

test('teams_rows_show_counts', async () => {
  mockMe({
    is_superadmin: true,
    teams: [{ id: 1, is_captain: true, name: 'Команда А', color: 2, members_count: 4, active_count: 2 }],
  })
  mockLists({ teams: [{ ...ref(1, 'Команда А'), members_count: 4, active_count: 2 },
    { ...ref(4, 'Чужие'), members_count: 1, active_count: 5 }] })
  renderApp('/teams')
  const mine = await screen.findByRole('link', { name: /Команда А/ })
  // два элемента с зазором, без «·»
  const members = within(mine).getByText('4 участника')
  const active = within(mine).getByText('2 хака в работе')
  expect(members).not.toBe(active)
  expect(members.parentElement).toBe(active.parentElement)
  expect(mine.textContent).not.toContain('·')
  const all = await screen.findByRole('list', { name: 'Все команды' })
  const other = within(all).getByRole('link', { name: /Чужие/ })
  expect(within(other).getByText('1 участник')).toBeInTheDocument()
  expect(within(other).getByText('5 хаков в работе')).toBeInTheDocument()
})

test('teams_row_hides_zero_active', async () => {
  mockMe({
    is_superadmin: true,
    teams: [{ id: 1, is_captain: true, name: 'Команда А', color: 2, members_count: 5, active_count: 0 }],
  })
  mockLists({ teams: [{ ...ref(4, 'Чужие'), members_count: 2, active_count: 0 }] })
  renderApp('/teams')
  const mine = await screen.findByRole('link', { name: /Команда А/ })
  expect(within(mine).getByText('5 участников')).toBeInTheDocument()
  expect(mine).not.toHaveTextContent('в работе')
  const all = await screen.findByRole('list', { name: 'Все команды' })
  const other = within(all).getByRole('link', { name: /Чужие/ })
  expect(within(other).getByText('2 участника')).toBeInTheDocument()
  expect(other).not.toHaveTextContent('в работе')
})
