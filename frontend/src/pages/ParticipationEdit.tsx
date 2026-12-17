import { isDemo } from '../demo/session'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Fragment, useEffect, useState } from 'react'
import { useLocation, useParams } from 'react-router-dom'
import { api } from '../api/client'
import type { components } from '../api/schema'
import ChatSheet from '../components/ChatSheet'
import EventSheet from '../components/EventSheet'
import StatusSheet from '../components/StatusSheet'
import { DetailSkeleton, EmptyState, ErrorState, InlineError, ListSkeleton, useToast } from '../components/feedback'
import { List, Row } from '../components/list'
import { type Option, SelectField, Stepper } from '../components/pickers'
import Sheet, { SheetFooter, useSheet } from '../components/Sheet'
import { SheetHeader } from '../components/sheets'
import { BackLink, Button, Check, Chip, DetailTitle, Overline, Segmented } from '../components/ui'
import { unwrap, useRefetchOnReturn } from '../lib/api'
import { STATUS_LABEL, STATUS_TONE, formatMsk, memberSubtitle, mskTodayIso } from '../lib/format'
import { haptic } from '../lib/haptics'
import { nextStatuses, useApplyPart, useEventDelete, usePart, withoutHidden } from '../lib/part'
import { useBackButton } from '../lib/telegram'
import PostSheet, { POST_TITLE } from './PostPreview'

type Part = components['schemas']['ParticipationView']
type Ev = components['schemas']['TeamEventView']
type Member = { id: number; display_name: string }

const TITLE = 'Управление участием'
const SETTINGS = 'Настройки участия'
const STATUS = 'Статус'
const ROSTER = 'Состав на хак'
const CASES = 'Кейсы'
const NO_CASES = 'не выбраны'
const SAVE = 'Сохранить'
const SAVED = 'Сохранено'
const NOT_CAPTAIN = 'Управлять участием может только капитан.'
const TO_PART = 'К участию'
const EVENTS = 'Ивенты'
const ADD_EVENT = 'Добавить ивент'
const NO_STAGES_NOTE = 'У хака нет этапов — свои ивенты добавить некуда. Попросите суперадмина поправить хак.'
const FROM_HACK = 'из хака'
const DATE_CHANGED = 'дата изменена'
const POST_GROUP = 'Пост в чат команды'
const NO_CHAT = 'чат не привязан'

/**
 * Строка ивента в «Ивенты» (спека §2): название, «до 15 ноя, 23:59» и ответственный, справа
 * чип «из хака» (унаследованный) или «дата изменена»; шеврон → `EventSheet`. Отменённый —
 * приглушён и зачёркнут, не открывается.
 */
function EventLine({ ev, onOpen }: { ev: Ev; onOpen: () => void }) {
  const cancelled = !!ev.cancelled_at
  const inherited = ev.base_event_id !== null
  const sub = (ev.due_at || ev.assignee) && (
    <span className="flex flex-wrap gap-x-2">
      {ev.due_at && (
        <span data-num className="tabular-nums">
          до {formatMsk(ev.due_at)}
        </span>
      )}
      {ev.assignee && <span>{ev.assignee.display_name}</span>}
    </span>
  )
  const chip = inherited ? <Chip tone="neutral">{ev.overridden ? DATE_CHANGED : FROM_HACK}</Chip> : undefined
  return (
    <Row
      title={cancelled ? <span className="line-through opacity-55">{ev.title}</span> : ev.title}
      subtitle={sub || undefined}
      trailing={chip}
      chevron={!cancelled}
      onClick={cancelled ? undefined : onOpen}
    />
  )
}

type PickProps = {
  title: string
  /** undefined — варианты ещё грузятся. */
  options: Option<number>[] | undefined
  /** Ошибка загрузки вариантов. */
  loadError?: unknown
  /** Отмеченные сейчас. */
  initial: number[]
  save: (ids: number[]) => Promise<Part>
  apply: (v: Part) => void
  onClose: () => void
}

/**
 * Мультивыбор с сохранением (`RosterSheet`, `CasesSheet`; спека §2): шторка `auto`, «Отмена»
 * и заголовок, галочки строками, закреплённая «Сохранить» активна только при изменениях.
 * Изменения — `dirty`: закрыть без сохранения спросит. Сохранили — тост «Сохранено», шторка
 * уезжает.
 */
