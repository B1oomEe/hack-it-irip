/** Медали по местам: ключи ответа API (`Medal`) и цвета металла — один источник для 3D-сцены
 *  (`three/medals.ts`) и точек-счётчиков в строках Витрины (`MedalDots`). Цвет металла — данные
 *  объекта, а не тема: одинаковый в светлой и тёмной схеме. */
export type Place = 1 | 2 | 3
export const PLACES: readonly Place[] = [1, 2, 3]
export const MEDAL_KEY = { 1: 'gold', 2: 'silver', 3: 'bronze' } as const
export type MedalKey = (typeof MEDAL_KEY)[Place]
export const MEDAL_COLORS: Record<Place, string> = { 1: '#d4af37', 2: '#c0c4cc', 3: '#cd7f32' }

/** Ответ API: ключа может не быть — это ноль. */
export function medalCounts(medals: Partial<Record<MedalKey, number>>): Record<Place, number> {
  return { 1: medals.gold ?? 0, 2: medals.silver ?? 0, 3: medals.bronze ?? 0 }
}
