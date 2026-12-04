import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode, TextareaHTMLAttributes } from 'react'
import { monthWeeks } from '../lib/calendar'
import { DAY_END, TIME_PRESETS, buildLocal, clampTime, dayLabel, displayLocal, parseLocal } from '../lib/datetime'
import { mskTodayIso } from '../lib/format'
import { haptic } from '../lib/haptics'
import { matches, SEARCH_MIN } from '../lib/search'
import { EmptyState } from './feedback'
import { IconBack, IconCheck, IconChevronDown, IconMinus, IconPlus } from './icons'
import { List, Row, SearchField } from './list'
import Sheet, { SheetFooter, useSheet } from './Sheet'
import { Button, Check, IconButton, SheetTitle, Switch, usePressHaptic } from './ui'

/**
 * Свои пикеры вместо нативных контролов (спека §1.11): здесь нет ни `<select>`, ни
 * `type="date" | "datetime-local" | "number" | "radio"`.
 */

/** Вариант выбора. `disabled` — виден, но не выбирается; `reason` — почему («уже взяли»). */
export type Option<T> = {
  value: T
  label: string
  /** Вторая строка под названием (muted). */
  description?: string
  disabled?: boolean
  /** Справа у недоступного варианта. */
  reason?: string
  /** Слева: точка цвета команды, аватар, иконка. */
  leading?: ReactNode
}

const CANCEL = 'Отмена'
const DONE = 'Готово'
const PLACEHOLDER = 'не выбрано'
const NOT_FOUND = 'Ничего не нашли'
const NOT_FOUND_TEXT = 'Попробуйте другое слово.'
const RESET_SEARCH = 'Сбросить поиск'

/** Поле-строка пикера. Само по себе — контрол с рамкой (`--radius-control`, `surface`);
 *  `inset` — строка внутри группы формы: без рамки и скругления, нажатие — подложка `fill-press`. */
const FIELD_LOOK =
  'flex w-full cursor-pointer items-center gap-2 text-left text-body text-ink transition-colors duration-(--dur-micro) active:bg-fill-press motion-reduce:transition-none'
function fieldCls(inset: boolean): string {
  return inset
    ? `${FIELD_LOOK} min-h-13 border-0 bg-transparent py-2.5 pr-4 pl-4 focus-visible:-outline-offset-2`
    : `${FIELD_LOOK} min-h-12 rounded-(--radius-control) border border-rule bg-surface py-2.5 pr-3 pl-3.5 aria-invalid:border-accent-text`
}
/** Подпись ошибки под полем-строкой; в группе — с отступами строки. */
const fieldNoteCls = (inset: boolean) => `mt-1.5 mb-0 text-footnote text-accent-text ${inset ? 'px-4 pb-2.5' : ''}`

type SelectBase<T> = {
  open: boolean
  /** Заголовок шторки и её имя: «Формат», «Какой команде?». */
  title: string
  options: Option<T>[]
  /** Шторка закрылась (после анимации) — родитель её размонтирует. */
  onClose: () => void
  /** Тап по недоступному варианту (например, «уже взяли» → открыть участие этой команды).
   *  Без обработчика тап по нему ничего не делает. */
  onDisabledSelect?: (v: T) => void
}

type SingleProps<T> = SelectBase<T> & {
  multiple?: false
  /** null — ничего не выбрано. */
  value: T | null
  onChange: (v: T) => void
}

type MultiProps<T> = SelectBase<T> & {
  multiple: true
  value: T[]
  /** Отмеченные — в порядке `options`; уходит только по «Готово». */
  onChange: (v: T[]) => void
  doneLabel?: string
}

export type SelectSheetProps<T> = SingleProps<T> | MultiProps<T>

const same = <T,>(a: T, b: T) => Object.is(a, b)

/** Ключ строки: значение, если оно примитив и уникально, иначе — позиция. */
const keyOf = (v: unknown, i: number) => (typeof v === 'string' || typeof v === 'number' ? `${typeof v}:${v}` : `#${i}`)

