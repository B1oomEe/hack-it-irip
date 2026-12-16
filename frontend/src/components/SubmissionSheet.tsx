import { isDemo } from '../demo/session'
import { ExampleLinks } from '../demo/Examples'
import { useEffect, useId, useState } from 'react'
import { ApiError, humanError } from '../lib/api'
import { type Scope, type Submission, useChangeSubmission, useSubmission } from '../lib/submission'
import { InlineError, ListSkeleton } from './feedback'
import { IconChevronDown, IconExternal } from './icons'
import { List, Row } from './list'
import { SelectField } from './pickers'
import Sheet, { SheetFooter, useSheet } from './Sheet'
import { SheetHeader } from './sheets'
import { Button, Chip, Field, PressA, SheetTitle, buttonClass, inputCls } from './ui'

type Item = Submission['items'][number]
type Edit = { kind: 'add' } | { kind: 'link' | 'assign'; item: Item }
type Props = Scope & { caseTitle: string; onClose: () => void }
const TITLE = 'Материалы к сдаче'
const READY = 'Готово к сдаче'
const CHANGED = 'Комплект изменился. Проверьте ссылки ещё раз'

export default function SubmissionSheet({ caseTitle, onClose, ...scope }: Props) {
  const { data, error, refetch, isFetching, isFetchedAfterMount } = useSubmission(scope)
  const refresh = () => void refetch()
  const denied = error instanceof ApiError && [401, 403, 404].includes(error.status)
  return (
    <Sheet label={TITLE} onClose={onClose}>
      <Header title={caseTitle} pending={isFetching} refresh={refresh} />
      <InlineError error={error} />
      {data && isFetchedAfterMount && !denied
        ? <Materials scope={scope} view={data} busy={isFetching || !!error} retry={error ? refresh : undefined} />
        : !error && <ListSkeleton rows={3} />}
    </Sheet>
  )
}

function Header({ title, pending, refresh }: { title: string; pending: boolean; refresh: () => void }) {
  const { close } = useSheet()
  return (
    <>
      <div className="-mx-2 mb-2 flex min-h-11 items-center justify-between">
        <Button size="sm" variant="tertiary" onClick={close}>Назад</Button>
        <Button size="sm" variant="secondary" pending={pending} onClick={refresh}>Обновить</Button>
      </div>
      <SheetTitle>{TITLE}</SheetTitle>
      <p className="mt-1 mb-3 text-subhead wrap-anywhere text-muted">{title}</p>
    </>
  )
}

function Material({ item, manage, edit }: { item: Item; manage: boolean; edit: (e: Edit) => void }) {
  const who = item.assignee?.display_name ?? 'Назначьте ответственного'
  const action = item.url ? 'Заменить ссылку' : 'Добавить ссылку'
  return (
    <li className="border-t border-rule px-4 py-3 first:border-t-0">
      <div className="flex items-start justify-between gap-2">
        <h3 className="my-1 min-w-0 text-headline wrap-anywhere">{item.title}</h3>
        {item.url ? (
          <PressA
            href={item.url} target="_blank" rel="noopener noreferrer" aria-label={`Открыть: ${item.title}`}
            className={`${buttonClass('secondary', 'sm')} shrink-0 no-underline`}
          >
            Открыть <IconExternal aria-hidden="true" className="size-4" />
          </PressA>
        ) : <span className="mt-1 shrink-0 text-subhead text-accent-text">Нет ссылки</span>}
      </div>
      <div className="mt-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-2">
        {manage ? (
          <Button
            variant="tertiary" size="sm" className="-ml-3 max-w-full text-left"
            aria-label={`${item.assignee ? 'Сменить ответственного' : who}: ${item.title}`}
            onClick={() => edit({ kind: 'assign', item })}
          >
            <span className="min-w-0 wrap-anywhere">{who}</span>
            <IconChevronDown className="size-4 shrink-0" aria-hidden="true" />
          </Button>
        ) : <span className="text-subhead wrap-anywhere text-ink-2">{who}</span>}
        {item.can_edit_link && (
          <Button variant="secondary" size="sm" aria-label={`${action}: ${item.title}`} onClick={() => edit({ kind: 'link', item })}>
            {action}
          </Button>
        )}
      </div>
    </li>
  )
}

