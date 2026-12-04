import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { haptic, resetHapticsForTest } from '../lib/haptics'
import { renderUi } from '../test/utils'
import { ActionSheet, ConfirmSheet } from './sheets'

const LEAVE_TITLE = 'Покинуть команду?'
const LEAVE_TEXT =
  'Вы пропадёте из составов текущих хаков команды «Байтовые волки», ваши незакрытые дела по ним удалятся. История и медали останутся.'

beforeEach(() => resetHapticsForTest())
afterEach(() => vi.restoreAllMocks())

/** Хост с кнопкой-открывашкой: «смонтирован = открыт», onCancel закрывает. */
function ConfirmHost({
  pending = false,
  error,
  onConfirm = () => {},
  onCancel = () => {},
}: {
  pending?: boolean
  error?: unknown
  onConfirm?: () => void
  onCancel?: () => void
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Покинуть команду
      </button>
      <ConfirmSheet
        open={open}
        title={LEAVE_TITLE}
        text={LEAVE_TEXT}
        confirmLabel="Покинуть"
        pending={pending}
        error={error}
        onConfirm={onConfirm}
        onCancel={() => {
          onCancel()
          setOpen(false)
        }}
      />
    </>
  )
}

test('confirm_sheet_warns_haptic_on_open', async () => {
  const warn = vi.spyOn(haptic, 'warn')
  renderUi(<ConfirmHost />)
  expect(warn).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Покинуть команду' }))
  await screen.findByRole('alertdialog', { name: LEAVE_TITLE })
  expect(warn).toHaveBeenCalledOnce()
})

test('confirm_sheet_is_alertdialog_described_by_text', async () => {
  const onConfirm = vi.fn()
  renderUi(<ConfirmHost onConfirm={onConfirm} />)
  await userEvent.click(screen.getByRole('button', { name: 'Покинуть команду' }))
  const dlg = await screen.findByRole('alertdialog', { name: LEAVE_TITLE })
  expect(dlg).toHaveAttribute('aria-modal', 'true')
  expect(dlg).toHaveAccessibleDescription(LEAVE_TEXT)
  expect(within(dlg).getByRole('heading', { name: LEAVE_TITLE })).toBeInTheDocument()
  // глагол действия — primary lg, «Отмена» — tertiary lg; обе в закреплённом низу
  const footer = dlg.querySelector('[data-sheet-footer]') as HTMLElement
  const confirm = within(footer).getByRole('button', { name: 'Покинуть' })
  const cancel = within(footer).getByRole('button', { name: 'Отмена' })
  expect(confirm).toHaveClass('bg-action', 'min-h-13', 'w-full')
  expect(cancel).toHaveClass('bg-transparent', 'min-h-13', 'w-full')
  await userEvent.click(confirm)
  expect(onConfirm).toHaveBeenCalledOnce()
})

test('confirm_sheet_cancel_closes_with_animation', async () => {
  const onCancel = vi.fn()
  renderUi(<ConfirmHost onCancel={onCancel} />)
  await userEvent.click(screen.getByRole('button', { name: 'Покинуть команду' }))
  const dlg = await screen.findByRole('alertdialog', { name: LEAVE_TITLE })
  await userEvent.click(within(dlg).getByRole('button', { name: 'Отмена' }))
  // уезжает, потом onCancel размонтирует
  expect(onCancel).not.toHaveBeenCalled()
  await waitFor(() => expect(onCancel).toHaveBeenCalledOnce())
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
})

test('confirm_sheet_cannot_close_while_pending', async () => {
  const onCancel = vi.fn()
  renderUi(<ConfirmHost pending onCancel={onCancel} />)
  await userEvent.click(screen.getByRole('button', { name: 'Покинуть команду' }))
  const dlg = await screen.findByRole('alertdialog', { name: LEAVE_TITLE })
  const confirm = within(dlg).getByRole('button', { name: 'Покинуть' })
  expect(confirm).toHaveAttribute('aria-busy', 'true')
  expect(within(dlg).getByRole('button', { name: 'Отмена' })).toBeDisabled()
  await userEvent.keyboard('{Escape}')
  fireEvent.click(document.querySelector('[data-sheet-backdrop]')!)
  await new Promise((r) => setTimeout(r, 600))
  expect(onCancel).not.toHaveBeenCalled()
  expect(screen.getByRole('alertdialog', { name: LEAVE_TITLE })).toBeInTheDocument()
})

test('confirm_sheet_shows_error_above_buttons', async () => {
  renderUi(<ConfirmHost error={new Error('Нельзя')} />)
  await userEvent.click(screen.getByRole('button', { name: 'Покинуть команду' }))
  const dlg = await screen.findByRole('alertdialog', { name: LEAVE_TITLE })
  const footer = dlg.querySelector('[data-sheet-footer]') as HTMLElement
  expect(within(footer).getByRole('alert')).toBeInTheDocument()
})

