import { demoStorage } from '../demo/session'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { LayoutGroup } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { api } from '../api/client'
import type { components } from '../api/schema'
import ActionLink from '../components/ActionLink'
import Countdown from '../components/Countdown'
import Object3D from '../components/Object3D'
import { ActionsSkeleton, EmptyState, ErrorState, useToast } from '../components/feedback'
import { IconMore, IconTasks } from '../components/icons'
import { TeamDot } from '../components/list'
import { ActionSheet } from '../components/sheets'
import SwipeRow from '../components/SwipeRow'
import { Band, Card, Check, Chip, IconButton, ScreenTitle, Segmented } from '../components/ui'
import { humanError, unwrap, useMe } from '../lib/api'
import { isHot, isOverdue, nearestFuture, snoozeTarget, timeLeft } from '../lib/deadline'
import { formatMsk } from '../lib/format'
import { haptic } from '../lib/haptics'
import { useBackButton } from '../lib/telegram'
import CalendarView, { NoTeamsState } from './CalendarView'

type Action = components['schemas']['MyActionOut']

const WATCH = 'absolute -top-1.5 -right-2.5 size-[150px]'

/** Секундомер стоит: считать не до чего — только постер, без сцены. */
function StoppedWatch() {
  return (
    <div role="img" aria-label="Секундомер стоит" className={WATCH}>
      <span aria-hidden="true" className="contact-shadow" />
      <img src="/3d/stopwatch.png" alt="" draggable={false} className="absolute inset-0 size-full object-contain" />
    </div>
  )
}

type View = 'list' | 'calendar'
const VIEWS: readonly { value: View; label: string }[] = [
  { value: 'list', label: 'Список' },
  { value: 'calendar', label: 'Календарь' },
]

const NO_ACTIONS = {
  title: 'Дел нет',
  text: 'Когда команда участвует в хаке, здесь появятся сроки и задачи.',
}
const SWIPE_HINT = 'Смахните дело вправо — готово, влево — отложить.'
const SWIPE_HINT_KEY = demoStorage('hk:swipe-hint')
const SNOOZE_LABEL = { evening: 'Отложить до вечера', morning: 'Отложить до утра' } as const
const SWIPE_SNOOZE_LABEL = { evening: 'До вечера', morning: 'До утра' } as const

/** «Дела»: список (`/my`) или календарь команд (`/my?view=calendar`). Вид — в URL, чтобы
 *  «Назад» с экрана участия возвращал в календарь, а ссылка «Календарь команды» вела прямо в него.
 *  Шапка — заголовок и переключатель — одна на оба вида: вид меняется под ней, ничего не прыгает. */
export default function MyActions() {
  useBackButton(null)
  const [params, setParams] = useSearchParams()
  const view: View = params.get('view') === 'calendar' ? 'calendar' : 'list'
  return (
    <section>
      <div className="mt-1 mb-3.5 flex min-h-11 items-center">
        <ScreenTitle>Дела</ScreenTitle>
      </div>
      {/* смена вида сбрасывает и состояние календаря (команда, месяц, день) */}
      <Segmented<View>
        label="Вид"
        value={view}
        options={VIEWS}
        onChange={(v) => setParams(v === 'calendar' ? { view: v } : {}, { replace: true })}
        block
      />
      <div className="mt-3.5">{view === 'calendar' ? <CalendarView /> : <ActionsList />}</div>
    </section>
  )
}

