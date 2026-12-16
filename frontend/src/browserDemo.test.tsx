import { screen } from '@testing-library/react'
import { expect, test, vi } from 'vitest'

test('чистый /demo/ предлагает обе роли до любых запросов и не трогает рабочий профиль', async () => {
  history.replaceState(null, '', '/demo/')
  localStorage.setItem('hk:sa', '1')
  sessionStorage.setItem('hk:tab', '/admin')
  const root = document.createElement('div')
  root.id = 'root'
  document.body.appendChild(root)
  const fetch = vi.spyOn(globalThis, 'fetch')
  try {
    vi.resetModules()
    const { act } = await import('react')
    await act(async () => { await import('./main') })
    expect(await screen.findByRole('button', { name: /Капитан/ })).toBeVisible()
    expect(screen.getByRole('button', { name: /Участник/ })).toBeVisible()
    expect(fetch).not.toHaveBeenCalled()
    expect(localStorage.getItem('hk:sa')).toBe('1')
    expect(sessionStorage.getItem('hk:tab')).toBe('/admin')
  } finally {
    fetch.mockRestore()
    root.remove()
    history.replaceState(null, '', '/')
  }
})

test('программная графика: секундомер использует штатный постер без тяжёлой сцены', async () => {
  history.replaceState(null, '', '/demo/my')
  vi.resetModules()
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { default: Object3D } = await import('./components/Object3D')
  const probe = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    getExtension: (name: string) => name === 'WEBGL_debug_renderer_info' ? { UNMASKED_RENDERER_WEBGL: 37446 } : null,
    getParameter: () => 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device), SwiftShader driver)',
  } as unknown as WebGLRenderingContext)
  try {
    const html = renderToStaticMarkup(<Object3D kind="stopwatch" />)
    expect(html).toContain('/3d/stopwatch.png')
    expect(html).not.toContain('<canvas')
  } finally {
    probe.mockRestore()
    history.replaceState(null, '', '/')
  }
})
