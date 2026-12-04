import { QueryClient } from '@tanstack/react-query'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { server } from '../test/setup'
import { ME, mockMe, renderApp } from '../test/utils'
import { teamDetail } from './fixtures'

// Telegram возвращает мини-апп на экран (`miniApp.isActive`): подписчик — чтобы дёрнуть из теста
const active = vi.hoisted(() => ({ listeners: new Set<(v: boolean, prev: boolean) => void>() }))
vi.mock('@telegram-apps/sdk-react', async (importOriginal) => {
  const orig = await importOriginal<typeof import('@telegram-apps/sdk-react')>()
  return {
    ...orig,
    miniApp: {
      ...orig.miniApp,
      isActive: {
        sub: (fn: (v: boolean, prev: boolean) => void) => {
          active.listeners.add(fn)
          return () => active.listeners.delete(fn)
        },
      },
    },
  }
})

type Detail = typeof teamDetail & { participations: unknown[]; invitations: unknown[]; bind_url?: string | null }

function mockTeam(over: Partial<Detail> = {}) {
  server.use(http.get('*/api/teams/1', () => HttpResponse.json({ ...teamDetail, ...over })))
}

/** Участник, не капитан: команда в /me без `is_captain`. */
const MEMBER = { user: { ...ME.user, id: 11, display_name: 'Пётр', username: 'petr' }, teams: [{ id: 1, is_captain: false, name: 'Команда А' }] }

const listOf = (name: string) => screen.getByRole('list', { name })
const part = (id: number, title: string, status: string) => ({ id, hackathon_id: 100 + id, hack_title: title, status })

test('team_rows_calendar_chat_manage', async () => {
  mockMe()
  mockTeam({
    invitations: [{ id: 5, status: 'pending', team_id: 1, user: { id: 12, display_name: 'Оля', username: 'olya', has_started_bot: true } }],
  })
  renderApp('/teams/1')
  expect(await screen.findByRole('heading', { level: 1, name: 'Команда А' })).toBeInTheDocument()
  expect(screen.getByText('2 участника')).toBeInTheDocument()
  const rows = listOf('Команда')
  expect(within(rows).getByRole('link', { name: 'Календарь команды' })).toHaveAttribute('href', '/my?view=calendar&team=1')
  const chat = within(rows).getByText('Чат команды').closest('li')!
  expect(within(chat).getByText('привязан')).toBeInTheDocument()
  // строка открывает ChatSheet (Task 37): кнопка с шевроном, не ссылка
  expect(within(chat).queryByRole('link')).toBeNull()
  expect(within(chat).getByRole('button', { name: /^Чат команды/ })).toBeInTheDocument()
  expect(chat.querySelector('[data-chevron]')).not.toBeNull()
  const manage = within(rows).getByRole('link', { name: 'Управление командой' })
  expect(manage).toHaveAttribute('href', '/teams/1/manage')
  expect(manage.className).not.toMatch(/(^|\s)underline/)
  // приглашения — в управлении, не здесь
  expect(screen.queryByText('Оля')).toBeNull()
  expect(screen.queryByRole('heading', { name: 'Приглашения' })).toBeNull()
})

test('team_rows_member_no_manage_chat_unbound', async () => {
  mockMe(MEMBER)
  mockTeam({ has_chat: false })
  renderApp('/teams/1')
  const rows = await screen.findByRole('list', { name: 'Команда' })
  expect(within(rows).getByText('не привязан')).toBeInTheDocument()
  expect(within(rows).queryByRole('link', { name: 'Управление командой' })).toBeNull()
})

test('team_rows_superadmin_manages', async () => {
  mockMe({ ...MEMBER, is_superadmin: true, teams: [] })
  mockTeam()
  renderApp('/teams/1')
  const rows = await screen.findByRole('list', { name: 'Команда' })
  expect(within(rows).getByRole('link', { name: 'Управление командой' })).toHaveAttribute('href', '/teams/1/manage')
})

