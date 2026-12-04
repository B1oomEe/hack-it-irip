import { useMutation } from '@tanstack/react-query'
import { useEffect, useId, useState } from 'react'
import { api } from '../api/client'
import type { components } from '../api/schema'
import { unwrap } from '../lib/api'
import { DAY_END } from '../lib/datetime'
import { opensAfterDue } from '../lib/draft'
import { isoToMskLocal, mskLocalToIso, withScheme } from '../lib/format'
import { haptic } from '../lib/haptics'
import { useApplyPart } from '../lib/part'
import { Group, TextRow } from './DraftForm'
import { useToast } from './feedback'
import { DateTimeField, type Option, SelectField } from './pickers'
import Sheet, { SheetFooter, useSheet } from './Sheet'
import { SheetHeader } from './sheets'
import { Button } from './ui'

type Part = components['schemas']['ParticipationView']
type Ev = components['schemas']['TeamEventView']
type Kind = components['schemas']['EventKind']

/** Тексты шторки ивента (спека §5). */
const NEW_TITLE = 'Новый ивент'
const EDIT_TITLE = 'Ивент'
const NAME = 'Название'
const NAME_FIXED = 'Из расписания хака — название не меняется'
const STAGE = 'Этап'
const KIND = 'Тип'
const OPENS = 'Открывается'
const DUE = 'Дедлайн'
const ASSIGNEE = 'Ответственный'
const ASSIGNEE_DEFAULT = 'По умолчанию — капитан или первый из состава'
const ACTION_URL = 'Ссылка действия'
const URL_HINT = 'https://'
const SAVE = 'Сохранить'
const SAVED = 'Сохранено'
const DELETE = 'Удалить ивент'
const OPENS_AFTER_DUE = 'Дедлайн раньше, чем «Открывается»'

const KIND_OPTIONS: Option<Kind>[] = [
  { value: 'personal', label: 'Личное', description: 'Галочка у каждого из состава' },
  { value: 'team', label: 'Командное', description: 'Одна галочка у ответственного' },
  { value: 'milestone', label: 'Веха', description: 'Просто дата, без галочек' },
]

/** Значение пикера (МСК) → момент API; день без времени — 23:59 этого дня, как читает сервер. */
function toIso(local: string): string | null {
  if (!local) return null
  return mskLocalToIso(local.includes('T') ? local : `${local}T${DAY_END}`)
}

type Form = { stageId: number; title: string; kind: Kind; opens: string; due: string; assignee: number; url: string }

function initialForm(part: Part, ev: Ev | null): Form {
  return {
    stageId: ev?.stage_id ?? part.stages[0]?.id ?? 0,
    title: ev?.title ?? '',
    kind: ev?.kind ?? 'team',
    opens: isoToMskLocal(ev?.opens_at),
    due: isoToMskLocal(ev?.due_at),
    assignee: ev?.assignee?.id ?? 0,
    url: ev?.action_url ?? '',
  }
}

const sameForm = (a: Form, b: Form) => (Object.keys(a) as (keyof Form)[]).every((k) => a[k] === b[k])

/**
 * Ивент участия в шторке (`tall`, спека §2 «Управление участием»): новый — с этапом и типом,
 * свой — с названием и ссылкой, унаследованный из расписания хака — название строкой только для
 * чтения, правятся даты и ответственный. «Ответственный» — только у командного. Закреплённая
 * «Сохранить», защита правок; у своего — «Удалить ивент»: шторка закрывается, удаление уходит
 * через `onDelete` (родитель держит «Вернуть»). `event = null` — новый ивент.
 */
