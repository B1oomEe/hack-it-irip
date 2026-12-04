import { m, useReducedMotion } from 'motion/react'
import { useEffect, useLayoutEffect, useRef } from 'react'
import type { ReactNode } from 'react'
import { haptic } from '../lib/haptics'
import type { ToastKind } from '../lib/toast'
import { IconAlert } from './icons'

const SPRING = { type: 'spring', stiffness: 600, damping: 22 } as const

/** Над таббаром (его высота — max(12px, --app-bottom) + 56px + рамка) с зазором. */
const TOAST_BOTTOM = 'calc(max(12px, var(--app-bottom)) + 72px)'

/** Зазор между тостом и закреплённым футером под ним. */
const FOOTER_GAP = 8

/** Верх самого высокого видимого закреплённого футера (шторки или экрана), px от низа окна. */
function pinnedFooterLift(): number | null {
  const tops = Array.from(document.querySelectorAll<HTMLElement>('[data-sheet-footer], [data-screen-footer]'))
    .filter((el) => el.childElementCount > 0 && el.getClientRects().length > 0)
    .map((el) => el.getBoundingClientRect().top)
  return tops.length ? window.innerHeight - Math.min(...tops) + FOOTER_GAP : null
}

/**
 * Слой тоста: над таббаром и над шторками (`z-30`), нажатия — только по самому тосту.
 * `active` — тост показан: если внизу закреплённая кнопка (футер шторки или экрана) выше
 * обычной точки тоста, тост встаёт над ней и не закрывает её подпись.
 */
export function ToastLayer({ children, active = true }: { children: ReactNode; active?: boolean }) {
  const layer = useRef<HTMLDivElement>(null)
  // замер раскладки до отрисовки тоста; style.bottom в разметке постоянный — React его не перетрёт
  useLayoutEffect(() => {
    const el = layer.current
    if (!el) return
    const lift = active ? pinnedFooterLift() : null
    el.style.bottom = lift !== null ? `max(${TOAST_BOTTOM}, ${Math.ceil(lift)}px)` : TOAST_BOTTOM
  }, [active])
  return (
    <div ref={layer} data-toast-layer className="pointer-events-none fixed inset-x-0 z-40 px-4" style={{ bottom: TOAST_BOTTOM }}>
      {children}
    </div>
  )
}

type Props = {
  message: string
  onUndo?: () => void
  onClose: () => void
  timeoutMs?: number
  /** `undo` — текст и «Вернуть»; `info` — только текст; `error` — значок ошибки и текст. */
  kind?: ToastKind
  /** false — внутри `ToastProvider`: слой и live-регион держит провайдер, здесь только тост. */
  standalone?: boolean
}

/** Тост «Сделано · Вернуть» над таббаром; сам закрывается через timeoutMs. */
export default function UndoToast({ message, onUndo, onClose, timeoutMs = 4000, kind = 'undo', standalone = true }: Props) {
  const reduced = useReducedMotion()
  const closed = useRef(false)
  // колбэки родителя часто пересоздаются на каждом рендере — таймер от этого не перезапускаем
  const cb = useRef({ onUndo, onClose })
  useEffect(() => {
    cb.current = { onUndo, onClose }
  })

  const close = () => {
    if (closed.current) return
    closed.current = true
    cb.current.onClose()
  }

  useEffect(() => {
    const id = window.setTimeout(close, timeoutMs)
    return () => window.clearTimeout(id)
    // close читает только ref-ы, поэтому в зависимостях его нет
  }, [timeoutMs])

  const card = (
    // въезд — CSS: тост виден, даже если фичи motion не загрузились
    <div
      role={standalone ? (kind === 'error' ? 'alert' : 'status') : undefined}
      data-toast={kind}
      className={`pointer-events-auto mx-auto flex max-w-2xl items-center justify-between gap-3 rounded-(--radius-inner) border border-rule bg-surface pl-4 text-body text-ink shadow-(--shadow-lift) motion-safe:animate-rise-in motion-reduce:animate-fade-in ${
        kind === 'undo' ? 'py-2 pr-2' : 'min-h-13 py-3 pr-4'
      }`}
    >
      <span className="flex min-w-0 items-start gap-2.5">
        {kind === 'error' && (
          <span className="inline-flex shrink-0 text-accent-text">
            <IconAlert width={20} height={20} aria-hidden="true" />
          </span>
        )}
        <span className="min-w-0">{message}</span>
      </span>
      {kind === 'undo' && (
        <m.button
          type="button"
          whileTap={reduced ? undefined : { scale: 0.96 }}
          transition={SPRING}
          className="min-h-11 shrink-0 rounded-(--radius-inner) px-3 font-bold text-ink"
          onClick={() => {
            if (closed.current) return
            haptic.undo()
            cb.current.onUndo?.()
            close()
          }}
        >
          Вернуть
        </m.button>
      )}
    </div>
  )
  return standalone ? <ToastLayer>{card}</ToastLayer> : card
}