test('team_hacks_sorted_by_status', async () => {
  mockMe()
  mockTeam({
    participations: [
      part(1, 'Финал прошлый', 'finished'),
      part(2, 'Отказались', 'declined'),
      part(3, 'Смотрим', 'considering'),
      part(4, 'Участвуем тут', 'participating'),
      part(5, 'Предложили', 'proposed'),
      part(6, 'Ещё смотрим', 'considering'),
    ],
  })
  renderApp('/teams/1')
  await screen.findByRole('heading', { level: 1, name: 'Команда А' })
  const links = within(listOf('Хаки')).getAllByRole('link')
  expect(links.map((l) => l.getAttribute('href'))).toEqual(['/p/4', '/p/5', '/p/3', '/p/6', '/p/1', '/p/2'])
  expect(within(links[0]).getByText('Участвуем тут')).toBeInTheDocument()
  expect(within(links[0]).getByText('участвуем').className).toMatch(/bg-ink/)
  expect(within(links[1]).getByText('предложен').className).toMatch(/text-ink-2/)
  expect(within(links[4]).getByText('завершён').className).toMatch(/text-muted/)
  expect(within(links[5]).getByText('не участвуем').className).toMatch(/text-muted/)
})

test('team_members_captain_first', async () => {
  mockMe(MEMBER)
  mockTeam({
    captain_id: 10,
    members: [
      { id: 11, display_name: 'Пётр', username: 'petr', has_started_bot: true },
      { id: 12, display_name: 'Оля', username: 'olya', has_started_bot: true },
      { id: 10, display_name: 'Иван', username: 'ivan', has_started_bot: true },
    ],
  })
  renderApp('/teams/1')
  const heading = await screen.findByRole('heading', { name: 'Состав' })
  // счётчик — значением справа от заголовка, без «·»
  expect(heading.parentElement).toHaveTextContent(/^Состав3$/)
  const rows = within(listOf('Состав')).getAllByRole('listitem')
  expect(rows.map((r) => within(r).getByText(/^(Иван|Пётр|Оля)$/).textContent)).toEqual(['Иван', 'Пётр', 'Оля'])
  expect(within(rows[0]).getByText('капитан')).toBeInTheDocument()
  expect(within(rows[1]).queryByText('капитан')).toBeNull()
  expect(rows[0].querySelector('[data-avatar]')).toHaveTextContent('И')
})

test('team_member_username_not_duplicated', async () => {
  mockMe()
  mockTeam({
    members: [
      { id: 10, display_name: 'Иван', username: 'ivan', has_started_bot: true },
      { id: 13, display_name: 'katya_dev', username: 'katya_dev', has_started_bot: true },
      { id: 11, display_name: 'Пётр', username: null, has_started_bot: false },
    ],
  })
  renderApp('/teams/1')
  await screen.findByRole('heading', { name: 'Состав' })
  const roster = listOf('Состав')
  expect(within(roster).getByText('@ivan')).toBeInTheDocument()
  expect(within(roster).getByText('katya_dev')).toBeInTheDocument()
  expect(within(roster).queryByText('@katya_dev')).toBeNull()
  const petr = within(roster).getByText('Пётр').closest('li')!
  expect(within(petr).getByText('не запустил бота — не получит напоминаний')).toBeInTheDocument()
})

test('team_empty_hacks_hint_by_role', async () => {
  mockMe()
  mockTeam()
  const view = renderApp('/teams/1')
  expect(
    await screen.findByText('Хаков пока нет. Откройте хак в Пуле и нажмите «Взять в команду».'),
  ).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Открыть Пул' })).toHaveAttribute('href', '/')
  view.unmount()

  mockMe(MEMBER)
  renderApp('/teams/1')
  expect(await screen.findByText('Хаков пока нет. Хаки в команду берёт капитан.')).toBeInTheDocument()
  expect(screen.queryByRole('link', { name: 'Открыть Пул' })).toBeNull()
})

const BIND = 'https://t.me/hackit_bot?startgroup=bind-1'
const chatRow = async () => screen.findByRole('button', { name: /^Чат команды/ })

