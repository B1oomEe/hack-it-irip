import { m, useReducedMotion } from 'motion/react'
import { useEffect, useId, useRef } from 'react'
import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ComponentProps, PointerEvent, ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { regChip } from '../lib/deadline'
import type { ChipTone } from '../lib/format'
import { haptic } from '../lib/haptics'
import { isInTelegram } from '../lib/telegram'
import { useScreenTitle } from './chrome'
import { IconBack, IconCheck } from './icons'

const spring = { type: 'spring', stiffness: 600, damping: 22 } as const
const pressed = { scale: 0.96 }
/** Переезд ползунка сегмента: без отскока, ползунок не должен «перелетать» соседний вариант. */
const thumbSpring = { type: 'spring', stiffness: 500, damping: 40 } as const
const TAP_SLOP = 10
/** Отклик карточек и ссылок придерживается на это время: сдвиг пальца раньше — прокрутка, без импульса. */
export const HAPTIC_PRESS_DELAY_MS = 40

type PressHandlers<E extends Element> = {
  onPointerDown?: (e: PointerEvent<E>) => void
  onPointerMove?: (e: PointerEvent<E>) => void
  onPointerUp?: (e: PointerEvent<E>) => void
  onPointerCancel?: (e: PointerEvent<E>) => void
}

/**
 * Хаптика нажатия для того, что стоит в прокручиваемых списках (карточки, ссылки).
 * Импульс — на касании, но отложенный: через HAPTIC_PRESS_DELAY_MS или на отпускании, что
 * раньше. Сдвиг больше TAP_SLOP или pointercancel (браузер забрал жест в прокрутку) — импульса
 * нет: отданный импульс отменить нельзя, поэтому его придерживают на кадр-два.
 * Обработчики вызывающего (`own`) склеиваются, а не перетираются.
 */
// хук — рядом с примитивами, которые на нём стоят (строки списка в list.tsx тоже)
// oxlint-disable-next-line react/only-export-components
export function usePressHaptic<E extends Element>(own: PressHandlers<E> = {}): Required<PressHandlers<E>> {
  const p = useRef<{ id: number; x: number; y: number; timer: ReturnType<typeof setTimeout> } | null>(null)
  const drop = () => {
    if (p.current) clearTimeout(p.current.timer)
    p.current = null
  }
  const fire = () => {
    if (!p.current) return
    drop()
    haptic.tap()
  }
  useEffect(() => drop, [])
  return {
    onPointerDown: (e) => {
      own.onPointerDown?.(e)
      // второй палец посреди касания — это уже не тап
      if (p.current) return drop()
      if (e.button > 0) return
      p.current = { id: e.pointerId, x: e.clientX, y: e.clientY, timer: setTimeout(fire, HAPTIC_PRESS_DELAY_MS) }
    },
    onPointerMove: (e) => {
      own.onPointerMove?.(e)
      const s = p.current
      if (s && s.id === e.pointerId && Math.hypot(e.clientX - s.x, e.clientY - s.y) > TAP_SLOP) drop()
    },
    onPointerUp: (e) => {
      own.onPointerUp?.(e)
      const s = p.current
      if (!s || s.id !== e.pointerId) return
      if (Math.hypot(e.clientX - s.x, e.clientY - s.y) > TAP_SLOP) drop()
      else fire()
    },
    onPointerCancel: (e) => {
      own.onPointerCancel?.(e)
      drop()
    },
  }
}

/** Ссылка «‹ Родитель» над заголовком — только вне Telegram (браузер, тесты):
 *  в Telegram «Назад» — нативная кнопка (`useBackButton`), второй не рисуем. */
export function BackLink({ to, children }: { to: string; children: ReactNode }) {
  if (isInTelegram()) return null
  return (
    <Link to={to} className="mb-2 inline-flex items-center gap-1 rounded-(--radius-inner) py-1 text-base font-medium text-ink-2">
      <IconBack width={20} height={20} />
      {children}
    </Link>
  )
}

type CardProps = {
  children: ReactNode
  className?: string
  as?: 'div' | 'section' | 'article' | 'li'
}

