import { chooseAgain, isDemo } from '../demo/session'
import { useQueryClient } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ApiError, humanError } from '../lib/api'
import { closeMiniApp, isInTelegram, useBackButton } from '../lib/telegram'
import { TOAST_MS, ToastContext } from '../lib/toast'
import type { ToastApi, ToastInput } from '../lib/toast'
import { IconAlert, IconInfo } from './icons'
import { Button, PressLink, buttonClass } from './ui'
import UndoToast, { ToastLayer } from './UndoToast'

// хук тостов — рядом с провайдером: экраны берут обратную связь из одного модуля
// oxlint-disable-next-line react/only-export-components
export { useToast } from '../lib/toast'
export type { ToastInput } from '../lib/toast'

/**
 * Обратная связь (спека §1.8–§1.10): ошибка у места действия (`InlineError`), экран не
 * загрузился (`ErrorState`), сессия и доступ (`AuthGate`), пусто (`EmptyState`), загрузка —
 * скелетоны по форме экрана, тосты (`ToastProvider`). Ошибки — мягким красным.
 */

/** Значок ошибки: «!» в круге цвета `accent-text` на подложке `accent-soft`. */
function AlertBadge() {
  return (
    <span className="grid size-14 place-items-center rounded-full bg-accent-soft text-accent-text">
      <IconAlert width={28} height={28} />
    </span>
  )
}

/** Ошибка у места действия: строка с «!» на мягкой красной подложке. `null` — ничего.
 *  `children` — свой текст вместо `humanError(error)` (например, со ссылкой «Открыть хак в архиве»). */
export function InlineError({ error, id, children }: { error: unknown; id?: string; children?: ReactNode }) {
  if (error == null) return null
  return (
    <div
      id={id}
      role="alert"
      className="flex items-start gap-2.5 rounded-(--radius-inner) bg-accent-soft px-3 py-2.5 text-subhead text-ink"
    >
      <span className="inline-flex shrink-0 text-accent-text">
        <IconAlert width={20} height={20} />
      </span>
      <span className="min-w-0">{children ?? humanError(error)}</span>
    </div>
  )
}

type ErrorStateProps = {
  /** Заголовок по экрану: «Не удалось загрузить пул». */
  title: string
  error: unknown
  /** «Повторить» — обычно `refetch` запроса экрана. */
  onRetry?: () => void
  /** Куда ведёт «Назад» при «не найдено» и «нет доступа» — родитель экрана. Ссылкой, а не
   *  шагом по истории: при заходе из бота истории нет. Обязателен на детальных экранах. */
  backTo?: string
  backLabel?: string
}

/** Экран не загрузился: значок, заголовок, человеческий текст и выход — повтор или назад. */
export function ErrorState({ title, error, onRetry, backTo, backLabel = 'Назад' }: ErrorStateProps) {
  const kind = error instanceof ApiError ? error.kind : null
  // «не найдено» и «нет доступа» повтором не лечатся — только уйти
  const dead = kind === 'notFound' || kind === 'forbidden'
  return (
    <div className="grid justify-items-center gap-4 py-12 text-center">
      <AlertBadge />
      <div role="alert" className="grid max-w-xs gap-1">
        <h2 className="m-0 text-title-3 text-ink">{title}</h2>
        <p className="m-0 text-body text-muted">{humanError(error)}</p>
      </div>
      {dead
        ? backTo && (
            <PressLink to={backTo} className={buttonClass('secondary', 'md')}>
              {backLabel}
            </PressLink>
          )
        : onRetry && (
            <Button variant="primary" size="md" onClick={onRetry}>
              Повторить
            </Button>
          )}
    </div>
  )
}

// --- Пустые состояния (§1.9) ---

type EmptyAction = {
  label: string
  onClick?: () => void
  /** Переход внутри приложения: действие — ссылка, которая выглядит кнопкой. */
  to?: string
  /** `primary` — главное, что можно сделать на экране (по умолчанию); иначе `secondary`. */
  variant?: 'primary' | 'secondary'
}

type EmptyStateProps = {
  /** Иконка из `icons.tsx`: рисуется 32px цветом `muted`. */
  icon?: ReactNode
  title: string
  /** Что делать дальше — не длиннее двух строк. */
  text?: string
  action?: EmptyAction
  /** `h1` — когда пусто целый экран без своего заголовка (404). */
  heading?: 'h1' | 'h2'
}

