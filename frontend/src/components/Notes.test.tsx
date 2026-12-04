import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import type { components } from '../api/schema'
import { server } from '../test/setup'
import { renderUi } from '../test/utils'
import Notes from './Notes'

type Note = components['schemas']['NoteView']

const author = { id: 10, display_name: 'Иван', username: 'ivan' }
const note: Note = {
  id: 31, kind: 'note', text: 'Привет', url: null, title: null, important: false,
  created_at: '2026-11-01T10:00:00Z', updated_at: '2026-11-01T10:00:00Z', author,
}
const link: Note = {
  id: 32, kind: 'link', text: null, url: 'https://github.com/team/repo/tree/main/very/long/path',
  title: 'Репозиторий', important: true, created_at: '2026-11-01T10:00:00Z',
  updated_at: '2026-11-01T10:00:00Z', author,
}

function renderNotes(notes: Note[], { hasChat = true, meId = 10, canManage = false } = {}) {
  return renderUi(<Notes partId={7} notes={notes} meId={meId} canManage={canManage} hasChat={hasChat} />)
}

function fakeTimers() {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  return userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
}

afterEach(() => vi.useRealTimers())

test('link_row_shows_host_not_full_url', () => {
  renderNotes([link])
  const row = screen.getByRole('link', { name: /Репозиторий/ })
  expect(row).toHaveAttribute('href', link.url)
  expect(within(row).getByText('github.com')).toBeInTheDocument()
  expect(screen.queryByText(link.url!)).toBeNull()
  // «важное» — флажок в начале строки, не чип
  expect(within(row).getByRole('img', { name: 'Важное' })).toBeInTheDocument()
  expect(screen.queryByText('важное')).toBeNull()
  // «⋯» — рядом со строкой-ссылкой, а не внутри неё
  const more = screen.getByRole('button', { name: 'Ещё: Репозиторий' })
  expect(row.contains(more)).toBe(false)
  // ссылки-навигации без подчёркивания
  expect(row.className).not.toMatch(/(^|\s)underline/)
})

test('untitled_link_title_is_host_subtitle_path', () => {
  renderNotes([{ ...link, title: null, important: false, url: 'https://www.github.com/bytewolves/metro/' }])
  const row = screen.getByRole('link', { name: /github\.com/ })
  expect(within(row).getByText('github.com')).toBeInTheDocument()
  expect(within(row).getByText('bytewolves/metro')).toBeInTheDocument()
  expect(screen.getAllByText('github.com')).toHaveLength(1)
})

test('note_text_links_are_underlined', () => {
  renderNotes([{ ...note, text: 'Созвон: https://meet.example.com/abc. До встречи' }])
  const a = screen.getByRole('link', { name: 'https://meet.example.com/abc' })
  expect(a).toHaveAttribute('href', 'https://meet.example.com/abc')
  expect(a.className).toMatch(/(^|\s)underline/)
  // до 4 строк: line-clamp без `block` рядом (тот перебил бы display: -webkit-box)
  const text = a.parentElement!
  expect(text.className).toMatch(/(^|\s)line-clamp-4(\s|$)/)
  expect(text.className).not.toMatch(/(^|\s)block(\s|$)/)
})

test('more_only_for_deletable', () => {
  renderNotes([{ ...note, author: { id: 99, display_name: 'Чужой', username: null } }], { meId: 10, canManage: false })
  expect(screen.getByText('Привет')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /^Ещё:/ })).toBeNull()
})

test('notes_empty_footer', () => {
  renderNotes([])
  expect(screen.getByText('Пока пусто — добавьте репозиторий, макеты или презентацию.')).toBeInTheDocument()
  expect(screen.getByText('Пока пусто — сюда удобно складывать договорённости.')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Добавить ссылку' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Добавить заметку' })).toBeInTheDocument()
})

