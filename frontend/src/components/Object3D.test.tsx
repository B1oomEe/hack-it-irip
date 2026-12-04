import { act, render, screen, waitFor } from '@testing-library/react'
import { vi } from 'vitest'
import Object3D from './Object3D'

const { createStopwatch, createMedals } = vi.hoisted(() => ({ createStopwatch: vi.fn(), createMedals: vi.fn() }))
vi.mock('../three/stopwatch', () => ({ createStopwatch }))
vi.mock('../three/medals', () => ({ createMedals }))

const originalGetContext = HTMLCanvasElement.prototype.getContext

function stubMatchMedia(reduce: boolean) {
  vi.stubGlobal('matchMedia', (q: string) => ({
    matches: reduce && q.includes('reduce'),
    media: q,
    addEventListener() {},
    removeEventListener() {},
  }))
}

beforeEach(() => {
  // jsdom не умеет WebGL: явно говорим «контекста нет», без шума «Not implemented».
  HTMLCanvasElement.prototype.getContext = vi.fn(() => null) as never
})

afterEach(() => {
  HTMLCanvasElement.prototype.getContext = originalGetContext
  vi.unstubAllGlobals()
  createStopwatch.mockReset()
  createMedals.mockReset()
})

test('no_webgl_shows_poster_only', () => {
  render(<Object3D kind="stopwatch" label="Секундомер до дедлайна" />)
  const img = screen.getByRole('img', { name: 'Секундомер до дедлайна' })
  expect(img.querySelector('img')).toHaveAttribute('src', '/3d/stopwatch.png')
  expect(img.querySelector('canvas')).toBeNull()
})

test('reduced_motion_shows_poster_only', () => {
  stubMatchMedia(true)
  HTMLCanvasElement.prototype.getContext = vi.fn(() => ({})) as never
  render(<Object3D kind="stopwatch" label="Секундомер до дедлайна" />)
  expect(screen.getByRole('img', { name: 'Секундомер до дедлайна' }).querySelector('canvas')).toBeNull()
})

test('webgl_mounts_canvas_and_disposes_on_unmount', async () => {
  stubMatchMedia(false)
  HTMLCanvasElement.prototype.getContext = vi.fn(() => ({})) as never
  const scene = { setPaused: vi.fn(), dispose: vi.fn() }
  createStopwatch.mockReturnValue(scene)
  const { unmount } = render(<Object3D kind="stopwatch" label="Секундомер до дедлайна" />)
  const wrap = screen.getByRole('img', { name: 'Секундомер до дедлайна' })
  const canvas = wrap.querySelector('canvas')
  expect(canvas).toHaveAttribute('aria-hidden', 'true')
  await waitFor(() => expect(createStopwatch).toHaveBeenCalledOnce())
  expect(createStopwatch.mock.calls[0][0]).toBe(canvas)
  await waitFor(() => expect(wrap.querySelector('img')).toHaveStyle({ opacity: '0' }))
  unmount()
  expect(scene.dispose).toHaveBeenCalledOnce()
})

test('scene_failure_falls_back_to_poster', async () => {
  stubMatchMedia(false)
  HTMLCanvasElement.prototype.getContext = vi.fn(() => ({})) as never
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  createStopwatch.mockImplementation(() => {
    throw new Error('WebGL2 недоступен')
  })
  render(<Object3D kind="stopwatch" label="Секундомер до дедлайна" />)
  const wrap = screen.getByRole('img', { name: 'Секундомер до дедлайна' })
  await waitFor(() => expect(wrap.querySelector('canvas')).toBeNull())
  expect(wrap.querySelector('img')).toHaveStyle({ opacity: '1' })
  expect(warn).toHaveBeenCalledOnce()
  warn.mockRestore()
})

