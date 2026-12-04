import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { haptic } from '../lib/haptics'
import { server } from '../test/setup'
import { mockMe, renderApp } from '../test/utils'
import { teamDetail } from './fixtures'

// внутри ли Telegram (BackLink только вне его); по умолчанию — нет, как в jsdom
const isTMA = vi.hoisted(() => vi.fn(() => false))
vi.mock('@telegram-apps/sdk-react', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isTMA,
}))

const OLYA = { id: 12, display_name: 'Оля', username: 'olya', has_started_bot: true }
const USERS = [
  { id: 10, display_name: 'Иван', username: 'ivan', has_started_bot: true },
  OLYA,
  { id: 13, display_name: 'Аня Соколова', username: 'anya_s', has_started_bot: true },
]

function mockUsers(users: unknown[] = USERS) {
  server.use(http.get('*/api/users', () => HttpResponse.json(users)))
}

function mockPending(user = { ...OLYA, has_started_bot: false }) {
  server.use(
    http.get('*/api/teams/1', () =>
      HttpResponse.json({ ...teamDetail, invitations: [{ id: 5, status: 'pending', team_id: 1, user }] }),
    ),
  )
}

beforeEach(() => {
  mockMe()
  server.use(http.get('*/api/teams/1', () => HttpResponse.json(teamDetail)))
  mockUsers()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const REMOVE_TEXT =
  'Пётр пропадёт из составов текущих хаков команды, незакрытые дела этого участника по ним удалятся. История и медали останутся.'
const TRANSFER_TEXT = 'Капитаном станет Пётр. Управлять командой и участиями сможет только новый капитан.'

/** «⋯» у участника → пункт меню → подтверждение. */
async function pickAction(name: string, item: string) {
  await userEvent.click(await screen.findByRole('button', { name: `Действия: ${name}` }))
  const menu = await screen.findByRole('dialog', { name })
  await userEvent.click(within(menu).getByRole('button', { name: item }))
}

test('team_manage_chat_row_opens_chat_sheet', async () => {
  const bind = 'https://t.me/hackit_bot?startgroup=bind-1'
  server.use(http.get('*/api/teams/1', () => HttpResponse.json({ ...teamDetail, bind_url: bind })))
  renderApp('/teams/1/manage')
  const team = await screen.findByRole('list', { name: 'Команда' })
  await userEvent.click(within(team).getByRole('button', { name: /^Чат/ }))
  const sheet = await screen.findByRole('dialog', { name: 'Чат команды' })
  expect(within(sheet).getByText('Чат привязан. Анонсы участия, итоги и важные заметки приходят туда.')).toBeInTheDocument()
  expect(within(sheet).getByRole('button', { name: 'Привязать другой чат' })).toBeInTheDocument()
})

test('team_manage_refetches_on_visible', async () => {
  let calls = 0
  server.use(
    http.get('*/api/teams/1', () => {
      calls += 1
      return HttpResponse.json({ ...teamDetail, has_chat: calls > 1 })
    }),
  )
  renderApp('/teams/1/manage')
  const team = await screen.findByRole('list', { name: 'Команда' })
  const chat = within(team).getByRole('button', { name: /^Чат/ })
  expect(chat).toHaveTextContent('не привязан')
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await waitFor(() => expect(chat).not.toHaveTextContent('не привязан'))
})

async function openInvite() {
  renderApp('/teams/1/manage')
  await userEvent.click(await screen.findByRole('button', { name: 'Пригласить' }))
  return screen.findByRole('dialog', { name: 'Пригласить в команду' })
}

test('team_manage_header_groups_and_rows', async () => {
  renderApp('/teams/1/manage')
  expect(await screen.findByRole('heading', { level: 1, name: 'Управление' })).toBeInTheDocument()
  expect(screen.getByText('Команда А', { selector: 'p *' })).toBeInTheDocument()
  const team = screen.getByRole('list', { name: 'Команда' })
  const name = within(team).getByText('Название').closest('li')!
  expect(within(name).getByText('Команда А')).toBeInTheDocument()
  const chat = within(team).getByText('Чат').closest('li')!
  expect(within(chat).getByText('привязан')).toBeInTheDocument()
  // строка открывает ChatSheet (Task 37)
  expect(within(chat).getByRole('button', { name: /^Чат/ })).toBeInTheDocument()
  expect(chat.querySelector('[data-chevron]')).not.toBeNull()
  const roster = screen.getByRole('list', { name: 'Состав' })
  const rows = within(roster).getAllByRole('listitem')
  // капитан первым, без «⋯»; у остальных «⋯»; последняя строка — «Пригласить»
  expect(rows[0]).toHaveTextContent('Иван')
  expect(within(rows[0]).getByText('капитан')).toBeInTheDocument()
  expect(within(rows[0]).queryByRole('button')).toBeNull()
  expect(within(rows[1]).getByRole('button', { name: 'Действия: Пётр' })).toBeInTheDocument()
  expect(within(rows[1]).getByText('не запустил бота — не получит напоминаний')).toBeInTheDocument()
  expect(within(rows[2]).getByRole('button', { name: 'Пригласить' })).toBeInTheDocument()
  // старых кнопок в строке и списка кандидатов на экране больше нет
  expect(screen.queryByRole('button', { name: 'Убрать Пётр' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Пригласить Оля' })).toBeNull()
  expect(screen.queryByRole('heading', { name: 'Ждут ответа' })).toBeNull()
})

test('invites_pool_user', async () => {
  let body: unknown
  server.use(
    http.post('*/api/teams/1/invitations', async ({ request }) => {
      body = await request.json()
      return HttpResponse.json({ id: 1, status: 'pending', team_id: 1, user_id: 12 })
    }),
  )
  const sheet = await openInvite()
  await userEvent.click(await within(sheet).findByRole('button', { name: 'Пригласить Оля' }))
  await waitFor(() => expect(body).toEqual({ user_id: 12 }))
  // участник команды в кандидатах не показывается
  expect(within(sheet).queryByRole('button', { name: 'Пригласить Иван' })).toBeNull()
})

test('invite_sheet_search_filters', async () => {
  mockPending()
  const sheet = await openInvite()
  const search = within(sheet).getByRole('searchbox', { name: 'Имя или @username' })
  await waitFor(() => expect(search).toHaveFocus())
  // кандидаты — вайтлист минус состав минус ждущие ответа
  expect(await within(sheet).findByRole('button', { name: 'Пригласить Аня Соколова' })).toBeInTheDocument()
  expect(within(sheet).queryByRole('button', { name: 'Пригласить Оля' })).toBeNull()
  expect(within(sheet).queryByRole('button', { name: 'Пригласить Пётр' })).toBeNull()
  expect(within(sheet).getByText('@anya_s')).toBeInTheDocument()
  await userEvent.type(search, 'ёжик')
  expect(
    within(sheet).getByText('Никого не нашли. Если человека нет в вайтлисте, попросите суперадмина добавить его.'),
  ).toBeInTheDocument()
  await userEvent.clear(search)
  await userEvent.type(search, '@anya')
  expect(within(sheet).getByRole('button', { name: 'Пригласить Аня Соколова' })).toBeInTheDocument()
})

test('invite_sheet_all_invited_text', async () => {
  mockUsers(USERS.slice(0, 2))
  mockPending()
  const sheet = await openInvite()
  expect(await within(sheet).findByText('Все из вайтлиста уже в команде или приглашены.')).toBeInTheDocument()
})

test('invite_sheet_marks_invited', async () => {
  const success = vi.spyOn(haptic, 'success')
  server.use(
    http.post('*/api/teams/1/invitations', () => HttpResponse.json({ id: 9, status: 'pending', team_id: 1, user_id: 12 })),
  )
  const sheet = await openInvite()
  await userEvent.click(await within(sheet).findByRole('button', { name: 'Пригласить Оля' }))
  // команда перезапросилась (Оля теперь в ждущих) — строка в шторке остаётся с «Приглашён»
  server.use(
    http.get('*/api/teams/1', () =>
      HttpResponse.json({ ...teamDetail, invitations: [{ id: 9, status: 'pending', team_id: 1, user: OLYA }] }),
    ),
  )
  const done = await within(sheet).findByRole('button', { name: 'Приглашён: Оля' })
  expect(done).toBeDisabled()
  expect(done).toHaveTextContent('Приглашён')
  expect(success).toHaveBeenCalledOnce()
  expect(within(sheet).getByRole('button', { name: 'Пригласить Аня Соколова' })).toBeEnabled()
})

test('remove_member_asks_confirm', async () => {
  let removed = 0
  server.use(
    http.delete('*/api/teams/1/members/11', () => {
      removed += 1
      return new HttpResponse(null, { status: 204 })
    }),
  )
  renderApp('/teams/1/manage')
  await pickAction('Пётр', 'Убрать из команды')
  const confirm = await screen.findByRole('alertdialog', { name: 'Убрать из команды?' })
  expect(confirm).toHaveAccessibleDescription(REMOVE_TEXT)
  expect(removed).toBe(0)
  await userEvent.click(within(confirm).getByRole('button', { name: 'Убрать' }))
  await waitFor(() => expect(removed).toBe(1))
  expect(await screen.findByText('Пётр больше не в команде')).toBeInTheDocument()
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
})

test('remove_member_cancel_sends_nothing', async () => {
  let removed = false
  server.use(
    http.delete('*/api/teams/1/members/11', () => {
      removed = true
      return new HttpResponse(null, { status: 204 })
    }),
  )
  renderApp('/teams/1/manage')
  await pickAction('Пётр', 'Убрать из команды')
  const confirm = await screen.findByRole('alertdialog', { name: 'Убрать из команды?' })
  await userEvent.click(within(confirm).getByRole('button', { name: 'Отмена' }))
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  expect(removed).toBe(false)
})

test('remove_member_error_stays_in_confirm', async () => {
  server.use(
    http.delete('*/api/teams/1/members/11', () => HttpResponse.json({ detail: 'Капитана убрать нельзя' }, { status: 400 })),
  )
  renderApp('/teams/1/manage')
  await pickAction('Пётр', 'Убрать из команды')
  const confirm = await screen.findByRole('alertdialog', { name: 'Убрать из команды?' })
  await userEvent.click(within(confirm).getByRole('button', { name: 'Убрать' }))
  expect(await within(confirm).findByRole('alert')).toHaveTextContent('Капитана убрать нельзя')
})

test('transfer_captain_asks_confirm', async () => {
  // суперадмин после передачи остаётся в управлении
  mockMe({ is_superadmin: true })
  let to: unknown
  server.use(
    http.post('*/api/teams/1/captain', async ({ request }) => {
      to = await request.json()
      return new HttpResponse(null, { status: 204 })
    }),
  )
  renderApp('/teams/1/manage')
  await pickAction('Пётр', 'Сделать капитаном')
  const confirm = await screen.findByRole('alertdialog', { name: 'Передать капитанство?' })
  expect(confirm).toHaveAccessibleDescription(TRANSFER_TEXT)
  expect(to).toBeUndefined()
  await userEvent.click(within(confirm).getByRole('button', { name: 'Передать' }))
  await waitFor(() => expect(to).toEqual({ user_id: 11 }))
  expect(await screen.findByText('Капитан теперь — Пётр')).toBeInTheDocument()
  expect(screen.getByRole('heading', { level: 1, name: 'Управление' })).toBeInTheDocument()
})

test('remove_and_transfer', async () => {
  let removed = false
  let to: unknown
  mockMe({ is_superadmin: true })
  server.use(
    http.delete('*/api/teams/1/members/11', () => {
      removed = true
      return new HttpResponse(null, { status: 204 })
    }),
    http.post('*/api/teams/1/captain', async ({ request }) => {
      to = await request.json()
      return new HttpResponse(null, { status: 204 })
    }),
  )
  renderApp('/teams/1/manage')
  await pickAction('Пётр', 'Убрать из команды')
  await userEvent.click(
    within(await screen.findByRole('alertdialog', { name: 'Убрать из команды?' })).getByRole('button', { name: 'Убрать' }),
  )
  await waitFor(() => expect(removed).toBe(true))
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  await pickAction('Пётр', 'Сделать капитаном')
  await userEvent.click(
    within(await screen.findByRole('alertdialog', { name: 'Передать капитанство?' })).getByRole('button', {
      name: 'Передать',
    }),
  )
  await waitFor(() => expect(to).toEqual({ user_id: 11 }))
})

test('transfer_captain_leaves_manage', async () => {
  let meCalls = 0
  server.use(
    http.get('*/api/me', () => {
      meCalls += 1
      return HttpResponse.json({
        is_superadmin: false,
        teams: [{ id: 1, is_captain: meCalls === 1, name: 'Команда А' }],
        user: { id: 10, display_name: 'Иван', has_started_bot: true, username: 'ivan' },
      })
    }),
    http.post('*/api/teams/1/captain', () => new HttpResponse(null, { status: 204 })),
  )
  renderApp('/teams/1/manage')
  await pickAction('Пётр', 'Сделать капитаном')
  const confirm = await screen.findByRole('alertdialog', { name: 'Передать капитанство?' })
  await userEvent.click(within(confirm).getByRole('button', { name: 'Передать' }))
  // прав на управление больше нет — экран команды, /me перезапрошен
  expect(await screen.findByRole('heading', { level: 1, name: 'Команда А' })).toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: 'Управление' })).toBeNull()
  await waitFor(() => expect(meCalls).toBeGreaterThan(1))
  expect(screen.getByText('Капитан теперь — Пётр')).toBeInTheDocument()
})

test('pending_invitation_rows', async () => {
  server.use(
    http.get('*/api/teams/1', () =>
      HttpResponse.json({
        ...teamDetail,
        invitations: [
          { id: 5, status: 'pending', team_id: 1, user: OLYA },
          { id: 6, status: 'pending', team_id: 1, user: { id: 13, display_name: 'Аня', username: null, has_started_bot: false } },
          { id: 7, status: 'declined', team_id: 1, user: { id: 14, display_name: 'Дима', username: null, has_started_bot: true } },
        ],
      }),
    ),
  )
  renderApp('/teams/1/manage')
  const list = await screen.findByRole('list', { name: 'Ждут ответа' })
  const olya = within(list).getByText('Оля').closest('li')!
  expect(within(olya).getByText('ждёт ответа')).toBeInTheDocument()
  const anya = within(list).getByText('Аня').closest('li')!
  expect(within(anya).getByText('не запустил бота — получит приглашение после /start')).toBeInTheDocument()
  expect(within(list).queryByText('Дима')).toBeNull()
  expect(within(list).getByRole('button', { name: 'Отменить приглашение Оля' })).toBeInTheDocument()
})

test('cancel_pending_invitation', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  let cancelled = 0
  mockPending()
  server.use(
    http.delete('*/api/invitations/5', () => {
      cancelled += 1
      return new HttpResponse(null, { status: 204 })
    }),
  )
  renderApp('/teams/1/manage')
  await user.click(await screen.findByRole('button', { name: 'Отменить приглашение Оля' }))
  // строка ушла сразу, запрос — когда тост закроется сам
  expect(screen.queryByRole('button', { name: 'Отменить приглашение Оля' })).toBeNull()
  expect(screen.getByText('Приглашение отменено')).toBeInTheDocument()
  expect(cancelled).toBe(0)
  await act(() => vi.advanceTimersByTimeAsync(5100))
  await waitFor(() => expect(cancelled).toBe(1))
})

test('cancel_invite_undo_sends_nothing', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  let cancelled = false
  mockPending()
  server.use(
    http.delete('*/api/invitations/5', () => {
      cancelled = true
      return new HttpResponse(null, { status: 204 })
    }),
  )
  renderApp('/teams/1/manage')
  await user.click(await screen.findByRole('button', { name: 'Отменить приглашение Оля' }))
  await user.click(screen.getByRole('button', { name: 'Вернуть' }))
  expect(await screen.findByRole('button', { name: 'Отменить приглашение Оля' })).toBeInTheDocument()
  await act(() => vi.advanceTimersByTimeAsync(6000))
  expect(cancelled).toBe(false)
})

