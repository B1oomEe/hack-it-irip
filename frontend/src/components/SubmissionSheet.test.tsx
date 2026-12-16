import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import type { components } from '../api/schema'
import { part } from '../pages/fixtures'
import { server } from '../test/setup'
import { mockMe, renderApp } from '../test/utils'

type View = components['schemas']['SubmissionView']
const root = '*/api/participations/7/cases/1/submission'
const captain = { id: 10, display_name: 'Иван' }
const member = { id: 11, display_name: 'Пётр' }
const empty: View = {
  revision: 0, items: [], total: 0, ready_count: 0, confirmed_at: null, confirmed_by: null,
  can_manage: true, can_confirm: false, assignees: [captain, member], read_only_reason: null,
}
const prototype = { id: 30, title: 'Прототип', assignee: captain, url: null, can_edit_link: true }
const slides = { id: 31, title: 'Презентация', assignee: member, url: null, can_edit_link: false }
const a = 'https://example.org/a?x=1#slide'
const b = 'https://example.org/b'
const demo = 'https://example.org/demo'
const missing: View = { ...empty, items: [prototype, { ...slides, url: b }], total: 2, ready_count: 1, revision: 4 }
const full: View = {
  ...missing, items: [{ ...prototype, url: demo }, { ...slides, url: b }], ready_count: 2, revision: 5, can_confirm: true,
}
const confirmed = { ...full, confirmed_by: 10, confirmed_at: '2026-12-16T15:00:00Z' }
const changed = 'Комплект изменился. Проверьте ссылки ещё раз'
const confirm = () => screen.getByRole('button', { name: 'Готово к сдаче' })
const save = () => screen.getByRole('button', { name: 'Сохранить' })
const openSlides = () => screen.getByRole('link', { name: 'Открыть: Презентация' })

async function open(read: () => View, user = captain) {
  mockMe({ user: { ...user, username: '', has_started_bot: true } })
  server.use(
    http.get('*/api/participations/7', () => HttpResponse.json({
      ...part, can_manage: user === captain, cases: [{ ...part.cases[0], selected: true }],
      roster: [captain, member].map((person) => ({ user: { ...person, username: null }, has_started_bot: true })),
    })),
    http.get(root, () => HttpResponse.json(read())),
  )
  renderApp('/p/7')
  await userEvent.click(await screen.findByRole('button', { name: /Кейс 1/ }))
  await screen.findByRole('button', { name: 'Обновить' })
}

async function pick(name: string) {
  await userEvent.click(screen.getByRole('button', { name: 'Ответственный' }))
  const picker = await screen.findByRole('dialog', { name: 'Ответственный' })
  await userEvent.click(within(picker).getByRole('radio', { name }))
  await waitFor(() => expect(picker).not.toBeInTheDocument())
}

test('captain_creates_one_item_even_on_double_tap_then_can_reassign', async () => {
  const bodies: unknown[] = []
  let release!: () => void
  const pending = new Promise<void>((resolve) => { release = resolve })
  const one = { ...empty, revision: 1, total: 1, items: [slides] }
  server.use(
    http.post(`${root}/items`, async ({ request }) => {
      bodies.push(await request.json())
      await pending
      return HttpResponse.json(one)
    }),
    http.put(`${root}/items/31/assignee`, async ({ request }) => {
      bodies.push(await request.json())
      return HttpResponse.json({ ...one, revision: 2, items: [{ ...slides, assignee: captain, can_edit_link: true }] })
    }),
  )
  await open(() => empty)
  expect(await screen.findByText('Пока нет материалов')).toBeInTheDocument()
  expect(confirm()).toBeDisabled()
  await userEvent.click(screen.getByRole('button', { name: 'Добавить материал' }))
  await userEvent.type(screen.getByLabelText('Название'), 'Презентация')
  await pick('Пётр')
  await userEvent.dblClick(save())
  expect(save()).toBeDisabled()
  expect(screen.queryByText('Готово 0 из 1')).toBeNull()
  release()
  await screen.findByText('Готово 0 из 1')
  await waitFor(() => expect(screen.queryByLabelText('Название')).toBeNull())
  const edit = screen.getByRole('button', { name: 'Сменить ответственного: Презентация' })
  expect(edit).toHaveTextContent('Пётр')
  await userEvent.click(edit)
  await pick('Иван')
  await userEvent.click(save())
  await waitFor(() => expect(edit).toHaveTextContent('Иван'))
  expect(bodies).toEqual([{ revision: 0, title: 'Презентация', assignee_id: 11 }, { revision: 1, assignee_id: 10 }])
}, 15_000)

