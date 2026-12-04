import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { api } from '../api/client'
import { ApiError, unwrap } from '../lib/api'
import { server } from '../test/setup'
import {
  ActionsSkeleton,
  AuthGate,
  DetailSkeleton,
  EmptyState,
  ErrorState,
  InlineError,
  ListSkeleton,
  PoolSkeleton,
  Skeleton,
} from './feedback'
import { IconPool } from './icons'

const tg = vi.hoisted(() => ({ inTelegram: false, close: vi.fn() }))
vi.mock('../lib/telegram', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isInTelegram: () => tg.inTelegram,
  closeMiniApp: tg.close,
}))

const apiError = (status: number, detail: string | null, kind: ApiError['kind']) =>
  new ApiError(detail ?? 'x', { status, detail, kind })

function wrap(ui: ReactNode, client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  )
}

// --- InlineError ---

test('inline_error_shows_human_text_as_alert', () => {
  wrap(<InlineError id="e1" error={apiError(500, 'Internal Server Error', 'server')} />)
  const alert = screen.getByRole('alert')
  expect(alert).toHaveAttribute('id', 'e1')
  expect(alert).toHaveTextContent('Сервер не ответил. Попробуйте ещё раз через минуту.')
  expect(alert).not.toHaveTextContent('Internal Server Error')
  // мягкий красный: подложка accent-soft, значок accent-text
  expect(alert.className).toContain('bg-accent-soft')
  expect(alert.querySelector('svg')?.parentElement?.className).toContain('text-accent-text')
})

test('inline_error_renders_nothing_without_error', () => {
  const { container } = wrap(<InlineError error={null} />)
  expect(container).toBeEmptyDOMElement()
})

// --- ErrorState ---

function Flaky() {
  const q = useQuery({
    queryKey: ['flaky'],
    queryFn: async () => unwrap(await api.GET('/api/me'), 'Не удалось загрузить профиль'),
  })
  if (q.error) return <ErrorState title="Не удалось загрузить профиль" error={q.error} onRetry={() => q.refetch()} />
  return q.data ? <p>{q.data.user.display_name}</p> : null
}

test('error_state_retry_refetches', async () => {
  let calls = 0
  server.use(
    http.get('*/api/me', () => {
      calls++
      if (calls === 1) return HttpResponse.text('Internal Server Error', { status: 500 })
      return HttpResponse.json({
        is_superadmin: false, teams: [], user: { id: 1, display_name: 'Иван', has_started_bot: true, username: 'i' },
      })
    }),
  )
  wrap(<Flaky />)
  expect(await screen.findByRole('heading', { name: 'Не удалось загрузить профиль' })).toBeInTheDocument()
  expect(screen.getByRole('alert')).toHaveTextContent('Сервер не ответил. Попробуйте ещё раз через минуту.')
  expect(screen.queryByRole('link', { name: 'Назад' })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Повторить' }))
  expect(await screen.findByText('Иван')).toBeInTheDocument()
  expect(calls).toBe(2)
})

test('error_state_not_found_links_back_to', () => {
  const onRetry = vi.fn()
  wrap(
    <ErrorState
      title="Не удалось загрузить участие"
      error={apiError(404, 'Участие не найдено', 'notFound')}
      onRetry={onRetry}
      backTo="/teams"
    />,
  )
  expect(screen.getByRole('alert')).toHaveTextContent('Участие не найдено')
  expect(screen.getByRole('link', { name: 'Назад' })).toHaveAttribute('href', '/teams')
  // «не найдено» повтором не лечится
  expect(screen.queryByRole('button', { name: 'Повторить' })).toBeNull()
})

test('error_state_forbidden_custom_back_label', () => {
  wrap(<ErrorState title="Нет доступа" error={apiError(403, null, 'forbidden')} backTo="/" backLabel="На главную" />)
  expect(screen.getByRole('alert')).toHaveTextContent('Нет доступа.')
  expect(screen.getByRole('link', { name: 'На главную' })).toHaveAttribute('href', '/')
})

// --- AuthGate ---

function Boom() {
  useQuery({
    queryKey: ['boom'],
    queryFn: async () => unwrap(await api.GET('/api/me'), 'Не удалось'),
  })
  return <p>Экран</p>
}

test('auth_gate_passes_children_through', () => {
  wrap(
    <AuthGate>
      <p>Экран</p>
    </AuthGate>,
  )
  expect(screen.getByText('Экран')).toBeInTheDocument()
})

test('auth_gate_switches_on_query_error', async () => {
  tg.inTelegram = false
  server.use(http.get('*/api/me', () => HttpResponse.json({ detail: 'Нужна авторизация Telegram Mini App' }, { status: 401 })))
  wrap(
    <AuthGate>
      <Boom />
    </AuthGate>,
  )
  expect(await screen.findByRole('heading', { name: 'Откройте из Telegram' })).toBeInTheDocument()
  expect(screen.queryByText('Экран')).toBeNull()
})

test('auth_gate_switches_on_mutation_error', async () => {
  tg.inTelegram = true
  const client = new QueryClient()
  wrap(
    <AuthGate>
      <p>Экран</p>
    </AuthGate>,
    client,
  )
  await act(async () => {
    await client
      .getMutationCache()
      .build(client, {
        mutationFn: () => Promise.reject(apiError(401, 'Неверные данные авторизации Telegram', 'auth')),
      })
      .execute(undefined)
      .catch(() => {})
  })
  expect(await screen.findByRole('heading', { name: 'Сессия устарела' })).toBeInTheDocument()
  tg.inTelegram = false
})

test('auth_gate_sees_error_already_in_cache', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  await client
    .fetchQuery({
      queryKey: ['me'],
      queryFn: () => Promise.reject(apiError(403, 'Вас нет в списке участников', 'forbidden')),
    })
    .catch(() => {})
  wrap(
    <AuthGate>
      <p>Экран</p>
    </AuthGate>,
    client,
  )
  expect(screen.getByRole('heading', { name: 'Нет доступа' })).toBeInTheDocument()
  expect(screen.getByText('Вас нет в списке участников. Попросите администратора добавить вас.')).toBeInTheDocument()
})