function SelectBody<T>(props: SelectSheetProps<T>) {
  const { title, options, onDisabledSelect } = props
  const { close } = useSheet()
  const [q, setQ] = useState('')
  // мультивыбор копит отметки здесь и отдаёт по «Готово»; закрыли без него — ничего не меняется
  const [draft, setDraft] = useState<T[]>(() => (props.multiple ? props.value : []))
  const searchable = options.length > SEARCH_MIN
  const shown = searchable ? options.filter((o) => matches(q, o.label, o.description)) : options

  const isChecked = (v: T) =>
    props.multiple ? draft.some((d) => same(d, v)) : props.value !== null && same(props.value, v)

  const pick = (o: Option<T>) => {
    if (o.disabled) {
      if (!onDisabledSelect) return
      onDisabledSelect(o.value)
      close()
      return
    }
    haptic.tick()
    if (props.multiple === true) {
      setDraft((d) => (d.some((x) => same(x, o.value)) ? d.filter((x) => !same(x, o.value)) : [...d, o.value]))
      return
    }
    props.onChange(o.value)
    close()
  }

  const done = () => {
    if (!props.multiple) return
    props.onChange(options.filter((o) => draft.some((d) => same(d, o.value))).map((o) => o.value))
    close()
  }

  return (
    <>
      <div className="pt-1.5 pb-1">
        <SheetTitle>{title}</SheetTitle>
      </div>
      {searchable && (
        <div className="mt-3">
          <SearchField value={q} onChange={setQ} />
        </div>
      )}
      {shown.length === 0 ? (
        <EmptyState
          title={NOT_FOUND}
          text={NOT_FOUND_TEXT}
          action={{ label: RESET_SEARCH, onClick: () => setQ(''), variant: 'secondary' }}
        />
      ) : (
        <div className="[&>section]:mt-4">
          <List aria-label={title}>
            {shown.map((o, i) => {
              const checked = isChecked(o.value)
              const lead = props.multiple ? (
                <span className="inline-flex items-center gap-3">
                  {/* круг той же галочки; имя строки — её текст, поэтому круг скрыт */}
                  <span data-check aria-hidden="true" className="inline-flex">
                    <Check readOnly checked={checked} aria-label="" />
                  </span>
                  {o.leading}
                </span>
              ) : (
                o.leading
              )
              const trailing = o.disabled ? (
                o.reason
              ) : !props.multiple && checked ? (
                <IconCheck data-selected aria-hidden="true" width={20} height={20} className="text-ink" />
              ) : undefined
              return (
                <Row
                  key={keyOf(o.value, i)}
                  role={props.multiple ? 'checkbox' : 'radio'}
                  checked={checked}
                  disabled={o.disabled}
                  title={o.label}
                  subtitle={o.description}
                  leading={lead}
                  trailing={trailing}
                  chevron={!!o.disabled && !!onDisabledSelect}
                  // выбор отвечает своим «tick»; недоступный с обработчиком ведёт дальше — «tap»
                  haptic={!!o.disabled && !!onDisabledSelect}
                  onClick={() => pick(o)}
                />
              )
            })}
          </List>
        </div>
      )}
      <SheetFooter>
        {props.multiple ? (
          <Button variant="primary" size="lg" block onClick={done}>
            {props.doneLabel ?? DONE}
          </Button>
        ) : (
          <Button variant="tertiary" size="lg" block onClick={close}>
            {CANCEL}
          </Button>
        )}
      </SheetFooter>
    </>
  )
}

/**
 * Шторка выбора (`size="auto"`): заголовок, варианты строками. Одиночный — галочка справа у
 * выбранного, тап выбирает (`tick`) и закрывает шторку; мультивыбор — галочки слева,
 * закреплённая «Готово». Поиск сверху, когда вариантов больше `SEARCH_MIN`. «Смонтирован =
 * открыт»: `open = false` — размонтировать, закрытие пользователем → `onClose` после анимации.
 */
export function SelectSheet<T>(props: SelectSheetProps<T>) {
  if (!props.open) return null
  return (
    <Sheet label={props.title} size="auto" onClose={props.onClose}>
      <SelectBody {...props} />
    </Sheet>
  )
}

