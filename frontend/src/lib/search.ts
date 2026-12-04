/**
 * Поиск в растущих списках (спека §3): на клиенте, без учёта регистра и «ё/е».
 * Поле поиска показываем, когда в списке больше SEARCH_MIN элементов.
 */
export const SEARCH_MIN = 8

/** Нижний регистр, «ё» → «е», пробелы схлопнуты и обрезаны. */
export function norm(s: string): string {
  return s.toLocaleLowerCase('ru').replace(/ё/g, 'е').replace(/\s+/g, ' ').trim()
}

/**
 * Каждое слово запроса нашлось хотя бы в одном из полей (пустые поля пропускаются).
 * Пустой запрос подходит всем; «@» в начале слова не обязателен — `@ivan` находит `ivan`.
 */
export function matches(q: string, ...fields: (string | null | undefined)[]): boolean {
  const words = norm(q)
    .split(' ')
    .map((w) => w.replace(/^@+/, ''))
    .filter(Boolean)
  if (words.length === 0) return true
  const hay = fields.filter((f): f is string => !!f).map(norm)
  return words.every((w) => hay.some((f) => f.includes(w)))
}