test('note_delete_undo_sends_nothing', async () => {
  const user = fakeTimers()
  let deleted = 0
  server.use(
    http.delete('*/api/notes/31', () => {
      deleted += 1
      return new HttpResponse(null, { status: 204 })
    }),
  )
  renderNotes([note])
  await user.click(screen.getByRole('button', { name: 'Ещё: Привет' }))
  await user.click(await screen.findByRole('button', { name: 'Удалить' }))
  // строка ушла сразу, запрос ждёт тоста
  await waitFor(() => expect(screen.queryByText('Привет')).toBeNull())
  expect(screen.getByText('Заметка удалена')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Вернуть' }))
  expect(await screen.findByText('Привет')).toBeInTheDocument()
  await act(() => vi.advanceTimersByTimeAsync(6000))
  expect(deleted).toBe(0)
})

test('note_delete_commits_after_toast', async () => {
  const user = fakeTimers()
  let deleted = 0
  server.use(
    http.delete('*/api/notes/32', () => {
      deleted += 1
      return new HttpResponse(null, { status: 204 })
    }),
  )
  renderNotes([link])
  await user.click(screen.getByRole('button', { name: 'Ещё: Репозиторий' }))
  await user.click(await screen.findByRole('button', { name: 'Удалить' }))
  expect(await screen.findByText('Ссылка удалена')).toBeInTheDocument()
  expect(screen.queryByRole('link', { name: /Репозиторий/ })).toBeNull()
  expect(deleted).toBe(0)
  await act(() => vi.advanceTimersByTimeAsync(5100))
  await waitFor(() => expect(deleted).toBe(1))
  await act(() => vi.advanceTimersByTimeAsync(5000))
  expect(deleted).toBe(1)
})

test('link_menu_copies_url', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  renderNotes([link])
  await userEvent.click(screen.getByRole('button', { name: 'Ещё: Репозиторий' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Скопировать ссылку' }))
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(link.url))
  expect(await screen.findByText('Скопировано')).toBeInTheDocument()
})

test('add_note_sheet_switch_important', async () => {
  let body: unknown
  server.use(
    http.post('*/api/participations/7/notes', async ({ request }) => {
      body = await request.json()
      return HttpResponse.json(note)
    }),
  )
  renderNotes([], { hasChat: true })
  await userEvent.click(screen.getByRole('button', { name: 'Добавить заметку' }))
  const sheet = await screen.findByRole('dialog', { name: 'Добавить заметку' })
  const sw = within(sheet).getByRole('switch', { name: 'Важное' })
  expect(sw).toHaveAttribute('aria-checked', 'false')
  expect(within(sheet).getByText('Продублируем в чат команды')).toBeInTheDocument()
  const save = within(sheet).getByRole('button', { name: 'Сохранить' })
  expect(save).toBeDisabled()
  await userEvent.type(within(sheet).getByLabelText('Текст'), 'Созвон в 19:00')
  await userEvent.click(sw)
  expect(sw).toHaveAttribute('aria-checked', 'true')
  await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
  await waitFor(() => expect(body).toEqual({ kind: 'note', text: 'Созвон в 19:00', important: true }))
  // сохранили — шторка уехала без вопроса «Не сохранять изменения?»
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(screen.queryByText('Не сохранять изменения?')).toBeNull()
})

test('add_note_switch_hint_without_chat', async () => {
  renderNotes([], { hasChat: false })
  await userEvent.click(screen.getByRole('button', { name: 'Добавить заметку' }))
  const sheet = await screen.findByRole('dialog', { name: 'Добавить заметку' })
  expect(within(sheet).getByText('Чат не привязан — заметка останется только здесь')).toBeInTheDocument()
})

test('add_note_segment_switches_fields', async () => {
  let body: unknown
  server.use(
    http.post('*/api/participations/7/notes', async ({ request }) => {
      body = await request.json()
      return HttpResponse.json(link)
    }),
  )
  renderNotes([])
  await userEvent.click(screen.getByRole('button', { name: 'Добавить ссылку' }))
  const sheet = await screen.findByRole('dialog', { name: 'Добавить ссылку' })
  const address = within(sheet).getByLabelText('Адрес')
  expect(address).toHaveAttribute('placeholder', 'https://')
  expect(within(sheet).getByLabelText('Название — необязательно')).toBeInTheDocument()
  expect(within(sheet).queryByLabelText('Текст')).toBeNull()
  // сегмент — к заметке: другое поле и заголовок
  await userEvent.click(within(sheet).getByRole('button', { name: 'Заметка' }))
  expect(screen.getByRole('dialog', { name: 'Добавить заметку' })).toBeInTheDocument()
  expect(screen.getByLabelText('Текст')).toBeInTheDocument()
  expect(screen.queryByLabelText('Адрес')).toBeNull()
  // и обратно — адрес без схемы получает https://
  await userEvent.click(screen.getByRole('button', { name: 'Ссылка' }))
  await userEvent.type(screen.getByLabelText('Адрес'), 'github.com/team/repo')
  await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
  await waitFor(() =>
    expect(body).toEqual({ kind: 'link', url: 'https://github.com/team/repo', title: null, important: false }),
  )
})

test('add_note_dirty_asks_before_close', async () => {
  renderNotes([])
  await userEvent.click(screen.getByRole('button', { name: 'Добавить заметку' }))
  const sheet = await screen.findByRole('dialog', { name: 'Добавить заметку' })
  await userEvent.type(within(sheet).getByLabelText('Текст'), 'черновик')
  await userEvent.click(within(sheet).getByRole('button', { name: 'Отмена' }))
  expect(await screen.findByText('Не сохранять изменения?')).toBeInTheDocument()
})
