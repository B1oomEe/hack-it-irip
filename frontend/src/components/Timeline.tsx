import type { components } from '../api/schema'
import { formatMskLocal, mskLocalMoment } from '../lib/format'

type Point = components['schemas']['TimelinePoint']

const TODAY = 'сегодня'

/** Полоса показывается от этой ширины контейнера (`@min-[18rem]`): места проверяем по худшему случаю. */
const W_MIN = 288
/** Средняя ширина знака подписи (text-xs, Onest), px. */
const CH = 6.9
/** Точки ближе этого (доля полосы) сливаются в одну. */
const DOT_GAP = 0.04
/** Зазор между подписями в одном ряду, px. */
const LABEL_GAP = 4
const MAX_INLINE = 5

type Box = { x: number; w: number }

/** Ширина подписи: по самому длинному слову (или дате), в пределах 44–104px; текст переносится по словам. */
const labelPx = (...texts: string[]) =>
  Math.min(104, Math.max(44, Math.ceil(Math.max(...texts.flatMap((t) => t.split(/\s+/)).map((w) => w.length)) * CH) + 4))

/** Подписи ряда не наезжают друг на друга. Подпись сдвинута на свою долю ширины (place),
 *  её левый край — x·(W − w); с ростом W зазоры только растут, поэтому хватает проверки при W_MIN. */
const rowFits = (boxes: Box[]) => {
  const row = [...boxes].sort((a, b) => a.x - b.x)
  return row.every((b, i) => {
    if (i === 0) return true
    const prev = row[i - 1]
    return b.x * (W_MIN - b.w) - (prev.x * (W_MIN - prev.w) + prev.w) >= LABEL_GAP
  })
}

const pct = (v: number) => `${(v * 100).toFixed(2)}%`
/** Ставит элемент на долю v ширины и сдвигает его на ту же долю своей ширины — край не вылезает. */
const place = (v: number) => ({ left: pct(v), transform: `translateX(-${pct(v)})` })

/**
 * Таймлайн ключевых дат: горизонтальная полоса с точками по времени и меткой «сегодня»;
 * подписи точек по очереди снизу и сверху полосы, чтобы соседям хватало места.
 * Не влезает (много точек, тесно или узкий контейнер) — столбик. Размещение статичное,
 * ничего не анимируется.
 */
export default function Timeline({ points, now }: { points: Point[]; now: Date }) {
  if (points.length === 0) return null
  const items = points
    .map((p) => ({ ...p, t: mskLocalMoment(p.at, p.kind === 'start' || p.kind === 'stage').getTime() }))
    .sort((a, b) => a.t - b.t)
  const nowT = now.getTime()
  const lo = Math.min(nowT, items[0].t)
  const hi = Math.max(nowT, items[items.length - 1].t)
  const at = (t: number) => (hi === lo ? 0 : (t - lo) / (hi - lo))
  const xs = items.map((i) => at(i.t))
  const ws = items.map((p) => labelPx(p.label, formatMskLocal(p.at.slice(0, 10))))
  const today = at(nowT)
  const todayW = labelPx(TODAY)
  // чётные точки подписаны снизу, нечётные — сверху, «сегодня» — тоже сверху
  const boxes = items.map((_, i) => ({ x: xs[i], w: ws[i] }))
  const below = boxes.filter((_, i) => i % 2 === 0)
  const above = [{ x: today, w: todayW }, ...boxes.filter((_, i) => i % 2 === 1)]
  const roomy =
    items.length <= MAX_INLINE &&
    xs.every((x, i) => i === 0 || x - xs[i - 1] >= DOT_GAP) &&
    rowFits(below) &&
    rowFits(above)
  const firstFuture = items.findIndex((i) => i.t >= nowT)

  const column = (
    <ol className="m-0 grid list-none gap-1.5 p-0 text-sm">
      {items.map((p, i) => (
        <li key={`${p.at}-${p.label}`} className="contents">
          {i === firstFuture && <TodayRow />}
          <div className="grid grid-cols-[6.5rem_1fr] gap-3">
            <span data-num className={`whitespace-nowrap ${p.t < nowT ? 'text-muted' : 'font-medium text-ink'}`}>
              {formatMskLocal(p.at)}
            </span>
            <span className={p.t < nowT ? 'text-muted' : 'text-ink-2'}>{p.label}</span>
          </div>
        </li>
      ))}
      {firstFuture === -1 && (
        <li className="contents">
          <TodayRow />
        </li>
      )}
    </ol>
  )

  if (!roomy) return column

  return (
    <div className="@container">
      {/* полоса — для глаз; вспомогательным технологиям — столбик по порядку дат */}
      <div aria-hidden="true" className="hidden @min-[18rem]:block">
        <div className={`relative mb-1.5 ${items.length > 1 ? 'h-12' : 'h-5'}`}>
          <span className="absolute bottom-0 text-xs font-medium whitespace-nowrap text-ink" style={place(today)}>
            {TODAY}
          </span>
          {items.map((p, i) =>
            i % 2 === 1 ? <Label key={`${p.at}-${p.label}`} p={p} x={xs[i]} w={ws[i]} past={p.t < nowT} up /> : null,
          )}
        </div>
        <div className="relative h-3">
          <span className="absolute inset-x-0 top-1/2 h-0.5 -translate-y-1/2 rounded-full bg-rule" />
          <span className="absolute -top-1 -bottom-1 w-0.5 -translate-x-1/2 rounded-full bg-ink" style={{ left: pct(today) }} />
          {items.map((p, i) => (
            <span
              key={`${p.at}-${p.label}`}
              className={`absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-surface ${
                p.t < nowT ? 'bg-muted' : 'bg-ink'
              }`}
              style={{ left: pct(xs[i]) }}
            />
          ))}
        </div>
        <div className="relative mt-1.5 h-12">
          {items.map((p, i) =>
            i % 2 === 0 ? <Label key={`${p.at}-${p.label}`} p={p} x={xs[i]} w={ws[i]} past={p.t < nowT} /> : null,
          )}
        </div>
      </div>
      <div className="@min-[18rem]:sr-only">{column}</div>
    </div>
  )
}

function Label({ p, x, w, past, up = false }: { p: Point; x: number; w: number; past: boolean; up?: boolean }) {
  return (
    <span
      className={`absolute block text-xs leading-tight ${up ? 'bottom-0' : 'top-0'} ${x < 0.15 ? 'text-left' : x > 0.85 ? 'text-right' : 'text-center'}`}
      style={{ ...place(x), width: `${w}px` }}
    >
      <span className={`line-clamp-2 font-medium ${past ? 'text-muted' : 'text-ink-2'}`}>{p.label}</span>
      {/* время — в строке регистрации и в столбике; на полосе только день */}
      <span data-num className="block text-muted">
        {formatMskLocal(p.at.slice(0, 10))}
      </span>
    </span>
  )
}

function TodayRow() {
  return (
    <div className="flex items-center gap-2 text-xs font-medium text-ink">
      <span className="w-[6.5rem]">{TODAY}</span>
      <span aria-hidden="true" className="h-0.5 flex-1 rounded-full bg-ink" />
    </div>
  )
}