/** Пусто: иконка, заголовок, что делать и необязательное действие — по центру, 48px сверху. */
export function EmptyState({ icon, title, text, action, heading: Heading = 'h2' }: EmptyStateProps) {
  const variant = action?.variant ?? 'primary'
  return (
    <div className="grid justify-items-center gap-4 pt-12 pb-6 text-center">
      {icon && (
        <span aria-hidden="true" className="inline-flex text-muted [&>svg]:size-8">
          {icon}
        </span>
      )}
      <div className="grid max-w-xs gap-1">
        <Heading className="m-0 text-headline text-ink">{title}</Heading>
        {text && <p className="m-0 line-clamp-2 text-subhead text-muted">{text}</p>}
      </div>
      {action &&
        (action.to !== undefined ? (
          <PressLink to={action.to} onClick={action.onClick} className={`${buttonClass(variant, 'md')} no-underline`}>
            {action.label}
          </PressLink>
        ) : (
          <Button variant={variant} size="md" onClick={action.onClick}>
            {action.label}
          </Button>
        ))}
    </div>
  )
}

// --- Скелетоны по форме экрана (§1.10) ---

/** Прямоугольник-заглушка: заливка `fill`, мерцание только без `prefers-reduced-motion`.
 *  Размер и скругление — `className` (по умолчанию строка текста). */
export function Skeleton({ className = 'h-4 w-full rounded-full' }: { className?: string }) {
  return <div data-skeleton aria-hidden="true" className={`bg-fill motion-safe:animate-pulse ${className}`} />
}

/** Обёртка скелетона: вслух — одно «Загрузка…», формы скрыты. */
function SkeletonFrame({ children }: { children: ReactNode }) {
  return (
    <div aria-busy="true">
      <span className="sr-only">Загрузка…</span>
      <div aria-hidden="true">{children}</div>
    </div>
  )
}

/** Карточка-заглушка — как `Card` ленты. */
function SkeletonCard({ children }: { children: ReactNode }) {
  return (
    <div data-skeleton-card className="grid gap-3 rounded-(--radius-card) bg-surface p-4 shadow-(--shadow-lift)">
      {children}
    </div>
  )
}

/** Группа строк — как `List`. */
function SkeletonGroup({ rows, avatar, value = false }: { rows: number; avatar: boolean; value?: boolean }) {
  return (
    <div className="overflow-hidden rounded-(--radius-card) bg-surface outline outline-edge -outline-offset-1">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} data-skeleton-row className="flex items-center gap-3 pl-4">
          {avatar && (
            <span data-skeleton-avatar className="inline-flex">
              <Skeleton className="size-8 rounded-full" />
            </span>
          )}
          <div
            className={`flex min-h-13 flex-1 items-center gap-3 py-2.5 pr-4 ${i > 0 ? 'border-t border-rule' : ''}`}
          >
            <Skeleton className={`h-4 rounded-full ${value ? 'w-1/3' : i % 2 ? 'w-1/2' : 'w-2/3'}`} />
            {value && <Skeleton className="ml-auto h-4 w-1/4 rounded-full" />}
          </div>
        </div>
      ))}
    </div>
  )
}

/** Пул: три карточки — строка 70%, строка 45%, ряд из чипа и строки. */
export function PoolSkeleton() {
  return (
    <SkeletonFrame>
      <div className="grid gap-2.5">
        {[0, 1, 2].map((i) => (
          <SkeletonCard key={i}>
            <Skeleton className="h-5 w-7/10 rounded-full" />
            <Skeleton className="h-4 w-9/20 rounded-full" />
            <div className="flex items-center gap-2">
              <Skeleton className="h-6 w-24 rounded-(--radius-pill)" />
              <Skeleton className="h-4 w-1/4 rounded-full" />
            </div>
          </SkeletonCard>
        ))}
      </div>
    </SkeletonFrame>
  )
}

/** Сгруппированный список из `rows` строк, по желанию с аватаром. */
export function ListSkeleton({ rows = 4, avatar = false }: { rows?: number; avatar?: boolean }) {
  return (
    <SkeletonFrame>
      <div className="mt-6">
        <SkeletonGroup rows={rows} avatar={avatar} />
      </div>
    </SkeletonFrame>
  )
}