export default function EventSheet({
  part,
  event,
  onDelete,
  onClose,
}: {
  part: Part
  event: Ev | null
  /** Удалить свой ивент — отложенно, с «Вернуть» (`useEventDelete`). */
  onDelete: (ev: Ev) => void
  /** Шторка закрылась (после анимации) — родитель размонтирует. */
  onClose: () => void
}) {
  const apply = useApplyPart(part.id)
  const toast = useToast()
  const [initial] = useState(() => initialForm(part, event))
  const [form, setForm] = useState(initial)
  // сохранили или удалили — правок, о которых спрашивать, больше нет
  const [done, setDone] = useState(false)
  const inherited = event !== null && event.base_event_id !== null
  const save = useMutation({
    mutationFn: async (f: Form) => {
      const due_at = toIso(f.due)
      const opens_at = toIso(f.opens)
      const team = f.kind === 'team'
      const url = f.url.trim() ? withScheme(f.url) : null
      if (event === null)
        return unwrap(
          await api.POST('/api/participations/{part_id}/events', {
            params: { path: { part_id: part.id } },
            body: {
              stage_id: f.stageId, title: f.title.trim(), kind: f.kind, due_at, opens_at,
              assignee_id: team ? f.assignee || null : null,
              action_url: url,
            },
          }),
          'Не удалось добавить ивент',
        )
      // null очищает поле, поэтому шлём только редактируемый набор: у унаследованных — даты
      // и ответственный; у своих — ещё название и ссылка. Ответственный — только у командного.
      const who = team ? { assignee_id: f.assignee || null } : {}
      return unwrap(
        await api.PATCH('/api/team-events/{event_id}', {
          params: { path: { event_id: event.id } },
          body: inherited
            ? { due_at, opens_at, ...who }
            : { title: f.title.trim(), due_at, opens_at, ...who, action_url: url },
        }),
        'Не удалось сохранить ивент',
      )
    },
    onSuccess: (v) => {
      apply(v)
      haptic.success()
      toast.show({ kind: 'info', text: SAVED })
      setDone(true)
    },
  })
  const changed = !sameForm(form, initial)
  return (
    <Sheet label={event ? EDIT_TITLE : NEW_TITLE} dirty={changed && !done} locked={save.isPending} onClose={onClose}>
      <EventBody
        part={part}
        event={event}
        inherited={inherited}
        form={form}
        setForm={setForm}
        changed={changed}
        done={done}
        pending={save.isPending}
        error={save.error}
        onSave={() => save.mutate(form)}
        onDelete={() => {
          setDone(true)
          if (event) onDelete(event)
        }}
      />
    </Sheet>
  )
}

function EventBody({
  part, event, inherited, form: f, setForm, changed, done, pending, error, onSave, onDelete,
}: {
  part: Part
  event: Ev | null
  inherited: boolean
  form: Form
  setForm: (u: (f: Form) => Form) => void
  changed: boolean
  done: boolean
  pending: boolean
  error: unknown
  onSave: () => void
  onDelete: () => void
}) {
  const { close } = useSheet()
  const formId = useId()
  // закрыть — после того как шторка увидела снятый `dirty`
  useEffect(() => {
    if (done) close()
  }, [done, close])
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((x) => ({ ...x, [k]: v }))
  const isNew = event === null
  const datesWrong = opensAfterDue({ opens_at: f.opens || null, due_at: f.due || null })
  const ready = (inherited || f.title.trim() !== '') && !datesWrong && (isNew || changed)
  const members = part.roster.map((r) => r.user)
  // ответственный, который уже не в составе, — тоже вариант, чтобы значение не пропало
  if (event?.assignee && !members.some((m) => m.id === event.assignee!.id)) members.push(event.assignee)
  const assignees: Option<number>[] = [
    { value: 0, label: ASSIGNEE_DEFAULT },
    ...members.map((m) => ({ value: m.id, label: m.display_name })),
  ]
  const stages: Option<number>[] = part.stages.map((s) => ({ value: s.id, label: s.title }))
  return (
    <>
      <SheetHeader title={isNew ? NEW_TITLE : EDIT_TITLE} />
      <form
        id={formId}
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          if (ready && !pending) onSave()
        }}
      >
        <Group label={isNew ? NEW_TITLE : EDIT_TITLE}>
          {inherited ? (
            <div className="px-4 pt-2.5 pb-2.5" data-field>
              <p className="m-0 text-footnote font-semibold text-muted">{NAME}</p>
              <p className="m-0 mt-0.5 text-body break-words text-ink">{f.title}</p>
              <p className="m-0 mt-1 text-footnote text-muted">{NAME_FIXED}</p>
            </div>
          ) : (
            <TextRow label={NAME} value={f.title} onChange={(v) => set('title', v)} />
          )}
          {isNew && <SelectField inset label={STAGE} value={f.stageId} options={stages} onChange={(v) => set('stageId', v)} />}
          {isNew && <SelectField inset label={KIND} value={f.kind} options={KIND_OPTIONS} onChange={(v) => set('kind', v)} />}
          <DateTimeField inset label={OPENS} value={f.opens} onChange={(v) => set('opens', v)} />
          <DateTimeField inset label={DUE} value={f.due} onChange={(v) => set('due', v)} error={datesWrong ? OPENS_AFTER_DUE : undefined} />
          {f.kind === 'team' && (
            <SelectField inset label={ASSIGNEE} value={f.assignee} options={assignees} onChange={(v) => set('assignee', v)} />
          )}
          {/* ссылка унаследованного — из расписания хака, её правит суперадмин в хаке */}
          {!inherited && <TextRow label={ACTION_URL} url placeholder={URL_HINT} value={f.url} onChange={(v) => set('url', v)} />}
        </Group>
      </form>
      {!isNew && !inherited && (
        <div className="mt-6">
          <Button variant="destructive" size="lg" block disabled={pending} onClick={onDelete}>
            {DELETE}
          </Button>
        </div>
      )}
      <SheetFooter error={error}>
        <Button type="submit" form={formId} variant="primary" size="lg" block disabled={!ready} pending={pending}>
          {SAVE}
        </Button>
      </SheetFooter>
    </>
  )
}