type SelectFieldProps<T> = {
  /** Подпись слева; она же — имя кнопки и заголовок шторки. */
  label: string
  value: T | null
  options: Option<T>[]
  onChange: (v: T) => void
  /** Когда значение не выбрано (или его нет среди вариантов). */
  placeholder?: string
  /** Метка рядом с подписью («✦ ИИ»); в имя не входит. */
  badge?: ReactNode
  /** Ошибка под полем — мягким красным; кнопка получает `aria-invalid`. */
  error?: ReactNode
  /** Строка внутри группы формы — без своей рамки. */
  inset?: boolean
}

/**
 * Поле-строка выбора одного значения: подпись, значение, шеврон `⌄`; открывает `SelectSheet`
 * с тем же заголовком. Имя кнопки — ровно `label` (`aria-labelledby`), значение — её описание
 * (`aria-describedby`), поэтому `getByLabelText('Формат')` находит поле.
 */
export function SelectField<T>({
  label, value, options, onChange, placeholder = PLACEHOLDER, badge, error, inset = false,
}: SelectFieldProps<T>) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const labelId = `${id}-label`
  const valueId = `${id}-value`
  const badgeId = `${id}-badge`
  const errorId = `${id}-error`
  const press = usePressHaptic<HTMLButtonElement>()
  const current = value === null ? undefined : options.find((o) => same(o.value, value))
  const describedBy = [valueId, badge ? badgeId : null, error ? errorId : null].filter(Boolean).join(' ')
  return (
    <div className={inset ? undefined : 'mb-2'} data-field>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-labelledby={labelId}
        aria-describedby={describedBy}
        aria-invalid={error ? true : undefined}
        onClick={() => setOpen(true)}
        {...press}
        className={fieldCls(inset)}
      >
        {/* подпись — своей ширины (до половины строки), длинное значение обрезается само */}
        <span id={labelId} className="min-w-0 max-w-1/2 shrink-0 truncate">
          {label}
        </span>
        {badge && (
          <span id={badgeId} className="inline-flex shrink-0">
            {badge}
          </span>
        )}
        <span id={valueId} className="min-w-0 flex-1 truncate text-right text-muted">
          {current?.label ?? placeholder}
        </span>
        <IconChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted" />
      </button>
      {error && (
        <p id={errorId} className={fieldNoteCls(inset)}>
          {error}
        </p>
      )}
      <SelectSheet open={open} title={label} options={options} value={value} onChange={onChange} onClose={() => setOpen(false)} />
    </div>
  )
}

// ——— дата и время ———

const MONTH_NAMES = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь']
const WEEKDAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']
const PREV_MONTH = 'Предыдущий месяц'
const NEXT_MONTH = 'Следующий месяц'
const WITH_TIME = 'Со временем'
const HOURS = 'Часы'
const MINUTES = 'Минуты'
const MSK_NOTE = 'Время московское'
const PRESETS = 'Быстрый выбор времени'
const CLEAR = 'Очистить'
const BROKEN = 'Неверный формат — выберите дату заново'

/** `optional` — время включается переключателем «Со временем»; `required` — всегда со временем
 *  и без «Очистить»; `never` — только день. */
export type WithTime = 'optional' | 'required' | 'never'

type DateTimeSheetProps = {
  open: boolean
  /** Заголовок шторки и её имя: «Регистрация до», «Предложить другую дату». */
  title: string
  /** Под заголовком (muted): «Сейчас: до 15 ноя, 23:59». */
  subtitle?: ReactNode
  /** Под выбором (`text-footnote` muted): что будет после «Готово». */
  footnote?: ReactNode
  /** Строка МСК (`YYYY-MM-DD` или `YYYY-MM-DDTHH:MM`); пусто или неразборчиво — день не выбран. */
  value: string | null
  withTime: WithTime
  /** «Готово» — новое значение, «Очистить» — null. Шторка затем закрывается сама. */
  onDone: (v: string | null) => void
  /** Шторка закрылась (после анимации) — родитель её размонтирует. */
  onClose: () => void
  doneLabel?: string
}

