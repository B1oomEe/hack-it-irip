import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import type { Mock } from 'vitest'
import { renderUi } from '../test/utils'
import { useDeferredAction } from './defer'
import type { DeferredAction } from './defer'

/** Список заметок: «Удалить» прячет строку и откладывает запрос; шпионы — на каждую. */
function Notes({ spies, keepalive = true }: { spies: Spies; keepalive?: boolean }) {
  const defer = useDeferredAction()
  const [hidden, setHidden] = useState<string[]>([])
  const remove = (id: string) => {
    const a: DeferredAction = {
      key: `note:${id}`,
      text: 'Заметка удалена',
      hide: () => setHidden((h) => [...h, id]),
      restore: () => {
        spies.restore(id)
        setHidden((h) => h.filter((x) => x !== id))
      },
      commit: () => spies.commit(id),
      commitKeepalive: keepalive ? () => spies.keepalive(id) : undefined,
    }
    defer(a)
  }
  return (
    <ul>
      {['a', 'b']
        .filter((id) => !hidden.includes(id))
        .map((id) => (
          <li key={id}>
            Заметка {id}
            <button type="button" onClick={() => remove(id)}>
              Удалить {id}
            </button>
          </li>
        ))}
    </ul>
  )
}

type Spy = Mock<(id: string) => void>
type Spies = { commit: Spy; keepalive: Spy; restore: Spy }
const spies = (): Spies => ({ commit: vi.fn(), keepalive: vi.fn(), restore: vi.fn() })

/** Экран можно убрать — как уход с маршрута. */
function Screen({ s, keepalive }: { s: Spies; keepalive?: boolean }) {
  const [shown, setShown] = useState(true)
  return (
    <>
      <button type="button" onClick={() => setShown(false)}>
        Уйти
      </button>
      {shown && <Notes spies={s} keepalive={keepalive} />}
    </>
  )
}

function setHidden(hidden: boolean) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') })
  document.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }))
afterEach(() => {
  vi.useRealTimers()
  // jsdom: вернуть «видимо»
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
})

const toastText = () => screen.getByRole('status').textContent ?? ''

test('deferred_fires_once_on_timeout', async () => {
  const s = spies()
  renderUi(<Screen s={s} />)
  const del = screen.getByRole('button', { name: 'Удалить a' })
  // двойной тап в один кадр — одно действие
  act(() => {
    del.click()
    del.click()
  })
  // строка ушла сразу, запроса ещё нет
  expect(screen.queryByText('Заметка a')).toBeNull()
  expect(toastText()).toContain('Заметка удалена')
  expect(s.commit).not.toHaveBeenCalled()
  act(() => vi.advanceTimersByTime(4900))
  expect(s.commit).not.toHaveBeenCalled()
  act(() => vi.advanceTimersByTime(200))
  expect(s.commit).toHaveBeenCalledOnce()
  expect(s.commit).toHaveBeenCalledWith('a')
  expect(toastText()).toBe('')
  // ушёл и экран — второй раз не шлём
  await userEvent.click(screen.getByRole('button', { name: 'Уйти' }))
  setHidden(true)
  expect(s.commit).toHaveBeenCalledOnce()
  expect(s.keepalive).not.toHaveBeenCalled()
})

test('deferred_fires_on_unmount', async () => {
  const s = spies()
  renderUi(<Screen s={s} />)
  await userEvent.click(screen.getByRole('button', { name: 'Удалить a' }))
  await userEvent.click(screen.getByRole('button', { name: 'Уйти' }))
  expect(s.commit).toHaveBeenCalledOnce()
  act(() => vi.advanceTimersByTime(6000))
  expect(s.commit).toHaveBeenCalledOnce()
  expect(s.restore).not.toHaveBeenCalled()
})

test('deferred_unmount_dismisses_toast', async () => {
  const s = spies()
  renderUi(<Screen s={s} />)
  await userEvent.click(screen.getByRole('button', { name: 'Удалить a' }))
  expect(screen.getByRole('button', { name: 'Вернуть' })).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Уйти' }))
  // запрос ушёл — «Вернуть» над ним не висит
  expect(screen.queryByRole('button', { name: 'Вернуть' })).toBeNull()
  expect(toastText()).toBe('')
})

test('deferred_fires_keepalive_on_hidden', async () => {
  const s = spies()
  renderUi(<Screen s={s} />)
  await userEvent.click(screen.getByRole('button', { name: 'Удалить a' }))
  act(() => setHidden(true))
  expect(s.keepalive).toHaveBeenCalledOnce()
  expect(s.keepalive).toHaveBeenCalledWith('a')
  expect(s.commit).not.toHaveBeenCalled()
  // вернулись, тост истёк бы, экран ушёл — больше ничего
  act(() => setHidden(false))
  act(() => vi.advanceTimersByTime(6000))
  await userEvent.click(screen.getByRole('button', { name: 'Уйти' }))
  expect(s.keepalive).toHaveBeenCalledOnce()
  expect(s.commit).not.toHaveBeenCalled()
})

test('deferred_hidden_without_keepalive_uses_commit', async () => {
  const s = spies()
  renderUi(<Screen s={s} keepalive={false} />)
  await userEvent.click(screen.getByRole('button', { name: 'Удалить a' }))
  act(() => setHidden(true))
  expect(s.commit).toHaveBeenCalledOnce()
})

test('deferred_hidden_dismisses_toast', async () => {
  const s = spies()
  renderUi(<Screen s={s} />)
  await userEvent.click(screen.getByRole('button', { name: 'Удалить a' }))
  act(() => setHidden(true))
  expect(screen.queryByRole('button', { name: 'Вернуть' })).toBeNull()
  expect(toastText()).toBe('')
})

test('deferred_undo_sends_nothing', async () => {
  const s = spies()
  renderUi(<Screen s={s} />)
  await userEvent.click(screen.getByRole('button', { name: 'Удалить a' }))
  await userEvent.click(screen.getByRole('button', { name: 'Вернуть' }))
  expect(s.restore).toHaveBeenCalledOnce()
  expect(screen.getByText('Заметка a')).toBeInTheDocument()
  act(() => vi.advanceTimersByTime(6000))
  act(() => setHidden(true))
  await userEvent.click(screen.getByRole('button', { name: 'Уйти' }))
  expect(s.commit).not.toHaveBeenCalled()
  expect(s.keepalive).not.toHaveBeenCalled()
})

test('deferred_new_action_commits_previous', async () => {
  const s = spies()
  renderUi(<Screen s={s} />)
  await userEvent.click(screen.getByRole('button', { name: 'Удалить a' }))
  await userEvent.click(screen.getByRole('button', { name: 'Удалить b' }))
  // первое ушло сразу, второе ждёт своего тоста
  expect(s.commit).toHaveBeenCalledOnce()
  expect(s.commit).toHaveBeenCalledWith('a')
  expect(screen.getAllByRole('button', { name: 'Вернуть' })).toHaveLength(1)
  // «Вернуть» теперь — про второе
  await userEvent.click(screen.getByRole('button', { name: 'Вернуть' }))
  expect(s.restore).toHaveBeenCalledWith('b')
  expect(screen.getByText('Заметка b')).toBeInTheDocument()
  expect(screen.queryByText('Заметка a')).toBeNull()
  act(() => vi.advanceTimersByTime(6000))
  expect(s.commit).toHaveBeenCalledOnce()
})
