/**
 * Стек открытых шторок. Вложенная (выбор, подтверждение поверх формы) монтируется позже
 * и лежит сверху; Esc, «Назад» Telegram, ловушку фокуса и нажатие по фону обрабатывает
 * только верхняя, экран под шторками свою «Назад» не выполняет (`useBackButton`).
 */

const stack: string[] = []
const subs = new Set<() => void>()

const notify = () => subs.forEach((cb) => cb())

/** Кладёт шторку наверх; возвращает «снять» (идемпотентно, порядок снятия любой). */
export function pushSheet(id: string): () => void {
  stack.push(id)
  notify()
  let popped = false
  return () => {
    if (popped) return
    popped = true
    const i = stack.lastIndexOf(id)
    if (i < 0) return
    stack.splice(i, 1)
    notify()
  }
}

export function isTopSheet(id: string): boolean {
  return stack.at(-1) === id
}

/** Лежит ли под шторкой `id` другая (затемнение рисует только нижняя). Пока `id` ещё не в стеке
 *  (первый рендер) — открыта ли уже какая-нибудь. */
export function hasSheetBelow(id: string): boolean {
  const i = stack.lastIndexOf(id)
  return i < 0 ? stack.length > 0 : i > 0
}

export function sheetsOpen(): number {
  return stack.length
}

export function subscribeSheets(cb: () => void): () => void {
  subs.add(cb)
  return () => {
    subs.delete(cb)
  }
}
