import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { MemoryRouter } from 'react-router-dom'
import App from './App'
import { server } from './test/setup'
import { mockMe, renderApp } from './test/utils'

// isTMA — в Telegram ли мы; miniApp.close — «Закрыть мини-апп»
// backButton — «Назад» Telegram: show и обработчик нажатия
const sdk = vi.hoisted(() => ({
  isTMA: vi.fn(() => false),
  close: vi.fn(() => [true]),
  back: { show: vi.fn(), hide: vi.fn(), handler: null as null | (() => void) },
}))
vi.mock('@telegram-apps/sdk-react', async (importOriginal) => {
  const orig = await importOriginal<typeof import('@telegram-apps/sdk-react')>()
  return {
    ...orig,
    isTMA: sdk.isTMA,
    miniApp: { ...orig.miniApp, close: { ifAvailable: sdk.close } },
    backButton: {
      ...orig.backButton,
      show: { ifAvailable: sdk.back.show },
      hide: { ifAvailable: sdk.back.hide },
      onClick: {
        ifAvailable: vi.fn((cb: () => void) => {
          sdk.back.handler = cb
          return [true, () => {}]
        }),
      },
    },
  }
})

function renderAt(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

test('renders_pool_route', async () => {
  mockMe()
  server.use(
    http.get('*/api/hackathons', () =>
      HttpResponse.json([
        {
          id: 1, status: 'pool', title: 'Хакатон Альфа', organizer: 'Альфа', description: '',
          format: 'online', location: '', website: '', registration_url: '', starts_on: '2026-11-01',
          ends_on: '2026-11-02', prize: '', team_size: '', tags: [], banner_url: '', links: [],
        },
      ]),
    ),
  )
  renderAt('/')
  expect(await screen.findByText('Хакатон Альфа')).toBeInTheDocument()
})

test('renders_not_found_stub', () => {
  mockMe()
  renderAt('/nope')
  expect(screen.getByRole('heading', { name: 'Такой страницы нет' })).toBeInTheDocument()
})

test('unknown_route_shows_not_found_with_home', async () => {
  mockMe()
  server.use(http.get('*/api/hackathons', () => HttpResponse.json([])))
  sdk.back.show.mockClear()
  sdk.back.handler = null
  renderAt('/teams/1/nope')
  expect(screen.getByText('Ссылка устарела или в ней опечатка.')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'На главную' })).toHaveAttribute('href', '/')
  // таббар на месте — уйти можно и вкладкой
  expect(screen.getByRole('navigation', { name: 'Разделы' })).toBeInTheDocument()
  // «Назад» Telegram ведёт на главную
  expect(sdk.back.show).toHaveBeenCalled()
  act(() => sdk.back.handler?.())
  expect(await screen.findByRole('heading', { name: /Пул/ })).toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: 'Такой страницы нет' })).toBeNull()
})

test('sends_tma_authorization_header', async () => {
  mockMe()
  vi.stubEnv('VITE_DEV_INIT_DATA', 'query_id=AAH&hash=abc')
  let auth: string | null = null
  server.use(
    http.get('*/api/hackathons', ({ request }) => {
      auth = request.headers.get('Authorization')
      return HttpResponse.json([])
    }),
  )
  renderAt('/')
  await waitFor(() => expect(auth).toBe('tma query_id=AAH&hash=abc'))
  vi.unstubAllEnvs()
})

// --- AuthGate: сессия и доступ ---

const unauthorized = () => HttpResponse.json({ detail: 'Неверные данные авторизации Telegram' }, { status: 401 })

test('auth_gate_401_outside_telegram_says_open_from_telegram', async () => {
  server.use(http.get('*/api/me', unauthorized), http.get('*/api/hackathons', unauthorized))
  renderApp('/')
  expect(await screen.findByRole('heading', { name: 'Откройте из Telegram' })).toBeInTheDocument()
  expect(screen.getByText('Мини-апп работает внутри Telegram — откройте его кнопкой в боте.')).toBeInTheDocument()
  // ни шапки Пула, ни английского текста сервера
  expect(screen.queryByRole('heading', { name: /Пул/ })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Закрыть мини-апп' })).toBeNull()
})

test('auth_gate_401_in_telegram_offers_close', async () => {
  sdk.isTMA.mockReturnValue(true)
  sdk.close.mockClear()
  server.use(http.get('*/api/me', unauthorized), http.get('*/api/hackathons', unauthorized))
  renderApp('/')
  expect(await screen.findByRole('heading', { name: 'Сессия устарела' })).toBeInTheDocument()
  expect(screen.getByText('Закройте мини-апп и откройте его снова из бота.')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Закрыть мини-апп' }))
  expect(sdk.close).toHaveBeenCalledTimes(1)
  sdk.isTMA.mockReturnValue(false)
})

test('auth_gate_shows_no_access_for_whitelist_403', async () => {
  const notListed = () => HttpResponse.json({ detail: 'Вас нет в списке участников' }, { status: 403 })
  server.use(http.get('*/api/me', notListed), http.get('*/api/teams', notListed))
  renderApp('/teams')
  expect(await screen.findByRole('heading', { name: 'Нет доступа' })).toBeInTheDocument()
  expect(screen.getByText('Вас нет в списке участников. Попросите администратора добавить вас.')).toBeInTheDocument()
})

test('auth_gate_hides_tab_bar', async () => {
  server.use(http.get('*/api/me', unauthorized), http.get('*/api/hackathons', () => HttpResponse.json([])))
  renderApp('/')
  // до ответа таббар есть, после 401 — нет
  expect(screen.getByRole('navigation', { name: 'Разделы' })).toBeInTheDocument()
  await screen.findByRole('heading', { name: 'Откройте из Telegram' })
  expect(screen.queryByRole('navigation', { name: 'Разделы' })).toBeNull()
})
