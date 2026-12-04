import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { LazyMotion } from 'motion/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router-dom'
import App from '../App'
import { ToastProvider } from '../components/feedback'
import motionFeatures from '../lib/motionFeatures'
import { server } from './setup'

export function renderApp(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

/**
 * Примитив или кусок экрана вне `App`: запросы (без повторов), роутер (шторки зовут
 * `useBackButton` → `useNavigate`), тосты и фичи motion — как в `main.tsx`.
 */
export function renderUi(node: ReactNode, { path = '/' }: { path?: string } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <LazyMotion features={motionFeatures} strict>
        <MemoryRouter initialEntries={[path]}>
          <ToastProvider>{node}</ToastProvider>
        </MemoryRouter>
      </LazyMotion>
    </QueryClientProvider>,
  )
}

export const ME = {
  is_superadmin: false,
  teams: [{ id: 1, is_captain: true, name: 'Команда А', color: 0, members_count: 2, active_count: 1 }],
  user: { id: 10, display_name: 'Иван', has_started_bot: true, username: 'ivan' },
}

/** Команда в `/me` для моков: цвет и счётчики (Task 38) — по желанию, как у старых тестов. */
type MeTeam = { id: number; is_captain: boolean; name: string; color?: number; members_count?: number; active_count?: number }

export function mockMe(over: Partial<Omit<typeof ME, 'teams'>> & { teams?: MeTeam[] } = {}) {
  server.use(http.get('*/api/me', () => HttpResponse.json({ ...ME, ...over })))
}
