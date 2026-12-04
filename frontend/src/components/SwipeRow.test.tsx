import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import SwipeRow from './SwipeRow'

vi.mock('../lib/haptics', () => ({ haptic: { tick: vi.fn() } }))
import { haptic } from '../lib/haptics'

const WIDTH = 300

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    { x: 0, y: 0, top: 0, left: 0, right: WIDTH, bottom: 80, width: WIDTH, height: 80, toJSON: () => ({}) } as DOMRect,
  )
})
afterEach(() => vi.restoreAllMocks())

function drag(el: HTMLElement, points: Array<[number, number]>) {
  const [[x0, y0], ...rest] = points
  fireEvent.pointerDown(el, { pointerId: 1, button: 0, isPrimary: true, clientX: x0, clientY: y0 })
  for (const [x, y] of rest) fireEvent.pointerMove(el, { pointerId: 1, clientX: x, clientY: y })
  const [xe, ye] = points[points.length - 1]
  fireEvent.pointerUp(el, { pointerId: 1, clientX: xe, clientY: ye })
}

const settle = () => new Promise((r) => setTimeout(r, 150))

test('swipe_row_is_listitem_with_decorative_underlays', () => {
  render(<ul><SwipeRow onDone={vi.fn()} onSnooze={vi.fn()}>Задача</SwipeRow></ul>)
  expect(screen.getByRole('listitem')).toHaveTextContent('Задача')
  // подложки — декорация: из дерева доступности их не видно
  expect(screen.queryByText('Сделано')).toBeInTheDocument()
  expect(screen.getByText('Сделано').closest('[aria-hidden="true"]')).not.toBeNull()
  expect(screen.getByText('До вечера').closest('[aria-hidden="true"]')).not.toBeNull()
})

test('swipe_row_without_snooze_has_no_left_underlay', () => {
  render(<ul><SwipeRow onDone={vi.fn()}>Задача</SwipeRow></ul>)
  expect(screen.queryByText('До вечера')).not.toBeInTheDocument()
})

test('swipe_right_past_threshold_ticks_flies_out_then_done', async () => {
  const onDone = vi.fn(); const onSnooze = vi.fn()
  render(<ul><SwipeRow onDone={onDone} onSnooze={onSnooze}>Задача</SwipeRow></ul>)
  drag(screen.getByText('Задача'), [[10, 100], [20, 101], [80, 102], [140, 102]])
  expect(haptic.tick).toHaveBeenCalledOnce()
  // onDone — только после вылета
  expect(onDone).not.toHaveBeenCalled()
  await waitFor(() => expect(onDone).toHaveBeenCalledOnce(), { timeout: 3000 })
  expect(onSnooze).not.toHaveBeenCalled()
})

test('swipe_left_past_threshold_snoozes', async () => {
  const onDone = vi.fn(); const onSnooze = vi.fn()
  render(<ul><SwipeRow onDone={onDone} onSnooze={onSnooze}>Задача</SwipeRow></ul>)
  drag(screen.getByText('Задача'), [[200, 100], [190, 100], [60, 100]])
  await waitFor(() => expect(onSnooze).toHaveBeenCalledOnce())
  await settle()
  expect(onDone).not.toHaveBeenCalled()
})

test('swipe_short_of_threshold_does_nothing_and_ticks_each_crossing', async () => {
  const onDone = vi.fn(); const onSnooze = vi.fn()
  render(<ul><SwipeRow onDone={onDone} onSnooze={onSnooze}>Задача</SwipeRow></ul>)
  // за порог и обратно — два тика, отпустили до порога — ничего
  drag(screen.getByText('Задача'), [[0, 0], [12, 0], [130, 0], [60, 0]])
  expect(haptic.tick).toHaveBeenCalledTimes(2)
  await settle()
  expect(onDone).not.toHaveBeenCalled()
  expect(onSnooze).not.toHaveBeenCalled()
})

test('vertical_drag_never_swipes_or_ticks', async () => {
  const onDone = vi.fn(); const onSnooze = vi.fn()
  render(<ul><SwipeRow onDone={onDone} onSnooze={onSnooze}>Задача</SwipeRow></ul>)
  drag(screen.getByText('Задача'), [[10, 10], [13, 30], [200, 60], [250, 90]])
  await settle()
  expect(onDone).not.toHaveBeenCalled()
  expect(onSnooze).not.toHaveBeenCalled()
  expect(haptic.tick).not.toHaveBeenCalled()
})