type Ym = { y: number; m: number }
const ymOf = (day: string): Ym => ({ y: Number(day.slice(0, 4)), m: Number(day.slice(5, 7)) })
const ymKey = ({ y, m }: Ym) => `${y}-${String(m).padStart(2, '0')}`
const digits2 = (s: string) => s.replace(/\D/g, '').slice(0, 2)

/** Поле «ЧЧ» / «ММ»: цифровая клавиатура, две цифры, крупно по центру (не нативный пикер). */
const TIME_BOX =
  'h-12 w-16 rounded-(--radius-control) border-0 bg-fill text-center text-title-2 font-semibold tabular-nums text-ink placeholder:text-muted'

/** Чип-пресет: видимая высота 34, зона нажатия — псевдоэлемент 44×44 (как у кнопки `sm`). */
const PRESET =
  'relative inline-flex min-h-8.5 items-center rounded-(--radius-pill) px-3.5 text-subhead font-semibold tabular-nums transition-colors duration-(--dur-micro) motion-reduce:transition-none before:absolute before:top-1/2 before:left-1/2 before:size-full before:min-h-11 before:min-w-11 before:-translate-x-1/2 before:-translate-y-1/2'

function DateTimeBody({ title, subtitle, footnote, value, withTime, onDone, doneLabel = DONE }: Omit<DateTimeSheetProps, 'open' | 'onClose'>) {
  const { close } = useSheet()
  const init = parseLocal(value)
  const today = mskTodayIso()
  const [day, setDay] = useState<string | null>(init?.day ?? null)
  const [shown, setShown] = useState<Ym>(() => ymOf(init?.day ?? today))
  const [dir, setDir] = useState(1)
  const [timeOn, setTimeOn] = useState(withTime === 'required' || (withTime === 'optional' && !!init?.time))
  const startTime = init?.time ?? DAY_END
  const [hh, setHh] = useState(startTime.slice(0, 2))
  const [mm, setMm] = useState(startTime.slice(3, 5))
  const mmRef = useRef<HTMLInputElement>(null)
  const withClock = withTime !== 'never' && timeOn
  const time = clampTime(hh, mm)

  const go = (to: Ym) => {
    const n = to.y * 12 + to.m - (shown.y * 12 + shown.m)
    if (n === 0) return
    setDir(n > 0 ? 1 : -1)
    setShown(to)
  }
  const shift = (n: number) => {
    haptic.tick()
    const t = shown.m - 1 + n
    go({ y: shown.y + Math.floor(t / 12), m: (((t % 12) + 12) % 12) + 1 })
  }
  const pick = (d: string) => {
    if (d !== day) haptic.tick()
    setDay(d)
    // день из хвоста соседнего месяца — перелистнуть на его месяц
    go(ymOf(d))
  }
  const preset = (p: string) => {
    haptic.tick()
    setHh(p.slice(0, 2))
    setMm(p.slice(3, 5))
  }
  const done = () => {
    if (!day) return
    onDone(buildLocal(day, withClock ? time : null))
    close()
  }
  const clear = () => {
    onDone(null)
    close()
  }

  const monthName = `${MONTH_NAMES[shown.m - 1]} ${shown.y}`
  const arrow = 'text-ink'
  return (
    <>
      <div className="grid gap-1 pt-1.5 pb-1">
        <SheetTitle>{title}</SheetTitle>
        {subtitle && <p className="m-0 text-subhead text-muted">{subtitle}</p>}
      </div>
      <div className="mt-3 flex items-center justify-between gap-2">
        <strong aria-live="polite" className="text-headline font-bold">
          {monthName}
        </strong>
        <span className="-mr-2.5 flex items-center">
          <IconButton label={PREV_MONTH} icon={<IconBack />} className={arrow} onClick={() => shift(-1)} />
          <IconButton label={NEXT_MONTH} icon={<IconBack className="-scale-x-100" />} className={arrow} onClick={() => shift(1)} />
        </span>
      </div>
      {/* въезд месяца — CSS по направлению листания, без движения при reduced-motion */}
      <div
        key={ymKey(shown)}
        role="group"
        aria-label={monthName}
        className={dir > 0 ? 'motion-safe:animate-slide-next' : 'motion-safe:animate-slide-prev'}
      >
        <div aria-hidden="true" className="grid grid-cols-7 pb-1 text-center text-footnote text-muted">
          {WEEKDAYS.map((w) => (
            <span key={w}>{w}</span>
          ))}
        </div>
        {monthWeeks(shown.y, shown.m).map((week) => (
          <div key={week[0]} className="grid grid-cols-7">
            {week.map((d) => {
              const selected = d === day
              const isToday = d === today
              const outside = d.slice(0, 7) !== ymKey(shown)
              const look = selected
                ? 'bg-ink text-bg font-bold'
                : `${isToday ? 'outline-2 -outline-offset-2 outline-ink font-semibold' : ''} ${outside ? 'text-muted' : 'text-ink'}`
              return (
                <button
                  key={d}
                  type="button"
                  aria-label={dayLabel(d)}
                  aria-pressed={selected}
                  aria-current={isToday ? 'date' : undefined}
                  onClick={() => pick(d)}
                  className="flex h-11 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0"
                >
                  <span
                    aria-hidden="true"
                    className={`inline-flex size-10 items-center justify-center rounded-full text-body tabular-nums transition-colors duration-(--dur-micro) motion-reduce:transition-none ${look}`}
                  >
                    {Number(d.slice(8))}
                  </span>
                </button>
              )
            })}
          </div>
        ))}
      </div>
      {withTime !== 'never' && (
        <div className="[&>section]:mt-3">
          <List aria-label={withTime === 'optional' ? WITH_TIME : HOURS}>
            {withTime === 'optional' && (
              <Row title={WITH_TIME} trailing={<Switch checked={timeOn} onChange={setTimeOn} aria-label={WITH_TIME} />} />
            )}
            {withClock && (
              <li className="flex items-center pl-4">
                <span className="flex min-h-13 min-w-0 flex-1 items-center gap-2 border-t border-rule py-2 pr-4 [li:first-child>&]:border-t-0">
                  <input
                    aria-label={HOURS}
                    placeholder="ЧЧ"
                    inputMode="numeric"
                    autoComplete="off"
                    maxLength={2}
                    value={hh}
                    onFocus={(e) => e.currentTarget.select()}
                    onChange={(e) => {
                      const v = digits2(e.target.value)
                      setHh(v)
                      // две цифры часов — сразу к минутам
                      if (v.length === 2) mmRef.current?.focus()
                    }}
                    onBlur={() => hh && setHh(clampTime(hh, '0').slice(0, 2))}
                    className={TIME_BOX}
                  />
                  <span aria-hidden="true" className="text-title-2 font-bold text-ink">
                    :
                  </span>
                  <input
                    ref={mmRef}
                    aria-label={MINUTES}
                    placeholder="ММ"
                    inputMode="numeric"
                    autoComplete="off"
                    maxLength={2}
                    value={mm}
                    onFocus={(e) => e.currentTarget.select()}
                    onChange={(e) => setMm(digits2(e.target.value))}
                    onBlur={() => mm && setMm(clampTime('0', mm).slice(3, 5))}
                    className={TIME_BOX}
                  />
                  <span className="ml-1.5 text-footnote text-muted">{MSK_NOTE}</span>
                </span>
              </li>
            )}
          </List>
        </div>
      )}
      {withClock && (
        <div role="group" aria-label={PRESETS} className="mt-3 flex flex-wrap gap-2">
          {TIME_PRESETS.map((p) => {
            const on = time === p
            return (
              <button
                key={p}
                type="button"
                aria-pressed={on}
                onClick={() => preset(p)}
                className={`${PRESET} ${on ? 'bg-ink text-bg' : 'bg-fill text-ink-2'}`}
              >
                {p}
              </button>
            )
          })}
        </div>
      )}
      {footnote && <p className="mx-1 mt-3 mb-0 text-footnote text-muted">{footnote}</p>}
      <SheetFooter>
        <div className="flex gap-2.5">
          {withTime !== 'required' && (
            <Button variant="tertiary" size="lg" className="flex-2" onClick={clear}>
              {CLEAR}
            </Button>
          )}
          <Button variant="primary" size="lg" className="flex-3" disabled={!day} onClick={done}>
            {doneLabel}
          </Button>
        </div>
      </SheetFooter>
    </>
  )
}

