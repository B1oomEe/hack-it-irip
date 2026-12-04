import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import type { components } from '../api/schema'
import { haptic } from '../lib/haptics'
import { server } from '../test/setup'
import { renderUi } from '../test/utils'
import EventRow from './EventItem'

type Ev = components['schemas']['TeamEventView']

const IVAN = { id: 10, display_name: 'Иван', username: 'ivan' }
const PETR = { id: 11, display_name: 'Пётр', username: null }

const base: Ev = {
  id: 100, title: 'Регистрация', kind: 'personal', action_url: null, assignee: null,
  base_event_id: 1, cancelled_at: null, opens_at: null, due_at: '2026-11-12T20:59:00Z',
  overridden: false, sort: 0, stage_id: 1,
  statuses: [
    { state_id: 55, done_at: '2026-10-30T10:00:00Z', has_started_bot: true, user: IVAN },
    { state_id: 56, done_at: null, has_started_bot: false, user: PETR },
  ],
}

function show(patch: Partial<Ev> = {}, { meId = 11, canManage = false, onEdit = vi.fn() } = {}) {
  return renderUi(
    <ul>
      <EventRow ev={{ ...base, ...patch }} partId={7} meId={meId} canManage={canManage} onEdit={onEdit} />
    </ul>,
  )
}

// «сегодня» — 1 ноября, полдень по Москве; подменяем только Date, чтобы не зависли msw и findBy*
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-01T12:00:00+03:00'))
})
afterEach(() => vi.useRealTimers())

test('event_overdue_shows_deadline_chip', () => {
  // срок прошёл, моя отметка (Пётр) не стоит — чип дедлайна и дата без «до»
  const { unmount } = show({ due_at: '2026-10-31T20:59:00Z' })
  const chip = screen.getByText('просрочено')
  expect(chip).toHaveClass('bg-accent-soft', 'text-accent-text')
  expect(screen.getByText('31 окт, 23:59')).toBeInTheDocument()
  expect(screen.queryByText(/до 31 окт/)).toBeNull()
  unmount()

  // отметился — не просрочено, просто прошедший срок
  show({ due_at: '2026-10-31T20:59:00Z' }, { meId: 10 })
  expect(screen.queryByText('просрочено')).toBeNull()
  expect(screen.getByText('до 31 окт, 23:59')).not.toHaveClass('text-accent-text')
})

test('event_milestone_never_overdue_and_no_count', () => {
  show({ kind: 'milestone', statuses: [], due_at: '2026-10-31T20:59:00Z' })
  expect(screen.queryByText('просрочено')).toBeNull()
  expect(screen.getByText('веха')).toBeInTheDocument()
  expect(screen.queryByText(/отметились/)).toBeNull()
  expect(screen.queryByRole('checkbox')).toBeNull()
})

test('event_hot_due_is_red_text', () => {
  // меньше 48 часов — срок красным текстом (не заливкой)
  const { unmount } = show({ due_at: '2026-11-02T15:00:00Z' })
  expect(screen.getByText('до 2 ноя, 18:00')).toHaveClass('text-accent-text')
  unmount()

  // далёкий срок — приглушённым, как весь подзаголовок
  show()
  expect(screen.getByText('до 12 ноя, 23:59')).not.toHaveClass('text-accent-text')
})

test('event_kind_line', () => {
  const { unmount } = show()
  expect(screen.getByText('личное, 1 из 2 отметились')).toBeInTheDocument()
  unmount()

  show({ kind: 'team', assignee: PETR, statuses: [{ ...base.statuses[1] }] })
  expect(screen.getByText('командное, отвечает Пётр, 0 из 1 отметились')).toBeInTheDocument()
})

