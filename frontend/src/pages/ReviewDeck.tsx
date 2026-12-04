import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { api, postReviewKeepalive } from '../api/client'
import BriefCard, { type ReviewCard } from '../components/BriefCard'
import { InlineError, PoolSkeleton, useToast } from '../components/feedback'
import { IconCheck, IconClose } from '../components/icons'
import HackEditSheet from '../components/HackEditSheet'
import SwipeRow from '../components/SwipeRow'
import { Button, Card } from '../components/ui'
import { errorText, unwrap } from '../lib/api'
import { haptic } from '../lib/haptics'
import { setClosingConfirmation } from '../lib/telegram'

type Decision = { id: number; title: string; approve: boolean; seq: number }

const FAILED = 'Не удалось применить решение'
const OFFLINE = 'Нет связи — решение не применено'
/** Решение по другой карточке раньше этого срока после прошлого — случайный второй тап. */
const DOUBLE_TAP_MS = 600

/** «Выглядывающие» из-под верхней карточки: только transform, без содержимого. */
const PEEK = ['translate-y-[10px] scale-[0.96]', 'translate-y-[20px] scale-[0.92]']

/**
 * Колода ревью: верхняя карточка-досье, свайп вправо — опубликовать сейчас, влево — отклонить.
 * Решение откладывается на время тоста «Вернуть»: POST уходит, когда тост закрылся сам,
 * следующее решение пришло раньше, экран ушёл или Mini App свернули/закрывают (тогда —
 * fetch с keepalive). Пока решение ждёт, Telegram переспрашивает перед закрытием.
 */