/** Карточка ленты: `surface` с тенью. Нажимаемой не бывает — переход делает ссылка внутри. */
export function Card({ children, className = '', as: Tag = 'div' }: CardProps) {
  return <Tag className={`rounded-(--radius-card) bg-surface p-4 shadow-(--shadow-lift) ${className}`}>{children}</Tag>
}

const MotionLink = m.create(Link)

/** Ссылка роутера с пружинным нажатием и хаптикой на касании (`usePressHaptic`). */
export function PressLink({ onPointerDown, onPointerMove, onPointerUp, onPointerCancel, ...props }: ComponentProps<typeof Link>) {
  const reduced = useReducedMotion()
  const press = usePressHaptic({ onPointerDown, onPointerMove, onPointerUp, onPointerCancel })
  return <MotionLink whileTap={reduced ? undefined : pressed} transition={spring} {...(props as object)} {...press} />
}

type PressAProps = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'onDrag' | 'onDragStart' | 'onDragEnd' | 'onAnimationStart'>

/** Обычная внешняя ссылка с пружинным нажатием и хаптикой на касании (`usePressHaptic`). */
export function PressA({ onPointerDown, onPointerMove, onPointerUp, onPointerCancel, ...props }: PressAProps) {
  const reduced = useReducedMotion()
  const press = usePressHaptic({ onPointerDown, onPointerMove, onPointerUp, onPointerCancel })
  return <m.a whileTap={reduced ? undefined : pressed} transition={spring} {...props} {...press} />
}

/** Шапка раздела: заголовок `text-title-3` и необязательное действие справа (`tertiary sm`, «Все»). */
export function SectionHead({ id, title, action }: { id?: string; title?: ReactNode; action?: ReactNode }) {
  if (!title && !action) return null
  return (
    <div className="mb-2 flex min-h-8.5 items-center justify-between gap-3 px-1">
      {title && (
        <h2 id={id} className="m-0 text-title-3">
          {title}
        </h2>
      )}
      {action && <div className="ml-auto shrink-0">{action}</div>}
    </div>
  )
}

export function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="mt-6">
      <SectionHead title={title} action={action} />
      {children}
    </section>
  )
}

type ButtonVariant = 'primary' | 'secondary' | 'tertiary' | 'destructive'

/** Спека §1.4: прямоугольник со скруглением — действие. Красная заливка — только у primary. */
const BUTTON_LOOK: Record<ButtonVariant, string> = {
  primary: 'bg-action text-action-ink font-bold',
  secondary: 'bg-fill text-ink font-semibold',
  tertiary: 'bg-transparent text-ink font-semibold',
  destructive: 'bg-fill text-accent-text font-semibold',
}

/** lg 52 / радиус 14 / 17px; md 44 / 12 / 16px; sm видимая 34 / 10 / 15px, зона нажатия —
 *  псевдоэлемент не меньше 44×44 по центру кнопки. */
const BUTTON_SIZE = {
  lg: 'min-h-13 rounded-(--radius-control) px-5 py-2 text-headline',
  md: 'min-h-11 rounded-(--radius-inner) px-4 py-2 text-body',
  sm: 'min-h-8.5 rounded-[10px] px-3 py-1 text-subhead before:absolute before:top-1/2 before:left-1/2 before:size-full before:min-h-11 before:min-w-11 before:-translate-x-1/2 before:-translate-y-1/2',
} as const

/** Классы вида кнопки — для ссылок, которые выглядят кнопкой («Назад» в `ErrorState`). */
// рядом с кнопкой: один источник вида (fast refresh тут не важен)
// oxlint-disable-next-line react/only-export-components
export function buttonClass(variant: ButtonVariant = 'primary', size: keyof typeof BUTTON_SIZE = 'md'): string {
  return `relative inline-flex items-center justify-center gap-1.5 ${BUTTON_SIZE[size]} ${BUTTON_LOOK[variant]}`
}

