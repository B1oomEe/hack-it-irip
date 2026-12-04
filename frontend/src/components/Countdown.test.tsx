import { act, render, screen } from '@testing-library/react'
import { vi } from 'vitest'
import Countdown from './Countdown'

afterEach(() => vi.useRealTimers())

test('countdown_ticks_and_fires_elapsed_once', () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-30T12:00:00+03:00'))
  const onElapsed = vi.fn()
  render(<Countdown due="2026-10-30T12:00:02+03:00" onElapsed={onElapsed} />)
  expect(screen.getByText('00:00:02')).toBeInTheDocument()
  act(() => { vi.advanceTimersByTime(3000) })
  expect(screen.getByText('00:00:00')).toBeInTheDocument()
  act(() => { vi.advanceTimersByTime(5000) })
  expect(onElapsed).toHaveBeenCalledOnce()
})

test('sr_text_is_sane_when_elapsed', () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-30T12:00:00+03:00'))
  render(<Countdown due="2026-10-30T11:00:00+03:00" />)
  expect(screen.getByText('Срок истёк')).toHaveClass('sr-only')
})

test('countdown_hides_zero_days', () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-30T12:00:00+03:00'))
  const { unmount } = render(<Countdown due="2026-10-30T14:15:15+03:00" />)
  // меньше суток — «02:15:15», без «0д»
  expect(screen.getByText('02:15:15')).toBeInTheDocument()
  expect(screen.queryByText(/д/)).toBeNull()
  unmount()
  render(<Countdown due="2026-11-01T16:15:15+03:00" />)
  expect(screen.getByText('04:15:15').parentElement).toHaveTextContent('2д 04:15:15')
})