function PickSheet({ title, options, loadError, initial, save, apply, onClose }: PickProps) {
  const toast = useToast()
  const [picked, setPicked] = useState<number[]>(initial)
  const [saved, setSaved] = useState(false)
  const mutation = useMutation({
    mutationFn: save,
    onSuccess: (v) => {
      apply(v)
      haptic.success()
      toast.show({ kind: 'info', text: SAVED })
      setSaved(true)
    },
  })
  const changed = picked.length !== initial.length || picked.some((x) => !initial.includes(x))
  return (
    <Sheet label={title} size="auto" dirty={changed && !saved} locked={mutation.isPending} onClose={onClose}>
      <PickBody
        title={title}
        options={options}
        loadError={loadError}
        picked={picked}
        setPicked={setPicked}
        changed={changed}
        saved={saved}
        // уходят в порядке вариантов, как показаны
        onSave={() => mutation.mutate((options ?? []).map((o) => o.value).filter((v) => picked.includes(v)))}
        pending={mutation.isPending}
        error={mutation.error}
      />
    </Sheet>
  )
}

function PickBody({
  title, options, loadError, picked, setPicked, changed, saved, onSave, pending, error,
}: Pick<PickProps, 'title' | 'options' | 'loadError'> & {
  picked: number[]
  setPicked: (f: (d: number[]) => number[]) => void
  changed: boolean
  saved: boolean
  onSave: () => void
  pending: boolean
  error: unknown
}) {
  const { close } = useSheet()
  // закрыть — после того как шторка увидела снятый `dirty`
  useEffect(() => {
    if (saved) close()
  }, [saved, close])
  const toggle = (v: number) => {
    haptic.tick()
    setPicked((d) => (d.includes(v) ? d.filter((x) => x !== v) : [...d, v]))
  }
  let body
  if (options !== undefined)
    body = (
      <div className="[&>section]:mt-2">
        <List aria-label={title}>
          {options.map((o) => {
            const checked = picked.includes(o.value)
            return (
              <Row
                key={o.value}
                role="checkbox"
                checked={checked}
                title={o.label}
                subtitle={o.description}
                leading={
                  // круг той же галочки; имя строки — её текст, поэтому круг скрыт
                  <span data-check aria-hidden="true" className="inline-flex">
                    <Check readOnly checked={checked} aria-label="" />
                  </span>
                }
                // отметка отвечает своим «tick»
                haptic={false}
                onClick={() => toggle(o.value)}
              />
            )
          })}
        </List>
      </div>
    )
  else if (loadError)
    body = (
      <div className="mt-2">
        <InlineError error={loadError} />
      </div>
    )
  else body = <ListSkeleton rows={3} />
  return (
    <>
      <SheetHeader title={title} />
      {body}
      <SheetFooter error={error}>
        <Button variant="primary" size="lg" block disabled={!changed || options === undefined} pending={pending} onClick={onSave}>
          {SAVE}
        </Button>
      </SheetFooter>
    </>
  )
}

/** Шторка завершения (спека §5). */
const FINISH = 'Завершить участие'
const OUTCOME = 'Итог'
const PLACE = 'Место'
const STAGE = 'Этап'
const MODE_OPTIONS = { place: 'Заняли место', stage: 'Дошли до этапа' } as const
const NO_STAGES = 'У хака нет этапов'
const FINISH_NOTE = {
  place: isDemo ? 'Итог попадёт в Витрину. Отменить завершение нельзя.' : 'Итог попадёт в Витрину, за 1–3 место бот поздравит команду в чате. Отменить завершение нельзя.',
  stage: 'Итог попадёт в Витрину, ивенты следующих этапов отменятся. Отменить завершение нельзя.',
} as const
const FINISHED = 'Участие завершено'
const finishLabel = (mode: keyof typeof MODE_OPTIONS, place: number, stage: string | undefined) =>
  mode === 'place' ? `Завершить: ${place} место` : `Завершить: этап «${stage ?? ''}»`

/** Этап по умолчанию: последний начавшийся (по датам этапов), иначе первый. */
function defaultStage(stages: Part['stages'], today: string): number | null {
  const started = stages.filter((s) => s.starts_on && s.starts_on <= today)
  return (started.at(-1) ?? stages[0])?.id ?? null
}

/**
 * Завершить участие (`FinishSheet`, `auto`; спека §2): сегмент «Заняли место / Дошли до этапа»,
 * место — `Stepper` (с 1), этап — `SelectField`; «ровно одно из двух» держит сам контрол, ошибки
 * после тапа нет. Итог — в тексте кнопки, последствия — подписью: шторка сама и есть
 * подтверждение. Этапы «после итогов» в выбор не входят.
 */