/**
 * Шторка даты и времени (`size="auto"`, спека §1.11): сетка месяца со стрелками (сегодня обведено,
 * выбранный — чернилами), «Со временем», поля «ЧЧ» и «ММ», пресеты, «Время московское»;
 * футер — «Очистить» и «Готово». «Смонтирован = открыт», как `SelectSheet`.
 */
export function DateTimeSheet(props: DateTimeSheetProps) {
  if (!props.open) return null
  return (
    <Sheet label={props.title} size="auto" onClose={props.onClose}>
      <DateTimeBody {...props} />
    </Sheet>
  )
}

type DateFieldProps = {
  /** Подпись слева; она же — имя кнопки и заголовок шторки. */
  label: string
  /** Строка МСК; пусто — «не указано». */
  value: string
  /** Новое значение; «Очистить» — пустая строка. */
  onChange: (v: string) => void
  /** Метка рядом с подписью («✦ ИИ»); в имя не входит. */
  badge?: ReactNode
  /** Ошибка под полем — мягким красным; кнопка получает `aria-invalid`. */
  error?: ReactNode
  /** Строка внутри группы формы — без своей рамки. */
  inset?: boolean
}

function DateRowField({ label, value, onChange, badge, error, withTime, inset = false }: DateFieldProps & { withTime: WithTime }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const labelId = `${id}-label`
  const valueId = `${id}-value`
  const badgeId = `${id}-badge`
  const brokenId = `${id}-broken`
  const errorId = `${id}-error`
  const press = usePressHaptic<HTMLButtonElement>()
  // строка от ИИ, которую не разобрать: показать как есть и попросить выбрать заново
  const broken = !!value && !parseLocal(value)
  const describedBy = [valueId, badge ? badgeId : null, broken ? brokenId : null, error ? errorId : null].filter(Boolean).join(' ')
  return (
    <div className={inset ? undefined : 'mb-2'} data-field>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-labelledby={labelId}
        aria-describedby={describedBy}
        aria-invalid={broken || error ? true : undefined}
        onClick={() => setOpen(true)}
        {...press}
        className={fieldCls(inset)}
      >
        <span id={labelId} className="min-w-0 flex-1 truncate">
          {label}
        </span>
        {badge && (
          <span id={badgeId} className="inline-flex shrink-0">
            {badge}
          </span>
        )}
        <span id={valueId} className="min-w-0 max-w-3/5 truncate text-right text-muted tabular-nums">
          {displayLocal(value)}
        </span>
        <IconChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted" />
      </button>
      {broken && (
        <p id={brokenId} className={fieldNoteCls(inset)}>
          {BROKEN}
        </p>
      )}
      {error && (
        <p id={errorId} className={fieldNoteCls(inset)}>
          {error}
        </p>
      )}
      <DateTimeSheet
        open={open}
        title={label}
        value={value}
        withTime={withTime}
        onDone={(v) => onChange(v ?? '')}
        onClose={() => setOpen(false)}
      />
    </div>
  )
}