function ActionsList() {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const me = useMe()
  const { data, isPending, error, refetch } = useQuery({
    queryKey: ['my-actions'],
    queryFn: async () => unwrap(await api.GET('/api/me/actions'), 'Не удалось загрузить дела'),
  })
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['my-actions'] })
    qc.invalidateQueries({ queryKey: ['participation'] })
  }
  // точка цвета команды в подзаголовке: в деле только имя команды, цвет — из /me
  const colorOf = new Map((me.data?.teams ?? []).map((t) => [t.name, t.color]))

  // Счётчик возвратов строки: смена resetKey ставит улетевшую строку на место.
  const [returns, setReturns] = useState<Record<number, number>>({})
  const bringBack = (id: number) => setReturns((r) => ({ ...r, [id]: (r[id] ?? 0) + 1 }))
  // Один тост на приложение: новое «Сделано» заменяет прежний (у того «Вернуть» уже не нажать).
  const toast = useToast()
  // тост «Сделано» живёт, пока открыт экран (как раньше, когда он был частью экрана)
  const dismissToast = useRef<() => void>(() => {})
  useEffect(() => () => dismissToast.current(), [])
  // ошибка действия в карточке (отметка, «отложить», «Вернуть») — тост-ошибка, а не плашка над
  // списком, которая висела бы до следующего успешного действия (спека §1.8)
  const failed = (e: unknown) => {
    toast.show({ kind: 'error', text: humanError(e) })
  }

  // Подсказка про свайпы — один раз на устройство, при первом визите с делами (вместо
  // постоянной подписи). Без хранилища не показываем: иначе она приходила бы каждый раз.
  const hasActions = (data?.length ?? 0) > 0
  useEffect(() => {
    if (!hasActions) return
    try {
      if (localStorage.getItem(SWIPE_HINT_KEY)) return
      localStorage.setItem(SWIPE_HINT_KEY, '1')
    } catch {
      return
    }
    toast.show({ kind: 'info', text: SWIPE_HINT })
  }, [hasActions, toast])

  // Отметки по строкам: 'pending' — запрос в пути, 'done' — прошёл, но перезапрос ещё отдаёт дело.
  // Такая строка остаётся отмеченной и без свайпа, пока дело не уйдёт из data (или не вернут).
  const [marks, setMarks] = useState<Record<number, 'pending' | 'done'>>({})
  const mark = (id: number, v: 'pending' | 'done' | null) =>
    setMarks((cur) => {
      const next = { ...cur }
      if (v) next[id] = v
      else delete next[id]
      return next
    })
  const [seenData, setSeenData] = useState(data)
  if (seenData !== data) {
    setSeenData(data)
    if (data) {
      const ids = new Set(data.map((a) => a.state_id))
      const kept = Object.entries(marks).filter(([id]) => ids.has(Number(id)))
      if (kept.length !== Object.keys(marks).length) setMarks(Object.fromEntries(kept))
    }
  }

  const done = useMutation({
    mutationFn: async (id: number) =>
      unwrap(await api.POST('/api/actions/{state_id}/done', { params: { path: { state_id: id } } }), 'Не удалось отметить'),
    onMutate: (id) => mark(id, 'pending'),
    onSuccess: (_, id) => {
      mark(id, 'done')
      haptic.success()
      // запрос ушёл сразу; «Вернуть» — отдельный undo (спека §1.13), тайминг прежний — 4 с
      dismissToast.current = toast.show({
        kind: 'undo',
        text: 'Сделано',
        durationMs: 4000,
        onUndo: () => {
          mark(id, null)
          bringBack(id)
          undo.mutate(id)
        },
      })
      refresh()
    },
    // «Сделано» не закрепилось — строка возвращается, причина — тостом (спека §1.8)
    onError: (e, id) => {
      mark(id, null)
      bringBack(id)
      failed(e)
    },
  })
  const snooze = useMutation({
    mutationFn: async (id: number) =>
      unwrap(await api.POST('/api/actions/{state_id}/snooze', { params: { path: { state_id: id } } }), 'Не удалось отложить'),
    onSuccess: refresh,
    onError: failed,
  })
  const undo = useMutation({
    mutationFn: async (id: number) =>
      unwrap(await api.POST('/api/actions/{state_id}/undo', { params: { path: { state_id: id } } }), 'Не удалось вернуть'),
    onError: failed,
    onSettled: refresh,
  })

  // один импульс на жест: «medium» здесь, у пункта меню и свайпа своего «tap» нет
  const putOff = (id: number) => {
    haptic.snooze()
    snooze.mutate(id)
  }

  // «Сейчас» для полосы и карточек: раз в минуту и когда отсчёт полосы дошёл до нуля.
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), 60_000)
    return () => window.clearInterval(t)
  }, [])

  // меню «⋯» одно на экран: для какого дела открыто
  const [menuFor, setMenuFor] = useState<Action | null>(null)
  const target = snoozeTarget(now)

  if (isPending) return <ActionsSkeleton />
  if (error) return <ErrorState title="Не удалось загрузить дела" error={error} onRetry={() => void refetch()} />
  if (me.data?.teams.length === 0)
    return <NoTeamsState />
  // пусто: «нет команд» или «дел нет» решает /me — пока он в пути, не гадаем
  if (data.length === 0 && me.isPending) return <ActionsSkeleton />
  if (data.length === 0) return <EmptyState icon={<IconTasks />} {...NO_ACTIONS} />

  const sorted = [...data].sort((a, b) =>
    a.due_at && b.due_at ? Date.parse(a.due_at) - Date.parse(b.due_at) : a.due_at ? -1 : b.due_at ? 1 : 0,
  )
  const nearest = nearestFuture(sorted, now)

  return (
    <>
      <Band>
        <div className="flex min-h-[164px] flex-col">
          {nearest?.due_at ? (
            <>
              <span className="text-subhead text-band-muted">Ближайший дедлайн</span>
              <h2 className="m-0 mt-1 line-clamp-3 max-w-[190px] text-title-2 break-words hyphens-auto">
                {nearest.event_title}
              </h2>
              <span className="mt-1 line-clamp-2 max-w-[190px] text-subhead text-band-muted">{nearest.hack_title}</span>
              <Countdown
                key={nearest.state_id}
                due={nearest.due_at}
                onElapsed={() => setNow(new Date())}
                className="relative mt-auto pt-4.5"
              />
              {/* у Object3D свой relative — позиционирует обёртка */}
              <div className={WATCH}>
                <Object3D kind="stopwatch" label="Секундомер до дедлайна" className="size-full" />
              </div>
            </>
          ) : (
            <>
              <h2 className="m-0 mt-auto max-w-[190px] text-title-2">Сроков нет</h2>
              <span className="mt-1 max-w-[190px] text-subhead text-band-muted">Ни одного будущего срока</span>
              <StoppedWatch />
            </>
          )}
        </div>
      </Band>

      <h2 className="m-0 mt-5 mb-2 px-1 text-title-3">Ближайшие</h2>

      <ul className="m-0 grid list-none gap-2.5 p-0">
        {/* строки меряются вместе: улетела одна — подтягиваются все соседи */}
        <LayoutGroup>
          {sorted.map((a) => {
            const overdue = a.due_at ? isOverdue(a.due_at, now) : false
            const hot = a.due_at ? isHot(a.due_at, now) : false
            const marked = a.state_id in marks
            const color = colorOf.get(a.team_name)
            return (
              <SwipeRow
                key={a.state_id}
                resetKey={returns[a.state_id] ?? 0}
                disabled={marked}
                snoozeLabel={SWIPE_SNOOZE_LABEL[target]}
                onDone={() => done.mutate(a.state_id)}
                onSnooze={() => putOff(a.state_id)}
              >
                <Card className="grid grid-cols-[auto_1fr_auto] gap-x-3 gap-y-0.5">
                  <div className="row-span-2 pt-0.5">
                    <Check
                      checked={marked}
                      disabled={marked}
                      aria-label={`Отметить: ${a.event_title}`}
                      onChange={() => done.mutate(a.state_id)}
                    />
                  </div>
                  <div className="min-w-0 text-headline break-words" data-title>
                    {a.event_title}
                  </div>
                  <div className="row-span-2 self-center text-right">
                    {overdue ? (
                      <Chip tone="deadline">просрочено</Chip>
                    ) : a.due_at ? (
                      <span data-num className={`block text-title-2 leading-none ${hot ? 'text-accent' : ''}`}>
                        {timeLeft(a.due_at, now)}
                      </span>
                    ) : (
                      <span className="block text-body text-muted">без срока</span>
                    )}
                    {a.due_at && (
                      <span data-num className="mt-1 block text-footnote whitespace-nowrap text-muted">
                        {formatMsk(a.due_at)}
                      </span>
                    )}
                  </div>
                  {/* одна строка: точка цвета команды, команда, хак — одинаковые дела двух команд различимы */}
                  <p className="m-0 flex min-w-0 items-center gap-1.5 text-subhead text-muted">
                    {color !== undefined && <TeamDot color={color} />}
                    <span className="min-w-0 truncate">
                      {a.team_name}, {a.hack_title}
                    </span>
                  </p>
                  <div className="col-span-2 col-start-2 mt-2 flex flex-wrap items-center gap-2">
                    {a.snoozed_until && <Chip tone="muted">отложено до {formatMsk(a.snoozed_until)}</Chip>}
                    {a.action_url && <ActionLink href={a.action_url} title={a.event_title} />}
                    <IconButton
                      label={`Ещё: ${a.event_title}`}
                      icon={<IconMore />}
                      className="-my-1.5 -mr-2.5 ml-auto text-muted"
                      onClick={() => setMenuFor(a)}
                    />
                  </div>
                </Card>
              </SwipeRow>
            )
          })}
        </LayoutGroup>
      </ul>

      <ActionSheet
        open={menuFor !== null}
        title={menuFor?.event_title}
        actions={
          menuFor
            ? [
                // своего «tap» у пункта нет: один импульс — «medium» в putOff
                { label: SNOOZE_LABEL[target], haptic: false, onSelect: () => putOff(menuFor.state_id) },
                { label: 'Открыть участие', onSelect: () => navigate(`/p/${menuFor.participation_id}`) },
              ]
            : []
        }
        onClose={() => setMenuFor(null)}
      />
    </>
  )
}
