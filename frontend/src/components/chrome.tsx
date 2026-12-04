import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'

/**
 * Хром экрана сверху: матовая шапка под кнопками Telegram (`AppTopBar`) и компактный
 * заголовок в ней, когда крупный заголовок экрана ушёл под шапку (`useScreenTitle`).
 */

type Entry = { id: string; text: string; hidden: boolean }

type Api = {
  /** Измеренная высота шапки, px (для rootMargin IntersectionObserver — он не понимает var()). */
  top: number
  setTop: (px: number) => void
  /** Добавить заголовок в стек (в конец — при первом вызове) или обновить его. */
  put: (id: string, text: string, hidden: boolean) => void
  remove: (id: string) => void
}

// по умолчанию — null: без провайдера хук ничего не делает (ui.test рендерит экраны без него)
const ApiCtx = createContext<Api | null>(null)
const CompactCtx = createContext<string | null>(null)

export function ScreenTitleProvider({ children }: { children: ReactNode }) {
  const [top, setTop] = useState(0)
  const [stack, setStack] = useState<Entry[]>([])

  const put = useCallback((id: string, text: string, hidden: boolean) => {
    setStack((s) => {
      const i = s.findIndex((e) => e.id === id)
      if (i < 0) return [...s, { id, text, hidden }]
      if (s[i].text === text && s[i].hidden === hidden) return s
      return s.map((e, j) => (j === i ? { id, text, hidden } : e))
    })
  }, [])
  const remove = useCallback((id: string) => setStack((s) => s.filter((e) => e.id !== id)), [])

  const api = useMemo(() => ({ top, setTop, put, remove }), [top, put, remove])
  // последний смонтированный заголовок побеждает; размонтировался — снова предыдущий
  const last = stack.at(-1)
  const compact = last?.hidden ? last.text : null
  return (
    <ApiCtx.Provider value={api}>
      <CompactCtx.Provider value={compact}>{children}</CompactCtx.Provider>
    </ApiCtx.Provider>
  )
}

/**
 * Объявить заголовок экрана: когда `ref` уходит под шапку, его текст появляется в шапке.
 * Без провайдера или без IntersectionObserver — ничего не делает.
 */
// хук — рядом с провайдером: экраны берут хром из одного модуля (fast refresh тут не важен)
// oxlint-disable-next-line react/only-export-components
export function useScreenTitle(text: string | null, ref: RefObject<HTMLElement | null>) {
  const api = useContext(ApiCtx)
  const id = useId()
  const top = api?.top ?? 0
  const put = api?.put
  const remove = api?.remove

  // из стека — только при размонтировании, чтобы смена текста не меняла порядок
  useEffect(() => {
    if (!remove) return
    return () => remove(id)
  }, [remove, id])

  useEffect(() => {
    if (!put || !remove) return
    const el = ref.current
    if (!text || !el || typeof IntersectionObserver === 'undefined') {
      remove(id)
      return
    }
    put(id, text, false)
    const io = new IntersectionObserver(
      ([e]) => {
        // ушёл вверх под шапку, а не ещё ниже экрана
        put(id, text, !e.isIntersecting && e.boundingClientRect.top < top)
      },
      { rootMargin: `-${top}px 0px 0px` },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [put, remove, id, text, top, ref])
}

/**
 * Матовая шапка высотой `--app-top` (в fullscreen — статус-бар и ряд кнопок Telegram; иначе 0
 * и шапки нет). Высоту меряем щупом: строка переменной — `calc(…)`, а `bindCssVars` меняет
 * переменные без `resize`.
 */
export function AppTopBar() {
  const probe = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState(0)
  const [scrolled, setScrolled] = useState(false)
  const api = useContext(ApiCtx)
  const compact = useContext(CompactCtx)
  const setTop = api?.setTop

  useLayoutEffect(() => {
    const el = probe.current
    if (!el) return
    const measure = () => setHeight(el.offsetHeight)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useEffect(() => setTop?.(height), [setTop, height])

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 0)
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])

  return (
    <>
      <div
        ref={probe}
        aria-hidden="true"
        className="pointer-events-none invisible fixed top-0 left-0 w-0"
        style={{ height: 'var(--app-top)' }}
      />
      {height > 0 && (
        <div
          data-testid="app-top-bar"
          data-scrolled={scrolled ? '' : undefined}
          className="fixed inset-x-0 top-0 z-20 border-b border-transparent transition-[border-color] duration-(--dur-micro) data-scrolled:border-rule"
          style={{
            height: 'var(--app-top)',
            background: 'color-mix(in oklch, var(--color-bg) 72%, transparent)',
            backdropFilter: 'blur(20px) saturate(1.6)',
            WebkitBackdropFilter: 'blur(20px) saturate(1.6)',
          }}
        >
          {/* зона кнопок Telegram: «Закрыть» слева, «⋯» справа — заголовок по центру между ними */}
          <div
            aria-hidden="true"
            className="absolute inset-x-0 flex items-center justify-center px-24"
            style={{
              top: 'var(--tg-viewport-safe-area-inset-top, 0px)',
              height: 'var(--tg-viewport-content-safe-area-inset-top, 0px)',
            }}
          >
            {compact && (
              <span key={compact} className="truncate text-headline font-bold motion-safe:animate-fade-in">
                {compact}
              </span>
            )}
          </div>
        </div>
      )}
    </>
  )
}