/** Поле-строка дня (`YYYY-MM-DD`): подпись, «15 ноя», шеврон; открывает `DateTimeSheet` без времени. */
export function DateField(props: DateFieldProps) {
  return <DateRowField {...props} withTime="never" />
}

/** Поле-строка дня с необязательным временем («15 ноя, 23:59»). Для моментов API значение
 *  приходит через `isoToMskLocal`, а уходит через `mskLocalToIso`. */
export function DateTimeField(props: DateFieldProps) {
  return <DateRowField {...props} withTime="optional" />
}

// ——— число ———

type StepperProps = {
  value: number
  min?: number
  max?: number
  onChange: (n: number) => void
  /** Имя числа: «Место». */
  'aria-label': string
}

/**
 * «−» число «+» (место в итоге, 1…99): кнопки на границах недоступны; тап по числу — ввод
 * с цифровой клавиатуры, при уходе из поля или Enter значение прижимается к границам,
 * пустое — остаётся прежним. Стрелки вверх и вниз шагают по одному.
 */
export function Stepper({ value, min = 1, max = 99, onChange, 'aria-label': ariaLabel }: StepperProps) {
  // null — не правим, показываем value; строка — то, что набрано
  const [draft, setDraft] = useState<string | null>(null)
  const cancelled = useRef(false)
  const set = (n: number) => {
    const c = Math.min(max, Math.max(min, n))
    if (c !== value) onChange(c)
  }
  const commit = () => {
    if (!cancelled.current && draft) set(Number(draft))
    cancelled.current = false
    setDraft(null)
  }
  return (
    <div role="group" aria-label={ariaLabel} className="inline-flex items-center gap-1 rounded-(--radius-control) bg-fill p-0.5">
      <IconButton label="Уменьшить" icon={<IconMinus />} className="text-ink" disabled={value <= min} onClick={() => set(value - 1)} />
      <input
        role="spinbutton"
        aria-label={ariaLabel}
        aria-valuenow={value}
        aria-valuemin={min}
        aria-valuemax={max}
        inputMode="numeric"
        autoComplete="off"
        maxLength={String(max).length}
        value={draft ?? String(value)}
        onFocus={(e) => {
          setDraft(String(value))
          e.currentTarget.select()
        }}
        onChange={(e) => setDraft(e.target.value.replace(/\D/g, ''))}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
          else if (e.key === 'Escape') {
            cancelled.current = true
            e.currentTarget.blur()
          } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault()
            const n = Math.min(max, Math.max(min, Number(draft || value) + (e.key === 'ArrowUp' ? 1 : -1)))
            set(n)
            setDraft(String(n))
          }
        }}
        className="h-11 w-14 rounded-(--radius-inner) border-0 bg-transparent text-center text-title-3 tabular-nums text-ink focus:bg-surface"
      />
      <IconButton label="Увеличить" icon={<IconPlus />} className="text-ink" disabled={value >= max} onClick={() => set(value + 1)} />
    </div>
  )
}