type ButtonProps = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  'onDrag' | 'onDragStart' | 'onDragEnd' | 'onAnimationStart'
> & {
  variant?: ButtonVariant
  size?: keyof typeof BUTTON_SIZE
  /** Во всю ширину контейнера. */
  block?: boolean
  /** Запрос в пути: спиннер вместо текста при той же ширине, `aria-busy`, кнопка неактивна. */
  pending?: boolean
  /** Иконка слева от текста, 20px. */
  icon?: ReactNode
  /** false — кнопка без «tap»: у действия своя хаптика (например, «До вечера»). */
  haptic?: boolean
}

/** Кнопка: «tap» сразу на касании (не на disabled), `onPointerDown` вызывающего тоже вызывается. */
export function Button({
  className = '',
  variant = 'primary',
  size = 'md',
  block = false,
  pending = false,
  icon,
  haptic: withHaptic = true,
  disabled,
  children,
  onPointerDown,
  ...props
}: ButtonProps) {
  const reduced = useReducedMotion()
  const off = disabled || pending
  const content = (
    <>
      {icon && <span className="inline-flex shrink-0 [&>svg]:size-5">{icon}</span>}
      {children}
    </>
  )
  return (
    <m.button
      type="button"
      className={`${buttonClass(variant, size)} ${block ? 'w-full' : ''} ${
        pending ? '' : 'disabled:opacity-50'
      } ${className}`}
      whileTap={reduced || off ? undefined : pressed}
      transition={spring}
      disabled={off}
      aria-busy={pending || undefined}
      {...props}
      onPointerDown={(e) => {
        if (withHaptic && !off && e.button === 0) haptic.tap()
        onPointerDown?.(e)
      }}
    >
      {pending ? (
        <>
          {/* текст остаётся в дереве доступности и держит ширину, виден только спиннер */}
          <span className="inline-flex items-center gap-1.5 opacity-0">{content}</span>
          <span
            data-spinner
            aria-hidden="true"
            className="absolute top-1/2 left-1/2 -mt-2.5 -ml-2.5 size-5 rounded-full border-2 border-current border-r-transparent motion-safe:animate-spin"
          />
        </>
      ) : (
        content
      )}
    </m.button>
  )
}

/** Кнопка-иконка: круг 44×44, имя — `aria-label` (например, «⋯» в строке). `className` —
 *  цвет и подложка поверх приглушённой иконки по умолчанию («−»/«+» степпера). */
export function IconButton({
  label,
  icon,
  onClick,
  disabled = false,
  className = 'text-muted',
}: {
  label: string
  icon: ReactNode
  onClick: () => void
  disabled?: boolean
  className?: string
}) {
  const reduced = useReducedMotion()
  return (
    <m.button
      type="button"
      aria-label={label}
      disabled={disabled}
      className={`inline-flex size-11 shrink-0 items-center justify-center rounded-full bg-transparent disabled:opacity-35 [&>svg]:size-5 ${className}`}
      whileTap={reduced || disabled ? undefined : pressed}
      transition={spring}
      onPointerDown={(e) => {
        if (!disabled && e.button === 0) haptic.tap()
      }}
      onClick={onClick}
    >
      {icon}
    </m.button>
  )
}

type CheckProps = {
  checked: boolean
  disabled?: boolean
  'aria-label': string
  /** md — 24px (дела, состав, кейсы), sm — 18px (люди в событии). */
  size?: 'md' | 'sm'
} & (
  | { readOnly?: false; onChange: (checked: boolean) => void }
  /** Только показывает отметку: без `input`, картинка с `aria-label`. */
  | { readOnly: true; onChange?: never }
)

const CHECK_SIZE = {
  // вход 44×44 по центру круга: (44 − 24) / 2 = 10px, (44 − 18) / 2 = 13px
  md: { box: 'size-6', hit: '-top-2.5 -left-2.5', icon: 16 },
  sm: { box: 'size-4.5', hit: '-top-3.25 -left-3.25', icon: 12 },
} as const

