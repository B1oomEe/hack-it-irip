import { resolveAutoRelease, SHEET_FLICK } from './sheet'
import { hasSheetBelow, isTopSheet, pushSheet, sheetsOpen, subscribeSheets } from './sheetStack'

test('resolve_auto_release_closes_past_quarter_or_flick', () => {
  const h = 400 // закрыть — ниже четверти высоты панели: 100px
  expect(resolveAutoRelease(101, 0, h)).toBe('closed')
  expect(resolveAutoRelease(99, 0, h)).toBe('open')
  expect(resolveAutoRelease(0, 0, h)).toBe('open')
  // бросок вниз закрывает с любой высоты, вверх — возвращает
  expect(resolveAutoRelease(20, SHEET_FLICK + 100, h)).toBe('closed')
  expect(resolveAutoRelease(20, SHEET_FLICK, h)).toBe('open')
  expect(resolveAutoRelease(150, -SHEET_FLICK - 100, h)).toBe('open')
})

test('sheet_stack_top_is_last_pushed_and_pops_out_of_order', () => {
  const seen: number[] = []
  const off = subscribeSheets(() => seen.push(sheetsOpen()))
  const popA = pushSheet('a')
  const popB = pushSheet('b')
  expect(sheetsOpen()).toBe(2)
  expect(isTopSheet('b')).toBe(true)
  expect(isTopSheet('a')).toBe(false)
  // нижняя ушла раньше верхней (смена маршрута) — верхняя остаётся верхней
  popA()
  expect(isTopSheet('b')).toBe(true)
  popA()
  expect(sheetsOpen()).toBe(1)
  popB()
  expect(sheetsOpen()).toBe(0)
  expect(isTopSheet('b')).toBe(false)
  off()
  pushSheet('c')()
  expect(seen).toEqual([1, 2, 1, 0])
})

test('sheet_below_follows_stack_not_mount_time', () => {
  // ещё не в стеке: «есть ли под ней» — открыта ли какая-нибудь
  expect(hasSheetBelow('menu')).toBe(false)
  const popMenu = pushSheet('menu')
  expect(hasSheetBelow('menu')).toBe(false)
  expect(hasSheetBelow('confirm')).toBe(true)
  // меню ушло в том же коммите, где легло подтверждение: под подтверждением пусто
  popMenu()
  const popConfirm = pushSheet('confirm')
  expect(hasSheetBelow('confirm')).toBe(false)
  const popInner = pushSheet('inner')
  expect(hasSheetBelow('inner')).toBe(true)
  // нижняя закрылась раньше — верхняя теперь сама затемняет экран
  popConfirm()
  expect(hasSheetBelow('inner')).toBe(false)
  popInner()
})
