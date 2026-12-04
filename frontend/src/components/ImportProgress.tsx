import { useEffect, useRef, useState } from 'react'
import type { components } from '../api/schema'
import type { Draft } from '../lib/draft'
import { haptic } from '../lib/haptics'
import {
  FIELD_LEAD_MS, FIELD_PAUSE_MS, FILL_FIELDS, type FillValue, fillValue, LIST_ANIMATED, LIST_STAGGER_MS, LONG_FADE_MS,
  TYPE_MS_PER_CHAR, typedChars, typeTicks, valueDuration,
} from '../lib/importFill'
import { IconCheck } from './icons'
import { FillBadge } from './ui'

type Step = components['schemas']['ImportStep']
type StepState = 'done' | 'now' | 'pending'

const STEPS: { key: Step; label: string }[] = [
  { key: 'fetch', label: 'Открываю страницу' },
  { key: 'render', label: 'Страница грузится скриптами — открываю в браузере' },
  { key: 'ai', label: 'ИИ читает анонс' },
  { key: 'check', label: 'Сверяю ссылки и даты со страницей' },
  { key: 'dups', label: 'Ищу похожие в каталоге' },
]

const STATE_SR: Record<StepState, string> = { done: ' — готово', now: ' — сейчас', pending: '' }

function StepDot({ state }: { state: StepState }) {
  if (state === 'done') {
    return (
      <span aria-hidden="true" className="inline-flex size-[18px] shrink-0 items-center justify-center rounded-full bg-ai text-ai-soft">
        <IconCheck width={12} height={12} />
      </span>
    )
  }
  // крутилка только без reduced-motion: иначе — статичное кольцо цвета ИИ
  const look = state === 'now' ? 'border-ai border-t-transparent motion-safe:animate-spin' : 'border-rule'
  return <span aria-hidden="true" className={`size-[18px] shrink-0 rounded-full border-2 ${look}`} />
}

/** Шаги разбора по факту от сервера: пройденные — галочка, текущий — крутилка, `render` —
 *  только если был. Секундомер — от старта задачи. */
