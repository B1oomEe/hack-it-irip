import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { renderUi } from '../test/utils'
import { useToast } from './feedback'
import type { ToastInput } from './feedback'
import Sheet from './Sheet'
import UndoToast from './UndoToast'

vi.mock('../lib/haptics', () => ({ haptic: { undo: vi.fn(), tap: vi.fn(), settle: vi.fn() } }))
import { haptic } from '../lib/haptics'

afterEach(() => vi.useRealTimers())

test('undo_toast_undo_and_autoclose', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const onUndo = vi.fn(); const onClose = vi.fn()
  render(<UndoToast message="Сделано" onUndo={onUndo} onClose={onClose} />)
  await userEvent.click(screen.getByRole('button', { name: 'Вернуть' }))
  expect(onUndo).toHaveBeenCalledOnce()
  onClose.mockClear()
  render(<UndoToast message="Сделано" onUndo={onUndo} onClose={onClose} />)
  act(() => vi.advanceTimersByTime(4000))
  expect(onClose).toHaveBeenCalledOnce()
  vi.useRealTimers()
})

test('undo_toast_is_status_and_closes_once_on_race', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const onUndo = vi.fn(); const onClose = vi.fn()
  render(<UndoToast message="Сделано" onUndo={onUndo} onClose={onClose} timeoutMs={1000} />)
  expect(screen.getByRole('status')).toHaveTextContent('Сделано')
  await userEvent.click(screen.getByRole('button', { name: 'Вернуть' }))
  expect(haptic.undo).toHaveBeenCalled()
  // таймер после кнопки не закрывает тост второй раз
  act(() => vi.advanceTimersByTime(2000))
  expect(onClose).toHaveBeenCalledOnce()
})

test('undo_toast_timer_cleared_on_unmount', () => {
  vi.useFakeTimers()
  const onClose = vi.fn()
  const { unmount } = render(<UndoToast message="Сделано" onUndo={vi.fn()} onClose={onClose} />)
  unmount()
  act(() => vi.advanceTimersByTime(5000))
  expect(onClose).not.toHaveBeenCalled()
})

test('undo_toast_visible_without_motion_features', () => {
  // рендер без LazyMotion — как если бы фичи motion не загрузились
  render(<UndoToast message="Сделано" onUndo={vi.fn()} onClose={vi.fn()} />)
  expect(screen.getByRole('status')).toBeVisible()
  expect(screen.getByText('Сделано')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Вернуть' })).toBeVisible()
})

// --- ToastProvider: один тост за раз, постоянный live-регион ---

/** Кнопки показывают тосты; dismiss последнего — отдельной кнопкой. */
function Shower({ toasts }: { toasts: Record<string, ToastInput> }) {
  const toast = useToast()
  const [dismiss, setDismiss] = useState<() => void>(() => () => {})
  return (
    <>
      {Object.entries(toasts).map(([name, t]) => (
        <button key={name} type="button" onClick={() => setDismiss(() => toast.show(t))}>
          {name}
        </button>
      ))}
      <button type="button" onClick={() => dismiss()}>
        Снять
      </button>
    </>
  )
}

test('toast_replaces_previous_and_commits_it', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const first = { onUndo: vi.fn(), onTimeout: vi.fn() }
  const second = { onUndo: vi.fn(), onTimeout: vi.fn() }
  renderUi(
    <Shower
      toasts={{
        'Удалить заметку': { kind: 'undo', text: 'Заметка удалена', ...first },
        'Удалить ссылку': { kind: 'undo', text: 'Ссылка удалена', ...second },
      }}
    />,
  )
  // регион постоянный: есть и до первого тоста
  const region = screen.getByRole('status')
  expect(region).toBeEmptyDOMElement()
  await userEvent.click(screen.getByRole('button', { name: 'Удалить заметку' }))
  expect(region).toHaveTextContent('Заметка удалена')
  await userEvent.click(screen.getByRole('button', { name: 'Удалить ссылку' }))
  // заменённый «Вернуть» больше не отменить — его действие уходит сразу
  expect(first.onTimeout).toHaveBeenCalledOnce()
  expect(first.onUndo).not.toHaveBeenCalled()
  expect(screen.getAllByRole('status')).toHaveLength(1)
  expect(screen.getByRole('status')).toBe(region)
  expect(region).toHaveTextContent('Ссылка удалена')
  expect(within(region).getAllByRole('button', { name: 'Вернуть' })).toHaveLength(1)
  // у undo по умолчанию 5 с
  act(() => vi.advanceTimersByTime(4900))
  expect(second.onTimeout).not.toHaveBeenCalled()
  act(() => vi.advanceTimersByTime(200))
  expect(second.onTimeout).toHaveBeenCalledOnce()
  expect(region).toBeEmptyDOMElement()
  expect(first.onTimeout).toHaveBeenCalledOnce()
})