test('cancel_invite_failure_restores_row_and_toasts', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  mockPending()
  server.use(http.delete('*/api/invitations/5', () => HttpResponse.json({ detail: 'Приглашение уже принято' }, { status: 409 })))
  renderApp('/teams/1/manage')
  await user.click(await screen.findByRole('button', { name: 'Отменить приглашение Оля' }))
  await act(() => vi.advanceTimersByTimeAsync(5100))
  expect(await screen.findByText('Приглашение уже принято')).toBeInTheDocument()
  expect(await screen.findByRole('button', { name: 'Отменить приглашение Оля' })).toBeInTheDocument()
})

test('team_manage_overline_is_team_no_back_link_in_telegram', async () => {
  isTMA.mockReturnValue(true)
  try {
    renderApp('/teams/1/manage')
    expect(await screen.findByRole('heading', { level: 1, name: 'Управление' })).toBeInTheDocument()
    expect(screen.getByText('Команда А', { selector: 'p *' }).closest('p')).not.toBeNull()
    expect(screen.queryByRole('link', { name: 'Команда А' })).toBeNull()
  } finally {
    isTMA.mockReturnValue(false)
  }
})

/** «Название» → шторка переименования. */
async function openRename() {
  renderApp('/teams/1/manage')
  const team = await screen.findByRole('list', { name: 'Команда' })
  await userEvent.click(within(team).getByRole('button', { name: /Название/ }))
  return screen.findByRole('dialog', { name: 'Название команды' })
}

