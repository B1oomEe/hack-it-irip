import { type ComponentProps, type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { displayLocal, parseLocal } from '../lib/datetime'
import {
  type CaseD, type Draft, type EventD, type LinkD, MAIN_STAGE, NEED_TITLE, opensAfterDue, type StageD, validateDraft, validEventDate,
} from '../lib/draft'
import { FILL_DRAFT_KEYS, prefersReducedMotion } from '../lib/importFill'
import { InlineError } from './feedback'
import { IconClose } from './icons'
import { Row } from './list'
import { DateField, DateTimeField, type Option, SelectField, Textarea } from './pickers'
import Sheet, { SheetFooter, useSheet } from './Sheet'
import { SheetHeader } from './sheets'
import { Button, FillBadge, IconButton, Switch } from './ui'

export type { Draft } from '../lib/draft'

type FormatValue = NonNullable<Draft['format']> | ''

/** «не указан» — пустое значение: в черновик уходит null, как у прежнего пустого варианта. */
const FORMAT_OPTIONS: Option<FormatValue>[] = [
  { value: '', label: 'не указан' },
  { value: 'online', label: 'онлайн' },
  { value: 'offline', label: 'офлайн' },
  { value: 'hybrid', label: 'гибрид' },
]

/** Тип ивента — спека §5: вариант и что он значит для состава. */
const KIND_OPTIONS: Option<EventD['kind']>[] = [
  { value: 'personal', label: 'Личное', description: 'Галочка у каждого из состава' },
  { value: 'team', label: 'Командное', description: 'Одна галочка у ответственного' },
  { value: 'milestone', label: 'Веха', description: 'Просто дата, без галочек' },
]

const URL_HINT = 'https://'
const TAGS_HINT = 'Через запятую'
const TAGS_PLACEHOLDER = 'ИИ, финтех'
const BANNER_HINT = 'Ссылка на картинку для поста о хаке'
const LINK_LABEL_HINT = 'Название'
const POST_RESULTS = 'После итогов'
const POST_RESULTS_HINT = 'Не отменяется после итогов — например, «скачать сертификат»'
const EVENT_NEW = 'Новый ивент'
const EVENT_EDIT = 'Ивент'
const DONE = 'Готово'
const NO_DUE = 'без срока'
const NEED_URL = 'Укажите адрес'
const NEED_CASE_TITLE = 'Укажите название кейса'
const NEED_STAGE_TITLE = 'Укажите название этапа'
const NEED_EVENT_TITLE = 'Укажите название ивента'
const NO_EVENT_TITLE = 'Без названия'
const OPENS_AFTER_DUE = 'Дедлайн раньше, чем «Доступно с»'

/** Список с заменой/удалением элемента по индексу. */
function replaceAt<T>(arr: T[], i: number, v: T): T[] {
  return arr.map((x, j) => (j === i ? v : x))
}
function removeAt<T>(arr: T[], i: number): T[] {
  return arr.filter((_, j) => j !== i)
}

/** Подпись группы: `text-footnote` 600 над ней (макет формы). `float` + `clear` у группы —
 *  чтобы `<legend>` не врезалась в верх `<fieldset>`. */
const GROUP_TITLE = 'float-left mb-1.5 flex w-full items-center gap-2 px-4 text-footnote font-semibold text-ink-2'

/** Группа полей (спека §1.6): `surface`, `--radius-card`, контур `edge`; строки разделены
 *  волосяной линией с отступом по началу текста. Имя группы — подпись (`<legend>`) или, у групп
 *  одного раздела (кейс, этап), — `label` без видимой подписи: раздел подписан один раз сверху. */
export function Group({ title, label, footer, children }: { title?: ReactNode; label?: string; footer?: ReactNode; children: ReactNode }) {
  return (
    <fieldset aria-label={title ? undefined : label} className={`m-0 min-w-0 border-0 p-0 ${title ? 'mt-6' : 'mt-3 first-of-type:mt-0'}`}>
      {title && <legend className={GROUP_TITLE}>{title}</legend>}
      <div className="clear-left overflow-hidden rounded-(--radius-card) bg-surface outline outline-edge -outline-offset-1 [&>*]:relative [&>*+*]:before:absolute [&>*+*]:before:top-0 [&>*+*]:before:right-0 [&>*+*]:before:left-4 [&>*+*]:before:h-px [&>*+*]:before:bg-rule">
        {children}
      </div>
      {footer && <p className="mx-4 mt-2 mb-0 text-footnote text-muted">{footer}</p>}
    </fieldset>
  )
}

/** Раздел из нескольких групп («Кейсы», «Этапы»): подпись один раз сверху, группы под ней. */
function Section({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <fieldset className="m-0 mt-6 min-w-0 border-0 p-0">
      <legend className={GROUP_TITLE}>{title}</legend>
      <div className="clear-left">{children}</div>
    </fieldset>
  )
}

/** Строка `Row` внутри группы формы. Группа — не список, поэтому обёртка `ul` без роли:
 *  разделитель рисует группа, как у полей. */
function GroupRow(props: ComponentProps<typeof Row>) {
  return (
    <ul role="presentation" className="m-0 list-none p-0">
      <Row {...props} />
    </ul>
  )
}

/** Удаление элемента — `destructive sm` внизу его группы, без подтверждения: форма не отправлена. */
function RemoveRow({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <div className="px-4 py-2.5">
      <Button variant="destructive" size="sm" aria-label={label} onClick={onClick}>
        {children}
      </Button>
    </div>
  )
}

/** Поле ввода внутри строки группы: без рамки и фона — их даёт группа. Строка с ним помечена
 *  `data-inset-row`: кольцо фокуса рисуется у всей строки, внутрь (index.css), а не у поля без
 *  отступов, где оно липнет к тексту. */
const INSET_INPUT = 'block w-full min-h-7 rounded-(--radius-inner) border-0 bg-transparent p-0 text-body text-ink placeholder:text-muted'

/** Строка группы с текстовым полем (макет формы): подпись `text-footnote` и «✦ ИИ» в одну
 *  строку, значение под ней; ошибка — под значением, поле получает `aria-invalid`. */
export function TextRow({
  label, value, onChange, badge, placeholder, error, url = false, multiline = false,
}: {
  label: string
  value: string
  onChange: (v: string) => void
  badge?: ReactNode
  placeholder?: string
  error?: ReactNode
  url?: boolean
  multiline?: boolean
}) {
  const id = useId()
  const errorId = `${id}-error`
  const control = {
    id,
    placeholder,
    'aria-describedby': error ? errorId : undefined,
    'aria-invalid': error ? true : undefined,
  } as const
  return (
    <div className="px-4 pt-2.5 pb-2" data-field data-inset-row>
      <div className="flex min-h-5 items-center justify-between gap-2">
        <label htmlFor={id} className="min-w-0 text-footnote font-semibold text-muted">
          {label}
        </label>
        {badge}
      </div>
      {multiline ? (
        <Textarea inset {...control} value={value} onChange={onChange} />
      ) : (
        <input
          {...control}
          className={INSET_INPUT}
          type={url ? 'url' : 'text'}
          inputMode={url ? 'url' : undefined}
          autoCapitalize={url ? 'off' : undefined}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
      {error && (
        <p id={errorId} className="mt-1 mb-0 text-footnote text-accent-text">
          {error}
        </p>
      )}
    </div>
  )
}

/** Строка группы без своей подписи: имя — подпись группы (теги, баннер). */
function BareRow({ label, ...input }: { label: string } & Pick<ComponentProps<'input'>, 'value' | 'onChange' | 'placeholder' | 'type' | 'inputMode'>) {
  return (
    <div className="px-4 py-2.5" data-inset-row>
      <input aria-label={label} className={INSET_INPUT} autoCapitalize="off" {...input} />
    </div>
  )
}

/** Теги через запятую. Набранный текст — свой: если собирать поле из уже разобранных тегов,
 *  запятая и пробел пропадают на лету и второй тег с клавиатуры не набрать. */
function TagsRow({ tags, onChange }: { tags: string[]; onChange: (tags: string[]) => void }) {
  const [raw, setRaw] = useState(() => tags.join(', '))
  return (
    <BareRow
      label="Теги"
      placeholder={TAGS_PLACEHOLDER}
      value={raw}
      onChange={(e) => {
        setRaw(e.target.value)
        onChange(e.target.value.split(',').map((t) => t.trim()).filter(Boolean))
      }}
    />
  )
}

/** Строка-подзаголовок ивента: срок «до 15 ноя, 23:59»; неразборчивая дата ИИ — как есть, мягким
 *  красным. Строкой — для имени кнопки, узлом — для показа. */
function eventSub(ev: EventD): { text: string; broken: boolean } {
  const bad = [ev.opens_at, ev.due_at].find((v) => !validEventDate(v) || (!!v && !parseLocal(v)))
  if (bad) return { text: `Неверная дата «${bad}» — выберите заново`, broken: true }
  if (opensAfterDue(ev)) return { text: OPENS_AFTER_DUE, broken: true }
  return { text: ev.due_at ? `до ${displayLocal(ev.due_at)}` : NO_DUE, broken: false }
}

const sameEvent = (a: EventD, b: EventD) => JSON.stringify(a) === JSON.stringify(b)

/** Шторка ивента черновика (`auto`): поля ивента, «Удалить ивент» у существующего, закреплённая
 *  «Готово». Правка — в своей копии: в форму уходит только по «Готово», «Отмена» и свайп с
 *  правками спрашивают «Не сохранять изменения?». */
function EventDraftSheet({
  initial, isNew, onDone, onRemove, onClose,
}: {
  initial: EventD
  isNew: boolean
  onDone: (ev: EventD) => void
  onRemove: () => void
  /** Шторка закрылась (после анимации) — родитель её размонтирует. */
  onClose: () => void
}) {
  const [start] = useState(initial)
  const [ev, setEv] = useState(initial)
  // «Готово» или «Удалить» — правки уже ушли в форму, закрытие без вопроса
  const [committed, setCommitted] = useState(false)
  const title = isNew ? EVENT_NEW : EVENT_EDIT
  return (
    <Sheet label={title} size="auto" dirty={!committed && !sameEvent(ev, start)} onClose={onClose}>
      <EventDraftBody
        title={title}
        ev={ev}
        setEv={setEv}
        isNew={isNew}
        committed={committed}
        onDone={() => {
          onDone(ev)
          setCommitted(true)
        }}
        onRemove={() => {
          onRemove()
          setCommitted(true)
        }}
      />
    </Sheet>
  )
}

function EventDraftBody({
  title, ev, setEv, isNew, committed, onDone, onRemove,
}: {
  title: string
  ev: EventD
  setEv: (f: (e: EventD) => EventD) => void
  isNew: boolean
  committed: boolean
  onDone: () => void
  onRemove: () => void
}) {
  const { close } = useSheet()
  const [attempt, setAttempt] = useState(false)
  // закрыть — после того как шторка увидела снятый `dirty` (её ссылки обновляются в layout-эффекте)
  useEffect(() => {
    if (committed) close()
  }, [committed, close])
  const set = <K extends keyof EventD>(k: K, v: EventD[K]) => setEv((e) => ({ ...e, [k]: v }))
  const name = ev.title || 'ивент'
  return (
    <>
      <SheetHeader title={title} />
      <Group>
        <TextRow
          label="Название"
          value={ev.title}
          onChange={(v) => set('title', v)}
          error={attempt && !ev.title.trim() ? NEED_EVENT_TITLE : undefined}
        />
        <SelectField inset label="Тип" value={ev.kind} options={KIND_OPTIONS} onChange={(kind) => set('kind', kind)} />
        <DateTimeField inset label="Доступно с" value={ev.opens_at ?? ''} onChange={(v) => set('opens_at', v || null)} />
        <DateTimeField
          inset
          label="Дедлайн"
          value={ev.due_at ?? ''}
          onChange={(v) => set('due_at', v || null)}
          error={opensAfterDue(ev) ? OPENS_AFTER_DUE : undefined}
        />
        <TextRow label="Ссылка на действие" url placeholder={URL_HINT} value={ev.action_url ?? ''} onChange={(v) => set('action_url', v || null)} />
      </Group>
      {!isNew && (
        <div className="mt-4">
          <Button variant="destructive" block aria-label={`Удалить ивент ${name}`} onClick={onRemove}>
            Удалить ивент
          </Button>
        </div>
      )}
      <SheetFooter>
        <Button
          variant="primary"
          size="lg"
          block
          onClick={() => {
            if (!ev.title.trim()) {
              setAttempt(true)
              return
            }
            onDone()
          }}
        >
          {DONE}
        </Button>
      </SheetFooter>
    </>
  )
}

/** Какой ивент этапа правится в шторке: индекс или новый. */
type Editing = number | 'new' | null

/** Этап — своя группа: название, даты, «После итогов», ивенты строками → `EventDraftSheet`,
 *  «＋ Ивент», «Удалить этап» внизу. `showErrors` — была попытка отправить: пустые поля помечены. */
function StageEditor({ st, showErrors, onChange, onRemove }: { st: StageD; showErrors: boolean; onChange: (s: StageD) => void; onRemove: () => void }) {
  const [editing, setEditing] = useState<Editing>(null)
  const events = st.events ?? []
  const name = st.title || 'этап'
  return (
    <Group label={`Этап ${name}`}>
      <TextRow
        label="Название этапа"
        value={st.title}
        onChange={(title) => onChange({ ...st, title })}
        error={showErrors && !st.title.trim() ? NEED_STAGE_TITLE : undefined}
      />
      <DateField inset label="Начало этапа" value={st.starts_on ?? ''} onChange={(v) => onChange({ ...st, starts_on: v || null })} />
      <DateField inset label="Конец этапа" value={st.ends_on ?? ''} onChange={(v) => onChange({ ...st, ends_on: v || null })} />
      <div className="flex min-h-13 items-center gap-3 py-1 pr-4 pl-4">
        <div className="min-w-0 flex-1">
          <div className="text-body text-ink">{POST_RESULTS}</div>
          <div className="mt-0.5 text-footnote text-muted">{POST_RESULTS_HINT}</div>
        </div>
        <Switch aria-label={POST_RESULTS} checked={st.is_post_results} onChange={(c) => onChange({ ...st, is_post_results: c })} />
      </div>
      {events.map((ev, i) => {
        const sub = eventSub(ev)
        const untitled = !ev.title.trim()
        return (
          <GroupRow
            key={ev.id ?? `new-${i}`}
            title={untitled ? <span className="text-muted">{NO_EVENT_TITLE}</span> : ev.title}
            subtitle={sub.broken ? <span className="text-accent-text">{sub.text}</span> : sub.text}
            aria-label={`Ивент ${ev.title || NO_EVENT_TITLE}: ${sub.text}`}
            invalid={sub.broken || (showErrors && untitled)}
            chevron
            onClick={() => setEditing(i)}
          />
        )
      })}
      <GroupRow tone="action" title="Ивент" aria-label={`Добавить ивент в этап ${name}`} onClick={() => setEditing('new')} />
      <RemoveRow label={`Удалить этап ${name}`} onClick={onRemove}>
        Удалить этап
      </RemoveRow>
      {editing !== null && (
        <EventDraftSheet
          initial={editing === 'new' ? { title: '', kind: 'personal' } : events[editing]}
          isNew={editing === 'new'}
          onDone={(ev) => onChange({ ...st, events: editing === 'new' ? [...events, ev] : replaceAt(events, editing, ev) })}
          onRemove={() => {
            if (editing !== 'new') onChange({ ...st, events: removeAt(events, editing) })
          }}
          onClose={() => setEditing(null)}
        />
      )}
    </Group>
  )
}

/** Своя ссылка — строка группы «Ссылки»: название и адрес одно под другим, справа «Удалить». */
function LinkRow({
  n, link, urlError, onChange, onRemove,
}: {
  n: number
  link: LinkD
  urlError?: ReactNode
  onChange: (l: LinkD) => void
  onRemove: () => void
}) {
  const errorId = useId()
  return (
    <div className="flex items-center gap-2 py-1.5 pr-1 pl-4" data-field data-inset-row>
      <div className="min-w-0 flex-1">
        <input
          aria-label={`Название ссылки ${n}`}
          className={INSET_INPUT}
          placeholder={LINK_LABEL_HINT}
          value={link.label}
          onChange={(e) => onChange({ ...link, label: e.target.value })}
        />
        <input
          aria-label={`Адрес ссылки ${n}`}
          aria-invalid={urlError ? true : undefined}
          aria-describedby={urlError ? errorId : undefined}
          className={INSET_INPUT}
          type="url"
          inputMode="url"
          autoCapitalize="off"
          placeholder={URL_HINT}
          value={link.url}
          onChange={(e) => onChange({ ...link, url: e.target.value })}
        />
        {urlError && (
          <p id={errorId} className="mt-1 mb-0 text-footnote text-accent-text">
            {urlError}
          </p>
        )}
      </div>
      <IconButton label={`Удалить ссылку ${n}`} icon={<IconClose />} onClick={onRemove} />
    </div>
  )
}

const MISSING_HINT = 'не нашёл, заполни'

/** Полная форма черновика хакатона: поля, ссылки, кейсы, этапы с ивентами.
 *  `id` существующих кейсов/этапов/ивентов сохраняются — сервер сопоставляет по ним.
 *  `aiFilled` (импорт по ссылке): поля ИИ размечаются «✦ ИИ» — пришли от ИИ — или «вручную». */
export default function DraftForm({
  initial, submitLabel, pending, onSubmit, extra, aiFilled, formId, footerless = false, onChange, onInvalid,
}: {
  initial: Draft
  /** Подпись своей кнопки отправки; при `footerless` не нужна. */
  submitLabel?: string
  pending?: boolean
  onSubmit: (d: Draft) => void
  extra?: React.ReactNode
  aiFilled?: ReadonlySet<keyof Draft>
  /** id формы — для кнопки отправки снаружи (`<Button type="submit" form={formId}>` в `SheetFooter`). */
  formId?: string
  /** Без своей кнопки отправки: её ставит вызывающий в закреплённый низ. */
  footerless?: boolean
  /** Каждая правка (и начальное значение) — для черновика. */
  onChange?: (d: Draft) => void
  /** Итог проверки при отправке: текст ошибки или `null`. Задан — ошибку показывает вызывающий. */
  onInvalid?: (message: string | null) => void
}) {
  const [draft, setDraft] = useState<Draft>(initial)
  const [invalid, setInvalid] = useState('')
  // попытка отправить с ошибкой: поле с ней помечается, форма прокручивается к первой
  const [attempt, setAttempt] = useState(0)
  const formRef = useRef<HTMLFormElement>(null)
  const onChangeNow = useRef(onChange)
  const onInvalidNow = useRef(onInvalid)
  const attempted = useRef(false)
  useEffect(() => {
    onChangeNow.current = onChange
    onInvalidNow.current = onInvalid
  })
  useEffect(() => {
    onChangeNow.current?.(draft)
    // после неудачной отправки ошибка у кнопки следует за правкой: исправили — пропала
    if (!attempted.current) return
    const err = validateDraft(draft)
    if (onInvalidNow.current) onInvalidNow.current(err)
    else setInvalid(err ?? '')
  }, [draft])
  useEffect(() => {
    if (!attempt) return
    const el = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')
    if (!el) return
    // в jsdom и старых WebView метода может не быть
    el.scrollIntoView?.({ block: 'center', behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
    el.focus({ preventScroll: true })
  }, [attempt])
  const marked = (k: keyof Draft) => !!aiFilled && FILL_DRAFT_KEYS.has(k)
  const badge = (k: keyof Draft) => (marked(k) ? <FillBadge ai={aiFilled!.has(k)} /> : undefined)
  const missing = (k: keyof Draft) => (marked(k) && !aiFilled!.has(k) ? MISSING_HINT : undefined)
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => ({ ...d, [k]: v }))
  const text = (k: keyof Draft, label: string, more: { url?: boolean; multiline?: boolean; error?: ReactNode } = {}) => (
    <TextRow
      label={label}
      badge={badge(k)}
      placeholder={missing(k) ?? (more.url ? URL_HINT : undefined)}
      value={(draft[k] as string | null | undefined) ?? ''}
      onChange={(v) => set(k, v as never)}
      {...more}
    />
  )
  const links = draft.links ?? []
  const cases = draft.cases ?? []
  const stages = draft.stages ?? []
  const showErrors = attempt > 0
  const titleError = showErrors && !draft.title.trim() ? NEED_TITLE : undefined
  const ownError = !onInvalid && invalid ? <InlineError error={new Error(invalid)} /> : null
  return (
    <form
      ref={formRef}
      id={formId}
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        const err = validateDraft(draft)
        if (onInvalid) onInvalid(err)
        else setInvalid(err ?? '')
        if (err) {
          attempted.current = true
          setAttempt((n) => n + 1)
        }
        else onSubmit(draft)
      }}
    >
      <Group title="Основное">
        {text('title', 'Название', { error: titleError })}
        {text('organizer', 'Организатор')}
        {text('description', 'Описание', { multiline: true })}
      </Group>

      <Group title="Когда и где">
        <SelectField<FormatValue>
          inset
          label="Формат"
          value={draft.format ?? ''}
          options={FORMAT_OPTIONS}
          badge={badge('format')}
          onChange={(v) => set('format', v || null)}
        />
        {text('location', 'Место')}
        <DateField inset label="Начало" value={draft.starts_on ?? ''} onChange={(v) => set('starts_on', v)} badge={badge('starts_on')} />
        <DateField inset label="Конец" value={draft.ends_on ?? ''} onChange={(v) => set('ends_on', v)} badge={badge('ends_on')} />
        <DateTimeField
          inset
          label="Регистрация до"
          value={draft.registration_closes_at ?? ''}
          onChange={(v) => set('registration_closes_at', v || null)}
          badge={badge('registration_closes_at')}
        />
      </Group>

      <Group title="Ссылки">
        {text('website', 'Сайт', { url: true })}
        {text('registration_url', 'Ссылка регистрации', { url: true })}
        {links.map((l, i) => (
          <LinkRow
            key={i}
            n={i + 1}
            link={l}
            urlError={showErrors && !l.url.trim() ? NEED_URL : undefined}
            onChange={(v) => set('links', replaceAt<LinkD>(links, i, v))}
            onRemove={() => set('links', removeAt(links, i))}
          />
        ))}
        <GroupRow tone="action" title="Ссылка" aria-label="Добавить ссылку" onClick={() => set('links', [...links, { label: '', url: '' }])} />
      </Group>

      <Group title="Призы и команда">
        {text('prize', 'Призовой фонд')}
        {text('team_size', 'Размер команды')}
      </Group>

      <Group title="Теги" footer={TAGS_HINT}>
        <TagsRow tags={draft.tags ?? []} onChange={(tags) => set('tags', tags)} />
      </Group>

      <Group title="Баннер" footer={BANNER_HINT}>
        <BareRow
          label="Баннер"
          type="url"
          inputMode="url"
          placeholder={URL_HINT}
          value={draft.banner_url ?? ''}
          onChange={(e) => set('banner_url', e.target.value || null)}
        />
      </Group>

      <Section title={<>Кейсы {badge('cases')}</>}>
        {cases.map((c, i) => {
          const name = c.title || String(i + 1)
          const field = (k: 'title' | 'description' | 'track' | 'prize', label: string, more: { multiline?: boolean; error?: ReactNode } = {}) => (
            <TextRow label={label} value={c[k] ?? ''} onChange={(v) => set('cases', replaceAt<CaseD>(cases, i, { ...c, [k]: v }))} {...more} />
          )
          return (
            <Group key={c.id ?? `new-${i}`} label={`Кейс ${name}`}>
              {field('title', 'Название кейса', { error: showErrors && !c.title.trim() ? NEED_CASE_TITLE : undefined })}
              {field('description', 'Описание кейса', { multiline: true })}
              {field('track', 'Трек')}
              {field('prize', 'Приз кейса')}
              <RemoveRow label={`Удалить кейс ${name}`} onClick={() => set('cases', removeAt(cases, i))}>
                Удалить кейс
              </RemoveRow>
            </Group>
          )
        })}
        <Group label="Добавить кейс">
          <GroupRow tone="action" title="Кейс" aria-label="Добавить кейс" onClick={() => set('cases', [...cases, { title: '' }])} />
        </Group>
      </Section>

      <Section title={<>Этапы {badge('stages')}</>}>
        {stages.map((st, i) => (
          <StageEditor
            key={st.id ?? `new-${i}`}
            st={st}
            showErrors={showErrors}
            onChange={(v) => set('stages', replaceAt<StageD>(stages, i, v))}
            onRemove={() => set('stages', removeAt(stages, i))}
          />
        ))}
        <Group label="Добавить этап" footer={stages.length === 0 ? `Без этапов хак получит «${MAIN_STAGE}».` : undefined}>
          <GroupRow tone="action" title="Этап" aria-label="Добавить этап" onClick={() => set('stages', [...stages, { title: '', is_post_results: false, events: [] }])} />
        </Group>
      </Section>

      {footerless ? (
        ownError && <div className="mt-4">{ownError}</div>
      ) : (
        <div className="mt-6 grid gap-2">
          {ownError}
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" type="submit" disabled={pending}>
              {submitLabel}
            </Button>
            {extra}
          </div>
        </div>
      )}
    </form>
  )
}