test('team_chat_row_opens_chat_sheet', async () => {
  mockMe()
  mockTeam({ has_chat: false, bind_url: BIND })
  const u = userEvent.setup()
  renderApp('/teams/1')
  await u.click(await chatRow())
  const sheet = await screen.findByRole('dialog', { name: 'Чат команды' })
  expect(within(sheet).getByRole('button', { name: 'Добавить бота в чат' })).toBeInTheDocument()
})

test('team_member_chat_sheet_without_button', async () => {
  mockMe(MEMBER)
  mockTeam({ has_chat: false })
  const u = userEvent.setup()
  renderApp('/teams/1')
  await u.click(await chatRow())
  const sheet = await screen.findByRole('dialog', { name: 'Чат команды' })
  expect(within(sheet).getByText('Чат ещё не привязан. Привязать его может капитан.')).toBeInTheDocument()
  expect(within(sheet).queryByRole('button', { name: 'Добавить бота в чат' })).toBeNull()
})

/** Команда «без чата», пока бот её не привязал (`bound()`): второй и следующие ответы — с чатом. */
function mockBinding() {
  const s = { calls: 0, bound: false }
  server.use(
    http.get('*/api/teams/1', () => {
      s.calls += 1
      return HttpResponse.json({ ...teamDetail, has_chat: s.bound, bind_url: BIND })
    }),
  )
  return s
}

test('team_refetches_on_visible', async () => {
  mockMe()
  const s = mockBinding()
  const u = userEvent.setup()
  renderApp('/teams/1')
  await u.click(await chatRow())
  const sheet = await screen.findByRole('dialog', { name: 'Чат команды' })
  expect(within(sheet).getByRole('button', { name: 'Добавить бота в чат' })).toBeInTheDocument()
  const before = s.calls
  // привязали в Telegram и вернулись в мини-апп: шторка показывает привязанный чат сама
  s.bound = true
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
  expect(
    await within(sheet).findByText('Чат привязан. Анонсы участия, итоги и важные заметки приходят туда.'),
  ).toBeInTheDocument()
  expect(within(sheet).getByRole('button', { name: 'Привязать другой чат' })).toBeInTheDocument()
  expect(s.calls).toBe(before + 1)
})

test('team_refetches_when_telegram_activates', async () => {
  mockMe()
  const s = mockBinding()
  renderApp('/teams/1')
  const row = await chatRow()
  expect(row).toHaveTextContent('не привязан')
  s.bound = true
  // мини-апп ушёл в фон и вернулся: без visibilitychange в WebView
  act(() => {
    for (const fn of active.listeners) fn(false, true)
  })
  act(() => {
    for (const fn of active.listeners) fn(true, false)
  })
  await waitFor(() => expect(row).not.toHaveTextContent('не привязан'))
  expect(row).toHaveTextContent('привязан')
})