test('rename_sheet_saves_and_toasts', async () => {
  const success = vi.spyOn(haptic, 'success')
  let body: unknown
  let renamed = false
  server.use(
    http.patch('*/api/teams/1', async ({ request }) => {
      body = await request.json()
      renamed = true
      return HttpResponse.json({ id: 1, name: 'Ракета', captain_id: 10, has_chat: true })
    }),
    http.get('*/api/teams/1', () => HttpResponse.json({ ...teamDetail, name: renamed ? 'Ракета' : teamDetail.name })),
  )
  const sheet = await openRename()
  expect(within(sheet).getByRole('heading', { name: 'Название команды' })).toBeInTheDocument()
  const field = within(sheet).getByLabelText('Название')
  expect(field).toHaveValue('Команда А')
  await userEvent.clear(field)
  await userEvent.type(field, '  Ракета ')
  await userEvent.click(within(sheet).getByRole('button', { name: 'Сохранить' }))
  expect(await screen.findByText('Название сохранено')).toBeInTheDocument()
  expect(body).toEqual({ name: 'Ракета' })
  expect(success).toHaveBeenCalled()
  // шторка закрылась без вопроса «Не сохранять изменения?», экран перезапросил команду
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Название команды' })).toBeNull())
  expect(screen.queryByText('Не сохранять изменения?')).toBeNull()
  const row = within(screen.getByRole('list', { name: 'Команда' })).getByText('Название').closest('li')!
  await waitFor(() => expect(within(row).getByText('Ракета')).toBeInTheDocument())
})