type Content = { scope: Scope; view: Submission; busy: boolean; retry?: () => void }

function Materials({ scope, view, busy, retry }: Content) {
  const [edit, setEdit] = useState<Edit | null>(null)
  // Только собственная сохранённая правка или явный перезапуск проверки меняет просмотренную версию.
  const [review, setReview] = useState(view.revision)
  const confirm = useChangeSubmission(scope)
  const stale = review !== view.revision
  const blocked = busy || confirm.isPending
  const noRoster = view.can_manage && !view.assignees.length
  const reason = !view.total ? 'Добавьте хотя бы один материал.'
    : view.ready_count < view.total ? 'Не хватает ссылок. Добавьте их во все пункты.'
      : !view.can_confirm ? 'Для каждого материала нужен ответственный.'
        : 'Откройте ссылки и проверьте доступ для жюри. Отправьте решение организатору отдельно.'
  return (
    <div className="[&>section]:mt-3">
      <div className="flex flex-wrap items-center justify-between gap-2" role="status">
        <span className="text-title-3 tabular-nums">{view.total ? `Готово ${view.ready_count} из ${view.total}` : 'Пока нет материалов'}</span>
        {view.confirmed_at && <Chip tone="strong">{READY}</Chip>}
      </div>
      {(view.total > 0 || view.can_manage) && (
        <List aria-label="Материалы">
          {view.items.map((item) => <Material key={item.id} item={item} manage={view.can_manage} edit={setEdit} />)}
          {view.can_manage && !noRoster && <Row title="Добавить материал" tone="action" onClick={() => setEdit({ kind: 'add' })} />}
        </List>
      )}
      {noRoster && <p className="text-subhead">Сначала добавьте участников в состав на хакатон.</p>}
      {!view.can_manage && (
        <p className="text-subhead text-ink-2">{view.read_only_reason ?? (view.total
          ? 'Ссылку меняет ответственный. Исполнителей назначает капитан, он же подтверждает готовность.'
          : 'Капитан добавит материалы и назначит ответственных.')}</p>
      )}
      {view.can_manage && !view.confirmed_at && (
        <SheetFooter error={!stale ? confirm.error : null}>
          {stale ? (
            <>
              <p role="alert" className="m-0 text-subhead text-accent-text">{CHANGED}</p>
              <Button variant="secondary" disabled={blocked} onClick={() => { confirm.reset(); setReview(view.revision) }}>
                Проверить заново
              </Button>
            </>
          ) : <p className="m-0 text-footnote text-ink-2">{reason}</p>}
          <Button
            block size="lg" disabled={!view.can_confirm || stale || busy} pending={confirm.isPending}
            onClick={() => confirm.mutate({ kind: 'confirm', body: { revision: review } })}
          >
            {READY}
          </Button>
        </SheetFooter>
      )}
      {edit && (
        <Editor
          scope={scope} view={view} busy={blocked} retry={retry} edit={edit}
          onSaved={(from, to) => setReview((seen) => seen === from ? to : seen)}
          onClose={() => setEdit(null)}
        />
      )}
    </div>
  )
}

function CloseOnSave() {
  const { close } = useSheet()
  useEffect(() => close(), [close])
  return null
}