test('event_row_expands_people', async () => {
  show()
  const toggle = screen.getByRole('button', { name: /Регистрация/ })
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  // свёрнуто: людей и «Предложить другую дату» не видно, счётчик — в подзаголовке
  expect(screen.queryByRole('img', { name: 'Иван: отметился' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Предложить другую дату' })).toBeNull()

  await userEvent.click(toggle)
  expect(toggle).toHaveAttribute('aria-expanded', 'true')
  // малые галочки только для чтения, а не чекбоксы
  const ivan = screen.getByRole('img', { name: 'Иван: отметился' })
  expect(ivan).toHaveClass('size-4.5')
  const petr = screen.getByRole('img', { name: 'Пётр: не отметился' })
  expect(within(petr.closest('li')!).getByText('не запустил бота')).toBeInTheDocument()
  expect(screen.getAllByRole('checkbox')).toHaveLength(1)
  // раскрыто: счётчик заменили сами люди
  expect(screen.getByText('личное')).toBeInTheDocument()
  expect(screen.queryByText(/из 2 отметились/)).toBeNull()
  expect(screen.getByRole('button', { name: 'Предложить другую дату' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Изменить дату' })).toBeNull()

  await userEvent.click(toggle)
  expect(screen.queryByRole('img', { name: 'Иван: отметился' })).toBeNull()
})

test('captain_sees_change_date_not_propose', async () => {
  const onEdit = vi.fn()
  show({}, { meId: 10, canManage: true, onEdit })
  await userEvent.click(screen.getByRole('button', { name: /Регистрация/ }))
  // «Изменить дату» — шторка ивента поверх участия, а не переход на управление
  expect(screen.queryByRole('link', { name: 'Изменить дату' })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Изменить дату' }))
  expect(onEdit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 100 }))
  expect(screen.queryByRole('button', { name: 'Предложить другую дату' })).toBeNull()
})

test('go_link_hidden_after_due', () => {
  const { unmount } = show({ action_url: 'https://reg.example/form' })
  // срок впереди — «Перейти ↗» видна и в свёрнутой строке, маленькой вторичной кнопкой
  const go = screen.getByRole('link', { name: 'Перейти: Регистрация' })
  expect(go).toHaveClass('bg-fill', 'min-h-8.5')
  expect(go.className).not.toMatch(/(^|\s)underline/)
  unmount()

  show({ action_url: 'https://reg.example/form', due_at: '2026-10-31T20:59:00Z' })
  expect(screen.queryByRole('link', { name: /^Перейти/ })).toBeNull()
})

test('cancelled_event_struck_through_without_actions', () => {
  show({ action_url: 'https://reg.example/form', cancelled_at: '2026-10-30T10:00:00Z' })
  const title = screen.getByText('Регистрация')
  expect(title).toHaveClass('line-through')
  expect(screen.queryByRole('checkbox')).toBeNull()
  expect(screen.queryByRole('button')).toBeNull()
  expect(screen.queryByRole('link')).toBeNull()
})

test('propose_date_via_sheet_sends_iso', async () => {
  const success = vi.spyOn(haptic, 'success')
  let body: unknown = null
  server.use(
    http.post('*/api/proposals', async ({ request }) => {
      body = await request.json()
      return HttpResponse.json({
        id: 1, team_event_id: 100, base_event_id: null, new_opens_at: null,
        new_due_at: '2026-11-14T15:00:00Z', comment: '', status: 'pending',
      })
    }),
  )
  show()
  await userEvent.click(screen.getByRole('button', { name: /Регистрация/ }))
  await userEvent.click(screen.getByRole('button', { name: 'Предложить другую дату' }))

  const dlg = await screen.findByRole('dialog', { name: 'Предложить другую дату' })
  expect(within(dlg).getByText('Сейчас: до 12 ноя, 23:59')).toBeInTheDocument()
  expect(
    within(dlg).getByText('Капитан получит предложение в боте. Если примет — срок поменяется у всей команды.'),
  ).toBeInTheDocument()
  // время обязательно: без переключателя и без «Очистить»; старт — текущий срок
  expect(within(dlg).queryByRole('switch')).toBeNull()
  expect(within(dlg).queryByRole('button', { name: 'Очистить' })).toBeNull()
  expect(within(dlg).getByRole('button', { name: '12 ноября' })).toHaveAttribute('aria-pressed', 'true')
  expect(within(dlg).getByRole('textbox', { name: 'Часы' })).toHaveValue('23')

  await userEvent.click(within(dlg).getByRole('button', { name: '14 ноября' }))
  await userEvent.click(within(dlg).getByRole('button', { name: '18:00' }))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Отправить капитану' }))

  await waitFor(() =>
    expect(body).toEqual({ team_event_id: 100, comment: '', new_due_at: '2026-11-14T18:00:00+03:00' }),
  )
  expect(await screen.findByText('Предложение отправлено капитану')).toBeInTheDocument()
  expect(success).toHaveBeenCalled()
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
}, 15_000)

test('propose_date_error_is_toast', async () => {
  server.use(
    http.post('*/api/proposals', () =>
      HttpResponse.json({ detail: 'Дата раньше открытия события' }, { status: 400 }),
    ),
  )
  show()
  await userEvent.click(screen.getByRole('button', { name: /Регистрация/ }))
  await userEvent.click(screen.getByRole('button', { name: 'Предложить другую дату' }))
  const dlg = await screen.findByRole('dialog', { name: 'Предложить другую дату' })
  await userEvent.click(within(dlg).getByRole('button', { name: 'Отправить капитану' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Дата раньше открытия события')
  expect(screen.queryByText('Предложение отправлено капитану')).toBeNull()
}, 15_000)

test('event_check_error_is_toast', async () => {
  // отметка — действие в строке без шторки: сбой — тост-ошибка (спека §1.8)
  server.use(
    http.post('*/api/actions/56/done', () => HttpResponse.json({ detail: 'Нет прав на эту отметку' }, { status: 403 })),
  )
  show()
  await userEvent.click(screen.getByRole('checkbox', { name: 'Отметить: Регистрация' }))
  const alert = await screen.findByRole('alert')
  expect(alert).toHaveTextContent('Нет прав на эту отметку')
  expect(alert.closest('[aria-live="assertive"]')).not.toBeNull()
})