function ActionHost({ actions }: { actions: Parameters<typeof ActionSheet>[0]['actions'] }) {
  const [open, setOpen] = useState(true)
  return <ActionSheet open={open} title="Аня" actions={actions} onClose={() => setOpen(false)} />
}

test('action_sheet_destructive_row_is_red_text', async () => {
  const make = vi.fn()
  const remove = vi.fn()
  renderUi(
    <ActionHost
      actions={[
        { label: 'Сделать капитаном', onSelect: make },
        { label: 'Убрать из команды', destructive: true, onSelect: remove },
      ]}
    />,
  )
  const dlg = await screen.findByRole('dialog', { name: 'Аня' })
  const rows = within(dlg).getAllByRole('button')
  // строки по порядку, последняя — «Отмена»
  expect(rows.map((b) => b.textContent)).toEqual(['Сделать капитаном', 'Убрать из команды', 'Отмена'])
  expect(rows[1]).toHaveClass('text-accent-text')
  expect(rows[0]).not.toHaveClass('text-accent-text')
  expect(rows[2]).not.toHaveClass('text-accent-text')
  await userEvent.click(rows[1])
  // шторка уезжает, потом — действие (оно может открыть следующую шторку)
  await waitFor(() => expect(remove).toHaveBeenCalledOnce())
  expect(make).not.toHaveBeenCalled()
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

test('action_sheet_cancel_selects_nothing', async () => {
  const pick = vi.fn()
  renderUi(<ActionHost actions={[{ label: 'Скопировать ссылку', onSelect: pick }]} />)
  const dlg = await screen.findByRole('dialog', { name: 'Аня' })
  await userEvent.click(within(dlg).getByRole('button', { name: 'Отмена' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(pick).not.toHaveBeenCalled()
})

test('action_sheet_item_without_haptic_skips_tap', async () => {
  const tap = vi.spyOn(haptic, 'tap')
  const snooze = vi.spyOn(haptic, 'snooze')
  renderUi(
    <ActionHost
      actions={[
        { label: 'Отложить до вечера', haptic: false, onSelect: () => haptic.snooze() },
        { label: 'Открыть участие', onSelect: () => {} },
      ]}
    />,
  )
  const dlg = await screen.findByRole('dialog', { name: 'Аня' })
  const press = (el: HTMLElement) => {
    fireEvent.pointerDown(el, { pointerId: 1, button: 0, clientX: 10, clientY: 10 })
    fireEvent.pointerUp(el, { pointerId: 1, button: 0, clientX: 10, clientY: 10 })
  }
  // обычный пункт — «tap» на касании
  press(within(dlg).getByRole('button', { name: 'Открыть участие' }))
  expect(tap).toHaveBeenCalledOnce()
  tap.mockClear()
  const snoozeRow = within(dlg).getByRole('button', { name: 'Отложить до вечера' })
  press(snoozeRow)
  fireEvent.click(snoozeRow)
  await waitFor(() => expect(snooze).toHaveBeenCalledOnce())
  expect(tap).not.toHaveBeenCalled()
})

/** «⋯» → «Убрать из команды» → подтверждение: как будет в TeamManage (Task 20). */
function MenuThenConfirm() {
  const [menu, setMenu] = useState(true)
  const [confirm, setConfirm] = useState(false)
  return (
    <>
      <ActionSheet
        open={menu}
        title="Аня"
        actions={[{ label: 'Убрать из команды', destructive: true, onSelect: () => setConfirm(true) }]}
        onClose={() => setMenu(false)}
      />
      <ConfirmSheet
        open={confirm}
        title="Убрать из команды?"
        text="Аня пропадёт из составов текущих хаков команды."
        confirmLabel="Убрать"
        onConfirm={() => {}}
        onCancel={() => setConfirm(false)}
      />
    </>
  )
}

test('confirm_after_action_sheet_draws_own_scrim', async () => {
  renderUi(<MenuThenConfirm />)
  const menu = await screen.findByRole('dialog', { name: 'Аня' })
  await userEvent.click(within(menu).getByRole('button', { name: 'Убрать из команды' }))
  await screen.findByRole('alertdialog', { name: 'Убрать из команды?' })
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Аня' })).toBeNull())
  // меню размонтировалось в том же коммите, где смонтировалось подтверждение: оно — нижняя
  // шторка и само затемняет экран
  expect(document.querySelectorAll('[data-sheet-backdrop]')).toHaveLength(1)
  expect(document.querySelectorAll('[data-sheet-backdrop].bg-scrim')).toHaveLength(1)
})
