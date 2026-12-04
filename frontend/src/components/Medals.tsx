import { useMemo } from 'react'
import { MEDAL_COLORS, PLACES, medalCounts, type MedalKey, type Place } from '../lib/medals'
import Object3D from './Object3D'

/**
 * Три металлические медали одной 3D-сценой (один WebGL-контекст) с постерами по колонкам;
 * медаль без наград приглушена. Под каждой — `×N`. Подписи для чтения с экрана — на колонках,
 * сам 3D-объект декоративный.
 */
export default function Medals({ counts }: { counts: Record<Place, number> }) {
  const [c1, c2, c3] = [counts[1], counts[2], counts[3]]
  // Стабильный объект: Object3D сравнивает scene поверхностно и шлёт сцене update только при смене чисел.
  const scene = useMemo(() => ({ counts: { 1: c1, 2: c2, 3: c3 } }), [c1, c2, c3])
  return (
    <div className="my-4">
      <Object3D kind="medals" className="h-[140px] w-full" scene={scene} dimmed={PLACES.map((p) => counts[p] === 0)} />
      <div className="grid grid-cols-3 text-center">
        {PLACES.map((p) => (
          <div key={p} role="img" aria-label={`Медали, ${p} место: ${counts[p]}`}>
            <span aria-hidden="true" data-num className={`text-headline ${counts[p] === 0 ? 'text-muted' : 'text-ink'}`}>
              ×{counts[p]}
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}

/**
 * Счётчик медалей в строке (Витрина, список команд): точка цвета металла и число — только у
 * ненулевых. Подпись для чтения вслух — все три места. Медалей нет — ничего не рисуется.
 */
export function MedalDots({ medals }: { medals: Partial<Record<MedalKey, number>> }) {
  const c = medalCounts(medals)
  if (PLACES.every((p) => c[p] === 0)) return null
  return (
    <span
      role="img"
      aria-label={`Медали: золото ${c[1]}, серебро ${c[2]}, бронза ${c[3]}`}
      className="inline-flex items-center gap-2.5"
    >
      {PLACES.filter((p) => c[p] > 0).map((p) => (
        <span key={p} data-medal className="inline-flex items-center gap-1">
          <span aria-hidden="true" className="size-2.5 rounded-full" style={{ background: MEDAL_COLORS[p] }} />
          <span aria-hidden="true" data-num className="text-subhead text-ink-2">
            {c[p]}
          </span>
        </span>
      ))}
    </span>
  )
}
