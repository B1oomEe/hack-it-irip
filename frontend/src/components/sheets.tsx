import { useEffect, useId, useRef } from 'react'
import { haptic } from '../lib/haptics'
import { List, Row } from './list'
import Sheet, { SheetFooter, useSheet } from './Sheet'
import { Button } from './ui'

/**
 * Шапка шторки-формы: «Отмена» слева (закрывает с анимацией, через `useSheet().close()`),
 * заголовок по центру. Прилипает к верху прокрутки шторки.
 */
export function SheetHeader({ title, cancelLabel = 'Отмена' }: { title: string; cancelLabel?: string }) {
  const { close } = useSheet()
  return (
    <div className="sticky top-0 z-10 -mx-2 mb-2 grid min-h-11 grid-cols-[1fr_auto_1fr] items-center gap-2 bg-sheet">
      <div className="justify-self-start">
        <Button variant="tertiary" size="sm" onClick={close}>
          {cancelLabel}
        </Button>
      </div>
      <h2 className="m-0 min-w-0 truncate text-center text-headline font-bold">{title}</h2>
      <span aria-hidden="true" />
    </div>
  )
}

const CANCEL = 'Отмена'
const ACTIONS = 'Действия'
type ConfirmProps = {
  open: boolean
  /** Вопрос: «Покинуть команду?». */
  title: string
  /** Последствия: что пропадёт, кто узнает, можно ли вернуть. */
  text: string
  /** Глагол действия: «Покинуть». */
  confirmLabel: string
  onConfirm: () => void
  /** Шторка закрылась без подтверждения (после анимации). */
  onCancel: () => void
  /** Запрос в пути: спиннер в кнопке, закрыть нельзя. */
  pending?: boolean
  /** Ошибка запроса — над кнопками. */
  error?: unknown
  /** «Отмена»; в защите правок — «Продолжить правку». */
  cancelLabel?: string
}

function ConfirmBody({
  title,
  text,
  textId,
  confirmLabel,
  onConfirm,
  pending,
  error,
  cancelLabel,
}: Omit<ConfirmProps, 'open' | 'onCancel'> & { textId: string }) {
  const { close } = useSheet()
  // предупреждение — один раз на открытие (дедуп хаптики гасит двойной эффект StrictMode)
  useEffect(() => haptic.warn(), [])
  return (
    <>
      <div className="grid gap-2.5 pt-1.5 pb-2">
        <h2 className="m-0 text-title-2 text-ink">{title}</h2>
        <p id={textId} className="m-0 text-body text-ink-2">
          {text}
        </p>
      </div>
      <SheetFooter error={error}>
        <Button variant="primary" size="lg" block pending={pending} onClick={onConfirm}>
          {confirmLabel}
        </Button>
        <Button variant="tertiary" size="lg" block disabled={pending} onClick={close}>
          {cancelLabel}
        </Button>
      </SheetFooter>
    </>
  )
}

/**
 * Подтверждение разрушительного действия (спека §1.13): шторка `auto`, вопрос, абзац
 * о последствиях, `primary lg` с глаголом и `tertiary lg` «Отмена». На открытие —
 * `haptic.warn()`. Пока `pending` — не закрывается ни свайпом, ни фоном, ни «Назад».
 * «Смонтирован = открыт»: закрыть — `open = false` (после успеха) или «Отмена» → `onCancel`.
 */
export function ConfirmSheet({ open, onCancel, pending = false, cancelLabel = CANCEL, ...body }: ConfirmProps) {
  const textId = useId()
  if (!open) return null
  return (
    <Sheet label={body.title} size="auto" role="alertdialog" describedBy={textId} locked={pending} onClose={onCancel}>
      <ConfirmBody {...body} textId={textId} pending={pending} cancelLabel={cancelLabel} />
    </Sheet>
  )
}

export type SheetAction = {
  label: string
  /** Красный текст: «Убрать из команды», «Удалить». */
  destructive?: boolean
  /** false — без «tap»: у пункта свой результатный импульс (`haptic.snooze()`). */
  haptic?: false
  /** Имя пункта для чтения с экрана, когда подпись без объекта: «Деактивировать Аня». */
  'aria-label'?: string
  onSelect: () => void
}

type ActionSheetProps = {
  open: boolean
  /** Чьё меню: «Аня», название заметки. Без него — «Действия». */
  title?: string
  actions: SheetAction[]
  onClose: () => void
}

function ActionRows({ title, actions, onPick }: Omit<ActionSheetProps, 'open' | 'onClose'> & { onPick: (a: SheetAction) => void }) {
  const { close } = useSheet()
  return (
    // группы шторки — вплотную под ручкой и с зазором 8px между собой
    <div className="grid gap-2 [&>section]:mt-0">
      {title && <h2 className="m-0 pb-1 text-center text-footnote font-semibold text-muted">{title}</h2>}
      <List aria-label={title ?? ACTIONS}>
        {actions.map((a) => (
          <Row
            key={a.label}
            title={a.label}
            tone={a.destructive ? 'destructive' : 'default'}
            center
            haptic={a.haptic !== false}
            aria-label={a['aria-label']}
            onClick={() => {
              onPick(a)
              close()
            }}
          />
        ))}
      </List>
      <List aria-label={CANCEL}>
        <Row title={CANCEL} center onClick={close} />
      </List>
    </div>
  )
}


/**
 * Меню «⋯» (спека §2): пункты строками, последняя группа — «Отмена». Выбранный пункт
 * выполняется, когда шторка уехала: следующая шторка (подтверждение) открывается уже
 * одна, со своим затемнением.
 */
export function ActionSheet({ open, title, actions, onClose }: ActionSheetProps) {
  const picked = useRef<SheetAction | null>(null)
  if (!open) return null
  return (
    <Sheet
      label={title ?? ACTIONS}
      size="auto"
      onClose={() => {
        const a = picked.current
        picked.current = null
        onClose()
        a?.onSelect()
      }}
    >
      <ActionRows
        title={title}
        actions={actions}
        onPick={(a) => {
          picked.current = a
        }}
      />
    </Sheet>
  )
}
