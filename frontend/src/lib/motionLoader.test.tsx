import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { FeatureBundle } from 'motion/react'
import { http, HttpResponse } from 'msw'
import { hack } from '../pages/fixtures'
import { server } from '../test/setup'
import { mockMe, renderApp } from '../test/utils'
import { makeFeatureLoader, motionStatus, onMotionStatus } from './motionLoader'

// Статус загрузки общий на модуль: тесты идут по порядку — сначала успех, потом окончательный отказ.

const bundle = { renderer: () => null } as unknown as FeatureBundle

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

test('feature_loader_retries_with_backoff_then_succeeds', async () => {
  vi.useFakeTimers()
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const load = vi
    .fn<() => Promise<FeatureBundle>>()
    .mockRejectedValueOnce(new Error('chunk 1'))
    .mockRejectedValueOnce(new Error('chunk 2'))
    .mockResolvedValue(bundle)
  expect(motionStatus()).toBe('loading')
  const result = makeFeatureLoader(load)()
  await vi.advanceTimersByTimeAsync(0)
  expect(load).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(299)
  expect(load).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(load).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(1000)
  expect(load).toHaveBeenCalledTimes(3)
  await expect(result).resolves.toBe(bundle)
  expect(warn).toHaveBeenCalledTimes(2)
  expect(motionStatus()).toBe('ready')
})

test('feature_loader_gives_up_after_three_attempts', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const seen: string[] = []
  const off = onMotionStatus((s) => seen.push(s))
  const load = vi.fn<() => Promise<FeatureBundle>>().mockRejectedValue(new Error('offline'))
  const loader = makeFeatureLoader(load, [0, 0])
  await expect(loader()).rejects.toThrow('offline')
  // LazyMotion в StrictMode зовёт загрузчик дважды — второй раз без новых попыток
  await expect(loader()).rejects.toThrow('offline')
  off()
  expect(load).toHaveBeenCalledTimes(3)
  expect(warn).toHaveBeenCalledTimes(3)
  expect(motionStatus()).toBe('failed')
  expect(seen).toEqual(['failed'])
})

test('without_motion_pool_link_opens_hackathon_full_screen', async () => {
  expect(motionStatus()).toBe('failed')
  mockMe()
  server.use(
    http.get('*/api/hackathons', () => HttpResponse.json([hack])),
    http.get('*/api/hackathons/5', () => HttpResponse.json({ ...hack, cases: [], stages: [] })),
  )
  renderApp('/')
  await userEvent.click(await screen.findByRole('link', { name: /Хакатон Бета/ }))
  expect(await screen.findByRole('heading', { name: 'Хакатон Бета' })).toBeInTheDocument()
  expect(screen.queryByRole('dialog')).toBeNull()
  await waitFor(() => expect(screen.queryByRole('heading', { name: 'Пул', level: 1 })).toBeNull())
})
