import { animate, m, useMotionValue, useReducedMotion, useTransform } from 'motion/react'
import type { AnimationPlaybackControls } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import type { PointerEvent, ReactNode } from 'react'
import { haptic } from '../lib/haptics'
import { lockAxis, resolveSwipe, rubber, SWIPE_THRESHOLD } from '../lib/swipe'
import { IconCheck, IconMoon } from './icons'

const FLY = { type: 'spring', stiffness: 300, damping: 22 } as const
const BACK = { type: 'spring', stiffness: 600, damping: 22 } as const
const BUMP = { type: 'spring', stiffness: 600, damping: 15 } as const

type Props = {
  onDone: () => void
  onSnooze?: () => void
  disabled?: boolean
  /** Смена значения возвращает строку на место (например, мутация «Сделано» не прошла). */
  resetKey?: unknown
  /** Подписи и иконки подложек; по умолчанию — «Сделано» и «До вечера». */
  doneLabel?: string
  snoozeLabel?: string
  doneIcon?: ReactNode
  snoozeIcon?: ReactNode
  /** Свайп влево тоже уносит карточку (за левый край), onSnooze — после вылета. */
  snoozeFlies?: boolean
  children: ReactNode
}

type Gesture = {
  id: number
  sx: number
  sy: number
  base: number
  width: number
  axis: 'x' | 'y' | null
  dx: number
}

/**
 * Строка списка со свайпом: вправо — «Сделано», влево — «До вечера» (подписи меняются пропсами).
 * Жест на pointer-событиях, а не на drag="x" у motion: ось решает lockAxis
 * (вертикаль бросаем целиком и отдаём скроллу), позицию — rubber, а drag
 * у motion не умеет ни то, ни другое в точности.
 */
