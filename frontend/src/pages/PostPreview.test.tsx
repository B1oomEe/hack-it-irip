import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { server } from '../test/setup'
import { mockMe, renderApp } from '../test/utils'
import { hack, part, teamDetail } from './fixtures'

const draft = { id: 3, participation_id: 7, text: 'Привет, команда', image_kind: 'banner', has_image: false, status: 'draft' }

function setup(banner: string) {
  mockMe()
  server.use(
    http.get('*/api/participations/7', () => HttpResponse.json({ ...part, hackathon: { ...hack, banner_url: banner } })),
    http.get('*/api/teams/1', () => HttpResponse.json(teamDetail)),
    http.post('*/api/participations/7/post-draft', () => HttpResponse.json(draft)),
  )
}

/** Открыть шторку поста со строки «Пост с опросом». */
async function openPost() {
  await userEvent.click(await screen.findByRole('button', { name: /^Пост с опросом/ }))
  return screen.findByRole('dialog', { name: 'Пост с опросом' })
}

test('banner_option_disabled_without_banner', async () => {
  setup('')
  renderApp('/p/7/manage')
  const sheet = await openPost()
  const banner = within(sheet).getByRole('button', { name: 'Баннер хака' })
  expect(banner).toHaveAttribute('aria-disabled', 'true')
  // недоступный сегмент объясняет почему
  expect(banner).toHaveAccessibleDescription('У хака нет баннера')
  expect(within(sheet).getByRole('button', { name: 'Сгенерировать' })).toHaveAttribute('aria-pressed', 'true')
})

test('post_sheet_image_segment_no_radio', async () => {
  setup('http://x/b.png')
  let kind: unknown
  server.use(
    http.post('*/api/participations/7/post-draft', async ({ request }) => {
      kind = ((await request.json()) as { image_kind: string }).image_kind
      return HttpResponse.json({ ...draft, image_kind: 'generated' })
    }),
  )
  renderApp('/p/7/manage')
  const sheet = await openPost()
  // выбор картинки — сегмент, не radio
  expect(sheet.querySelector('input[type="radio"]')).toBeNull()
  expect(within(sheet).getByRole('group', { name: 'Картинка' })).toBeInTheDocument()
  expect(within(sheet).getByRole('button', { name: 'Баннер хака' })).toHaveAttribute('aria-pressed', 'true')
  await userEvent.click(within(sheet).getByRole('button', { name: 'Сгенерировать' }))
  expect(within(sheet).getByRole('button', { name: 'Сгенерировать' })).toHaveAttribute('aria-pressed', 'true')
  await userEvent.click(within(sheet).getByRole('button', { name: 'Создать пост' }))
  await waitFor(() => expect(kind).toBe('generated'))
  // одна главная кнопка внизу — «Опубликовать в чат»
  const footer = sheet.querySelector('[data-sheet-footer]') as HTMLElement
  expect(await within(footer).findByRole('button', { name: 'Опубликовать в чат' })).toHaveClass('bg-action', 'min-h-13')
})

test('publish_calls_api', async () => {
  setup('http://x/b.png')
  let hit = false
  server.use(http.post('*/api/post-drafts/3/publish', () => { hit = true; return new HttpResponse(null, { status: 204 }) }))
  renderApp('/p/7/manage')
  const sheet = await openPost()
  await userEvent.click(within(sheet).getByRole('button', { name: 'Создать пост' }))
  await userEvent.click(await within(sheet).findByRole('button', { name: 'Опубликовать в чат' }))
  await waitFor(() => expect(hit).toBe(true))
  expect(await screen.findByText('Опубликовано в чат команды')).toBeInTheDocument()
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

test('publish_422_explains_missing_chat', async () => {
  setup('http://x/b.png')
  server.use(http.post('*/api/post-drafts/3/publish', () => HttpResponse.json({ detail: 'no chat' }, { status: 422 })))
  renderApp('/p/7/manage')
  const sheet = await openPost()
  await userEvent.click(within(sheet).getByRole('button', { name: 'Создать пост' }))
  await userEvent.click(await within(sheet).findByRole('button', { name: 'Опубликовать в чат' }))
  expect(await within(sheet).findByRole('alert')).toHaveTextContent(/не привязан чат/)
})

test('banner_draft_shows_banner_and_publish_refreshes_status', async () => {
  setup('http://x/b.png')
  let published = false
  server.use(
    http.get('*/api/participations/7', () =>
      HttpResponse.json({ ...part, status: published ? 'proposed' : 'considering', hackathon: { ...hack, banner_url: 'http://x/b.png' } }),
    ),
    http.post('*/api/post-drafts/3/publish', () => { published = true; return new HttpResponse(null, { status: 204 }) }),
  )
  renderApp('/p/7/manage')
  const status = await screen.findByRole('button', { name: /^Статус/ })
  expect(status).toHaveTextContent('рассматриваем')
  const sheet = await openPost()
  await userEvent.click(within(sheet).getByRole('button', { name: 'Создать пост' }))
  expect(await within(sheet).findByRole('img', { name: 'Баннер хака' })).toHaveAttribute('src', 'http://x/b.png')
  await userEvent.click(within(sheet).getByRole('button', { name: 'Опубликовать в чат' }))
  await waitFor(() => expect(screen.getByRole('button', { name: /^Статус/ })).toHaveTextContent('предложен'))
})
