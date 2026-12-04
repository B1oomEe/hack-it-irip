import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import { readSaCache } from '../lib/api'
import { server } from '../test/setup'
import { mockMe, renderApp } from '../test/utils'
import TabBar from './TabBar'

/** Таббар отдельно от экранов: переход кнопкой и путь на виду. */
function renderBar(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  function Probe() {
    const navigate = useNavigate()
    const { pathname } = useLocation()
    return (
      <>
        <output aria-label="путь">{pathname}</output>
        <button onClick={() => navigate('/p/5')}>в участие</button>
      </>
    )
  }
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Probe />
        <TabBar />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const nav = () => screen.getByRole('navigation', { name: 'Разделы' })
const tab = (name: string) => within(nav()).getByRole('link', { name })
const current = () => within(nav()).getAllByRole('link').filter((a) => a.getAttribute('aria-current') === 'page')

test('tabbar_has_four_tabs_for_member', async () => {
  mockMe()
  server.use(http.get('*/api/hackathons', () => HttpResponse.json([])))
  renderApp('/')
  const n = await screen.findByRole('navigation', { name: 'Разделы' })
  expect(within(n).getAllByRole('link').map((a) => a.textContent)).toEqual(['Пул', 'Команды', 'Дела', 'Витрина'])
  expect(within(n).queryAllByRole('listitem')).toHaveLength(0)
})

test('tabbar_shows_admin_for_superadmin', async () => {
  mockMe({ is_superadmin: true })
  server.use(http.get('*/api/hackathons', () => HttpResponse.json([])))
  renderApp('/')
  expect(await screen.findByRole('link', { name: 'Админка' })).toBeInTheDocument()
})

test('tabbar_active_tab_is_aria_current', async () => {
  mockMe()
  renderBar('/')
  expect(current()).toEqual([tab('Пул')])
  expect(tab('Пул')).toHaveClass('font-bold', 'text-ink')
  expect(tab('Команды')).toHaveClass('font-medium', 'text-muted')
  expect(tab('Команды')).not.toHaveAttribute('aria-current')
})

test('active_tab_has_no_accent_class', () => {
  mockMe()
  renderBar('/')
  for (const el of Array.from(nav().querySelectorAll('*'))) {
    expect(el.getAttribute('class') ?? '').not.toMatch(/\b(bg|text)-accent\b/)
  }
})

test('tab_highlights_origin_on_detail_route', () => {
  mockMe()
  renderBar('/my')
  expect(current()).toEqual([tab('Дела')])
  fireEvent.click(screen.getByRole('button', { name: 'в участие' }))
  expect(screen.getByLabelText('путь')).toHaveTextContent('/p/5')
  expect(current()).toEqual([tab('Дела')])
})

test('tab_highlight_falls_back_to_route_map', () => {
  mockMe()
  renderBar('/p/5')
  expect(current()).toEqual([tab('Команды')])
})

test('tap_active_tab_on_detail_goes_to_root', () => {
  mockMe()
  renderBar('/my')
  fireEvent.click(screen.getByRole('button', { name: 'в участие' }))
  fireEvent.click(tab('Дела'))
  expect(screen.getByLabelText('путь')).toHaveTextContent(/^\/my$/)
})

test('tap_active_tab_on_root_scrolls_to_top', () => {
  mockMe()
  const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  renderBar('/teams')
  fireEvent.click(tab('Команды'))
  expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 0 }))
  expect(screen.getByLabelText('путь')).toHaveTextContent(/^\/teams$/)
  scrollTo.mockRestore()
})

test('admin_tab_from_cache_before_me', () => {
  localStorage.setItem('hk:sa', '1')
  // /me не отвечает — вкладка «Админка» всё равно на месте по кешу
  server.use(http.get('*/api/me', () => new Promise<never>(() => {})))
  renderBar('/')
  expect(within(nav()).getAllByRole('link')).toHaveLength(5)
  expect(tab('Админка')).toBeInTheDocument()
})

test('me_writes_superadmin_cache', async () => {
  mockMe({ is_superadmin: true })
  renderBar('/')
  await waitFor(() => expect(readSaCache()).toBe(true))
  expect(localStorage.getItem('hk:sa')).toBe('1')
})

test('me_clears_superadmin_cache_for_member', async () => {
  localStorage.setItem('hk:sa', '1')
  mockMe()
  renderBar('/')
  await waitFor(() => expect(within(nav()).getAllByRole('link')).toHaveLength(4))
  expect(readSaCache()).toBe(false)
})

test('tabbar_bottom_padding_uses_app_bottom', () => {
  mockMe()
  renderBar('/')
  expect(nav().style.paddingBottom).toBe('max(12px, var(--app-bottom))')
})