function Editor({ scope, view, busy, retry, edit, onSaved, onClose }: Content & {
  edit: Edit; onSaved: (from: number, to: number) => void; onClose: () => void
}) {
  const id = useId()
  const item = edit.kind === 'add' ? null : edit.item
  const link = edit.kind === 'link'
  const heading = link ? 'Ссылка' : edit.kind === 'add' ? 'Материал' : 'Назначение'
  const original = link ? item?.url ?? '' : ''
  const initialId = item?.assignee?.id ?? null
  const [text, setText] = useState(original)
  const [assignee, setAssignee] = useState(initialId)
  const [revision, setRevision] = useState(view.revision)
  const write = useChangeSubmission(scope)
  const current = view.items.find((i) => i.id === item?.id)
  const permitted = link ? current?.can_edit_link : view.can_manage
  const stale = revision !== view.revision
  const available = view.assignees.some((p) => p.id === assignee)
  const disabled = busy || stale || !permitted || write.isPending || write.isSuccess || (!link && !available)
  const assigneeError = !link && assignee !== null && !available ? 'Выберите участника из текущего состава' : undefined
  const invalid = write.error instanceof ApiError && write.error.kind === 'invalid'
  const fieldError = invalid && !assigneeError && edit.kind !== 'assign' ? humanError(write.error) : undefined
  const options = { onSuccess: (saved: Submission) => onSaved(revision, saved.revision) }
  function submit() {
    if (disabled) return
    if (edit.kind === 'link') write.mutate({ kind: 'link', id: edit.item.id, body: { revision, url: text } }, options)
    else if (assignee !== null) {
      const body = { revision, assignee_id: assignee }
      if (edit.kind === 'add') write.mutate({ kind: 'add', body: { ...body, title: text } }, options)
      else write.mutate({ kind: 'assign', id: edit.item.id, body }, options)
    }
  }
  return (
    <Sheet
      label={heading} size="auto" onClose={onClose} locked={write.isPending}
      dirty={!write.isSuccess && (text !== original || assignee !== initialId)}
    >
      <SheetHeader title={heading} />
      {item && <p className="mt-0 text-headline wrap-anywhere">{item.title}</p>}
      <form id={id} noValidate onSubmit={(event) => { event.preventDefault(); submit() }}>
        <fieldset className="m-0 min-w-0 border-0 p-0" disabled={write.isPending || write.isSuccess}>
          {edit.kind !== 'assign' && (
            <Field label={link ? 'Ссылка' : 'Название'} error={fieldError}>
              {({ id, describedBy, invalid }) => (
                <input
                  className={inputCls} id={id} aria-describedby={describedBy} aria-invalid={invalid}
                  inputMode={link ? 'url' : 'text'} placeholder={link ? 'https://' : 'Например, презентация'}
                  autoCapitalize={link ? 'none' : 'sentences'} autoComplete="off" spellCheck={!link}
                  value={text} onChange={(e) => { setText(e.target.value); if (write.isError) write.reset() }}
                />
              )}
            </Field>
          )}
          {isDemo && link && <ExampleLinks onPick={(url) => { setText(url); write.reset() }} />}
          {!link && (
            <SelectField
              label="Ответственный" value={assignee} error={assigneeError}
              options={view.assignees.map((p) => ({ value: p.id, label: p.display_name }))}
              onChange={(v) => { setAssignee(v); if (write.isError) write.reset() }}
            />
          )}
        </fieldset>
      </form>
      {!permitted ? <p role="alert">Правка больше недоступна.</p> : stale && !write.isSuccess && (
        <div className="text-subhead wrap-anywhere">
          <p role="alert">{CHANGED}</p>
          {current && <p>Сейчас: {link ? current.url ?? 'нет ссылки' : current.assignee?.display_name ?? 'нет ответственного'}</p>}
          <Button variant="secondary" onClick={() => { setRevision(view.revision); write.reset() }}>Продолжить правку</Button>
        </div>
      )}
      {retry && (
        <div className="text-subhead">
          <p>Не удалось обновить материалы. Ваши правки остались в форме.</p>
          <Button variant="secondary" onClick={retry}>Повторить обновление</Button>
        </div>
      )}
      <SheetFooter error={fieldError || assigneeError || stale || !permitted ? null : write.error}>
        <Button block size="lg" form={id} type="submit" disabled={disabled} pending={write.isPending}>Сохранить</Button>
      </SheetFooter>
      {write.isSuccess && <CloseOnSave />}
    </Sheet>
  )
}
