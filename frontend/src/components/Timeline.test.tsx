import { render, screen } from '@testing-library/react'
import Timeline from './Timeline'

const now = new Date('2026-10-30T12:00:00+03:00')
const bar = (c: HTMLElement) => c.querySelector('[aria-hidden="true"].hidden')

test('few_spread_points_get_a_bar_plus_accessible_column', () => {
  const { container } = render(
    <Timeline
      now={now}
      points={[
        { label: 'Конец регистрации', at: '2026-11-10T23:59', kind: 'registration' },
        { label: 'Старт', at: '2026-11-12', kind: 'start' },
        { label: 'Финиш', at: '2026-11-14', kind: 'end' },
      ]}
    />,
  )
  expect(bar(container)).not.toBeNull()
  // для вспомогательных технологий — столбик по порядку, со временем
  const items = screen.getAllByRole('listitem').map((li) => li.textContent)
  expect(items).toEqual(['сегодня10 ноя, 23:59Конец регистрации', '12 нояСтарт', '14 нояФиниш'])
})

test('crowded_points_fall_back_to_column', () => {
  const pts = ['01', '02', '03', '04', '05', '06'].map((d) => ({ label: `Этап ${d}`, at: `2026-11-${d}`, kind: 'stage' as const }))
  const { container } = render(<Timeline now={now} points={pts} />)
  expect(bar(container)).toBeNull()
  expect(screen.getAllByRole('listitem')).toHaveLength(6)
})

test('close_dates_fall_back_to_column', () => {
  const { container } = render(
    <Timeline
      now={now}
      points={[
        { label: 'Конец регистрации', at: '2026-12-20', kind: 'registration' },
        { label: 'Старт', at: '2026-12-21', kind: 'start' },
        { label: 'Финиш', at: '2026-12-22', kind: 'end' },
      ]}
    />,
  )
  expect(bar(container)).toBeNull()
})
