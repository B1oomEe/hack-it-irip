import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { server } from '../test/setup'
import { mockMe, renderApp } from '../test/utils'
import { hack, part } from './fixtures'

afterEach(() => vi.useRealTimers())

test('take_in_team_gated_for_non_captain', async () => {
  mockMe({ teams: [{ id: 1, is_captain: false, name: 'Команда А' }] })
  server.use(http.get('*/api/hackathons/5', () => HttpResponse.json({ ...hack, cases: [], stages: [], submitted_by: 1 })))
  renderApp('/hackathons/5')
  await screen.findByText('Хакатон Бета')
  expect(screen.queryByRole('button', { name: 'Взять в команду' })).toBeNull()
})

test('take_in_team_posts', async () => {
  mockMe()
  let body: unknown
  server.use(
    http.get('*/api/hackathons/5', () => HttpResponse.json({ ...hack, cases: [], stages: [], submitted_by: 1 })),
    http.post('*/api/teams/1/participations', async ({ request }) => { body = await request.json(); return HttpResponse.json(part) }),
    http.get('*/api/participations/7', () => HttpResponse.json({ ...part, can_manage: false })),
  )
  renderApp('/hackathons/5')
  await userEvent.click(await screen.findByRole('button', { name: 'Взять в команду' }))
  await waitFor(() => expect(body).toEqual({ hackathon_id: 5 }))
})

test('notes_add_and_delete', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  mockMe()
  const note = { id: 31, kind: 'note', text: 'Привет', url: null, title: null, important: false, created_at: '2026-11-01T10:00:00Z', author: { id: 10, display_name: 'Иван', username: 'ivan' } }
  server.use(http.get('*/api/participations/7', () => HttpResponse.json({ ...part, notes: [note] })))
  let added: unknown, deleted = false
  server.use(
    http.post('*/api/participations/7/notes', async ({ request }) => { added = await request.json(); return HttpResponse.json(note) }),
    http.delete('*/api/notes/31', () => { deleted = true; return new HttpResponse(null, { status: 204 }) }),
  )
  renderApp('/p/7')
  await user.click(await screen.findByRole('button', { name: 'Добавить заметку' }))
  await user.type(await screen.findByLabelText('Текст'), 'Новая')
  await user.click(screen.getByRole('button', { name: 'Сохранить' }))
  await waitFor(() => expect(added).toEqual({ kind: 'note', text: 'Новая', important: false }))
  // удаление — «⋯» → «Удалить», запрос уходит, когда тост «Вернуть» закрылся сам
  await user.click(await screen.findByRole('button', { name: 'Ещё: Привет' }))
  await user.click(await screen.findByRole('button', { name: 'Удалить' }))
  expect(deleted).toBe(false)
  expect(await screen.findByText('Заметка удалена')).toBeInTheDocument()
  await act(() => vi.advanceTimersByTimeAsync(5000))
  await waitFor(() => expect(deleted).toBe(true))
})
