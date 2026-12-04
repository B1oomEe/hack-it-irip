import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import type { CalHack, CalTeam } from '../lib/calendar'
import CalendarMonth from './CalendarMonth'

const TEAMS: CalTeam[] = [{ id: 1, name: 'Команда А', color: 0 }]
const HACK: CalHack = {
  participation_id: 7, hack_id: 5, team_id: 1, title: 'Хакатон Бета', status: 'participating',
  starts_on: '2026-11-01', ends_on: '2026-11-02', stages: [],
}

function Harness({ hacks = [HACK] }: { hacks?: CalHack[] }) {
  const [ym, setYm] = useState({ y: 2026, m: 11 })
  return (
    <CalendarMonth
      year={ym.y}
      month={ym.m}
      hacks={hacks}
      teams={TEAMS}
      dueDays={new Set()}
      today="2026-11-01"
      selected="2026-11-01"
      onSelect={() => {}}
      onMonth={(y, m) => setYm({ y, m })}
    />
  )
}

// Без фич motion (не догрузились) сетка всё равно видна: въезд — CSS, а не motion.
test('month_grid_is_visible_without_motion_and_slides_by_direction', async () => {
  const { container } = render(
    <MemoryRouter>
      <Harness />
    </MemoryRouter>,
  )
  const slide = () => container.querySelector('[data-slide]')!
  expect(slide()).toBeVisible()
  expect(screen.getByText('Ноябрь')).toBeVisible()
  expect(screen.getAllByRole('link', { name: 'Хакатон Бета, Команда А, участвуем' })[0]).toBeVisible()
  await userEvent.click(screen.getByRole('button', { name: 'Предыдущий месяц' }))
  expect(screen.getByText('Октябрь')).toBeVisible()
  expect(slide()).toBeVisible()
  expect(slide()).toHaveAttribute('data-slide', 'prev')
  expect(slide().className).toContain('motion-safe:animate-slide-prev')
  await userEvent.click(screen.getByRole('button', { name: 'Следующий месяц' }))
  expect(slide()).toHaveAttribute('data-slide', 'next')
  expect(slide().className).toContain('motion-safe:animate-slide-next')
  // январь следующего года — через декабрь
  await userEvent.click(screen.getByRole('button', { name: 'Следующий месяц' }))
  await userEvent.click(screen.getByRole('button', { name: 'Следующий месяц' }))
  expect(screen.getByText('Январь')).toBeVisible()
  expect(screen.getByText('2027')).toBeVisible()
})

// ячейка дня — зона нажатия 44px в высоту и во всю колонку, число — в круге 32px
// (в jsdom нет раскладки — размеры по классам)
test('day_cell_hit_area_44', () => {
  render(
    <MemoryRouter>
      <Harness />
    </MemoryRouter>,
  )
  const cell = screen.getByRole('button', { name: '1 ноября, воскресенье' })
  expect(cell).toHaveClass('min-h-11', 'w-full')
  const num = within(cell).getByText('1')
  expect(num).toHaveClass('size-8', 'rounded-full')
  // выбранный день — инверсия, не красный
  expect(num).toHaveClass('bg-ink', 'text-bg')
  expect(num.className).not.toMatch(/\bbg-accent/)
  const other = within(screen.getByRole('button', { name: '2 ноября, понедельник' })).getByText('2')
  expect(other).toHaveClass('size-8', 'rounded-full')
  expect(other).not.toHaveClass('bg-ink')
})

// плашка, перешедшая на следующую неделю, — без «↳»; длинное название затухает, а не режется «…»
test('bar_title_fades_without_arrow', () => {
  const long: CalHack = { ...HACK, title: 'Лидеры цифровой трансформации 2026', starts_on: '2026-11-01', ends_on: '2026-11-04' }
  render(
    <MemoryRouter>
      <Harness hacks={[long]} />
    </MemoryRouter>,
  )
  const bars = screen.getAllByRole('link', { name: 'Лидеры цифровой трансформации 2026, Команда А, участвуем' })
  expect(bars).toHaveLength(2)
  for (const bar of bars) {
    expect(bar).toHaveTextContent(/^Лидеры цифровой трансформации 2026$/)
    expect(bar).not.toHaveClass('truncate')
    const text = bar.querySelector('[data-bar-title]')!
    expect(text.className).toContain('mask-r-from-')
    expect(text).toHaveClass('overflow-hidden', 'whitespace-nowrap')
  }
})
