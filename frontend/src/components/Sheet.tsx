import { animate, m, useMotionValue, useReducedMotion, useTransform } from 'motion/react'
import type { AnimationPlaybackControls } from 'motion/react'
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { KeyboardEvent, PointerEvent, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { haptic } from '../lib/haptics'
import { detentY, releaseVelocity, resolveAutoRelease, resolveSheetRelease } from '../lib/sheet'
import type { Detent } from '../lib/sheet'
import { hasSheetBelow, isTopSheet, pushSheet, subscribeSheets } from '../lib/sheetStack'
import { lockAxis } from '../lib/swipe'
import { useBackButton, useTelegramChrome } from '../lib/telegram'
import { InlineError } from './feedback'
import { ConfirmSheet } from './sheets'

const SNAP = { type: 'spring', stiffness: 400, damping: 40 } as const
const OUT = { type: 'spring', stiffness: 400, damping: 44 } as const
const SCRIM_OPACITY = 0.4
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

type Gesture = {
  id: number
  sx: number
  sy: number
  base: number
  fromHandle: boolean
  axis: 'x' | 'y' | null
  taken: boolean
  samples: { t: number; y: number }[]
}

/**
 * tall — хак: 90% → во всю высоту → закрыть; full — сразу во всю высоту под --app-top
 * («Новый хак», правка хака); auto — по высоте содержимого, не выше 90% (подтверждение, пикеры).
 */
export type SheetSize = 'tall' | 'full' | 'auto'

type Props = {
  onClose: () => void
  label: string
  children: ReactNode
  size?: SheetSize
  /** В шторке несохранённые правки: любое закрытие (свайп, фон, Esc, «Назад», `close()`)
   *  сначала спросит «Не сохранять изменения?». */
  dirty?: boolean
  /** Запрос в пути: свайп, фон, Esc, «Назад» и `close()` ничего не делают. */
  locked?: boolean
  /** `alertdialog` — вопрос, требующий ответа (`ConfirmSheet`). */
  role?: 'dialog' | 'alertdialog'
  /** id абзаца, который объясняет диалог (`aria-describedby`). */
  describedBy?: string
}

const DIRTY_TITLE = 'Не сохранять изменения?'
const DIRTY_TEXT = 'Правки в этой шторке пропадут.'
const DIRTY_CONFIRM = 'Не сохранять'
const DIRTY_CANCEL = 'Продолжить правку'

/** Узел закреплённого низа открытой шторки; undefined — содержимое не в шторке. */
const FooterSlot = createContext<HTMLElement | null | undefined>(undefined)

/** Над таббаром (рамка 1px + ряд от 56px + max(12px, --app-bottom)); край чуть заходит под
 *  него — без щели, сквозь которую видно ленту. */
const ABOVE_TAB_BAR = 'calc(max(12px, var(--app-bottom)) + 56px)'

/** Затухание 16px над закреплённым низом: содержимое уходит под него, а не обрезается. */
const FADE_ABOVE = 'before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-4 before:bg-linear-to-b before:from-transparent'

/**
 * Главное действие экрана и ошибка над ним (кнопки столбцом, зазор 8px). В шторке —
 * закреплено у нижнего края видимой её части (над safe-area) и всегда достижимо; вне
 * шторки — прилипает к низу экрана над таббаром. Кнопка отправки формы здесь — вне `<form>`
 * (портал): `type="submit" form={formId}`.
 */
export function SheetFooter({ error, children }: { error?: unknown; children: ReactNode }) {
  const slot = useContext(FooterSlot)
  const body = (
    <div className="grid gap-2">
      <InlineError error={error} />
      {children}
    </div>
  )
  if (slot === undefined)
    return (
      <div data-screen-footer className={`sticky z-10 -mx-4 mt-6 bg-bg px-4 py-3 ${FADE_ABOVE} before:to-bg`} style={{ bottom: ABOVE_TAB_BAR }}>
        {body}
      </div>
    )
  return slot ? createPortal(body, slot) : null
}

type SheetApi = { close(): void }

const SheetContext = createContext<SheetApi | null>(null)
const NO_SHEET: SheetApi = { close: () => {} }

/**
 * Шторка, внутри которой компонент: `close()` — уехать вниз и потом вызвать `onClose`
 * (с учётом `locked` и `dirty`). «Отмена» и одиночный выбор закрывают так, а не родительским
 * `onClose` (тот размонтирует без анимации). Вне шторки — no-op.
 */
// рядом с шторкой: один контекст (fast refresh тут не важен)
// oxlint-disable-next-line react/only-export-components
export function useSheet(): SheetApi {
  return useContext(SheetContext) ?? NO_SHEET
}

/**
 * Шторка поверх экрана. `tall`: открывается на 90% высоты вьюпорта, вверх — 100%, вниз —
 * закрыть; `full` — одна точка во всю высоту; `auto` — по высоте содержимого у нижнего края.
 * Содержимое прокручивается; тянуть можно за ручку, а за содержимое — только вниз от самого
 * верха прокрутки (как у шторок iOS). Двигается только transform (y).
 * Главное действие содержимого (`SheetFooter`) закреплено внизу и видно в любой точке.
 * Вложенные шторки — стеком (`lib/sheetStack`): Esc, «Назад», фокус и фон — только у верхней,
 * затемнение рисует только нижняя.
 */
export default function Sheet({
  onClose,
  label,
  children,
  size = 'tall',
  dirty = false,
  locked = false,
  role = 'dialog',
  describedBy,
}: Props) {
  const reduced = useReducedMotion()
  const id = useId()
  // поверх другой шторки: та уже затемнила экран, второй слой затемнения не нужен. По стеку,
  // а не один раз при монтировании: шторка, что уходит в том же коммите (меню «⋯» →
  // подтверждение), в рендере ещё в стеке — после коммита её нет, и затемняет новая.
  const nested = useSyncExternalStore(subscribeSheets, () => hasSheetBelow(id))
  const tall = size === 'tall'
  const [initialVh] = useState(() => window.innerHeight)
  const vh = useRef(initialVh)
  // та же высота для отступа под прокруткой (нужна в рендере, ref там не читаем)
  const [vhNow, setVhNow] = useState(initialVh)
  const [footer, setFooter] = useState<HTMLDivElement | null>(null)
  // до въезда шторка за нижним краем
  const y = useMotionValue(initialVh)
  const start: Detent = size === 'full' ? 'full' : 'open'
  const [detent, setDetentState] = useState<Detent>(start)
  const detentNow = useRef<Detent>(start)
  // высота панели (full, auto): ResizeObserver, в jsdom — offsetHeight; 0 — ещё не мерили
  const panelH = useRef(0)
  const panel = useRef<HTMLDivElement>(null)
  const handle = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const g = useRef<Gesture | null>(null)
  const anim = useRef<AnimationPlaybackControls | null>(null)
  const run = useRef(0)
  const closing = useRef(false)
  const dragged = useRef(false)
  const onCloseNow = useRef(onClose)
  const lockedNow = useRef(locked)
  const dirtyNow = useRef(dirty)
  // открыт вопрос «Не сохранять изменения?» поверх этой шторки
  const [asking, setAsking] = useState(false)
  const askingNow = useRef(false)
  // в layout-эффекте: содержимое, которое снимает `dirty` и сразу зовёт `close()` из своего
  // обычного эффекта («Готово» в форме-шторке), видит уже новое значение
  useLayoutEffect(() => {
    onCloseNow.current = onClose
    lockedNow.current = locked
    dirtyNow.current = dirty
  })

  /** Сдвиг панели в точке остановки: у tall — доля вьюпорта, у full и auto — 0. */
  const restY = (d: Detent) => (tall ? detentY(d, vh.current) : 0)
  const height = () => panelH.current || vh.current

  // фон темнеет вместе с подъёмом шторки: 0 у нижнего края, 0.4 с точки покоя и выше
  // (0.4 зашит и в TG_HEX.*.scrim — цвет шапки Telegram под открытой шторкой)
  const backdrop = useTransform(y, (v) => {
    const closedY = size === 'auto' ? height() : vh.current
    const openY = tall ? detentY('open', vh.current) : 0
    return SCRIM_OPACITY * Math.min(1, Math.max(0, (closedY - v) / (closedY - openY)))
  })
  // tall: низ панели в точке «открыта» — за краем экрана (на сдвиг y); футер поднимаем на тот же
  // сдвиг, и между «открыта» и «полная» он стоит у нижнего края экрана, а ниже «открыта» уезжает
  // с панелью. full и auto в покое целиком на экране — футер у края панели.
  const footerY = useTransform(y, (v) => (tall ? -Math.min(Math.max(0, v), detentY('open', vh.current)) : 0))

  const stop = () => {
    run.current++
    anim.current?.stop()
    anim.current = null
  }

  const moveTo = (to: number, then?: () => void) => {
    stop()
    const id = ++run.current
    if (reduced) {
      y.set(to)
      then?.()
      return
    }
    const controls = animate(y, to, SNAP)
    anim.current = controls
    controls.then(() => {
      if (id !== run.current) return
      anim.current = null
      then?.()
    })
  }

  /** Встаёт в точку; quiet — без хаптики (жест отобрала система, а не отпустил пользователь). */
  const settle = (d: Detent, quiet = false) => {
    detentNow.current = d
    setDetentState(d)
    moveTo(restY(d), quiet ? undefined : () => haptic.settle())
  }

  /** Уезжает вниз вместе с затемнением, потом — onClose (навигация назад). */
  const leave = useCallback(() => {
    if (closing.current) return
    closing.current = true
    g.current = null
    run.current++
    anim.current?.stop()
    if (reduced) {
      onCloseNow.current()
      return
    }
    const id = run.current
    const controls = animate(y, vh.current, OUT)
    anim.current = controls
    controls.then(() => {
      if (id === run.current) onCloseNow.current()
    })
  }, [reduced, y])

  /** Любое закрытие пользователем или `close()`: не во время запроса (locked). */
  const requestClose = useCallback(() => {
    if (closing.current || lockedNow.current) return
    // защита правок: сначала вопрос (он ляжет сверху стека), закроет — «Не сохранять»
    if (dirtyNow.current) {
      if (askingNow.current) return
      askingNow.current = true
      setAsking(true)
      return
    }
    leave()
  }, [leave])

  const stopAsking = () => {
    askingNow.current = false
    setAsking(false)
  }

  const api = useMemo<SheetApi>(() => ({ close: requestClose }), [requestClose])

  // в стек — до фокуса: нижняя шторка уже видит, что она не верхняя
  useLayoutEffect(() => pushSheet(id), [id])

  useBackButton('/', requestClose, id)
  useTelegramChrome({ header: 'scrim' })

  // full и auto: высота панели — для порога закрытия и затемнения
  useEffect(() => {
    const el = panel.current
    if (tall || !el) return
    panelH.current = el.offsetHeight
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      panelH.current = el.offsetHeight
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [tall])

  // появление: снизу до точки покоя, без хаптики
  useEffect(() => {
    const to = tall ? detentY('open', vh.current) : 0
    if (reduced) {
      y.set(to)
      return
    }
    const controls = animate(y, to, SNAP)
    anim.current = controls
    return () => controls.stop()
  }, [reduced, y, tall])

  // ушли со шторки посреди пружины — её колбэк (хаптика, onClose) уже не наш
  useEffect(
    () => () => {
      run.current++
      anim.current?.stop()
    },
    [],
  )

  // смена высоты вьюпорта (поворот, клавиатура, Telegram развернулся) — переставляем точку
  useEffect(() => {
    const onResize = () => {
      vh.current = window.innerHeight
      setVhNow(window.innerHeight)
      if (closing.current || g.current?.taken) return
      run.current++
      anim.current?.stop()
      y.set(tall ? detentY(detentNow.current, vh.current) : 0)
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [y, tall])

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || !isTopSheet(id)) return
      e.preventDefault()
      requestClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [requestClose, id])

  // фокус внутрь при открытии, обратно на ссылку-открывашку при закрытии — в том же коммите, что и DOM
  useLayoutEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    panel.current?.focus({ preventScroll: true })
    const onFocusIn = (e: FocusEvent) => {
      // фокус держит только верхняя: иначе две шторки перекидывали бы его друг другу без конца
      if (!isTopSheet(id)) return
      const p = panel.current
      if (p && e.target instanceof Node && !p.contains(e.target)) p.focus({ preventScroll: true })
    }
    document.addEventListener('focusin', onFocusIn)
    return () => {
      document.removeEventListener('focusin', onFocusIn)
      if (opener?.isConnected) opener.focus({ preventScroll: true })
    }
  }, [id])

  // iOS: у верха прокрутки тянем вниз шторку, а не резинку скролла.
  // Слушатель не пассивный, иначе preventDefault не сработает.
  useEffect(() => {
    const el = panel.current
    if (!el) return
    let startY = 0
    const onTouchStart = (e: TouchEvent) => {
      startY = e.touches[0]?.clientY ?? 0
    }
    const onTouchMove = (e: TouchEvent) => {
      if (!e.cancelable) return
      if (g.current?.taken) {
        e.preventDefault()
        return
      }
      const dy = (e.touches[0]?.clientY ?? startY) - startY
      if ((scroller.current?.scrollTop ?? 0) <= 0 && dy > 0) e.preventDefault()
    }
    el.addEventListener('touchstart', onTouchStart, { passive: true })
    el.addEventListener('touchmove', onTouchMove, { passive: false })
    return () => {
      el.removeEventListener('touchstart', onTouchStart)
      el.removeEventListener('touchmove', onTouchMove)
    }
  }, [])

  const canDrag = (s: Gesture, dy: number) => {
    if (s.fromHandle) return true
    return (scroller.current?.scrollTop ?? 0) <= 0 && dy > 0
  }

  // события вложенной шторки всплывают сюда по дереву React (портал) — их не берём
  const own = (e: { target: EventTarget }) => !!panel.current?.contains(e.target as Node)

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    dragged.current = false
    if (closing.current || lockedNow.current || !e.isPrimary || e.button !== 0 || !own(e)) return
    g.current = {
      id: e.pointerId,
      sx: e.clientX,
      sy: e.clientY,
      base: y.get(),
      fromHandle: !!handle.current?.contains(e.target as Node),
      axis: null,
      taken: false,
      samples: [{ t: e.timeStamp, y: e.clientY }],
    }
  }

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const s = g.current
    if (!s || s.id !== e.pointerId) return
    if (!s.taken) {
      if (s.axis === null) s.axis = lockAxis(e.clientX - s.sx, e.clientY - s.sy)
      if (s.axis === null) return
      if (s.axis === 'x' || !canDrag(s, e.clientY - s.sy)) {
        // жест не наш — отдаём прокрутке
        g.current = null
        return
      }
      s.taken = true
      dragged.current = true
      stop()
      s.base = y.get()
      try {
        e.currentTarget.setPointerCapture(e.pointerId)
      } catch {
        /* нет активного указателя (или jsdom) — ведём без захвата */
      }
    }
    y.set(Math.max(0, s.base + e.clientY - s.sy))
    s.samples.push({ t: e.timeStamp, y: e.clientY })
    if (s.samples.length > 8) s.samples.shift()
  }

  const finish = (e: PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const s = g.current
    if (!s || s.id !== e.pointerId) return
    g.current = null
    if (!s.taken) return
    if (!cancelled) s.samples.push({ t: e.timeStamp, y: e.clientY })
    const from = detentNow.current
    const v = releaseVelocity(s.samples)
    let to: Detent | 'closed' = from
    if (!cancelled) to = tall ? resolveSheetRelease(y.get(), v, vh.current, from) : resolveAutoRelease(y.get(), v, height()) === 'closed' ? 'closed' : from
    if (to === 'closed' && !lockedNow.current) {
      // с правками — вопрос, а шторка возвращается в прежнюю точку
      if (dirtyNow.current) settle(from, true)
      requestClose()
    } else settle(to === 'closed' ? from : to, cancelled)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const p = panel.current
    if (e.key !== 'Tab' || !p || !own(e)) return
    const items = Array.from(p.querySelectorAll<HTMLElement>(FOCUSABLE))
    const first = items[0]
    const last = items.at(-1)
    const active = document.activeElement
    if (!first || !last) {
      e.preventDefault()
      return
    }
    if (e.shiftKey && (active === first || active === p)) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && active === last) {
      e.preventDefault()
      first.focus()
    }
  }

  return createPortal(
    <div className="fixed inset-0 z-30">
      <m.div
        data-sheet-backdrop
        aria-hidden="true"
        // вложенная — прозрачный фон: затемнение уже нарисовала нижняя, нажатие ловим
        className={`absolute inset-0 touch-none ${nested ? '' : 'bg-scrim'}`}
        style={{ opacity: backdrop }}
        onClick={() => {
          if (isTopSheet(id)) requestClose()
        }}
      />
      <m.div
        ref={panel}
        role={role}
        aria-modal="true"
        aria-label={label}
        aria-describedby={describedBy}
        tabIndex={-1}
        data-sheet-size={size}
        // в тёмной схеме --shadow-lift — контур edge: верх шторки отделён от затемнения
        className={`absolute inset-x-0 mx-auto flex max-w-2xl flex-col rounded-t-(--radius-card) bg-sheet shadow-(--shadow-lift) outline-none ${
          size === 'auto' ? '' : 'top-0 h-full'
        }`}
        style={
          size === 'auto'
            ? // по высоте содержимого, прижата к низу; не выше 90% и не под кнопками Telegram
              { y, bottom: '0px', maxHeight: 'calc(90% - var(--app-top))' }
            : // в fullscreen верх шторки — под кнопками Telegram (--app-top, иначе 0)
              { y, top: 'var(--app-top)', height: 'calc(100% - var(--app-top))' }
        }
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => finish(e, false)}
        onPointerCancel={(e) => finish(e, true)}
        onKeyDown={onKeyDown}
        onClickCapture={(e) => {
          // отпустили палец над ссылкой после перетаскивания — это не нажатие; клавиатуру (detail 0) пропускаем
          if (!dragged.current || e.detail === 0) return
          dragged.current = false
          e.preventDefault()
          e.stopPropagation()
        }}
      >
        <div ref={handle} data-sheet-handle className="flex shrink-0 cursor-grab touch-none justify-center pt-2 pb-3">
          <span aria-hidden="true" className="h-[5px] w-9 rounded-full bg-rule" />
        </div>
        <div
          ref={scroller}
          data-sheet-scroll={detent}
          className={`min-h-0 touch-pan-y overflow-y-auto overscroll-contain px-4 ${size === 'auto' ? 'flex-auto' : 'flex-1'}`}
          // tall: в точке «открыта» нижние detentY('open') px панели за краем экрана — отступ их
          // покрывает, одинаковый в обеих точках (без прыжка содержимого при переходе)
          style={{
            paddingBottom: tall
              ? `calc(${Math.ceil(detentY('open', vhNow))}px + max(24px, var(--app-bottom)))`
              : 'max(24px, var(--app-bottom))',
          }}
        >
          <SheetContext.Provider value={api}>
            <FooterSlot.Provider value={footer}>{children}</FooterSlot.Provider>
          </SheetContext.Provider>
        </div>
        <m.div
          ref={setFooter}
          data-sheet-footer
          className={`relative shrink-0 bg-sheet px-4 pt-3 empty:hidden ${FADE_ABOVE} before:to-sheet`}
          style={{ y: footerY, paddingBottom: 'max(12px, var(--app-bottom))' }}
        />
      </m.div>
      {/* вне панели: события вопроса не всплывают в её жесты */}
      <ConfirmSheet
        open={asking}
        title={DIRTY_TITLE}
        text={DIRTY_TEXT}
        confirmLabel={DIRTY_CONFIRM}
        cancelLabel={DIRTY_CANCEL}
        onConfirm={() => {
          stopAsking()
          leave()
        }}
        onCancel={stopAsking}
      />
    </div>,
    document.body,
  )
}