test('member_can_only_edit_own_link_keeps_input_on_errors_and_replaces_a_with_b', async () => {
  const asMember: View = { ...empty, can_manage: false, assignees: [], revision: 2, total: 2,
    items: [{ ...prototype, can_edit_link: false }, { ...slides, can_edit_link: true }] }
  const requests: unknown[] = []
  server.use(http.put(`${root}/items/31/link`, async ({ request }) => {
    requests.push(await request.json())
    if (requests.length === 1) return HttpResponse.json({ detail: 'Добавьте ссылку' }, { status: 422 })
    if (requests.length === 2) return HttpResponse.error()
    return HttpResponse.json({ ...asMember, ready_count: 1, revision: requests.length,
      items: [asMember.items[0], { ...asMember.items[1], url: requests.length === 3 ? a : b }] })
  }))
  await open(() => asMember, member)
  await screen.findByText('Готово 0 из 2')
  expect(screen.queryByRole('button', { name: /ответственного|Добавить материал|Готово к сдаче/i })).toBeNull()
  const add = screen.getByRole('button', { name: /Добавить ссылку:/ })
  expect(add).toHaveAccessibleName('Добавить ссылку: Презентация')
  await userEvent.click(add)
  const input = screen.getByRole('textbox', { name: 'Ссылка' })
  await userEvent.type(input, '   ')
  await userEvent.click(save())
  await waitFor(() => expect(input).toHaveAccessibleDescription(/Добавьте ссылку/))
  expect(input).toBeInvalid()
  await userEvent.clear(input)
  await userEvent.type(input, a)
  await userEvent.click(save())
  expect(await screen.findByRole('alert')).toHaveTextContent('Нет связи')
  expect(input).toHaveValue(a)
  await userEvent.click(save())
  await waitFor(() => expect(input).not.toBeInTheDocument())
  expect(openSlides()).toHaveAttribute('href', a)
  expect(openSlides()).toHaveAttribute('target', '_blank')
  expect(openSlides()).toHaveAttribute('rel', 'noopener noreferrer')
  await userEvent.click(screen.getByRole('button', { name: 'Заменить ссылку: Презентация' }))
  const replacement = screen.getByRole('textbox', { name: 'Ссылка' })
  expect(replacement).toHaveValue(a)
  await userEvent.clear(replacement)
  await userEvent.type(replacement, b)
  await userEvent.click(save())
  await waitFor(() => expect(openSlides()).toHaveAttribute('href', b))
  expect(requests.slice(1)).toEqual([{ revision: 2, url: a }, { revision: 2, url: a }, { revision: 3, url: b }])
}, 15_000)