/** Галочка: одна на всё приложение. Отмеченная — круг чернилами, не красный. */
export function Check({ checked, disabled, 'aria-label': ariaLabel, size = 'md', ...rest }: CheckProps) {
  const sz = CHECK_SIZE[size]
  const circle = `pointer-events-none inline-flex ${sz.box} items-center justify-center rounded-full border-2 ${
    checked ? 'border-ink bg-ink text-bg' : 'border-rule bg-transparent text-transparent'
  }`
  if (rest.readOnly) {
    return (
      <span role="img" aria-label={ariaLabel} className={`inline-flex ${sz.box} shrink-0`}>
        <span aria-hidden="true" className={circle}>
          <IconCheck width={sz.icon} height={sz.icon} />
        </span>
      </span>
    )
  }
  const { onChange } = rest
  return (
    <span className={`relative inline-flex ${sz.box} shrink-0`}>
      {/* настоящий чекбокс шире круга: 44×44 вокруг него, круг остаётся 24 (18) px */}
      <input
        type="checkbox"
        className={`peer absolute ${sz.hit} m-0 size-11 cursor-pointer opacity-0 disabled:cursor-default`}
        checked={checked}
        disabled={disabled}
        aria-label={ariaLabel}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span
        aria-hidden="true"
        className={`${circle} peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ink`}
      >
        <IconCheck width={sz.icon} height={sz.icon} />
      </span>
    </span>
  )
}

/** Переключатель булевой настройки: дорожка чернилами, когда включён; `tick` на смену. */
export function Switch({
  checked,
  onChange,
  disabled,
  'aria-label': ariaLabel,
  'aria-describedby': describedBy,
}: {
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  'aria-label': string
  /** id подписи под настройкой («Продублируем в чат команды»). */
  'aria-describedby'?: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      aria-describedby={describedBy}
      disabled={disabled}
      className="inline-flex h-11 shrink-0 items-center rounded-(--radius-pill) disabled:opacity-50"
      onClick={() => {
        haptic.tick()
        onChange(!checked)
      }}
    >
      <span
        data-track
        aria-hidden="true"
        className={`relative inline-flex h-7.75 w-12.75 rounded-(--radius-pill) p-0.5 transition-colors duration-(--dur-micro) motion-reduce:transition-none ${
          checked ? 'bg-ink' : 'bg-fill'
        }`}
      >
        <span
          data-knob
          className={`size-6.75 rounded-full bg-thumb shadow-(--shadow-thumb) transition-transform duration-(--dur-micro) ease-out motion-reduce:transition-none ${
            checked ? 'translate-x-5' : 'translate-x-0'
          }`}
        />
      </span>
    </button>
  )
}

/** Тона чипов — спека §1.7. Красный только у дедлайна, и тот — мягкий. */
const CHIP_LOOK: Record<ChipTone, string> = {
  neutral: 'bg-fill text-ink-2',
  strong: 'bg-ink text-bg',
  muted: 'bg-fill text-muted',
  deadline: 'bg-accent-soft text-accent-text',
  ai: 'bg-ai-soft text-ai',
}

/** Чип состояния или факта. `dot` — цвет точки (принадлежность команде):
 *  `dot="var(--color-team-3)"`. */
