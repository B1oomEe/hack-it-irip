import { useEffect, useId, useRef } from 'react'
import type { ComponentProps, ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { teamColor } from '../lib/calendar'
import { IconChevron, IconClose, IconExternal, IconPlus, IconSearch } from './icons'
import { SectionHead, usePressHaptic } from './ui'

/**
 * Сгруппированные списки (спека §1.6): `List` — группа на `surface` с контуром `edge`, `Row` —
 * строка в ней. Однородный список людей, команд, событий, ссылок, настроек — `List`; лента
 * объектов с несколькими строками меты — карточки.
 */

type ListProps = {
  /** Заголовок над группой (`text-title-3`); он же — имя списка. */
  title?: ReactNode
  /** Действие справа от заголовка (`tertiary sm`, например «Все»). */
  action?: ReactNode
  /** Подпись под группой (`text-footnote` muted). */
  footer?: ReactNode
  /** Между заголовком и группой — поле поиска (`SearchField`) длинного списка. */
  search?: ReactNode
  /** Вместо группы, когда строк нет (поиск ничего не нашёл): `EmptyState`. */
  empty?: ReactNode
  children?: ReactNode
  /** Имя списка, когда заголовка нет. */
  'aria-label'?: string
}

export function List({ title, action, footer, search, empty, children, 'aria-label': ariaLabel }: ListProps) {
  const id = useId()
  const headId = `${id}-title`
  return (
    <section className="mt-6">
      <SectionHead id={headId} title={title} action={action} />
      {search && <div className="mb-2.5">{search}</div>}
      {empty || (
        <ul
          aria-labelledby={title ? headId : undefined}
          aria-label={title ? undefined : ariaLabel}
          className="m-0 list-none overflow-hidden rounded-(--radius-card) bg-surface p-0 outline outline-edge -outline-offset-1"
        >
          {children}
        </ul>
      )}
      {footer && <p className="mx-4 mt-2 mb-0 text-footnote text-muted">{footer}</p>}
    </section>
  )
}

type RowTone = 'default' | 'action' | 'destructive'

type RowProps = {
  title: ReactNode
  subtitle?: ReactNode
  /** Слева: галочка, точка цвета команды, `Avatar`, иконка 24px. */
  leading?: ReactNode
  /** Справа: значение, чип, кнопка `sm`, «⋯». Строка с кнопками внутри не делается ссылкой. */
  trailing?: ReactNode
  /** Кнопка у правого края нажимаемой строки («⋯» у ссылки): соседка ссылки в той же `li`,
   *  поверх её правого края, — не вложенный интерактив. Строка оставляет под неё место. */
  accessory?: ReactNode
  /** Переход внутри приложения: вся строка — ссылка. */
  to?: string
  state?: unknown
  /** Внешняя ссылка: новая вкладка, справа значок внешней ссылки. */
  href?: string
  /** Действие: вся строка — кнопка. */
  onClick?: () => void
  /** Шеврон справа; по умолчанию — у строки с `to`. */
  chevron?: boolean
  /** `action` — «＋ Пригласить»: плюс и текст чернилами, без шеврона; `destructive` — «Покинуть
   *  команду»: красный текст по центру, отдельной группой внизу. */
  tone?: RowTone
  /** Текст по центру, без иконки слева (пункты `ActionSheet`); у `destructive` — всегда. */
  center?: boolean
  /** false — без «tap» на касании: у действия свой результатный импульс (`haptic.snooze()`). */
  haptic?: boolean
  /** Строка-вариант выбора (`SelectSheet`): `radio` — один из, `checkbox` — несколько. */
  role?: 'radio' | 'checkbox'
  /** Отмечен ли вариант (`aria-checked`), только вместе с `role`. */
  checked?: boolean
  /** Недоступный вариант: `aria-disabled`, приглушён, но нажимается — объяснить или увести
   *  («уже взяли» → открыть участие). */
  disabled?: boolean
  /** Строка-кнопка с ошибкой (`aria-invalid`): к ней прокручивает проверка формы. */
  invalid?: boolean
  /** Текст целиком, без обрезки до двух строк (кейс с описанием). */
  wrap?: boolean
  'aria-label'?: string
}

/** Подложка нажатия без масштаба; кольцо фокуса внутрь — группа обрезает всё, что снаружи. */
const PRESSABLE =
  'w-full cursor-pointer bg-transparent text-left text-inherit no-underline transition-colors duration-(--dur-micro) active:bg-fill-press motion-reduce:transition-none focus-visible:-outline-offset-2'

/** Ссылка роутера для строки: хаптика на касании, нажатие — подложка `fill-press`, без
 *  пружинного масштаба `PressLink` (строка во всю ширину не «прыгает»). */
function RowLink({ onPointerDown, onPointerMove, onPointerUp, onPointerCancel, ...props }: ComponentProps<typeof Link>) {
  const press = usePressHaptic({ onPointerDown, onPointerMove, onPointerUp, onPointerCancel })
  return <Link {...props} {...press} />
}

function RowA(props: Omit<ComponentProps<'a'>, 'target' | 'rel'>) {
  const press = usePressHaptic()
  return <a {...props} target="_blank" rel="noopener noreferrer" {...press} />
}

function RowButton({ haptic = true, ...props }: Omit<ComponentProps<'button'>, 'type'> & { haptic?: boolean }) {
  const press = usePressHaptic()
  return <button type="button" {...props} {...(haptic ? press : {})} />
}

export function Row({
  title,
  subtitle,
  leading,
  trailing,
  accessory,
  to,
  state,
  href,
  onClick,
  chevron = to !== undefined,
  tone = 'default',
  haptic = true,
  center = false,
  role,
  checked,
  disabled = false,
  invalid = false,
  wrap = false,
  'aria-label': ariaLabel,
}: RowProps) {
  const destructive = tone === 'destructive'
  const centered = destructive || center
  const lead = tone === 'action' && leading === undefined ? <IconPlus data-plus width={24} height={24} /> : leading
  const showChevron = chevron && tone === 'default' && href === undefined
  const clamp = wrap ? 'break-words' : 'line-clamp-2'
  const titleCls =
    tone === 'action'
      ? 'text-headline font-semibold text-ink'
      : destructive
        ? 'text-headline text-accent-text'
        : 'text-headline'

  const body = (
    <>
      {lead && !centered && <span className="inline-flex shrink-0 items-center text-ink-2">{lead}</span>}
      {/* разделитель — верхняя граница текстовой колонки: начинается там же, где текст */}
      <span
        className={`flex min-h-13 min-w-0 flex-1 items-center gap-3 border-t border-rule py-2.5 ${
          accessory ? 'pr-12' : 'pr-4'
        } [li:first-child>*>&]:border-t-0 [li:first-child>&]:border-t-0 ${centered ? 'justify-center' : ''}`}
      >
        <span className={`min-w-0 ${centered ? 'text-center' : 'flex-1'}`}>
          <span className={`${clamp} block ${titleCls}`}>{title}</span>
          {subtitle && <span className={`mt-0.5 ${clamp} block text-subhead text-muted`}>{subtitle}</span>}
        </span>
        {trailing !== undefined && trailing !== null && (
          <span className="inline-flex shrink-0 items-center gap-2 text-right text-body text-muted">{trailing}</span>
        )}
        {href !== undefined && <IconExternal data-external className="size-4 shrink-0 text-muted" />}
        {showChevron && <IconChevron data-chevron className="size-4 shrink-0 text-muted" />}
      </span>
    </>
  )

  const shell = `flex items-center gap-3 pl-4 ${centered ? 'justify-center pr-0' : ''} ${destructive ? 'text-accent-text' : ''} ${
    disabled ? 'opacity-55' : ''
  }`
  // кнопка 44×44 у правого края, по центру строки (место под неё — `pr-12` текстовой колонки)
  const side = accessory ? <span className="absolute top-1/2 right-1 -translate-y-1/2">{accessory}</span> : null
  const item = accessory ? 'relative' : undefined
  if (to !== undefined) {
    return (
      <li className={item}>
        <RowLink to={to} state={state} aria-label={ariaLabel} className={`${shell} ${PRESSABLE}`}>
          {body}
        </RowLink>
        {side}
      </li>
    )
  }
  if (href !== undefined) {
    return (
      <li className={item}>
        <RowA href={href} aria-label={ariaLabel} className={`${shell} ${PRESSABLE}`}>
          {body}
        </RowA>
        {side}
      </li>
    )
  }
  if (onClick) {
    return (
      <li className={item}>
        <RowButton
          onClick={onClick}
          haptic={haptic}
          role={role}
          aria-checked={role ? !!checked : undefined}
          aria-disabled={disabled || undefined}
          aria-invalid={invalid || undefined}
          aria-label={ariaLabel}
          className={`${shell} ${PRESSABLE} border-0`}
        >
          {body}
        </RowButton>
        {side}
      </li>
    )
  }
  return (
    <li aria-label={ariaLabel} className={`${shell} ${item ?? ''}`}>
      {body}
      {side}
    </li>
  )
}

/**
 * Факт «подпись — значение» в группе `List` (хак: «Организатор», «Даты»…): подпись — колонка
 * 128px без переноса, muted; значение переносится целиком, без обрезки. `deadline` — значение
 * красным текстом (регистрация закрывается в ближайшие дни); `num` — табличные цифры (даты, суммы).
 */
export function Fact({
  label,
  children,
  tone,
  num = false,
}: {
  label: string
  children: ReactNode
  tone?: 'deadline'
  num?: boolean
}) {
  return (
    <li className="flex pl-4">
      <span className="flex min-h-13 min-w-0 flex-1 items-baseline gap-3 border-t border-rule py-3.5 pr-4 [li:first-child>&]:border-t-0">
        <span className="w-32 shrink-0 whitespace-nowrap text-subhead text-muted">{label}</span>
        <span
          data-num={num || undefined}
          className={`min-w-0 flex-1 text-body break-words ${tone === 'deadline' ? 'text-accent-text' : ''}`}
        >
          {children}
        </span>
      </span>
    </li>
  )
}

/** Точка цвета команды 10px — слева у строки команды и у варианта выбора. `color` — индекс
 *  палитры команды (`TeamBrief.color`). */
export function TeamDot({ color }: { color: number }) {
  return (
    <span data-dot aria-hidden="true" className="size-2.5 shrink-0 rounded-full" style={{ background: teamColor(color).fill }} />
  )
}

/** Инициалы: первые буквы двух первых слов, иначе первая буква; «@» и знаки пропускаются. */
function initials(name: string): string {
  const first = (w: string) => [...w].find((ch) => /[\p{L}\p{N}]/u.test(ch)) ?? ''
  const letters = name.split(/\s+/).map(first).filter(Boolean)
  return letters.slice(0, 2).join('').toLocaleUpperCase('ru')
}

/** Аватар-инициалы 32px: рядом с именем, поэтому для чтения вслух скрыт. */
export function Avatar({ name }: { name: string }) {
  return (
    <span
      data-avatar
      aria-hidden="true"
      className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-fill text-footnote font-semibold text-ink-2"
    >
      {initials(name)}
    </span>
  )
}

/** Поле поиска: `type="search"`, лупа слева, «Очистить поиск» справа, пока есть текст.
 *  `autoFocus` — фокус после монтирования (в шторке — уже после того, как она забрала фокус
 *  себе: нативный `autoFocus` срабатывает раньше и перебивается). */
export function SearchField({
  value,
  onChange,
  placeholder = 'Поиск',
  autoFocus = false,
}: {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  autoFocus?: boolean
}) {
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (autoFocus) input.current?.focus({ preventScroll: true })
  }, [autoFocus])
  return (
    <div className="relative">
      <IconSearch aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 size-4.5 -translate-y-1/2 text-muted" />
      <input
        ref={input}
        type="search"
        enterKeyHint="search"
        aria-label={placeholder}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-10 w-full appearance-none rounded-(--radius-inner) border-0 bg-fill pr-11 pl-9.5 text-body text-ink placeholder:text-muted [&::-webkit-search-cancel-button]:appearance-none"
      />
      {value !== '' && (
        <button
          type="button"
          aria-label="Очистить поиск"
          className="absolute top-1/2 right-0 inline-flex size-11 -translate-y-1/2 items-center justify-center rounded-full text-muted"
          onClick={() => {
            onChange('')
            input.current?.focus()
          }}
        >
          <IconClose width={18} height={18} />
        </button>
      )}
    </div>
  )
}