test('disabled_row_does_not_swipe', async () => {
  const onDone = vi.fn()
  render(<ul><SwipeRow onDone={onDone} disabled>Задача</SwipeRow></ul>)
  drag(screen.getByText('Задача'), [[0, 0], [20, 0], [200, 0]])
  await settle()
  expect(onDone).not.toHaveBeenCalled()
  expect(haptic.tick).not.toHaveBeenCalled()
})

test('reset_key_brings_row_back_after_done', async () => {
  const onDone = vi.fn()
  const { rerender } = render(<ul><SwipeRow onDone={onDone} resetKey={1}>Задача</SwipeRow></ul>)
  drag(screen.getByText('Задача'), [[0, 0], [20, 0], [200, 0]])
  await waitFor(() => expect(onDone).toHaveBeenCalledOnce(), { timeout: 3000 })
  // улетевшая строка скрыта из дерева доступности, поэтому ищем по тексту
  const li = screen.getByText('Задача').closest('li')!
  expect(li).toHaveAttribute('data-gone', 'true')
  rerender(<ul><SwipeRow onDone={onDone} resetKey={2}>Задача</SwipeRow></ul>)
  expect(li).not.toHaveAttribute('data-gone')
})

test('touch_during_fly_out_does_not_cancel_done', async () => {
  const onDone = vi.fn()
  render(<ul><SwipeRow onDone={onDone}>Задача</SwipeRow></ul>)
  const el = screen.getByText('Задача')
  drag(el, [[0, 0], [20, 0], [200, 0]])
  fireEvent.pointerDown(el, { pointerId: 2, button: 0, isPrimary: true, clientX: 50, clientY: 0 })
  await waitFor(() => expect(onDone).toHaveBeenCalledOnce(), { timeout: 3000 })
})

function Row({ onDone = vi.fn(), onSnooze = vi.fn(), onClick = vi.fn(), disabled = false, resetKey = 1 as unknown }) {
  return (
    <ul>
      <SwipeRow onDone={onDone} onSnooze={onSnooze} disabled={disabled} resetKey={resetKey}>
        <span>Задача</span>
        <button type="button" onClick={onClick}>Кнопка</button>
      </SwipeRow>
    </ul>
  )
}

test('gone_row_is_inert_until_reset', async () => {
  const onDone = vi.fn(); const onClick = vi.fn()
  const { rerender } = render(<Row onDone={onDone} onClick={onClick} />)
  drag(screen.getByText('Задача'), [[0, 0], [20, 0], [200, 0]])
  await waitFor(() => expect(onDone).toHaveBeenCalledOnce(), { timeout: 3000 })
  const li = screen.getByText('Задача').closest('li')!
  expect(li).toHaveAttribute('inert')
  expect(li).toHaveAttribute('aria-hidden', 'true')
  expect(screen.queryByRole('button', { name: 'Кнопка' })).toBeNull()
  rerender(<Row onDone={onDone} onClick={onClick} resetKey={2} />)
  expect(li).not.toHaveAttribute('inert')
  expect(li).not.toHaveAttribute('aria-hidden')
  const card = screen.getByText('Задача').parentElement!
  // motion пишет transform на следующем кадре
  await waitFor(() => expect(card.style.transform).toMatch(/^(none|translateX\(0px\))?$/))
  fireEvent.click(screen.getByRole('button', { name: 'Кнопка' }), { detail: 1 })
  expect(onClick).toHaveBeenCalledOnce()
})

test('pointer_cancel_after_arming_does_nothing', async () => {
  const onDone = vi.fn(); const onSnooze = vi.fn()
  render(<Row onDone={onDone} onSnooze={onSnooze} />)
  const el = screen.getByText('Задача')
  fireEvent.pointerDown(el, { pointerId: 1, button: 0, isPrimary: true, clientX: 0, clientY: 0 })
  fireEvent.pointerMove(el, { pointerId: 1, clientX: 20, clientY: 0 })
  fireEvent.pointerMove(el, { pointerId: 1, clientX: 200, clientY: 0 })
  expect(haptic.tick).toHaveBeenCalledOnce()
  fireEvent.pointerCancel(el, { pointerId: 1, clientX: 200, clientY: 0 })
  await settle()
  expect(onDone).not.toHaveBeenCalled()
  expect(onSnooze).not.toHaveBeenCalled()
})