export default function ReviewDeck() {
  const qc = useQueryClient()
  const { data, isPending, error } = useQuery({
    queryKey: ['review'],
    queryFn: async () => unwrap(await api.GET('/api/review'), 'Не удалось загрузить очередь'),
    // пока ИИ собирает досье — переспрашиваем
    refetchInterval: (q) => (q.state.data?.some((c) => c.brief_status === 'pending') ? 5000 : false),
  })

  // Карточки, по которым решение принято (ждёт тоста или уже отправлено), — из колоды прочь.
  const [decided, setDecided] = useState<ReadonlySet<number>>(() => new Set())
  const setDecidedId = (id: number, on: boolean) =>
    setDecided((cur) => {
      if (cur.has(id) === on) return cur
      const next = new Set(cur)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })
  // Счётчик возвратов: смена resetKey ставит карточку на место.
  const [returns, setReturns] = useState<Record<number, number>>({})
  const bringBack = (id: number) => {
    setDecidedId(id, false)
    setReturns((r) => ({ ...r, [id]: (r[id] ?? 0) + 1 }))
  }
  const [failure, setFailure] = useState<string | null>(null)
  const toast = useToast()
  // снять тост решения, которое ушло не по его таймауту (свернули, ушли с экрана)
  const dismissToast = useRef<() => void>(() => {})
  // решение под открытым тостом; ref — чтобы коммит при уходе со страницы видел свежее
  const open = useRef<Decision | null>(null)
  /** Кладёт/снимает ждущее решение; подтверждение закрытия — только на переходах. */
  const hold = (d: Decision | null) => {
    const was = open.current !== null
    open.current = d
    if (was !== (d !== null)) setClosingConfirmation(d !== null)
  }
  const seq = useRef(0)
  // последнее принятое решение: защита от двойного тапа по следующей карточке
  const last = useRef<{ id: number; at: number } | null>(null)
  // коммит может закончиться после ухода с экрана — тогда без setState
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const [editId, setEditId] = useState<number | null>(null)

  // ушедшие из очереди карточки больше не держим в decided
  const [seenData, setSeenData] = useState(data)
  if (seenData !== data) {
    setSeenData(data)
    if (data) {
      const ids = new Set(data.map((c) => c.hack.id))
      const kept = [...decided].filter((id) => ids.has(id))
      if (kept.length !== decided.size) setDecided(new Set(kept))
    }
  }

  /** POST решения; keepalive — когда Mini App сворачивают и ответа можно не дождаться. */
  const commit = async (d: Decision, keepalive = false) => {
    let failed: string | null = null
    try {
      if (keepalive) {
        const res = await postReviewKeepalive(d.id, d.approve)
        if (!res.ok) failed = errorText(await res.json().catch(() => null), FAILED)
      } else {
        const r = await api.POST('/api/hackathons/{hack_id}/review', {
          params: { path: { hack_id: d.id } },
          body: { approve: d.approve },
        })
        if (!r.response.ok) failed = errorText(r.error, FAILED)
      }
    } catch {
      failed = OFFLINE
    }
    // при любом исходе сверяемся с сервером: решение могли принять и без нас
    qc.invalidateQueries({ queryKey: ['review'] })
    if (failed === null) {
      qc.invalidateQueries({ queryKey: ['hackathons'] })
      return
    }
    if (!mounted.current) return
    setFailure(failed)
    bringBack(d.id)
  }
  const latest = useRef({ commit, hold, bringBack })
  useEffect(() => {
    latest.current = { commit, hold, bringBack }
  })

  // ушли со страницы с открытым тостом — решение в силе, «Вернуть» над ним не висит
  useEffect(
    () => () => {
      const d = open.current
      latest.current.hold(null)
      if (!d) return
      dismissToast.current()
      void latest.current.commit(d)
    },
    [],
  )

  // Mini App свернули или закрывают — отправляем сразу, не дожидаясь тоста
  useEffect(() => {
    const flush = () => {
      const d = open.current
      if (!d) return
      latest.current.hold(null)
      dismissToast.current()
      void latest.current.commit(d, true)
    }
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush()
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', flush)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', flush)
    }
  }, [])

  const decide = (card: ReviewCard, approve: boolean) => {
    const id = card.hack.id
    if (decided.has(id) || open.current?.id === id) return
    const at = Date.now()
    if (last.current && last.current.id !== id && at - last.current.at < DOUBLE_TAP_MS) {
      // второй тап пришёлся на следующую карточку; если её унёс свайп — ставим на место
      setReturns((r) => ({ ...r, [id]: (r[id] ?? 0) + 1 }))
      return
    }
    last.current = { id, at }
    const prev = open.current
    if (prev) void commit(prev)
    if (approve) haptic.success()
    else haptic.snooze()
    setFailure(null)
    setDecidedId(id, true)
    const d = { id, title: card.hack.title, approve, seq: ++seq.current }
    hold(d)
    // у колоды своя отложенная логика; провайдер только рисует (тайминг прежний — 4 с)
    dismissToast.current = toast.show({
      kind: 'undo',
      text: `${approve ? 'Опубликовано' : 'Отклонено'} «${d.title}»`,
      durationMs: 4000,
      onUndo: () => {
        if (open.current?.seq !== d.seq) return
        latest.current.hold(null)
        latest.current.bringBack(d.id)
      },
      // закрылся сам или его сменил другой тост (не «Вернуть») — решение уходит на сервер
      onTimeout: () => {
        if (open.current?.seq !== d.seq) return
        latest.current.hold(null)
        void latest.current.commit(d)
      },
    })
  }

  // «Сейчас» для сроков регистрации: раз в минуту
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), 60_000)
    return () => window.clearInterval(t)
  }, [])

  const deck = (data ?? []).filter((c) => !decided.has(c.hack.id))
  const top = deck[0]

  return (
    <section className="mt-6">
      {/* счётчик — значением рядом с заголовком, приглушённым (спека §2: «На ревью · N») */}
      <div className="mb-2 flex min-h-8.5 items-baseline gap-2 px-1">
        <h2 className="m-0 text-title-3">На ревью</h2>
        {data && (
          <span data-num className="text-title-3 text-muted tabular-nums">
            {deck.length}
          </span>
        )}
      </div>
      {isPending && <PoolSkeleton />}
      <InlineError error={error} />
      {failure && <p role="alert">{failure}</p>}

      {data && !top && (
        <Card className="flex items-center gap-3">
          <IconCheck width={22} height={22} className="shrink-0 text-ink" />
          <span className="text-base font-bold">Очередь пуста</span>
        </Card>
      )}

      {top && (
        <>
          <div className="relative pb-5">
            {PEEK.slice(0, deck.length - 1)
              .map((cls, i) => (
                <div
                  key={cls}
                  aria-hidden="true"
                  className={`absolute inset-x-0 top-0 bottom-5 origin-bottom rounded-(--radius-card) bg-surface shadow-(--shadow-lift) ${cls}`}
                  style={{ opacity: 1 - 0.3 * (i + 1) }}
                />
              ))
              .reverse()}
            <ul className="relative m-0 list-none p-0">
              <SwipeRow
                key={top.hack.id}
                resetKey={returns[top.hack.id] ?? 0}
                onDone={() => decide(top, true)}
                onSnooze={() => decide(top, false)}
                snoozeFlies
                doneLabel="Опубликовать"
                snoozeLabel="Отклонить"
                doneIcon={<IconCheck width={22} height={22} />}
                snoozeIcon={<IconClose width={22} height={22} />}
              >
                <BriefCard card={top} now={now} />
              </SwipeRow>
            </ul>
          </div>
          {/* две равные колонки (minmax(0,1fr)): на 360–390px «Опубликовать» не вылезает за экран;
              «Править» — отдельной строкой под решениями */}
          <div data-deck-actions className="mt-1 grid grid-cols-2 gap-2">
            {/* у решений своя хаптика — без второго «tap» от кнопки */}
            <Button variant="secondary" haptic={false} className="min-w-0" onClick={() => decide(top, false)}>
              Отклонить
            </Button>
            <Button variant="primary" haptic={false} className="min-w-0" onClick={() => decide(top, true)}>
              Опубликовать
            </Button>
            <Button variant="secondary" className="col-span-2" onClick={() => setEditId(top.hack.id)}>
              Править
            </Button>
          </div>
          <p className="m-0 mt-2 text-center text-footnote text-muted">Свайп вправо: опубликовать, влево: отклонить</p>
        </>
      )}

      {editId !== null && <HackEditSheet id={editId} onClose={() => setEditId(null)} />}
    </section>
  )
}