/** Детальный экран: заголовок в две строки, группа из четырёх фактов, абзац. */
export function DetailSkeleton() {
  return (
    <SkeletonFrame>
      <div className="grid gap-2">
        <Skeleton className="h-7 w-11/12 rounded-(--radius-inner)" />
        <Skeleton className="h-7 w-3/5 rounded-(--radius-inner)" />
      </div>
      <div className="mt-6">
        <SkeletonGroup rows={4} avatar={false} value />
      </div>
      <div className="mt-6 grid gap-2.5">
        <Skeleton className="h-4 w-full rounded-full" />
        <Skeleton className="h-4 w-full rounded-full" />
        <Skeleton className="h-4 w-4/5 rounded-full" />
      </div>
    </SkeletonFrame>
  )
}

/** Дела: полоса-герой и три карточки дел. */
export function ActionsSkeleton() {
  return (
    <SkeletonFrame>
      <div data-skeleton-band>
        <Skeleton className="h-48 w-full rounded-(--radius-card)" />
      </div>
      <div className="mt-4 grid gap-2.5">
        {[0, 1, 2].map((i) => (
          <SkeletonCard key={i}>
            <div className="flex items-center gap-3">
              <Skeleton className="size-7 shrink-0 rounded-full" />
              <div className="grid flex-1 gap-2">
                <Skeleton className={`h-4 rounded-full ${i % 2 ? 'w-1/2' : 'w-3/4'}`} />
                <Skeleton className="h-3.5 w-1/3 rounded-full" />
              </div>
            </div>
          </SkeletonCard>
        ))}
      </div>
    </SkeletonFrame>
  )
}

/** Календарь: ряд чипов команд, строка месяца со стрелками, сетка из пяти недель. */
export function CalendarSkeleton() {
  return (
    <SkeletonFrame>
      <div data-skeleton-calendar className="mb-3 flex gap-2">
        <Skeleton className="h-11 w-32 rounded-(--radius-pill)" />
        <Skeleton className="h-11 w-40 rounded-(--radius-pill)" />
      </div>
      <div className="mb-3 flex items-center justify-between">
        <Skeleton className="size-11 rounded-full" />
        <Skeleton className="h-5 w-32 rounded-full" />
        <Skeleton className="size-11 rounded-full" />
      </div>
      <div className="grid gap-2">
        {[0, 1, 2, 3, 4].map((i) => (
          <Skeleton key={i} className="h-16 w-full rounded-(--radius-inner)" />
        ))}
      </div>
    </SkeletonFrame>
  )
}

// --- Сессия и доступ ---

type Gate = 'auth' | 'whitelist'

/** `detail` бэкенда (`api/deps.py`), когда пользователя нет в вайтлисте. */
const WHITELIST_DETAIL = 'Вас нет в списке участников'

const SESSION_TITLE = 'Сессия устарела'
const SESSION_TEXT = 'Закройте мини-апп и откройте его снова из бота.'
const SESSION_CLOSE = 'Закрыть мини-апп'
const OUTSIDE_TITLE = 'Откройте из Telegram'
const OUTSIDE_TEXT = 'Мини-апп работает внутри Telegram — откройте его кнопкой в боте.'
const NO_ACCESS_TITLE = 'Нет доступа'
const NO_ACCESS_TEXT = 'Вас нет в списке участников. Попросите администратора добавить вас.'

function gateOf(e: unknown): Gate | null {
  if (!(e instanceof ApiError)) return null
  if (e.kind === 'auth') return 'auth'
  if (e.kind === 'forbidden' && e.detail === WHITELIST_DETAIL) return 'whitelist'
  return null
}

/** Ошибка могла лечь в кеш раньше подписки (запрос до монтирования, гонка рендера и эффекта). */
function gateInCache(client: QueryClient): Gate | null {
  for (const q of client.getQueryCache().getAll()) {
    const g = gateOf(q.state.error)
    if (g) return g
  }
  for (const mu of client.getMutationCache().getAll()) {
    const g = gateOf(mu.state.error)
    if (g) return g
  }
  return null
}

/** Экран гейта: по центру, без таббара и без «Назад» — уйти можно только закрыв мини-апп. */
function GateScreen({ icon, title, text, action }: { icon: ReactNode; title: string; text: string; action?: ReactNode }) {
  useBackButton(null)
  return (
    <section className="grid justify-items-center gap-4 py-16 text-center">
      {icon}
      <div className="grid max-w-xs gap-2">
        <h1 className="m-0 text-title-2 text-ink">{title}</h1>
        <p className="m-0 text-body text-muted">{text}</p>
      </div>
      {action}
    </section>
  )
}