describe('leave_team', () => {
  const leaveRow = async () => screen.findByRole('button', { name: 'Покинуть команду' })

  test('leave_team_confirm_then_redirect', async () => {
    let deleted = 0
    let left = false
    server.use(
      http.get('*/api/me', () => HttpResponse.json(left ? { ...ME, ...MEMBER, teams: [] } : { ...ME, ...MEMBER })),
      http.get('*/api/me/invitations', () => HttpResponse.json([])),
      http.delete('*/api/teams/1/members/11', () => {
        deleted += 1
        left = true
        return new HttpResponse(null, { status: 204 })
      }),
    )
    mockTeam()
    const u = userEvent.setup()
    renderApp('/teams/1')
    const row = await leaveRow()
    // отдельной группой внизу, красным текстом по центру
    expect(row.closest('ul')!.querySelectorAll('li')).toHaveLength(1)
    expect(row.className).toMatch(/text-accent-text/)

    // «Отмена» — ничего не уходит
    await u.click(row)
    let dlg = await screen.findByRole('alertdialog', { name: 'Покинуть команду?' })
    expect(dlg).toHaveAccessibleDescription(
      'Вы пропадёте из составов текущих хаков команды «Команда А», ваши незакрытые дела по ним удалятся. История и медали останутся.',
    )
    await u.click(within(dlg).getByRole('button', { name: 'Отмена' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(deleted).toBe(0)

    await u.click(await leaveRow())
    dlg = await screen.findByRole('alertdialog', { name: 'Покинуть команду?' })
    await u.click(within(dlg).getByRole('button', { name: 'Покинуть' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Команды' })).toBeInTheDocument()
    expect(deleted).toBe(1)
    expect(screen.getByText('Вы вышли из команды «Команда А»')).toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: 'Вы пока не в команде' })).toBeInTheDocument()
  })

  test('leave_team_invalidates_actions', async () => {
    const spy = vi.spyOn(QueryClient.prototype, 'invalidateQueries')
    mockMe(MEMBER)
    mockTeam()
    server.use(
      http.get('*/api/me/invitations', () => HttpResponse.json([])),
      http.delete('*/api/teams/1/members/11', () => new HttpResponse(null, { status: 204 })),
    )
    const u = userEvent.setup()
    renderApp('/teams/1')
    await u.click(await leaveRow())
    const dlg = await screen.findByRole('alertdialog', { name: 'Покинуть команду?' })
    await u.click(within(dlg).getByRole('button', { name: 'Покинуть' }))
    await screen.findByText('Вы вышли из команды «Команда А»')
    const keys = spy.mock.calls.map(([f]) => JSON.stringify(f?.queryKey))
    for (const k of ['me', 'teams', 'my-actions', 'my-calendar', 'hackathon', 'hackathons'])
      expect(keys).toContain(JSON.stringify([k]))
    spy.mockRestore()
  })

  test('leave_team_error_stays_in_confirm', async () => {
    mockMe(MEMBER)
    mockTeam()
    server.use(
      http.delete('*/api/teams/1/members/11', () => HttpResponse.json({ detail: 'Вы не состоите в команде' }, { status: 404 })),
    )
    const u = userEvent.setup()
    renderApp('/teams/1')
    await u.click(await leaveRow())
    const dlg = await screen.findByRole('alertdialog', { name: 'Покинуть команду?' })
    await u.click(within(dlg).getByRole('button', { name: 'Покинуть' }))
    expect(await within(dlg).findByText('Вы не состоите в команде')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: 'Команда А' })).toBeInTheDocument()
  })

  test('captain_leave_suggests_transfer', async () => {
    let deleted = 0
    mockMe()
    mockTeam()
    server.use(
      http.delete('*/api/teams/1/members/10', () => {
        deleted += 1
        return new HttpResponse(null, { status: 204 })
      }),
    )
    const u = userEvent.setup()
    renderApp('/teams/1')
    await u.click(await leaveRow())
    const dlg = await screen.findByRole('dialog', { name: 'Сначала передайте капитанство' })
    expect(
      within(dlg).getByText('Капитан не может выйти из команды. Передайте капитанство другому участнику — потом сможете выйти.'),
    ).toBeInTheDocument()
    expect(within(dlg).queryByRole('button', { name: 'Понятно' })).toBeNull()
    await u.click(within(dlg).getByRole('button', { name: 'Передать капитанство' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Управление' })).toBeInTheDocument()
    expect(deleted).toBe(0)
  })

  test('sole_captain_cannot_leave', async () => {
    mockMe()
    mockTeam({ members: [teamDetail.members[0]] })
    const u = userEvent.setup()
    renderApp('/teams/1')
    await u.click(await leaveRow())
    const dlg = await screen.findByRole('dialog', { name: 'Сначала передайте капитанство' })
    expect(within(dlg).getByText('Вы единственный участник команды — выйти из неё нельзя.')).toBeInTheDocument()
    expect(within(dlg).queryByRole('button', { name: 'Передать капитанство' })).toBeNull()
    await u.click(within(dlg).getByRole('button', { name: 'Понятно' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getByRole('heading', { level: 1, name: 'Команда А' })).toBeInTheDocument()
  })

  test('superadmin_outsider_has_no_leave_row', async () => {
    mockMe({ ...MEMBER, user: { ...MEMBER.user, id: 99 }, is_superadmin: true, teams: [] })
    mockTeam()
    renderApp('/teams/1')
    await screen.findByRole('heading', { level: 1, name: 'Команда А' })
    expect(screen.queryByRole('button', { name: 'Покинуть команду' })).toBeNull()
  })
})
