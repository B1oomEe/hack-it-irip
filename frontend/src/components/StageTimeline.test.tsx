import { screen, within } from '@testing-library/react'
import { renderUi } from '../test/utils'
import { Row } from './list'
import StageTimeline from './StageTimeline'

const STAGES = [
  {
    id: 1, title: 'Регистрация', starts_on: '2026-10-12', ends_on: '2026-10-30', is_post_results: false,
    events: [{ id: 11, title: 'Подать заявку', due_at: '2026-10-30T20:59:00Z' }],
  },
  {
    id: 2, title: 'Онлайн-разработка', starts_on: '2026-10-31', ends_on: '2026-11-19', is_post_results: false,
    events: [
      { id: 21, title: 'Загрузить промежуточный отчёт', due_at: '2026-11-15T20:59:00Z' },
      { id: 22, title: 'Сдать MVP', due_at: null },
    ],
  },
  { id: 3, title: 'Финал', starts_on: '2026-11-24', ends_on: '2026-11-25', is_post_results: false, events: [] },
  { id: 4, title: 'Акселератор', starts_on: null, ends_on: null, is_post_results: true, events: [] },
]

const stageItem = (title: string) =>
  screen.getByRole('heading', { name: title, level: 3 }).closest('[data-stage]') as HTMLElement

test('timeline_marks_current_stage', () => {
  renderUi(<StageTimeline stages={STAGES} today="2026-11-01" />)
  const list = screen.getByRole('list', { name: 'Этапы' })
  const current = within(list).getByRole('listitem', { current: 'step' })
  expect(current).toBe(stageItem('Онлайн-разработка'))
  expect(within(current).getByText('сейчас')).toBeInTheDocument()
  expect(current.querySelector('[data-stage-dot]')).toHaveClass('bg-ink')
  // «сейчас» — один, у текущего
  expect(screen.getAllByText('сейчас')).toHaveLength(1)
  // прошедший этап приглушён, будущий — нет
  expect(screen.getByRole('heading', { name: 'Регистрация', level: 3 })).toHaveClass('text-muted')
  expect(stageItem('Регистрация').querySelector('[data-stage-dot]')).not.toHaveClass('bg-ink')
  expect(screen.getByRole('heading', { name: 'Финал', level: 3 })).not.toHaveClass('text-muted')
  // даты этапа и этап после итогов
  expect(within(stageItem('Финал')).getByText('24 ноя – 25 ноя')).toBeInTheDocument()
  expect(within(stageItem('Акселератор')).getByText('после итогов')).toBeInTheDocument()
})

test('timeline_date_does_not_wrap', () => {
  renderUi(<StageTimeline stages={STAGES} today="2026-11-01" />)
  const stage = stageItem('Онлайн-разработка')
  const due = within(stage).getByText('до 15 ноя, 23:59')
  expect(due).toHaveClass('whitespace-nowrap')
  // событие без срока — только название
  const events = within(within(stage).getByRole('list')).getAllByRole('listitem')
  expect(events.map((e) => e.textContent)).toEqual(['Загрузить промежуточный отчётдо 15 ноя, 23:59', 'Сдать MVP'])
})

test('timeline_render_event_replaces_default_row', () => {
  renderUi(
    <StageTimeline
      stages={STAGES}
      today="2026-11-01"
      renderEvent={(e, s) => <Row key={e.id} title={`${s.title}: ${e.title}`} />}
    />,
  )
  expect(screen.getByText('Регистрация: Подать заявку')).toBeInTheDocument()
  expect(screen.queryByText('до 15 ноя, 23:59')).toBeNull()
})

test('timeline_empty_renders_nothing', () => {
  const { container } = renderUi(<StageTimeline stages={[]} today="2026-11-01" />)
  expect(container.querySelector('ol')).toBeNull()
})
