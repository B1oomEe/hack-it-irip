import { isDemo } from '../demo/session'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { api } from '../api/client'
import type { components } from '../api/schema'
import { errorText, humanError, unwrap } from '../lib/api'
import { isHot, useNow } from '../lib/deadline'
import { formatMsk } from '../lib/format'
import { haptic } from '../lib/haptics'
import ActionLink from './ActionLink'
import { useToast } from './feedback'
import ProposeDateSheet from './ProposeDateSheet'
import { Button, Check, Chip, usePressHaptic } from './ui'

type Ev = components['schemas']['TeamEventView']

const KIND: Record<Ev['kind'], string> = { personal: 'личное', team: 'командное', milestone: 'веха' }
const OVERDUE = 'просрочено'
const PROPOSE = 'Предложить другую дату'
const CHANGE_DATE = 'Изменить дату'
const NO_BOT = 'не запустил бота'
const PEOPLE = 'Отметки'
const marked = (k: number, n: number) => `${k} из ${n} отметились`

/** «личное» / «командное, отвечает {имя}» / «веха». */
function kindLine(ev: Ev): string {
  if (ev.kind === 'team' && ev.assignee) return `${KIND.team}, отвечает ${ev.assignee.display_name}`
  return KIND[ev.kind]
}

/**
 * Событие участия строкой таймлайна (спека §2, «Участие»): слева моя галочка, название, срок
 * (≤ 48 ч — красным текстом, прошёл и не отмечено — чип «просрочено»), вид и «k из n
 * отметились»; под текстом — «Перейти ↗», пока срок не прошёл. Тап по тексту раскрывает строку:
 * малые галочки людей и «Предложить другую дату» (участник) или «Изменить дату» (капитан).
 * Отменённое — приглушено и зачёркнуто, без действий. Возвращает `<li>` для `StageTimeline`.
 */
