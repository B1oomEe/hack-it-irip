import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { server } from '../test/setup'
import { mockMe, renderApp } from '../test/utils'
import { hack } from './fixtures'

const u = { id: 20, display_name: 'Аня', username: 'anya', has_started_bot: true }
const self = { id: 10, display_name: 'Иван', username: 'ivan', has_started_bot: true }

function setup(users: unknown[] = [u]) {
  mockMe({ is_superadmin: true })
  server.use(
    http.get('*/api/users', () => HttpResponse.json(users)),
    http.get('*/api/hackathons', () => HttpResponse.json([])),
    http.get('*/api/review', () => HttpResponse.json([])),
  )
}

test('admin_review_first', async () => {
  setup()
  renderApp('/admin')
  await screen.findByRole('heading', { name: 'Каталог' })
  const order = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)
  const at = (t: string) => order.findIndex((x) => x?.startsWith(t))
  expect(at('На ревью')).toBeGreaterThanOrEqual(0)
  expect(at('На ревью')).toBeLessThan(at('Вайтлист'))
  expect(at('Вайтлист')).toBeLessThan(at('Каталог'))
  // «Правка хаков» переименована
  expect(screen.queryByRole('heading', { name: 'Правка хаков' })).toBeNull()
})

test('add_by_username_strips_at', async () => {
  setup()
  let body: unknown
  server.use(http.post('*/api/admin/users', async ({ request }) => { body = await request.json(); return HttpResponse.json(u) }))
  renderApp('/admin')
  await userEvent.click(await screen.findByRole('button', { name: 'Добавить по @username' }))
  const dlg = await screen.findByRole('dialog', { name: 'Добавить по @username' })
  const add = within(dlg).getByRole('button', { name: 'Добавить' })
  expect(add).toBeDisabled()
  await userEvent.type(within(dlg).getByLabelText('@username'), '@anya')
  await userEvent.click(add)
  await waitFor(() => expect(body).toEqual({ username: 'anya' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

test('add_user_error_inline', async () => {
  setup()
  server.use(
    http.post('*/api/admin/users', () => HttpResponse.json({ detail: 'Пользователь уже в вайтлисте' }, { status: 409 })),
  )
  renderApp('/admin')
  await userEvent.click(await screen.findByRole('button', { name: 'Добавить по @username' }))
  const dlg = await screen.findByRole('dialog', { name: 'Добавить по @username' })
  await userEvent.type(within(dlg).getByLabelText('@username'), 'anya')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Добавить' }))
  expect(await within(dlg).findByText('Пользователь уже в вайтлисте')).toBeInTheDocument()
  expect(screen.getByRole('dialog', { name: 'Добавить по @username' })).toBeInTheDocument()
})

test('invite_link_copy_toast', async () => {
  setup()
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  let created = 0
  server.use(
    http.post('*/api/admin/invite-links', () => {
      created += 1
      return HttpResponse.json({ url: 'https://t.me/bot?start=abc' })
    }),
  )
  renderApp('/admin')
  await userEvent.click(await screen.findByRole('button', { name: 'Ссылка-приглашение' }))
  const dlg = await screen.findByRole('dialog', { name: 'Ссылка-приглашение' })
  // ссылка создаётся сама, при открытии
  expect(await within(dlg).findByText('https://t.me/bot?start=abc')).toBeInTheDocument()
  expect(created).toBe(1)
  await userEvent.click(within(dlg).getByRole('button', { name: 'Скопировать' }))
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('https://t.me/bot?start=abc'))
  expect(await screen.findByText('Скопировано')).toBeInTheDocument()
})

test('deactivate_asks_confirm', async () => {
  setup()
  let gone = false
  server.use(http.delete('*/api/admin/users/20', () => { gone = true; return new HttpResponse(null, { status: 204 }) }))
  renderApp('/admin')
  // у пользователя — «⋯», не крупная кнопка
  await userEvent.click(await screen.findByRole('button', { name: 'Действия: Аня' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Деактивировать Аня' }))
  const dlg = await screen.findByRole('alertdialog', { name: 'Деактивировать Аня?' })
  expect(dlg).toHaveAccessibleDescription('Доступ к мини-аппу и боту пропадёт, история останется.')
  expect(gone).toBe(false) // сначала подтверждение
  await userEvent.click(within(dlg).getByRole('button', { name: 'Деактивировать' }))
  await waitFor(() => expect(gone).toBe(true))
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
})

test('deactivate_cancel_sends_nothing', async () => {
  setup()
  let gone = false
  server.use(http.delete('*/api/admin/users/20', () => { gone = true; return new HttpResponse(null, { status: 204 }) }))
  renderApp('/admin')
  await userEvent.click(await screen.findByRole('button', { name: 'Действия: Аня' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Деактивировать Аня' }))
  const dlg = await screen.findByRole('alertdialog', { name: 'Деактивировать Аня?' })
  await userEvent.click(within(dlg).getByRole('button', { name: 'Отмена' }))
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  expect(gone).toBe(false)
})

test('no_deactivate_button_for_self', async () => {
  setup([u, self])
  renderApp('/admin')
  expect(await screen.findByRole('button', { name: 'Действия: Аня' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Действия: Иван' })).toBeNull()
  expect(screen.getByText('это вы')).toBeInTheDocument()
})

test('whitelist_search', async () => {
  const many = [
    self,
    { id: 21, display_name: 'Алёна Смирнова', username: 'alena', has_started_bot: true },
    ...Array.from({ length: 8 }, (_, i) => ({ id: 30 + i, display_name: `Пользователь ${i}`, username: `user${i}`, has_started_bot: true })),
  ]
  setup(many)
  renderApp('/admin')
  const users = await screen.findByRole('list', { name: 'Пользователи' })
  expect(within(users).getAllByRole('listitem')).toHaveLength(10)
  // без учёта «ё/е» и регистра
  await userEvent.type(screen.getByRole('searchbox', { name: 'Имя или @username' }), 'АЛЕНА')
  await waitFor(() => expect(within(screen.getByRole('list', { name: 'Пользователи' })).getAllByRole('listitem')).toHaveLength(1))
  expect(screen.getByText('Алёна Смирнова')).toBeInTheDocument()
  await userEvent.clear(screen.getByRole('searchbox', { name: 'Имя или @username' }))
  await userEvent.type(screen.getByRole('searchbox', { name: 'Имя или @username' }), '@user3')
  await waitFor(() => expect(screen.getByText('Пользователь 3')).toBeInTheDocument())
  expect(screen.queryByText('Пользователь 4')).toBeNull()
  await userEvent.type(screen.getByRole('searchbox', { name: 'Имя или @username' }), 'zzz')
  expect(await screen.findByText('Ничего не нашли')).toBeInTheDocument()
})

test('whitelist_short_has_no_search', async () => {
  setup([u, self])
  renderApp('/admin')
  await screen.findByRole('button', { name: 'Действия: Аня' })
  expect(screen.queryByRole('searchbox')).toBeNull()
})

test('catalog_rows_open_edit', async () => {
  mockMe({ is_superadmin: true })
  server.use(
    http.get('*/api/users', () => HttpResponse.json([u])),
    http.get('*/api/review', () => HttpResponse.json([])),
    http.get('*/api/hackathons', () => HttpResponse.json([{ ...hack, status: 'pool' }])),
    http.get('*/api/hackathons/5', () =>
      HttpResponse.json({ ...hack, status: 'pool', cases: [], stages: [], submitted_by: 10 }),
    ),
  )
  renderApp('/admin')
  const catalog = await screen.findByRole('list', { name: 'Каталог' })
  // строкой, без кнопки «Править» на каждом хаке
  expect(within(catalog).queryByRole('button', { name: 'Править' })).toBeNull()
  await userEvent.click(await within(catalog).findByRole('button', { name: /^Хакатон Бета/ }))
  const dlg = await screen.findByRole('dialog', { name: 'Правка хакатона' })
  expect(await within(dlg).findByLabelText('Название')).toHaveValue('Хакатон Бета')
  expect(within(dlg).getByRole('button', { name: 'Сохранить' })).toBeInTheDocument()
})

test('whitelist_username_not_repeated', async () => {
  setup([u, { id: 22, display_name: 'katya_dev', username: 'katya_dev', has_started_bot: true }])
  renderApp('/admin')
  const users = await screen.findByRole('list', { name: 'Пользователи' })
  expect(within(users).getByText('@anya')).toBeInTheDocument()
  expect(within(users).getByText('katya_dev')).toBeInTheDocument()
  expect(within(users).queryByText('@katya_dev')).toBeNull()
})