test('rename_conflict_shows_under_field', async () => {
  server.use(
    http.patch('*/api/teams/1', () =>
      HttpResponse.json({ detail: 'Команда с таким названием уже есть' }, { status: 409 }),
    ),
  )
  const sheet = await openRename()
  const field = within(sheet).getByLabelText('Название')
  await userEvent.clear(field)
  await userEvent.type(field, 'Команда Б')
  await userEvent.click(within(sheet).getByRole('button', { name: 'Сохранить' }))
  const error = await within(sheet).findByText('Команда с таким названием уже есть')
  // ошибка — у поля: описывает его и помечает неверным; шторка остаётся открытой
  expect(field).toHaveAttribute('aria-invalid', 'true')
  expect(field.getAttribute('aria-describedby')?.split(' ')).toContain(error.id)
  expect(screen.getByRole('dialog', { name: 'Название команды' })).toBeInTheDocument()
  // правка имени снимает ошибку
  await userEvent.type(field, '2')
  expect(within(sheet).queryByText('Команда с таким названием уже есть')).toBeNull()
  expect(field).not.toHaveAttribute('aria-invalid')
})

test('rename_save_disabled_when_unchanged', async () => {
  const sheet = await openRename()
  const save = within(sheet).getByRole('button', { name: 'Сохранить' })
  const field = within(sheet).getByLabelText('Название')
  expect(save).toBeDisabled()
  // пробелы вокруг того же имени — не изменение
  await userEvent.type(field, '  ')
  expect(save).toBeDisabled()
  await userEvent.clear(field)
  expect(save).toBeDisabled()
  await userEvent.type(field, '   ')
  expect(save).toBeDisabled()
  await userEvent.type(field, 'Х')
  expect(save).toBeEnabled()
})