export default function EventRow({
  ev,
  partId,
  meId,
  canManage,
  onEdit,
}: {
  ev: Ev
  partId: number
  meId: number
  /** Капитан (или суперадмин): вместо предложения даты — «Изменить дату». */
  canManage: boolean
  /** «Изменить дату» у капитана: шторка ивента (`EventSheet`) поверх участия. */
  onEdit?: (ev: Ev) => void
}) {
  const qc = useQueryClient()
  const toast = useToast()
  const peopleId = useId()
  const press = usePressHaptic<HTMLButtonElement>()
  const [open, setOpen] = useState(false)
  const [proposing, setProposing] = useState(false)
  const mine = ev.statuses.find((s) => s.user.id === meId)
  const toggle = useMutation({
    mutationFn: async () => {
      const state_id = mine!.state_id
      const params = { params: { path: { state_id } } }
      if (mine!.done_at) {
        const r = await api.POST('/api/actions/{state_id}/undo', params)
        if (!r.response.ok) throw new Error(errorText(r.error, 'Не удалось снять отметку'))
      } else unwrap(await api.POST('/api/actions/{state_id}/done', params), 'Не удалось отметить')
    },
    onSuccess: () => {
      // успех только при отметке, не при снятии
      if (!mine?.done_at) haptic.success()
      qc.invalidateQueries({ queryKey: ['participation', partId] })
      qc.invalidateQueries({ queryKey: ['my-actions'] })
    },
    // отметка — действие в строке без шторки: причина сбоя — тостом (спека §1.8)
    onError: (e) => toast.show({ kind: 'error', text: humanError(e) }),
  })

  const now = useNow()
  const cancelled = !!ev.cancelled_at
  const milestone = ev.kind === 'milestone'
  const doneCount = ev.statuses.filter((s) => s.done_at).length
  // «отмечено» — моя отметка, а без неё — отметки всех, от кого событие ждёт
  const done = mine ? !!mine.done_at : ev.statuses.length > 0 && doneCount === ev.statuses.length
  const past = !!ev.due_at && new Date(ev.due_at).getTime() < now.getTime()
  const overdue = !cancelled && !milestone && past && !done
  // красный — только пока срок ещё можно успеть; отмеченному он уже не грозит
  const hot = !cancelled && !done && !!ev.due_at && isHot(ev.due_at, now)
  // прошедшему событию внешняя ссылка уже не нужна (регистрация закрыта, сдача прошла)
  const goUrl = !cancelled && !past ? ev.action_url : null
  const people = !milestone && ev.statuses.length > 0
  // одна прозрачная кнопка без «Перейти» — текстом по линии названия, а не с отступом 12px
  const shift = goUrl ? '' : '-ml-3'
  const kind = !open && people ? `${kindLine(ev)}, ${marked(doneCount, ev.statuses.length)}` : kindLine(ev)

  const due = ev.due_at && (
    <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
      {ev.opens_at && (
        <span data-num className="whitespace-nowrap">
          с {formatMsk(ev.opens_at)}
        </span>
      )}
      {overdue ? (
        <>
          <Chip tone="deadline">{OVERDUE}</Chip>
          <span data-num className="whitespace-nowrap">
            {formatMsk(ev.due_at)}
          </span>
        </>
      ) : (
        <span data-num className={`whitespace-nowrap ${hot ? 'text-accent-text' : ''}`}>
          до {formatMsk(ev.due_at)}
        </span>
      )}
    </span>
  )
  const text = (
    <>
      <span className={`block text-headline break-words ${cancelled ? 'line-through' : ''}`}>{ev.title}</span>
      <span className="mt-0.5 grid gap-0.5 text-subhead text-muted">
        {due}
        <span>{kind}</span>
      </span>
    </>
  )

  return (
    <li className={`flex items-start gap-3 pl-4 ${cancelled ? 'opacity-55' : ''}`}>
      {/* место галочки держится и без неё: названия в группе начинаются с одной линии */}
      <span className="mt-3.5 inline-flex size-6 shrink-0">
        {mine && !cancelled && (
          <Check
            aria-label={`Отметить: ${ev.title}`}
            checked={!!mine.done_at}
            disabled={toggle.isPending}
            onChange={() => toggle.mutate()}
          />
        )}
      </span>
      {/* разделитель — верхняя граница текстовой колонки, как у `Row` */}
      <div className="min-w-0 flex-1 border-t border-rule py-2.5 pr-4 [li:first-child>&]:border-t-0">
        {cancelled ? (
          <div className="py-0.5">{text}</div>
        ) : (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={peopleId}
            onClick={() => setOpen((v) => !v)}
            {...press}
            className="block w-full cursor-pointer rounded-(--radius-inner) border-0 bg-transparent p-0 py-0.5 text-left text-inherit"
          >
            {text}
          </button>
        )}
        <div id={peopleId} hidden={!open}>
          {open && people && (
            <ul aria-label={PEOPLE} className="m-0 mt-2.5 grid list-none gap-2 p-0">
              {ev.statuses.map((s) => (
                <li key={s.state_id} className="flex min-w-0 flex-wrap items-center gap-x-2 text-subhead">
                  <Check
                    readOnly
                    size="sm"
                    checked={!!s.done_at}
                    aria-label={`${s.user.display_name}: ${s.done_at ? 'отметился' : 'не отметился'}`}
                  />
                  <span className="text-ink-2">{s.user.display_name}</span>
                  {!isDemo && !s.has_started_bot && <span className="text-footnote text-muted">{NO_BOT}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
        {!cancelled && (goUrl || open) && (
          <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1">
            {goUrl && <ActionLink href={goUrl} title={ev.title} />}
            {open &&
              (canManage ? (
                onEdit && (
                  <Button variant="tertiary" size="sm" className={shift} onClick={() => onEdit(ev)}>
                    {CHANGE_DATE}
                  </Button>
                )
              ) : (
                <Button variant="tertiary" size="sm" className={shift} onClick={() => setProposing(true)}>
                  {PROPOSE}
                </Button>
              ))}
          </div>
        )}
      </div>
      {!canManage && !cancelled && (
        <ProposeDateSheet open={proposing} event={ev} onClose={() => setProposing(false)} />
      )}
    </li>
  )
}