export default function SwipeRow({
  onDone,
  onSnooze,
  disabled,
  resetKey,
  doneLabel = 'Сделано',
  snoozeLabel = 'До вечера',
  doneIcon = <IconCheck width={22} height={22} />,
  snoozeIcon = <IconMoon width={22} height={22} />,
  snoozeFlies = false,
  children,
}: Props) {
  const reduced = useReducedMotion()
  const row = useRef<HTMLLIElement>(null)
  const x = useMotionValue(0)
  const width = useRef(1)
  const g = useRef<Gesture | null>(null)
  const anim = useRef<AnimationPlaybackControls | null>(null)
  const run = useRef(0)
  const swiped = useRef(false)
  // карточка уже улетает — новый жест её не перехватывает
  const leaving = useRef(false)
  const [armed, setArmedState] = useState(false)
  // ref — для логики между кадрами (pointermove приходят чаще рендеров), state — для «подскока» иконки
  const armedNow = useRef(false)
  const setArmed = (v: boolean) => {
    armedNow.current = v
    setArmedState(v)
  }
  const [gone, setGone] = useState(false)

  const reveal = (v: number) => Math.min(1, Math.abs(v) / (SWIPE_THRESHOLD * width.current))
  const doneOpacity = useTransform(x, (v) => (v > 0 ? reveal(v) : 0))
  const snoozeOpacity = useTransform(x, (v) => (v < 0 ? reveal(v) : 0))

  const stop = () => {
    run.current++
    anim.current?.stop()
    anim.current = null
  }

  /** Переезд к to: пружиной или, при reduced motion, сразу. then — после прибытия. */
  const moveTo = (to: number, spring: typeof FLY | typeof BACK, then?: () => void) => {
    stop()
    const id = ++run.current
    if (reduced) {
      x.set(to)
      then?.()
      return
    }
    const controls = animate(x, to, spring)
    anim.current = controls
    controls.then(() => {
      // строку успели сбросить или размонтировать — колбэк уже не наш
      if (id !== run.current) return
      anim.current = null
      then?.()
    })
  }

  // строка вернулась (resetKey сменился) — на место и видимой
  const [seenKey, setSeenKey] = useState(resetKey)
  if (seenKey !== resetKey) {
    setSeenKey(resetKey)
    setGone(false)
    setArmedState(false)
  }
  useEffect(() => {
    stop()
    leaving.current = false
    swiped.current = false
    armedNow.current = false
    x.set(0)
    // stop читает только ref
  }, [resetKey, x])

  useEffect(
    () => () => {
      run.current++
      anim.current?.stop()
    },
    [],
  )

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    // флаг прошлого свайпа сбрасываем до любых проверок, иначе он съест следующий честный клик
    swiped.current = false
    if (disabled || leaving.current || !e.isPrimary || e.button !== 0) return
    stop()
    width.current = row.current?.getBoundingClientRect().width || 1
    g.current = { id: e.pointerId, sx: e.clientX, sy: e.clientY, base: x.get(), width: width.current, axis: null, dx: 0 }
  }

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const s = g.current
    if (!s || s.id !== e.pointerId || s.axis === 'y') return
    if (s.axis === null) {
      s.axis = lockAxis(e.clientX - s.sx, e.clientY - s.sy)
      if (s.axis !== 'x') return
      swiped.current = true
      try {
        e.currentTarget.setPointerCapture(e.pointerId)
      } catch {
        /* нет активного указателя (или jsdom) — ведём без захвата */
      }
    }
    let dx = s.base + e.clientX - s.sx
    if (!onSnooze) dx = Math.max(0, dx)
    s.dx = dx
    x.set(rubber(dx, s.width))
    const next = resolveSwipe(dx, s.width) !== null
    if (next !== armedNow.current) {
      haptic.tick()
      setArmed(next)
    }
  }

  const finish = (e: PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const s = g.current
    if (!s || s.id !== e.pointerId) return
    g.current = null
    setArmed(false)
    if (s.axis !== 'x') {
      if (x.get() !== 0) moveTo(0, BACK)
      return
    }
    const action = cancelled ? null : resolveSwipe(s.dx, s.width)
    const flyOut = (to: number, then: () => void) => {
      setArmed(true)
      leaving.current = true
      moveTo(to, FLY, () => {
        setGone(true)
        then()
      })
    }
    if (action === 'done') {
      flyOut(1.1 * s.width, onDone)
    } else if (action === 'snooze' && snoozeFlies && onSnooze) {
      flyOut(-1.1 * s.width, onSnooze)
    } else if (action === 'snooze') {
      moveTo(0, BACK)
      onSnooze?.()
    } else {
      moveTo(0, BACK)
    }
  }

  const bump = { scale: armed && !reduced ? 1.25 : 1 }

  return (
    <m.li
      ref={row}
      // соседи подтягиваются сдвигом (transform), без анимации высоты; при reduced motion — сразу
      layout={reduced ? false : 'position'}
      data-gone={gone || undefined}
      // улетевшая строка до обновления списка: выпадает из потока, не ловит касания
      // и не видна вспомогательным технологиям
      hidden={gone}
      inert={gone}
      aria-hidden={gone || undefined}
      className={`relative touch-pan-y overflow-hidden rounded-(--radius-card) transition-opacity duration-(--dur-short) ${gone ? 'pointer-events-none opacity-0' : ''}`}
    >
      <div aria-hidden="true">
        <m.div
          style={{ opacity: doneOpacity }}
          className="absolute inset-0 flex items-center justify-start gap-2 bg-accent px-5 font-medium text-accent-ink"
        >
          <m.span animate={bump} transition={BUMP} className="inline-flex">
            {doneIcon}
          </m.span>
          {doneLabel}
        </m.div>
        {onSnooze && (
          <m.div
            style={{ opacity: snoozeOpacity }}
            className="absolute inset-0 flex items-center justify-end gap-2 bg-ink-fill px-5 font-medium text-bg [[data-scheme=dark]_&]:text-ink"
          >
            {snoozeLabel}
            <m.span animate={bump} transition={BUMP} className="inline-flex">
              {snoozeIcon}
            </m.span>
          </m.div>
        )}
      </div>
      <m.div
        style={{ x }}
        className="relative touch-pan-y select-none"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => finish(e, false)}
        onPointerCancel={(e) => finish(e, true)}
        onClickCapture={(e) => {
          // клик после свайпа не должен нажимать чекбокс или кнопку внутри карточки;
          // клик с клавиатуры (detail 0) пропускаем всегда
          if (!swiped.current || e.detail === 0) return
          swiped.current = false
          e.preventDefault()
          e.stopPropagation()
        }}
      >
        {children}
      </m.div>
    </m.li>
  )
}
