import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { server } from '../test/setup'
import { mockMe, renderUi } from '../test/utils'
import { hack } from './fixtures'
import ReviewQueue from './ReviewQueue'

// Очередь ревью — колода (ReviewDeck); ReviewQueue — «Каталог»: строки хаков пула и архива,
// тап по строке — шторка правки.
function renderQueue() {
  return renderUi(<ReviewQueue />)
}

const detail = { ...hack, status: 'pool', cases: [{ id: 9, title: 'К' }], stages: [{ id: 4, title: 'Э', is_post_results: false }], submitted_by: 10 }

function setup() {
  mockMe({ is_superadmin: true })
  server.use(
    http.get('*/api/hackathons', ({ request }) =>
      HttpResponse.json(new URL(request.url).searchParams.get('status') === 'pool' ? [{ ...hack, status: 'pool' }] : []),
    ),
    http.get('*/api/hackathons/5', () => HttpResponse.json(detail)),
    http.get('*/api/users', () => HttpResponse.json([])),
  )
}

test('pool_hack_has_no_review_buttons', async () => {
  setup()
  renderQueue()
  await userEvent.click(await screen.findByRole('button', { name: /^Хакатон Бета/ }))
  const dlg = await screen.findByRole('dialog', { name: 'Правка хакатона' })
  expect(await within(dlg).findByLabelText('Название')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Опубликовать' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Отклонить' })).toBeNull()
})

test('save_sends_full_draft_with_ids', async () => {
  setup()
  let body: { draft: { cases: { id: number }[]; stages: { id: number }[]; title: string } } | undefined
  server.use(http.put('*/api/hackathons/5', async ({ request }) => { body = (await request.json()) as typeof body; return HttpResponse.json(detail) }))
  renderQueue()
  await userEvent.click(await screen.findByRole('button', { name: /^Хакатон Бета/ }))
  const title = await screen.findByLabelText('Название')
  await userEvent.clear(title)
  await userEvent.type(title, 'Новое')
  await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
  await waitFor(() => expect(body?.draft.title).toBe('Новое'))
  expect(body?.draft.cases[0].id).toBe(9)
  expect(body?.draft.stages[0].id).toBe(4)
  // сохранили — шторка закрылась
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

test('superadmin_edits_archived_hack_deadline', async () => {
  mockMe({ is_superadmin: true })
  const archived = { ...hack, id: 6, title: 'Архивный хак', status: 'archived', registration_deadline: '2026-10-20T20:59:00Z' }
  const asked: (string | null)[] = []
  let body: { draft: { registration_closes_at: string | null; title: string } } | undefined
  server.use(
    http.get('*/api/hackathons', ({ request }) => {
      const status = new URL(request.url).searchParams.get('status')
      asked.push(status)
      return HttpResponse.json(status === 'archived' ? [archived] : [{ ...hack, status: 'pool' }])
    }),
    http.get('*/api/hackathons/6', () =>
      HttpResponse.json({ ...detail, ...archived, registration_closes_at: '2026-10-20' }),
    ),
    http.put('*/api/hackathons/6', async ({ request }) => {
      body = (await request.json()) as typeof body
      return HttpResponse.json({ ...detail, ...archived, status: 'pool' })
    }),
    http.get('*/api/users', () => HttpResponse.json([])),
  )
  renderQueue()
  await screen.findByText('Хакатон Бета')
  await userEvent.click(screen.getByRole('button', { name: 'Архив' }))
  await screen.findByText('Архивный хак')
  expect(asked).toContain('archived')
  expect(screen.queryByText('Хакатон Бета')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: /^Архивный хак/ }))
  // дата — своей шторкой, не нативным полем
  const reg = await screen.findByRole('button', { name: 'Регистрация до' })
  expect(reg).toHaveAccessibleDescription('20 окт')
  await userEvent.click(reg)
  const dlg = await screen.findByRole('dialog', { name: 'Регистрация до' })
  await userEvent.click(within(dlg).getByRole('button', { name: 'Следующий месяц' }))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Следующий месяц' }))
  await userEvent.click(within(dlg).getByRole('button', { name: '10 декабря' }))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Готово' }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Регистрация до' })).toBeNull())
  await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
  await waitFor(() => expect(body?.draft.registration_closes_at).toBe('2026-12-10'))
  expect(body?.draft.title).toBe('Архивный хак')
})

test('catalog_row_shows_short_reg_chip', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-01T12:00:00+03:00'))
  try {
    mockMe({ is_superadmin: true })
    server.use(
      http.get('*/api/hackathons', () =>
        HttpResponse.json([{ ...hack, status: 'pool', registration_deadline: '2026-11-20T20:59:00Z' }]),
      ),
    )
    renderQueue()
    const row = await screen.findByRole('button', { name: /^Хакатон Бета/ })
    // на строке — короткий чип «до …», не «регистрация до …»
    expect(within(row).getByText(/^до 20 ноя/)).toBeInTheDocument()
    expect(within(row).queryByText(/регистрация до/)).toBeNull()
  } finally {
    vi.useRealTimers()
  }
})

test('catalog_empty_scope', async () => {
  mockMe({ is_superadmin: true })
  server.use(http.get('*/api/hackathons', () => HttpResponse.json([])))
  renderQueue()
  expect(await screen.findByText('В пуле пусто')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Архив' }))
  expect(await screen.findByText('В архиве пусто')).toBeInTheDocument()
})

test('edit_sheet_dirty_close_asks', async () => {
  // большая форма в шторке `full`: начатая правка не теряется от «Отмена» (спека §1.12)
  setup()
  renderQueue()
  await userEvent.click(await screen.findByRole('button', { name: /^Хакатон Бета/ }))
  let dlg = await screen.findByRole('dialog', { name: 'Правка хакатона' })
  await within(dlg).findByLabelText('Название')
  // без правок «Отмена» закрывает сразу
  await userEvent.click(within(dlg).getByRole('button', { name: 'Отмена' }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Правка хакатона' })).toBeNull())
  expect(screen.queryByRole('alertdialog')).toBeNull()

  await userEvent.click(await screen.findByRole('button', { name: /^Хакатон Бета/ }))
  dlg = await screen.findByRole('dialog', { name: 'Правка хакатона' })
  await userEvent.type(await within(dlg).findByLabelText('Название'), ' 2')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Отмена' }))
  expect(await screen.findByRole('alertdialog', { name: 'Не сохранять изменения?' })).toBeInTheDocument()
})
