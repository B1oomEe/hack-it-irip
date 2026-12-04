import { render, screen } from '@testing-library/react'
import { vi } from 'vitest'
import Medals from './Medals'

const originalGetContext = HTMLCanvasElement.prototype.getContext

beforeEach(() => {
  // jsdom без WebGL: остаются только постеры.
  HTMLCanvasElement.prototype.getContext = vi.fn(() => null) as never
})

afterEach(() => {
  HTMLCanvasElement.prototype.getContext = originalGetContext
})

test('medals_posters_dim_empty_place_and_keep_labels', () => {
  const { container } = render(<Medals counts={{ 1: 2, 2: 0, 3: 1 }} />)
  const posters = Array.from(container.querySelectorAll('img'))
  expect(posters.map((img) => img.getAttribute('src'))).toEqual([
    '/3d/medal-1.png',
    '/3d/medal-2.png',
    '/3d/medal-3.png',
  ])
  expect(posters[0]).toHaveStyle({ opacity: '1' })
  expect(posters[0]).not.toHaveClass('grayscale')
  expect(posters[1]).toHaveStyle({ opacity: '0.45' })
  expect(posters[1]).toHaveClass('grayscale')
  expect(posters[2]).not.toHaveClass('grayscale')

  expect(screen.getByRole('img', { name: 'Медали, 1 место: 2' })).toHaveTextContent('×2')
  expect(screen.getByRole('img', { name: 'Медали, 2 место: 0' })).toHaveTextContent('×0')
  expect(screen.getByRole('img', { name: 'Медали, 3 место: 1' })).toHaveTextContent('×1')
  // Сам 3D-объект декоративный: картинок с подписью ровно три — колонки медалей.
  expect(screen.getAllByRole('img')).toHaveLength(3)
  expect(container.querySelector('canvas')).toBeNull()
})