test('toast_undo_skips_timeout', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const t = { onUndo: vi.fn(), onTimeout: vi.fn() }
  renderUi(<Shower toasts={{ Удалить: { kind: 'undo', text: 'Ивент удалён', ...t } }} />)
  await userEvent.click(screen.getByRole('button', { name: 'Удалить' }))
  await userEvent.click(screen.getByRole('button', { name: 'Вернуть' }))
  expect(t.onUndo).toHaveBeenCalledOnce()
  expect(haptic.undo).toHaveBeenCalled()
  act(() => vi.advanceTimersByTime(6000))
  expect(t.onTimeout).not.toHaveBeenCalled()
  expect(screen.getByRole('status')).toBeEmptyDOMElement()
})

test('toast_kinds_durations_and_roles', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  renderUi(
    <Shower
      toasts={{
        Инфо: { kind: 'info', text: 'Скопировано' },
        Ошибка: { kind: 'error', text: 'Не получилось. Проверьте данные и попробуйте ещё раз.' },
        Долго: { kind: 'info', text: 'Статус: участвуем', durationMs: 10_000 },
      }}
    />,
  )
  await userEvent.click(screen.getByRole('button', { name: 'Инфо' }))
  expect(screen.getByRole('status')).toHaveTextContent('Скопировано')
  // у info нет «Вернуть»
  expect(screen.queryByRole('button', { name: 'Вернуть' })).toBeNull()
  act(() => vi.advanceTimersByTime(2600))
  expect(screen.queryByText('Скопировано')).toBeNull()

  await userEvent.click(screen.getByRole('button', { name: 'Ошибка' }))
  // ошибка — в отдельном регионе, как alert, со значком
  const alert = screen.getByRole('alert')
  expect(alert).toHaveTextContent('Не получилось. Проверьте данные и попробуйте ещё раз.')
  expect(alert.querySelector('svg')).not.toBeNull()
  expect(screen.getByRole('status')).toBeEmptyDOMElement()
  act(() => vi.advanceTimersByTime(3900))
  expect(screen.getByRole('alert')).toBeInTheDocument()
  act(() => vi.advanceTimersByTime(200))
  expect(screen.queryByRole('alert')).toBeNull()

  await userEvent.click(screen.getByRole('button', { name: 'Долго' }))
  act(() => vi.advanceTimersByTime(9000))
  expect(screen.getByRole('status')).toHaveTextContent('Статус: участвуем')
})

test('toast_dismiss_removes_without_timeout', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const t = { onUndo: vi.fn(), onTimeout: vi.fn() }
  renderUi(<Shower toasts={{ Удалить: { kind: 'undo', text: 'Приглашение отменено', ...t } }} />)
  await userEvent.click(screen.getByRole('button', { name: 'Удалить' }))
  await userEvent.click(screen.getByRole('button', { name: 'Снять' }))
  expect(screen.getByRole('status')).toBeEmptyDOMElement()
  act(() => vi.advanceTimersByTime(6000))
  expect(t.onTimeout).not.toHaveBeenCalled()
  expect(t.onUndo).not.toHaveBeenCalled()
})

function ToastOverSheet() {
  const toast = useToast()
  return (
    <Sheet label="Участие" onClose={() => {}}>
      <button type="button" onClick={() => toast.show({ kind: 'undo', text: 'Заметка удалена' })}>
        Удалить
      </button>
    </Sheet>
  )
}

test('toast_above_sheet', async () => {
  renderUi(<ToastOverSheet />)
  const dlg = await screen.findByRole('dialog', { name: 'Участие' })
  await userEvent.click(within(dlg).getByRole('button', { name: 'Удалить' }))
  const region = screen.getByRole('status')
  // тост — не внутри шторки и выше её слоя (z-40 над z-30), над таббаром и safe-area
  expect(dlg.contains(region)).toBe(false)
  const layer = region.closest('[data-toast-layer]') as HTMLElement
  expect(layer).toHaveClass('fixed', 'z-40')
  expect(dlg.closest('.fixed')).toHaveClass('z-30')
  expect(layer.style.bottom).toContain('var(--app-bottom)')
  expect(within(region).getByRole('button', { name: 'Вернуть' })).toBeVisible()
})

test('toast_lifts_above_pinned_footer', async () => {
  // закреплённый футер (кнопка шторки или экрана) выше обычной точки тоста — тост встаёт над ним
  function WithFooter() {
    return (
      <>
        <div data-sheet-footer>
          <button type="button">Взять в команду</button>
        </div>
        <Shower toasts={{ Показать: { kind: 'info', text: 'Команда уже взяла этот хак' } }} />
      </>
    )
  }
  renderUi(<WithFooter />)
  const foot = document.querySelector('[data-sheet-footer]') as HTMLElement
  foot.getClientRects = () => [{}] as unknown as DOMRectList
  foot.getBoundingClientRect = () => ({ top: 700 }) as DOMRect
  const layer = screen.getByRole('status').closest('[data-toast-layer]') as HTMLElement
  expect(layer.style.bottom).toBe('calc(max(12px, var(--app-bottom)) + 72px)')
  await userEvent.click(screen.getByRole('button', { name: 'Показать' }))
  expect(layer.style.bottom).toBe(`max(calc(max(12px, var(--app-bottom)) + 72px), ${innerHeight - 700 + 8}px)`)
})