test('context_lost_returns_poster', async () => {
  stubMatchMedia(false)
  HTMLCanvasElement.prototype.getContext = vi.fn(() => ({})) as never
  const scene = { setPaused: vi.fn(), dispose: vi.fn() }
  let onLost: (() => void) | undefined
  createStopwatch.mockImplementation((_canvas: HTMLCanvasElement, opts: { onLost?: () => void }) => {
    onLost = opts.onLost
    return scene
  })
  render(<Object3D kind="stopwatch" label="Секундомер до дедлайна" />)
  const wrap = screen.getByRole('img', { name: 'Секундомер до дедлайна' })
  await waitFor(() => expect(wrap.querySelector('img')).toHaveStyle({ opacity: '0' }))
  expect(onLost).toBeTypeOf('function')
  act(() => onLost!())
  expect(wrap.querySelector('canvas')).toBeNull()
  expect(wrap.querySelector('img')).toHaveStyle({ opacity: '1' })
  expect(scene.dispose).toHaveBeenCalledOnce()
})

test('kind_change_resets_failed_and_ready', async () => {
  stubMatchMedia(false)
  HTMLCanvasElement.prototype.getContext = vi.fn(() => ({})) as never
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  createStopwatch.mockImplementation(() => {
    throw new Error('WebGL2 недоступен')
  })
  const medals = { setPaused: vi.fn(), dispose: vi.fn() }
  createMedals.mockReturnValue(medals)
  const { container, rerender } = render(<Object3D kind="stopwatch" label="Объект" />)
  await waitFor(() => expect(container.querySelector('canvas')).toBeNull())

  // Провал секундомера не мешает медалям: канвас снова монтируется, постеры видны до готовности.
  rerender(<Object3D kind="medals" label="Объект" />)
  expect(container.querySelector('canvas')).not.toBeNull()
  const posters = container.querySelectorAll('img')
  expect(posters).toHaveLength(3)
  posters.forEach((img) => expect(img).toHaveStyle({ opacity: '1' }))
  await waitFor(() => expect(createMedals).toHaveBeenCalledOnce())
  await waitFor(() => container.querySelectorAll('img').forEach((img) => expect(img).toHaveStyle({ opacity: '0' })))
  warn.mockRestore()
})

test('kind_change_shows_poster_until_new_scene_ready', async () => {
  stubMatchMedia(false)
  HTMLCanvasElement.prototype.getContext = vi.fn(() => ({})) as never
  createStopwatch.mockReturnValue({ setPaused: vi.fn(), dispose: vi.fn() })
  createMedals.mockReturnValue({ setPaused: vi.fn(), dispose: vi.fn() })
  const { container, rerender } = render(<Object3D kind="stopwatch" label="Объект" />)
  await waitFor(() => expect(container.querySelector('img')).toHaveStyle({ opacity: '0' }))
  rerender(<Object3D kind="medals" label="Объект" />)
  // ready сброшен синхронно: новая сцена ещё грузится — постеры не прячутся.
  container.querySelectorAll('img').forEach((img) => expect(img).toHaveStyle({ opacity: '1' }))
  await waitFor(() => expect(createMedals).toHaveBeenCalledOnce())
})

test('scene_change_updates_live_scene_without_recreating', async () => {
  stubMatchMedia(false)
  HTMLCanvasElement.prototype.getContext = vi.fn(() => ({})) as never
  const live = { setPaused: vi.fn(), dispose: vi.fn(), update: vi.fn() }
  createMedals.mockReturnValue(live)
  const first = { counts: { 1: 1, 2: 0, 3: 0 } }
  const { rerender } = render(<Object3D kind="medals" scene={first} />)
  await waitFor(() => expect(createMedals).toHaveBeenCalledOnce())
  expect(createMedals.mock.calls[0][1]).toMatchObject(first)

  rerender(<Object3D kind="medals" scene={{ ...first }} />)
  expect(live.update).not.toHaveBeenCalled()

  const next = { counts: { 1: 2, 2: 1, 3: 0 } }
  rerender(<Object3D kind="medals" scene={next} />)
  expect(live.update).toHaveBeenCalledExactlyOnceWith(next)
  expect(live.dispose).not.toHaveBeenCalled()
  expect(createMedals).toHaveBeenCalledOnce()
})

test('no_label_is_decorative', () => {
  const { container } = render(<Object3D kind="medals" />)
  expect(container.firstElementChild).toHaveAttribute('aria-hidden', 'true')
  expect(container.firstElementChild).not.toHaveAttribute('role')
})