export function Chip({ tone = 'neutral', dot, children }: { tone?: ChipTone; dot?: string; children: ReactNode }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-(--radius-pill) px-2.5 py-0.5 text-sm font-medium ${CHIP_LOOK[tone]}`}
    >
      {dot && <span data-dot aria-hidden="true" className="size-2 shrink-0 rounded-full" style={{ background: dot }} />}
      {children}
    </span>
  )
}

/** Чип статуса регистрации хака (`regChip`): «в архиве», «закрывается скоро», «регистрация до …»
 *  (`short` — «до …», для карточки Пула). */
export function RegStatusChip({ hack, now, short = false }: { hack: Parameters<typeof regChip>[0]; now: Date; short?: boolean }) {
  const chip = regChip(hack, now, short)
  return <Chip tone={chip.tone}>{chip.text}</Chip>
}

type SegmentOption<T> = {
  value: T
  label: string
  /** Недоступный вариант: `aria-disabled`, не выбирается; `reason` — подпись под сегментом. */
  disabled?: boolean
  reason?: string
}

/** Переключатель вида: дорожка `fill`, выбранный — ползунок `thumb`, не красный. Ползунок
 *  переезжает (`layoutId` свой на экземпляр), при reduced-motion — сразу на месте.
 *  `aria-pressed` у выбранного, тик хаптики на смену. `block` — во всю ширину, равные сегменты. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  block = false,
}: {
  label: string
  value: T
  options: readonly SegmentOption<T>[]
  onChange: (v: T) => void
  block?: boolean
}) {
  const reduced = useReducedMotion()
  const id = useId()
  const reasons = options.filter((o) => o.disabled && o.reason)
  const group = (
      <div
        role="group"
        aria-label={label}
        className={`${block ? 'flex w-full' : 'inline-flex'} rounded-(--radius-pill) bg-fill p-0.5`}
      >
        {options.map((o, i) => {
          const on = o.value === value
          return (
            <m.button
              key={o.value}
              type="button"
              className={`relative min-h-11 rounded-(--radius-pill) px-4 text-subhead ${block ? 'flex-1' : ''} ${
                on ? 'font-semibold text-ink' : 'font-medium text-ink-2'
              } ${o.disabled ? 'opacity-50' : ''}`}
              aria-pressed={on}
              aria-disabled={o.disabled || undefined}
              aria-describedby={o.disabled && o.reason ? `${id}-r${i}` : undefined}
              whileTap={reduced || o.disabled ? undefined : pressed}
              transition={spring}
              onClick={() => {
                if (on || o.disabled) return
                haptic.tick()
                onChange(o.value)
              }}
            >
              {on && (
                <m.span
                  data-thumb
                  aria-hidden="true"
                  layoutId={`${id}-thumb`}
                  className="absolute inset-0 rounded-(--radius-pill) bg-thumb shadow-(--shadow-thumb)"
                  transition={reduced ? { duration: 0 } : thumbSpring}
                />
              )}
              <span className="relative">{o.label}</span>
            </m.button>
          )
        })}
      </div>
  )
  if (reasons.length === 0) return group
  return (
    <div className={block ? 'w-full' : 'inline-block'}>
      {group}
      {reasons.map((o) => (
        <p key={o.value} id={`${id}-r${options.indexOf(o)}`} className="mt-1.5 mb-0 text-footnote text-muted">
          {o.reason}
        </p>
      ))}
    </div>
  )
}

type TitleProps = {
  children: ReactNode
  /** Текст компактного заголовка в шапке; по умолчанию — `children`, если это строка. */
  compact?: string
}

const compactOf = ({ children, compact }: TitleProps) => compact ?? (typeof children === 'string' ? children : null)

/** Заголовок корневой вкладки («Пул», «Команды», …): `text-display`; ушёл под шапку — его текст
 *  появляется в ней (`useScreenTitle`). */
export function ScreenTitle(props: TitleProps) {
  const ref = useRef<HTMLHeadingElement>(null)
  useScreenTitle(compactOf(props), ref)
  return (
    <h1 ref={ref} className="m-0 text-display">
      {props.children}
    </h1>
  )
}

/** Заголовок детального экрана (хак, команда, участие): `text-title-1`, не больше 4 строк. */
export function DetailTitle(props: TitleProps) {
  const ref = useRef<HTMLHeadingElement>(null)
  useScreenTitle(compactOf(props), ref)
  return (
    <h1 ref={ref} className="m-0 line-clamp-4 text-title-1">
      {props.children}
    </h1>
  )
}

/** Заголовок шторки (хак в шторке, подтверждение, пикер): `text-title-2`, не больше 4 строк. */
export function SheetTitle({ children, id }: { children: ReactNode; id?: string }) {
  return (
    <h2 id={id} className="m-0 line-clamp-4 text-title-2">
      {children}
    </h2>
  )
}

/** Строка над заголовком: чья это вещь («Байтовые волки»), с точкой цвета команды
 *  (`dot="var(--color-team-0)"`). */
export function Overline({ children, dot }: { children: ReactNode; dot?: string }) {
  return (
    <p className="m-0 mb-0.5 flex items-center gap-1.5 text-subhead text-muted">
      {dot && <span data-dot aria-hidden="true" className="size-2.25 shrink-0 rounded-full" style={{ background: dot }} />}
      <span className="min-w-0 truncate">{children}</span>
    </p>
  )
}

/** Полоса-герой «Дел»: карточка `--radius-card` цвета `band` с линиями чертежа и кругом под
 *  секундомером. Под шапкой экрана, а не под статус-баром: верх экрана всегда цвета фона. */
export function Band({ children }: { children: ReactNode }) {
  return (
    <div className="relative overflow-hidden rounded-(--radius-card) bg-band px-4.5 pt-4.5 pb-4 text-band-ink shadow-(--shadow-lift)">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            'linear-gradient(var(--color-band-line), var(--color-band-line)) 0 64% / 100% 1px no-repeat, linear-gradient(var(--color-band-line), var(--color-band-line)) 62% 0 / 1px 100% no-repeat',
        }}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -right-6 top-4 size-[170px] rounded-full border border-(--color-band-line)"
      />
      <div className="relative">{children}</div>
    </div>
  )
}

/** Что поле раздаёт вложенному контролу (render-prop `Field`). */
export type FieldControl = {
  id: string
  /** id подсказки и ошибки через пробел — в `aria-describedby`. */
  describedBy: string | undefined
  /** true при ошибке — в `aria-invalid`. */
  invalid: true | undefined
}

type FieldProps = {
  label: string
  badge?: ReactNode
  /** Подсказка под полем (`text-footnote` muted). */
  hint?: ReactNode
  /** Ошибка под полем — мягким красным; контрол получает `aria-invalid`. */
  error?: ReactNode
  /** Обычные потомки оборачиваются в `<label>`; функция получает `id`/`describedBy`/`invalid`,
   *  и подпись связывается с контролом через `htmlFor`. */
  children: ReactNode | ((control: FieldControl) => ReactNode)
}

/** Поле формы: подпись `text-footnote` 600, контрол, подсказка и ошибка под ним.
 *  `badge` (например, «✦ ИИ») стоит вне `<label>`: имя поля остаётся `label`. */
export function Field({ label, badge, hint, error, children }: FieldProps) {
  const id = useId()
  const hintId = `${id}-hint`
  const errorId = `${id}-error`
  const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(' ') || undefined
  const caption = `mb-1.5 block text-footnote font-semibold text-muted ${badge ? 'pr-24' : ''}`
  return (
    <div className="relative mb-2" data-field>
      {typeof children === 'function' ? (
        <>
          <label htmlFor={id} className={caption}>
            {label}
          </label>
          {children({ id, describedBy, invalid: error ? true : undefined })}
        </>
      ) : (
        <label className="block">
          <span className={caption}>{label}</span>
          {children}
        </label>
      )}
      {hint && (
        <p id={hintId} className="mt-1.5 mb-0 text-footnote text-muted">
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId} className="mt-1.5 mb-0 text-footnote text-accent-text">
          {error}
        </p>
      )}
      {badge && <span className="absolute top-0 right-0">{badge}</span>}
    </div>
  )
}

/** Метка поля импорта: «✦ ИИ» (пришло от ИИ) или «вручную» (ИИ не нашёл). `✦` не читается
 *  вслух; у поля вместо «ИИ» звучит «заполнено ИИ», а `plain` (в тексте подсказки) — просто «ИИ». */
export function FillBadge({ ai, plain = false }: { ai: boolean; plain?: boolean }) {
  const look = ai ? 'bg-ai-soft text-ai' : 'bg-bg text-muted border border-rule'
  return (
    <span className={`inline-flex items-center rounded-(--radius-pill) px-2 py-0.5 text-xs font-bold whitespace-nowrap ${look}`}>
      {ai && plain ? (
        <>
          <span aria-hidden="true">✦ </span>ИИ
        </>
      ) : ai ? (
        <>
          <span aria-hidden="true">✦ ИИ</span>
          <span className="sr-only">заполнено ИИ</span>
        </>
      ) : (
        'вручную'
      )}
    </span>
  )
}

/** Поле ввода: радиус `--radius-control`, высота от 48 (`min-h-12`, не фиксированная — textarea
 *  растёт), фон `surface` — и на фоне экрана, и на фоне шторки. */
export const inputCls =
  'w-full min-h-12 rounded-(--radius-control) border border-rule bg-surface px-3.5 py-2.5 text-body text-ink'
