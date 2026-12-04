/** Точки остановки шторки — доли высоты вьюпорта: открыта (90%) и во всю высоту. */
export const SHEET_OPEN = 0.9
export const SHEET_FULL = 1
/** Ниже точки «открыта» на эту долю высоты шторки (в ней) — закрыть. */
export const SHEET_CLOSE_FRACTION = 0.25
/** Скорость броска, px/s, после которой шторка переходит дальше, не глядя на позицию. */
export const SHEET_FLICK = 600

export type Detent = 'open' | 'full'

/** Сдвиг панели (translateY) для точки остановки: полная — 0, открыта — 10% вьюпорта. */
export function detentY(d: Detent | 'closed', vh: number): number {
  if (d === 'full') return vh * (1 - SHEET_FULL)
  if (d === 'open') return vh * (1 - SHEET_OPEN)
  return vh
}

/**
 * Куда встать после отпускания.
 * y — текущий сдвиг панели, v — скорость пальца (px/s, плюс — вниз), from — точка, с которой тянули.
 */
export function resolveSheetRelease(y: number, v: number, vh: number, from: Detent): Detent | 'closed' {
  const open = detentY('open', vh)
  if (y > open + SHEET_CLOSE_FRACTION * SHEET_OPEN * vh) return 'closed'
  if (v > SHEET_FLICK) return from === 'open' || y >= open ? 'closed' : 'open'
  if (v < -SHEET_FLICK) return 'full'
  return y < open / 2 ? 'full' : 'open'
}

/** Скорость по последним точкам жеста (окно 100 мс), px/s. */
export function releaseVelocity(samples: { t: number; y: number }[]): number {
  const last = samples.at(-1)
  if (!last) return 0
  const first = samples.find((s) => last.t - s.t <= 100) ?? last
  const dt = last.t - first.t
  return dt > 0 ? ((last.y - first.y) / dt) * 1000 : 0
}

/**
 * Шторка по высоте содержимого (`size="auto"`) и во всю высоту (`full`): одна точка (y = 0).
 * Закрыть — ниже четверти высоты панели h или броском вниз; иначе вернуться.
 */
export function resolveAutoRelease(y: number, v: number, h: number): 'open' | 'closed' {
  if (v > SHEET_FLICK) return 'closed'
  if (v < -SHEET_FLICK) return 'open'
  return y > SHEET_CLOSE_FRACTION * h ? 'closed' : 'open'
}