// ——— многострочное поле ———

type TextareaProps = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange' | 'rows' | 'className'> & {
  value: string
  onChange: (v: string) => void
  /** Высота пустого поля в строках; дальше растёт по содержимому. */
  minRows?: number
  /** Строка внутри группы формы: без рамки и фона, отступы даёт строка. */
  inset?: boolean
}

/** Свой вид: как поле ввода, но высота — по содержимому (без полосы прокрутки и ручки). */
const TEXTAREA_CLS =
  'block w-full min-h-12 resize-none overflow-hidden rounded-(--radius-control) border border-rule bg-surface px-3.5 py-2.5 text-body text-ink placeholder:text-muted'
const TEXTAREA_INSET_CLS =
  'block w-full resize-none overflow-hidden rounded-(--radius-inner) border-0 bg-transparent p-0 text-body text-ink placeholder:text-muted'

/**
 * Многострочное поле (описание хака, текст заметки): от `minRows` строк, растёт по
 * `scrollHeight` без анимации высоты. Остальные атрибуты (`id`, `aria-*`, `placeholder`) —
 * как у `<textarea>`, поэтому подходит в render-prop `Field`.
 */
export function Textarea({ value, onChange, minRows = 3, inset = false, ...rest }: TextareaProps) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const fit = () => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    // border-box: к высоте содержимого — рамка
    el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`
  }
  useLayoutEffect(fit, [value, minRows])
  // поворот экрана меняет ширину — и число строк
  useEffect(() => {
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [])
  return <textarea ref={ref} {...rest} rows={minRows} value={value} onChange={(e) => onChange(e.target.value)} className={inset ? TEXTAREA_INSET_CLS : TEXTAREA_CLS} />
}