function FinishSheet({ part, onClose }: { part: Part; onClose: () => void }) {
  const apply = useApplyPart(part.id)
  const toast = useToast()
  const [done, setDone] = useState(false)
  const finish = useMutation({
    mutationFn: async (body: { place: number } | { stage_id: number }) =>
      unwrap(
        await api.POST('/api/participations/{part_id}/finish', { params: { path: { part_id: part.id } }, body }),
        'Не удалось завершить',
      ),
    onSuccess: (v) => {
      apply(v)
      haptic.success()
      toast.show({ kind: 'info', text: FINISHED })
      setDone(true)
    },
  })
  return (
    <Sheet label={FINISH} size="auto" locked={finish.isPending} onClose={onClose}>
      <FinishBody part={part} done={done} pending={finish.isPending} error={finish.error} onFinish={(b) => finish.mutate(b)} />
    </Sheet>
  )
}

function FinishBody({
  part, done, pending, error, onFinish,
}: {
  part: Part
  done: boolean
  pending: boolean
  error: unknown
  onFinish: (b: { place: number } | { stage_id: number }) => void
}) {
  const { close } = useSheet()
  useEffect(() => {
    if (done) close()
  }, [done, close])
  const stages = part.stages.filter((s) => !s.is_post_results)
  const [mode, setMode] = useState<keyof typeof MODE_OPTIONS>('place')
  const [place, setPlace] = useState(1)
  const [stageId, setStageId] = useState(() => defaultStage(stages, mskTodayIso()))
  const stage = stages.find((s) => s.id === stageId)
  const modes = [
    { value: 'place' as const, label: MODE_OPTIONS.place },
    { value: 'stage' as const, label: MODE_OPTIONS.stage, disabled: stages.length === 0, reason: stages.length === 0 ? NO_STAGES : undefined },
  ]
  return (
    <>
      <SheetHeader title={FINISH} />
      <div className="grid gap-4 pt-2">
        <Segmented<keyof typeof MODE_OPTIONS> block label={OUTCOME} value={mode} options={modes} onChange={setMode} />
        {mode === 'place' ? (
          <div className="flex min-h-13 items-center justify-between gap-3 rounded-(--radius-card) bg-surface py-1 pr-1 pl-4 outline outline-edge -outline-offset-1">
            <span className="text-body text-ink">{PLACE}</span>
            <Stepper aria-label={PLACE} value={place} onChange={setPlace} />
          </div>
        ) : (
          <div className="overflow-hidden rounded-(--radius-card) bg-surface outline outline-edge -outline-offset-1">
            <SelectField
              inset
              label={STAGE}
              value={stageId}
              options={stages.map((s) => ({ value: s.id, label: s.title }))}
              onChange={setStageId}
            />
          </div>
        )}
        <p className="m-0 px-4 text-footnote text-muted">{FINISH_NOTE[mode]}</p>
      </div>
      <SheetFooter error={error}>
        <Button
          variant="primary"
          size="lg"
          block
          disabled={mode === 'stage' && !stage}
          pending={pending}
          onClick={() => onFinish(mode === 'place' ? { place } : { stage_id: stage!.id })}
        >
          {finishLabel(mode, place, stage?.title)}
        </Button>
      </SheetFooter>
    </>
  )
}

type SheetKind = 'status' | 'roster' | 'cases' | 'finish' | 'post' | 'chat'