/**
 * Над роутами: 401 на любом запросе или действии — «Сессия устарела» (вне Telegram —
 * «Откройте из Telegram»), 403 «нет в вайтлисте» — «Нет доступа». Вместо `children`, то есть
 * и без таббара. Однажды сработав, не отпускает: initData не обновится без перезапуска.
 */
export function AuthGate({ children }: { children: ReactNode }) {
  const client = useQueryClient()
  const [gate, setGate] = useState<Gate | null>(() => gateInCache(client))

  useEffect(() => {
    const hit = (g: Gate | null) => {
      if (g) setGate((cur) => cur ?? g)
    }
    const offQueries = client.getQueryCache().subscribe((event) => {
      if (event.type === 'updated' && event.action.type === 'error') hit(gateOf(event.action.error))
    })
    const offMutations = client.getMutationCache().subscribe((event) => {
      if (event.type === 'updated' && event.action.type === 'error') hit(gateOf(event.action.error))
    })
    // между первым рендером и подпиской ошибка могла успеть лечь в кеш
    hit(gateInCache(client))
    return () => {
      offQueries()
      offMutations()
    }
  }, [client])

  // В демо истечение сессии обрабатывает DemoGate, а не экран авторизации Telegram.
  if (isDemo && gate) {
    return <GateScreen icon={<AlertBadge />} title="Вернуться в демо" text="Выберите учебный профиль заново."
      action={<Button onClick={chooseAgain}>Выбрать профиль</Button>} />
  }
  if (gate === 'whitelist') {
    return <GateScreen icon={<AlertBadge />} title={NO_ACCESS_TITLE} text={NO_ACCESS_TEXT} />
  }
  if (gate === 'auth') {
    if (!isInTelegram()) {
      return (
        <GateScreen
          icon={
            <span className="grid size-14 place-items-center rounded-full bg-fill text-ink-2">
              <IconInfo width={28} height={28} />
            </span>
          }
          title={OUTSIDE_TITLE}
          text={OUTSIDE_TEXT}
        />
      )
    }
    return (
      <GateScreen
        icon={<AlertBadge />}
        title={SESSION_TITLE}
        text={SESSION_TEXT}
        action={
          <Button variant="primary" size="md" onClick={closeMiniApp}>
            {SESSION_CLOSE}
          </Button>
        }
      />
    )
  }
  return <>{children}</>
}

// --- Тосты (§1.14) ---

type ShownToast = ToastInput & { seq: number }

/**
 * Один тост за раз над таббаром и над шторками; новый заменяет старый, у заменённого
 * зовётся `onTimeout` (его «Вернуть» больше не нажать — действие состоялось). Live-регионы
 * постоянные: `status` для `undo` и `info`, отдельный assertive — для ошибки (`role="alert"`
 * появляется вместе с ней: пустой постоянный alert путал бы поиск ошибок на экране).
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [current, setCurrent] = useState<ShownToast | null>(null)
  const now = useRef<ShownToast | null>(null)
  const seq = useRef(0)
  // тост, который закрыли «Вернуть»: его onClose — не таймаут
  const undone = useRef(0)
  const put = (t: ShownToast | null) => {
    now.current = t
    setCurrent(t)
  }

  const show = useCallback((input: ToastInput) => {
    const prev = now.current
    const t: ShownToast = { ...input, seq: ++seq.current }
    put(t)
    prev?.onTimeout?.()
    return () => {
      if (now.current?.seq === t.seq) put(null)
    }
  }, [])
  const api = useMemo<ToastApi>(() => ({ show }), [show])

  const toast = current && (
    <UndoToast
      key={current.seq}
      standalone={false}
      kind={current.kind}
      message={current.text}
      timeoutMs={current.durationMs ?? TOAST_MS[current.kind]}
      onUndo={() => {
        undone.current = current.seq
        current.onUndo?.()
      }}
      onClose={() => {
        if (now.current?.seq !== current.seq) return
        put(null)
        if (undone.current !== current.seq) current.onTimeout?.()
      }}
    />
  )
  const error = current?.kind === 'error'

  return (
    <ToastContext.Provider value={api}>
      {children}
      {createPortal(
        <ToastLayer active={current !== null}>
          <div role="status" aria-live="polite">
            {!error && toast}
          </div>
          <div aria-live="assertive">{error && <div role="alert">{toast}</div>}</div>
        </ToastLayer>,
        document.body,
      )}
    </ToastContext.Provider>
  )
}
