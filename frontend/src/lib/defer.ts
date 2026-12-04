import { useCallback, useEffect, useRef } from 'react'
import { TOAST_MS, useToast } from './toast'

/**
 * Отложенное действие с «Вернуть» (спека §1.13): удалить заметку, ссылку, свой ивент,
 * отменить приглашение. Интерфейс меняется сразу, запрос уходит потом.
 */
export type DeferredAction = {
  /** Что именно: повтор с тем же ключом, пока первое ждёт, — тот же жест (двойной тап). */
  key: string
  /** Текст тоста: «Заметка удалена». */
  text: string
  /** Убрать из интерфейса — сразу. */
  hide: () => void
  /** «Вернуть»: поставить на место; запроса нет. */
  restore: () => void
  /** Запрос: тост истёк, пришло следующее действие или экран ушёл. */
  commit: () => void
  /** Мини-апп свернули: запрос, который переживёт закрытие (`fetchKeepalive`); нет — `commit`. */
  commitKeepalive?: () => void
}

type Pending = { action: DeferredAction; dismiss: () => void; settled: boolean }

/**
 * `defer(action)`: `hide()` сразу и тост «Вернуть» на 5 с. Ровно один исход на действие:
 * `restore()` по «Вернуть» — или один `commit` (по таймауту, при новом `defer`, при уходе
 * с экрана), при `visibilitychange: hidden` — `commitKeepalive ?? commit`. Коммит не по
 * таймауту снимает тост: «Вернуть» не висит над запросом, который уже ушёл.
 */
export function useDeferredAction(): (action: DeferredAction) => void {
  const toast = useToast()
  const pending = useRef<Pending | null>(null)

  const settle = useCallback((p: Pending, how: 'commit' | 'keepalive' | 'restore') => {
    if (p.settled) return
    p.settled = true
    if (pending.current === p) pending.current = null
    if (how === 'restore') p.action.restore()
    else if (how === 'keepalive') (p.action.commitKeepalive ?? p.action.commit)()
    else p.action.commit()
  }, [])

  /** Коммит не по таймауту: сначала снять тост, потом запрос. */
  const flush = useCallback(
    (how: 'commit' | 'keepalive') => {
      const p = pending.current
      if (!p) return
      p.dismiss()
      settle(p, how)
    },
    [settle],
  )

  const defer = useCallback(
    (action: DeferredAction) => {
      const prev = pending.current
      if (prev && prev.action.key === action.key) return
      flush('commit')
      const p: Pending = { action, dismiss: () => {}, settled: false }
      pending.current = p
      action.hide()
      p.dismiss = toast.show({
        kind: 'undo',
        text: action.text,
        durationMs: TOAST_MS.undo,
        onUndo: () => settle(p, 'restore'),
        onTimeout: () => settle(p, 'commit'),
      })
    },
    [toast, flush, settle],
  )

  // ушли с экрана — запрос в силе
  useEffect(() => () => flush('commit'), [flush])

  // свернули или закрывают мини-апп — отправляем сразу, с keepalive
  useEffect(() => {
    const onHide = () => flush('keepalive')
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') onHide()
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', onHide)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', onHide)
    }
  }, [flush])

  return defer
}