test('auth_gate_ignores_other_403', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  await client
    .fetchQuery({ queryKey: ['p'], queryFn: () => Promise.reject(apiError(403, 'Нет доступа к участию', 'forbidden')) })
    .catch(() => {})
  wrap(
    <AuthGate>
      <p>Экран</p>
    </AuthGate>,
    client,
  )
  expect(screen.getByText('Экран')).toBeInTheDocument()
})

// --- EmptyState ---

test('empty_state_action_link', () => {
  wrap(
    <EmptyState
      icon={<IconPool />}
      title="Такой страницы нет"
      text="Ссылка устарела или в ней опечатка."
      action={{ label: 'На главную', to: '/' }}
    />,
  )
  expect(screen.getByRole('heading', { name: 'Такой страницы нет' })).toBeInTheDocument()
  expect(screen.getByText('Ссылка устарела или в ней опечатка.')).toBeInTheDocument()
  const link = screen.getByRole('link', { name: 'На главную' })
  expect(link).toHaveAttribute('href', '/')
  // по умолчанию — главное действие экрана: primary md
  expect(link.className).toContain('bg-action')
  expect(link.className).toContain('min-h-11')
  // иконка — muted и не читается вслух
  const wrapper = document.querySelector('svg')!.parentElement!
  expect(wrapper).toHaveAttribute('aria-hidden', 'true')
  expect(wrapper.className).toContain('text-muted')
})

test('empty_state_action_button_secondary', async () => {
  const onClick = vi.fn()
  wrap(<EmptyState title="Ничего не нашли" text="Попробуйте другое слово." action={{ label: 'Сбросить поиск', onClick, variant: 'secondary' }} />)
  const button = screen.getByRole('button', { name: 'Сбросить поиск' })
  expect(button.className).toContain('bg-fill')
  expect(button.className).not.toContain('bg-action')
  await userEvent.click(button)
  expect(onClick).toHaveBeenCalledTimes(1)
})

test('empty_state_without_action_and_text', () => {
  wrap(<EmptyState title="Витрина пуста" />)
  expect(screen.getByRole('heading', { name: 'Витрина пуста' })).toBeInTheDocument()
  expect(screen.queryByRole('button')).toBeNull()
  expect(screen.queryByRole('link')).toBeNull()
})

// --- Скелетоны ---

test('skeleton_announces_loading', () => {
  const shapes: Array<() => ReactNode> = [
    () => <PoolSkeleton />,
    () => <ListSkeleton />,
    () => <ListSkeleton rows={2} avatar />,
    () => <DetailSkeleton />,
    () => <ActionsSkeleton />,
  ]
  for (const ui of shapes) {
    const { unmount, container } = wrap(ui())
    // для чтения вслух — одно «Загрузка…», формы скрыты
    const label = screen.getByText('Загрузка…')
    expect(label.className).toContain('sr-only')
    expect(label.closest('[aria-busy="true"]')).not.toBeNull()
    const blocks = Array.from(container.querySelectorAll('[data-skeleton]'))
    expect(blocks.length).toBeGreaterThan(2)
    for (const shape of blocks) {
      expect(shape.closest('[aria-hidden="true"]')).not.toBeNull()
      // мерцание только без prefers-reduced-motion, заливка — токен fill
      expect(shape.className).toContain('motion-safe:animate-pulse')
      expect(shape.className).toContain('bg-fill')
    }
    unmount()
  }
})

test('skeleton_shapes_follow_screen', () => {
  const pool = wrap(<PoolSkeleton />)
  expect(pool.container.querySelectorAll('[data-skeleton-card]')).toHaveLength(3)
  pool.unmount()
  const list = wrap(<ListSkeleton rows={5} avatar />)
  expect(list.container.querySelectorAll('[data-skeleton-row]')).toHaveLength(5)
  expect(list.container.querySelectorAll('[data-skeleton-avatar]')).toHaveLength(5)
  list.unmount()
  const actions = wrap(<ActionsSkeleton />)
  expect(actions.container.querySelectorAll('[data-skeleton-band]')).toHaveLength(1)
  expect(actions.container.querySelectorAll('[data-skeleton-card]')).toHaveLength(3)
  actions.unmount()
  const detail = wrap(<DetailSkeleton />)
  expect(detail.container.querySelectorAll('[data-skeleton-row]')).toHaveLength(4)
  detail.unmount()
})

test('skeleton_single_block_is_hidden_shape', () => {
  const { container } = wrap(<Skeleton className="h-4 w-1/2" />)
  const shape = container.querySelector('[data-skeleton]')!
  expect(shape).toHaveAttribute('aria-hidden', 'true')
  expect(shape.className).toContain('h-4 w-1/2')
})