export default function ParticipationEdit() {
  const id = Number(useParams().id)
  const { data: p, isPending, error, refetch } = usePart(id)
  // и пока грузится, и на 404/403 «Назад» есть: к участию, а с недоступного — к командам
  useBackButton(p ? `/p/${id}` : '/teams')
  const team = useQuery({
    queryKey: ['team', p?.team.id],
    enabled: !!p?.can_manage,
    queryFn: async () =>
      unwrap(await api.GET('/api/teams/{team_id}', { params: { path: { team_id: p!.team.id } } }), 'Не удалось загрузить команду'),
  })
  // вернулись из Telegram, где привязывали чат: строка поста и шторка чата — по свежим данным
  useRefetchOnReturn(['participation', id], ['team', p?.team.id])
  const apply = useApplyPart(id)
  const { state } = useLocation()
  const [sheet, setSheet] = useState<SheetKind | null>(state?.pickCases ? 'cases' : null)
  // шторка ивента: ивент, «new» — новый
  const [editing, setEditing] = useState<Ev | 'new' | null>(null)
  const events = useEventDelete(id)

  const patch = async (body: { roster?: number[]; case_ids?: number[] }) =>
    unwrap(await api.PATCH('/api/participations/{part_id}', { params: { path: { part_id: id } }, body }), 'Не удалось сохранить')

  if (isPending)
    return (
      <section>
        <DetailSkeleton />
      </section>
    )
  // сбой фонового перезапроса при уже показанном участии — экран остаётся
  if (!p)
    return (
      <section>
        <ErrorState title="Не удалось загрузить участие" error={error} onRetry={() => void refetch()} backTo="/teams" />
      </section>
    )

  const head = (
    <>
      <BackLink to={`/p/${id}`}>{p.hackathon.title}</BackLink>
      <Overline>{p.hackathon.title}</Overline>
      <DetailTitle>{TITLE}</DetailTitle>
    </>
  )
  if (!p.can_manage)
    return (
      <section>
        {head}
        <EmptyState title={NOT_CAPTAIN} action={{ label: TO_PART, to: `/p/${id}`, variant: 'secondary' }} />
      </section>
    )

  const members: Member[] = p.roster.map((r) => r.user)
  const rosterIds = members.map((m) => m.id)
  const selected = p.cases.filter((c) => c.selected)
  const canChangeStatus = nextStatuses(p).length > 0
  const rosterOptions = team.data?.members.map((m) => ({ value: m.id, label: m.display_name, description: memberSubtitle(m) }))
  const caseOptions = p.cases.map((c) => ({ value: c.id, label: c.title, description: c.track ? `Трек: ${c.track}` : undefined }))
  const stages = withoutHidden(p.stages, events.hidden)

  return (
    <section>
      {head}
      <List aria-label={SETTINGS}>
        <Row
          title={STATUS}
          trailing={<Chip tone={STATUS_TONE[p.status]}>{STATUS_LABEL[p.status]}</Chip>}
          chevron={canChangeStatus}
          onClick={canChangeStatus ? () => setSheet('status') : undefined}
        />
        <Row
          title={ROSTER}
          trailing={
            <span data-num className="tabular-nums">
              {team.data ? `${rosterIds.length} из ${team.data.members.length}` : rosterIds.length}
            </span>
          }
          chevron
          onClick={() => setSheet('roster')}
        />
        {p.cases.length > 0 && (
          <Row
            title={CASES}
            trailing={<span className="block max-w-48 truncate">{selected.length ? selected.map((c) => c.title).join(', ') : NO_CASES}</span>}
            chevron
            onClick={() => setSheet('cases')}
          />
        )}
      </List>
      {sheet === 'status' && <StatusSheet part={p} onClose={() => setSheet(null)} />}
      {sheet === 'roster' && (
        <PickSheet
          title={ROSTER}
          options={rosterOptions}
          loadError={team.error}
          initial={rosterIds}
          save={(ids) => patch({ roster: ids })}
          apply={apply}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === 'cases' && p.cases.length > 0 && (
        <PickSheet
          title={CASES}
          options={caseOptions}
          initial={selected.map((c) => c.id)}
          save={(ids) => patch({ case_ids: ids })}
          apply={apply}
          onClose={() => setSheet(null)}
        />
      )}

      <List title={EVENTS} empty={p.stages.length === 0 ? <p className="mx-4 my-0 text-footnote text-muted">{NO_STAGES_NOTE}</p> : undefined}>
        {stages.map((s) =>
          s.events.length === 0 ? null : (
            <Fragment key={s.id}>
              <li className="border-t border-rule px-4 pt-3 pb-0.5 first:border-t-0">
                <h3 className="m-0 text-footnote font-semibold text-ink-2">{s.title}</h3>
              </li>
              {s.events.map((e) => (
                <EventLine key={e.id} ev={e} onOpen={() => setEditing(e)} />
              ))}
            </Fragment>
          ),
        )}
        <Row tone="action" title={ADD_EVENT} onClick={() => setEditing('new')} />
      </List>
      {editing !== null && (
        <EventSheet
          part={p}
          event={editing === 'new' ? null : editing}
          onDelete={events.remove}
          onClose={() => setEditing(null)}
        />
      )}

      {p.status === 'participating' && (
        <List title={OUTCOME}>
          <Row title={FINISH} chevron onClick={() => setSheet('finish')} />
        </List>
      )}
      {sheet === 'finish' && <FinishSheet part={p} onClose={() => setSheet(null)} />}

      {!isDemo && <List title={POST_GROUP}>
        <Row
          title={POST_TITLE}
          subtitle={p.team.has_chat ? undefined : NO_CHAT}
          chevron
          // без чата пост публиковать некуда — сначала привязать
          onClick={() => setSheet(p.team.has_chat ? 'post' : 'chat')}
        />
      </List>}
      {sheet === 'post' && <PostSheet partId={id} bannerUrl={p.hackathon.banner_url} onClose={() => setSheet(null)} />}
      {/* ссылку привязки знает только детальная команда; пока она грузится — шторка без кнопки */}
      {sheet === 'chat' && <ChatSheet team={team.data ?? p.team} onClose={() => setSheet(null)} />}
    </section>
  )
}
