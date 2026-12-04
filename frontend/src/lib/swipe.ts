/** Доля ширины строки, за которой свайп срабатывает. */
export const SWIPE_THRESHOLD = 0.38
/** Сколько пикселей ждём, прежде чем решить, куда тянут — вбок или вдоль списка. */
export const AXIS_LOCK_PX = 8
/** Сопротивление за порогом: палец уходит на 1, карточка — на 0.35. */
const RUBBER = 0.35

export type SwipeAxis = 'x' | 'y'
export type SwipeAction = 'done' | 'snooze'

export function lockAxis(dx: number, dy: number): SwipeAxis | null {
  const ax = Math.abs(dx)
  const ay = Math.abs(dy)
  if (Math.max(ax, ay) < AXIS_LOCK_PX) return null
  return ax > ay ? 'x' : 'y'
}

export function resolveSwipe(dx: number, width: number): SwipeAction | null {
  const t = SWIPE_THRESHOLD * width
  if (dx >= t) return 'done'
  if (dx <= -t) return 'snooze'
  return null
}

export function rubber(dx: number, width: number): number {
  const t = SWIPE_THRESHOLD * width
  const a = Math.abs(dx)
  if (a <= t) return dx
  return Math.sign(dx) * (t + (a - t) * RUBBER)
}