export function ImportSteps({
  step, done, finished, startedAt,
}: { step: Step | null; done: readonly Step[]; finished: boolean; startedAt: number }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (finished) return
    const t = window.setInterval(() => setNow(Date.now()), 250)
    return () => window.clearInterval(t)
  }, [finished])
  const state = (k: Step): StepState => (finished || done.includes(k) ? 'done' : step === k ? 'now' : 'pending')
  const shown = STEPS.filter((s) => s.key !== 'render' || done.includes('render') || step === 'render')
  return (
    <div className="relative mt-3">
      <span aria-hidden="true" data-num className="absolute top-0 right-0 text-xs text-muted">
        {Math.max(0, Math.floor((now - startedAt) / 1000))} с
      </span>
      <ul aria-live="polite" aria-label="Разбор ссылки" className="m-0 grid list-none gap-2 p-0 pr-10">
        {shown.map((s) => {
          const st = state(s.key)
          return (
            <li
              key={s.key}
              data-state={st}
              aria-current={st === 'now' ? 'step' : undefined}
              className={`flex items-center gap-2.5 text-sm ${st === 'now' ? 'font-semibold text-ink' : st === 'done' ? 'text-ink-2' : 'text-muted'}`}
            >
              <StepDot state={st} />
              <span>{s.label}</span>
              <span className="sr-only">{STATE_SR[st]}</span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function Skeleton({ i, long }: { i: number; long: boolean }) {
  const w = ['w-3/5', 'w-2/5', 'w-4/5'][i % 3]
  return (
    <>
      <div className={`import-skel ${w}`} />
      {long && <div className="import-skel mt-1.5 w-4/5" />}
    </>
  )
}

function Value({ v, tick, filling }: { v: FillValue; tick: number; filling: boolean }) {
  if (v.kind === 'text') {
    const n = filling ? typedChars(v.text, tick) : v.text.length
    return <span className={`text-base font-semibold ${filling ? 'type-caret' : ''}`}>{v.text.slice(0, n)}</span>
  }
  if (v.kind === 'long') {
    return (
      <p className="m-0 line-clamp-4 text-sm text-ink-2 motion-safe:animate-fade-in" style={{ animationDuration: `${LONG_FADE_MS}ms` }}>
        {v.text}
      </p>
    )
  }
  const rest = v.items.length - LIST_ANIMATED
  return (
    <ul className="m-0 grid list-none gap-1 p-0">
      {v.items.slice(0, LIST_ANIMATED).map((it, i) => (
        <li key={i} className="text-sm motion-safe:animate-pop" style={{ animationDelay: `${i * LIST_STAGGER_MS}ms` }}>
          <b>{it.title}</b> {it.note && <small className="text-muted">{it.note}</small>}
        </li>
      ))}
      {rest > 0 && <li className="text-sm text-muted">и ещё {rest}</li>}
    </ul>
  )
}

/** Форма-заготовка импорта. Пока `draft` нет — у каждого поля метка «✦ ИИ» и мерцающая
 *  заглушка; с `draft` поля заполняются по очереди сверху вниз (короткие печатаются, описание
 *  проявляется, этапы и кейсы выпадают списком), на каждое — `haptic.tick()`. Потом `onDone`. */
export function ImportFill({ draft, onDone }: { draft: Draft | null; onDone: () => void }) {
  const [idx, setIdx] = useState(0)
  const [tick, setTick] = useState(0)
  const boxes = useRef<(HTMLDivElement | null)[]>([])
  const done = useRef(onDone)
  useEffect(() => {
    done.current = onDone
  })

  useEffect(() => {
    if (!draft) return
    if (idx >= FILL_FIELDS.length) {
      done.current()
      return
    }
    const v = fillValue(FILL_FIELDS[idx].key, draft)
    haptic.tick()
    boxes.current[idx]?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
    const timers: number[] = []
    if (v?.kind === 'text') {
      for (let i = 1; i <= typeTicks(v.text); i++) {
        timers.push(window.setTimeout(() => setTick(i), FIELD_LEAD_MS + i * TYPE_MS_PER_CHAR))
      }
    }
    timers.push(
      window.setTimeout(() => {
        setTick(0)
        setIdx(idx + 1)
      }, FIELD_LEAD_MS + valueDuration(v) + FIELD_PAUSE_MS),
    )
    return () => timers.forEach((t) => window.clearTimeout(t))
  }, [draft, idx])

  return (
    <div className="mt-3 grid gap-2.5">
      {FILL_FIELDS.map((f, i) => {
        const v = draft ? fillValue(f.key, draft) : null
        const phase = !draft || i > idx ? 'wait' : i === idx ? 'filling' : 'filled'
        const missing = phase !== 'wait' && !v
        const long = f.key === 'description'
        return (
          <div
            key={f.key}
            ref={(el) => {
              boxes.current[i] = el
            }}
            className={`rounded-(--radius-inner) bg-surface px-3 py-2.5 shadow-(--shadow-lift) transition-shadow duration-(--dur-short) ${
              phase === 'filling' ? 'ring-2 ring-ai' : ''
            } ${phase === 'filled' ? 'motion-safe:animate-pop' : ''}`}
          >
            <div className="mb-1.5 flex items-center justify-between gap-2 text-sm text-muted">
              <span>{f.label}</span>
              <span aria-hidden={phase === 'wait' || undefined}>
                <FillBadge ai={!missing} />
              </span>
            </div>
            <div aria-hidden={phase !== 'filled' || undefined} className="min-h-[22px] leading-snug">
              {phase === 'wait' ? (
                <Skeleton i={i} long={long} />
              ) : missing ? (
                <span className="text-sm text-muted">не нашёл, заполни</span>
              ) : (
                <Value v={v!} tick={tick} filling={phase === 'filling'} />
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}