test('click_after_swipe_is_swallowed_but_tap_and_keyboard_pass', () => {
  const onClick = vi.fn()
  render(<Row onClick={onClick} />)
  const btn = screen.getByRole('button', { name: 'Кнопка' })
  // свайп, не дотянули — хвостовой клик съедается
  // (короткие тяги: пружина назад синхронно не успевает, следующий жест стартует с текущего x)
  drag(btn, [[0, 0], [20, 0], [40, 0]])
  fireEvent.click(btn, { detail: 1 })
  expect(onClick).not.toHaveBeenCalled()
  // после свайпа клавиатурный клик проходит
  drag(btn, [[0, 0], [20, 0], [40, 0]])
  fireEvent.click(btn, { detail: 0 })
  expect(onClick).toHaveBeenCalledTimes(1)
  // тап с дрожью < 8px — обычный клик
  drag(btn, [[0, 0], [5, 2]])
  fireEvent.click(btn, { detail: 1 })
  expect(onClick).toHaveBeenCalledTimes(2)
})

test('stale_swipe_flag_does_not_eat_click_on_disabled_row', () => {
  const onClick = vi.fn()
  const { rerender } = render(<Row onClick={onClick} />)
  const btn = screen.getByRole('button', { name: 'Кнопка' })
  // свайп без хвостового клика (как на тач-устройствах), затем строка заблокирована
  drag(btn, [[0, 0], [20, 0], [60, 0]])
  rerender(<Row onClick={onClick} disabled />)
  drag(btn, [[0, 0], [0, 0]])
  fireEvent.click(btn, { detail: 1 })
  expect(onClick).toHaveBeenCalledOnce()
})

test('gone_row_leaves_layout_with_hidden_until_reset', async () => {
  const onDone = vi.fn()
  const { rerender } = render(<Row onDone={onDone} />)
  const li = screen.getByText('Задача').closest('li')!
  expect(li).not.toHaveAttribute('hidden')
  drag(screen.getByText('Задача'), [[0, 0], [20, 0], [200, 0]])
  await waitFor(() => expect(onDone).toHaveBeenCalledOnce(), { timeout: 3000 })
  // улетела — выпадает из потока сразу (без анимации высоты), соседи подтягиваются своим layout
  expect(li).toHaveAttribute('hidden')
  rerender(<Row onDone={onDone} resetKey={2} />)
  expect(li).not.toHaveAttribute('hidden')
})

test('custom_labels_and_icons_on_underlays', () => {
  render(
    <ul>
      <SwipeRow
        onDone={vi.fn()}
        onSnooze={vi.fn()}
        doneLabel="Одобрить"
        snoozeLabel="Отклонить"
        doneIcon={<svg data-testid="done-icon" />}
        snoozeIcon={<svg data-testid="snooze-icon" />}
      >
        Задача
      </SwipeRow>
    </ul>,
  )
  expect(screen.getByText('Одобрить').closest('[aria-hidden="true"]')).not.toBeNull()
  expect(screen.getByText('Отклонить').closest('[aria-hidden="true"]')).not.toBeNull()
  expect(screen.queryByText('Сделано')).toBeNull()
  expect(screen.queryByText('До вечера')).toBeNull()
  expect(screen.getByTestId('done-icon')).toBeInTheDocument()
  expect(screen.getByTestId('snooze-icon')).toBeInTheDocument()
})

test('snooze_flies_left_then_snoozes_when_snooze_flies', async () => {
  const onDone = vi.fn(); const onSnooze = vi.fn()
  render(<ul><SwipeRow onDone={onDone} onSnooze={onSnooze} snoozeFlies>Задача</SwipeRow></ul>)
  drag(screen.getByText('Задача'), [[200, 100], [190, 100], [60, 100]])
  // onSnooze — только после вылета влево
  expect(onSnooze).not.toHaveBeenCalled()
  await waitFor(() => expect(onSnooze).toHaveBeenCalledOnce(), { timeout: 3000 })
  expect(screen.getByText('Задача').closest('li')).toHaveAttribute('data-gone', 'true')
  expect(onDone).not.toHaveBeenCalled()
})