test('captain_sees_missing_owner_opens_b_and_explicitly_confirms_complete_set', async () => {
  const bodies: unknown[] = []
  server.use(
    http.put(`${root}/items/30/link`, async ({ request }) => {
      bodies.push(await request.json())
      return HttpResponse.json(full)
    }),
    http.post(`${root}/confirm`, async ({ request }) => {
      bodies.push(await request.json())
      return HttpResponse.json(confirmed)
    }),
  )
  await open(() => missing)
  await screen.findByText('Готово 1 из 2')
  const row = screen.getByText('Прототип').closest('li')!
  expect(row).toHaveTextContent('Нет ссылки')
  expect(row).toHaveTextContent('Иван')
  expect(confirm()).toBeDisabled()
  expect(openSlides()).toHaveAttribute('href', b)
  expect(screen.queryByRole('button', { name: /Заменить ссылку/ })).toBeNull()
  await userEvent.click(within(row).getByRole('button', { name: /Добавить ссылку:/ }))
  await userEvent.type(screen.getByRole('textbox', { name: 'Ссылка' }), demo)
  await userEvent.click(save())
  await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Ссылка' })).toBeNull())
  expect(screen.getByText('Готово 2 из 2')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Открыть: Прототип' })).toHaveAttribute('href', demo)
  expect(confirm()).toBeEnabled()
  await userEvent.click(confirm())
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Готово к сдаче' })).toBeNull())
  expect(screen.getByText('Готово к сдаче')).toBeInTheDocument()
  expect(bodies).toEqual([{ revision: 4, url: demo }, { revision: 5 }])
}, 15_000)

test('return_to_new_revision_requires_review_again_not_silent_confirmation', async () => {
  let current = { ...full, revision: 4, items: [full.items[0], { ...slides, url: a }] }
  const bodies: unknown[] = []
  server.use(http.post(`${root}/confirm`, async ({ request }) => {
    bodies.push(await request.json())
    return HttpResponse.json(confirmed)
  }))
  await open(() => current)
  await screen.findByText('Готово 2 из 2')
  expect(openSlides()).toHaveAttribute('href', a)
  current = full
  fireEvent(document, new Event('visibilitychange'))
  await screen.findByText(changed)
  expect(openSlides()).toHaveAttribute('href', b)
  expect(confirm()).toBeDisabled()
  await userEvent.click(confirm())
  expect(bodies).toHaveLength(0)
  await userEvent.click(screen.getByRole('button', { name: 'Проверить заново' }))
  await userEvent.click(confirm())
  await waitFor(() => expect(bodies).toEqual([{ revision: 5 }]))
})

test('confirmation_conflict_refetches_and_blocks_replay', async () => {
  let current = full
  server.use(http.post(`${root}/confirm`, () => {
    current = { ...full, revision: 6, items: [full.items[0], { ...slides, url: a }] }
    return HttpResponse.json({ detail: changed }, { status: 409 })
  }))
  await open(() => current)
  await screen.findByText('Готово 2 из 2')
  await userEvent.click(confirm())
  await waitFor(() => expect(openSlides()).toHaveAttribute('href', a))
  expect(confirm()).toBeDisabled()
  expect(screen.getByText(changed)).toBeInTheDocument()
})

test('conflict_preserves_draft_without_replaying_it_and_lost_rights_disable_writes', async () => {
  let current = missing
  const bodies: unknown[] = []
  server.use(http.put(`${root}/items/30/link`, async ({ request }) => {
    bodies.push(await request.json())
    current = full
    return HttpResponse.json({ detail: changed }, { status: 409 })
  }))
  await open(() => current)
  await userEvent.click(await screen.findByRole('button', { name: /Добавить ссылку:/ }))
  const input = screen.getByRole('textbox', { name: 'Ссылка' })
  await userEvent.type(input, a)
  await userEvent.click(save())
  await waitFor(() => expect(screen.getByRole('link', { name: 'Открыть: Прототип' })).toHaveAttribute('href', demo))
  expect(save()).toBeDisabled()
  expect(input).toHaveValue(a)
  current = { ...full, can_manage: false, can_confirm: false, assignees: [], read_only_reason: 'Только чтение',
    items: [{ ...full.items[0], can_edit_link: false }, full.items[1]] }
  fireEvent(document, new Event('visibilitychange'))
  await screen.findByText('Только чтение')
  expect(save()).toBeDisabled()
  expect(bodies).toEqual([{ revision: 4, url: a }])
})

test('manual_refresh_removes_confirmation_and_shows_vacant_assignment_despite_two_links', async () => {
  let current: View = confirmed
  await open(() => current)
  await screen.findByText('Готово к сдаче')
  current = { ...full, revision: 6, can_confirm: false, items: [full.items[0], { ...full.items[1], assignee: null }] }
  await userEvent.click(screen.getByRole('button', { name: 'Обновить' }))
  await screen.findByText('Назначьте ответственного')
  expect(screen.getByText('Готово 2 из 2')).toBeInTheDocument()
  expect(confirm()).toBeDisabled()
})

test('saving_my_own_link_cannot_acknowledge_a_changed_link_in_another_row', async () => {
  let current = { ...full, revision: 4, items: [full.items[0], { ...slides, url: a }] }
  server.use(http.put(`${root}/items/30/link`, () => HttpResponse.json(full)))
  await open(() => current)
  await screen.findByText('Готово 2 из 2')
  current = full
  await userEvent.click(screen.getByRole('button', { name: 'Обновить' }))
  await screen.findByText(changed)
  await userEvent.click(screen.getByRole('button', { name: 'Заменить ссылку: Прототип' }))
  await userEvent.click(save())
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Ссылка' })).toBeNull())
  expect(confirm()).toBeDisabled()
  expect(screen.getByText(changed)).toBeInTheDocument()
})

test('failed_background_refresh_can_be_retried_without_dismissing_dirty_form', async () => {
  await open(() => missing)
  await userEvent.click(await screen.findByRole('button', { name: 'Добавить ссылку: Прототип' }))
  const form = within(screen.getByRole('dialog', { name: 'Ссылка' }))
  const input = form.getByRole('textbox')
  await userEvent.type(input, demo)
  server.use(http.get(root, () => HttpResponse.error(), { once: true }))
  fireEvent(document, new Event('visibilitychange'))
  const retry = await form.findByRole('button', { name: 'Повторить обновление' })
  expect(save()).toBeDisabled()
  await userEvent.click(retry)
  await waitFor(() => expect(save()).toBeEnabled())
  expect(input).toHaveValue(demo)
})

test('late_write_response_cannot_restore_captain_controls_after_role_change', async () => {
  let current = missing
  let release!: () => void
  const delayed = new Promise<void>((resolve) => { release = resolve })
  server.use(http.put(`${root}/items/30/link`, async () => {
    await delayed
    return HttpResponse.json(full)
  }))
  await open(() => current)
  await userEvent.click(await screen.findByRole('button', { name: 'Добавить ссылку: Прототип' }))
  await userEvent.type(screen.getByRole('textbox', { name: 'Ссылка' }), demo)
  await userEvent.click(save())
  // Сервер сохранил ссылку и передал капитанство, GET уже увидел это, а старый PUT ещё в пути.
  current = { ...full, can_manage: false, can_confirm: false, assignees: [] }
  fireEvent(document, new Event('visibilitychange'))
  await screen.findByText('Готово 2 из 2')
  expect(screen.queryByRole('button', { name: 'Добавить материал' })).toBeNull()
  release()
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Ссылка' })).toBeNull())
  expect(screen.queryByRole('button', { name: 'Добавить материал' })).toBeNull()
})

test('unavailable_new_assignee_refreshes_options_without_losing_title', async () => {
  let current = empty
  server.use(http.post(`${root}/items`, () => {
    // Удаление человека без назначений не меняет ревизию комплекта.
    current = { ...empty, assignees: [captain] }
    return HttpResponse.json({ detail: 'Выберите действующего участника из состава команды' }, { status: 422 })
  }))
  await open(() => current)
  await userEvent.click(await screen.findByRole('button', { name: 'Добавить материал' }))
  await userEvent.type(screen.getByLabelText('Название'), 'Видео')
  await pick('Пётр')
  await userEvent.click(save())
  const who = screen.getByRole('button', { name: 'Ответственный' })
  await waitFor(() => expect(who).toBeInvalid())
  expect(save()).toBeDisabled()
  expect(screen.getByLabelText('Название')).toHaveValue('Видео')
  await userEvent.click(who)
  expect(screen.queryByRole('radio', { name: 'Пётр' })).toBeNull()
  expect(screen.getByRole('radio', { name: 'Иван' })).toBeInTheDocument()
})
