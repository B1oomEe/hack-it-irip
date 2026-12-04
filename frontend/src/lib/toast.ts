import { createContext, useContext } from 'react'

/**
 * Тосты (спека §1.14): один за раз над таббаром, новый заменяет старый. Провайдер —
 * `ToastProvider` в `components/feedback.tsx`; здесь только контракт, чтобы `lib/defer.ts`
 * не зависел от компонентов.
 */
export type ToastKind = 'undo' | 'info' | 'error'

export type ToastInput = {
  kind: ToastKind
  text: string
  /** По умолчанию — `TOAST_MS[kind]`. */
  durationMs?: number
  /** «Вернуть» (только у `undo`). */
  onUndo?: () => void
  /** Тост ушёл не через «Вернуть»: истёк или его заменил следующий. Не зовётся при `dismiss()`. */
  onTimeout?: () => void
}

export type ToastApi = {
  /** Показывает тост; возвращает `dismiss` — снять его без `onTimeout` (если он ещё на экране). */
  show(t: ToastInput): () => void
}

export const TOAST_MS: Record<ToastKind, number> = { undo: 5000, info: 2500, error: 4000 }

/** Без провайдера отменить нечего: действие тоста сразу считается состоявшимся. */
const NO_TOAST: ToastApi = {
  show(t) {
    t.onTimeout?.()
    return () => {}
  },
}

export const ToastContext = createContext<ToastApi>(NO_TOAST)

export function useToast(): ToastApi {
  return useContext(ToastContext)
}
