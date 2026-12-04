import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { api, fetchKeepalive } from '../api/client'
import type { components } from '../api/schema'
import { humanError, unwrap } from '../lib/api'
import { useDeferredAction } from '../lib/defer'
import { formatMsk, withScheme } from '../lib/format'
import { haptic } from '../lib/haptics'
import { useToast } from './feedback'
import { IconFlag, IconLink, IconMore } from './icons'
import { List, Row } from './list'
import { Textarea } from './pickers'
import Sheet, { SheetFooter, useSheet } from './Sheet'
import { ActionSheet, SheetHeader } from './sheets'
import { Button, Field, IconButton, Segmented, Switch, inputCls } from './ui'

type Note = components['schemas']['NoteView']
type Kind = 'link' | 'note'

const LINKS = 'Ссылки'
const NOTES = 'Заметки'
const ADD: Record<Kind, string> = { link: 'Добавить ссылку', note: 'Добавить заметку' }
const EMPTY: Record<Kind, string> = {
  link: 'Пока пусто — добавьте репозиторий, макеты или презентацию.',
  note: 'Пока пусто — сюда удобно складывать договорённости.',
}
const DELETED: Record<Kind, string> = { link: 'Ссылка удалена', note: 'Заметка удалена' }
const COPY = 'Скопировать ссылку'
const COPIED = 'Скопировано'
const COPY_FAILED = 'Не получилось скопировать ссылку.'
const DELETE = 'Удалить'
const MORE = 'ещё'
const IMPORTANT = 'Важное'
const KIND_SEGMENT = 'Что добавить'
const KIND_OPTIONS = [
  { value: 'link', label: 'Ссылка' },
  { value: 'note', label: 'Заметка' },
] as const
const ADDRESS = 'Адрес'
const ADDRESS_PLACEHOLDER = 'https://'
const LINK_TITLE = 'Название — необязательно'
const TEXT = 'Текст'
const HINT_CHAT = 'Продублируем в чат команды'
const HINT_NO_CHAT = 'Чат не привязан — заметка останется только здесь'
const SAVE = 'Сохранить'

/** Домен для подзаголовка ссылки: «github.com», а не рваный URL целиком. */
function hostOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, '') || url
  } catch {
    return url
  }
}

/** Путь ссылки без названия — подзаголовком под доменом («team/repo»), чтобы две ссылки на один
 *  сайт различались; корень сайта — без подзаголовка. */
function pathOf(url: string): string {
  try {
    const u = new URL(url)
    return `${u.pathname}${u.search}`.replace(/^\/+|\/+$/g, '')
  } catch {
    return ''
  }
}

/** Имя записи для меню «⋯»: название или домен ссылки, начало первой строки заметки. */
function nameOf(n: Note): string {
  if (n.kind === 'link') return n.title || hostOf(n.url ?? '')
  const line = (n.text ?? '').trim().split('\n')[0]
  return line.length > 40 ? `${line.slice(0, 40).trimEnd()}…` : line
}

/** Флажок «важное» в начале строки — иконка чернилами, не чип. */
function Flag() {
  return (
    <span role="img" aria-label={IMPORTANT} className="mt-0.5 inline-flex shrink-0 text-ink">
      <IconFlag width={18} height={18} />
    </span>
  )
}

const URL_RE = /(https?:\/\/[^\s]+)/g

/** Адреса в тексте заметки — обычные подчёркнутые ссылки (спека §1.4), знаки в конце — текстом. */
function linkify(text: string): ReactNode[] {
  return text.split(URL_RE).flatMap((part, i) => {
    if (i % 2 === 0) return part ? [part] : []
    const href = part.replace(/[.,;:!?)»]+$/, '')
    const tail = part.slice(href.length)
    return [
      <a key={i} href={href} target="_blank" rel="noopener noreferrer" className="text-ink underline underline-offset-2">
        {href}
      </a>,
      ...(tail ? [tail] : []),
    ]
  })
}

/** Текст заметки: до 4 строк, «ещё» раскрывает целиком (кнопка — только если текст обрезан). */
function NoteText({ note }: { note: Note }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [open, setOpen] = useState(false)
  const [clipped, setClipped] = useState(false)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || open) return
    const check = () => setClipped(el.scrollHeight > el.clientHeight + 1)
    check()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(check)
    ro.observe(el)
    return () => ro.disconnect()
  }, [open, note.text])
  return (
    <>
      <span className="flex gap-2">
        {note.important && <Flag />}
        <span
          ref={ref}
          // line-clamp сам задаёт display (-webkit-box): `block` рядом его перебил бы
          className={`min-w-0 text-body break-words whitespace-pre-line text-ink ${open ? 'block' : 'line-clamp-4'}`}
        >
          {linkify(note.text ?? '')}
        </span>
      </span>
      {clipped && !open && (
        <Button variant="tertiary" size="sm" className="-ml-3" onClick={() => setOpen(true)}>
          {MORE}
        </Button>
      )}
    </>
  )
}

/**
 * Ссылки и заметки участия (спека §2, «Участие»): две группы строк. Ссылка открывается тапом,
 * подзаголовок — домен; заметка — до 4 строк с «ещё», автор и дата. «⋯» — только у тех, что
 * можно удалить (автор или капитан): «Скопировать ссылку», «Удалить» с тостом «Вернуть»
 * (запрос — когда тост закрылся). Последняя строка группы — «＋ Добавить …» → `AddNoteSheet`.
 */
export default function Notes({
  partId,
  notes,
  meId,
  canManage,
  hasChat,
}: {
  partId: number
  notes: Note[]
  meId: number
  canManage: boolean
  /** Привязан ли чат команды: от этого подпись у «Важное». */
  hasChat: boolean
}) {
  const qc = useQueryClient()
  const toast = useToast()
  const defer = useDeferredAction()
  const [adding, setAdding] = useState<Kind | null>(null)
  const [menu, setMenu] = useState<Note | null>(null)
  // удалённые, чей запрос ещё ждёт тоста «Вернуть»
  const [hidden, setHidden] = useState<ReadonlySet<number>>(() => new Set())

  const unhide = (id: number) =>
    setHidden((s) => {
      const next = new Set(s)
      next.delete(id)
      return next
    })

  const remove = async (id: number) => {
    try {
      unwrap(await api.DELETE('/api/notes/{note_id}', { params: { path: { note_id: id } } }), 'Не удалось удалить')
    } catch (e) {
      unhide(id)
      toast.show({ kind: 'error', text: humanError(e) })
    }
    qc.invalidateQueries({ queryKey: ['participation', partId] })
  }

  const askDelete = (n: Note) =>
    defer({
      key: `note-${n.id}`,
      text: DELETED[n.kind],
      hide: () => setHidden((s) => new Set(s).add(n.id)),
      restore: () => unhide(n.id),
      commit: () => void remove(n.id),
      commitKeepalive: () => {
        fetchKeepalive('DELETE', `/api/notes/${n.id}`).catch(() => {})
      },
    })

  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url)
      toast.show({ kind: 'info', text: COPIED })
    } catch {
      toast.show({ kind: 'error', text: COPY_FAILED })
    }
  }

  // с названием — домен; без названия домен уже в заголовке, ниже — путь
  const linkSub = (n: Note) => {
    const sub = n.title ? hostOf(n.url ?? '') : pathOf(n.url ?? '')
    return sub ? <span className="block truncate">{sub}</span> : undefined
  }
  const shown = notes.filter((n) => !hidden.has(n.id))
  const links = shown.filter((n) => n.kind === 'link')
  const texts = shown.filter((n) => n.kind === 'note')
  const more = (n: Note) =>
    n.author.id === meId || canManage ? (
      <IconButton label={`Ещё: ${nameOf(n)}`} icon={<IconMore />} onClick={() => setMenu(n)} />
    ) : null

  return (
    <>
      <List title={LINKS} footer={links.length === 0 ? EMPTY.link : undefined}>
        {links.map((n) => (
          <Row
            key={n.id}
            href={n.url ?? undefined}
            wrap
            leading={<IconLink width={24} height={24} />}
            title={
              <span className="flex gap-2">
                {n.important && <Flag />}
                <span className="block min-w-0 truncate">{nameOf(n)}</span>
              </span>
            }
            subtitle={linkSub(n)}
            accessory={more(n)}
          />
        ))}
        <Row tone="action" title={ADD.link} aria-label={ADD.link} onClick={() => setAdding('link')} />
      </List>
      <List title={NOTES} footer={texts.length === 0 ? EMPTY.note : undefined}>
        {texts.map((n) => (
          <Row
            key={n.id}
            wrap
            title={<NoteText note={n} />}
            subtitle={
              <>
                {n.author.display_name}{' '}
                <span data-num className="ml-1 tabular-nums">
                  {formatMsk(n.created_at)}
                </span>
              </>
            }
            trailing={more(n)}
          />
        ))}
        <Row tone="action" title={ADD.note} aria-label={ADD.note} onClick={() => setAdding('note')} />
      </List>

      <ActionSheet
        open={menu !== null}
        title={menu ? nameOf(menu) : undefined}
        actions={
          menu
            ? [
                ...(menu.kind === 'link' && menu.url ? [{ label: COPY, onSelect: () => void copy(menu.url!) }] : []),
                { label: DELETE, destructive: true, onSelect: () => askDelete(menu) },
              ]
            : []
        }
        onClose={() => setMenu(null)}
      />
      {adding && <AddNoteSheet partId={partId} kind={adding} hasChat={hasChat} onClose={() => setAdding(null)} />}
    </>
  )
}

type Draft = { kind: Kind; url: string; title: string; text: string; important: boolean }

/**
 * Добавить ссылку или заметку: шторка `auto`, сегмент «Ссылка / Заметка» (заголовок — по нему),
 * поля, «Важное» с подписью по наличию чата, «Сохранить» в закреплённом низу. Начатая запись —
 * `dirty`: закрыть без сохранения спросит. Сохранили — шторка уезжает, запись появляется в группе.
 */
export function AddNoteSheet({
  partId,
  kind,
  hasChat,
  onClose,
}: {
  partId: number
  kind: Kind
  hasChat: boolean
  onClose: () => void
}) {
  const qc = useQueryClient()
  const [d, setD] = useState<Draft>({ kind, url: '', title: '', text: '', important: false })
  const [saved, setSaved] = useState(false)
  const add = useMutation({
    mutationFn: async () =>
      unwrap(
        await api.POST('/api/participations/{part_id}/notes', {
          params: { path: { part_id: partId } },
          body:
            d.kind === 'link'
              ? { kind: 'link', url: withScheme(d.url), title: d.title.trim() || null, important: d.important }
              : { kind: 'note', text: d.text.trim(), important: d.important },
        }),
        'Не удалось добавить',
      ),
    onSuccess: () => {
      haptic.success()
      qc.invalidateQueries({ queryKey: ['participation', partId] })
      setSaved(true)
    },
  })
  const dirty = !saved && (d.url.trim() !== '' || d.title.trim() !== '' || d.text.trim() !== '')
  return (
    <Sheet label={ADD[d.kind]} size="auto" dirty={dirty} locked={add.isPending} onClose={onClose}>
      <AddNoteBody draft={d} setDraft={setD} hasChat={hasChat} saved={saved} add={add} />
    </Sheet>
  )
}

function AddNoteBody({
  draft: d,
  setDraft,
  hasChat,
  saved,
  add,
}: {
  draft: Draft
  setDraft: (f: (d: Draft) => Draft) => void
  hasChat: boolean
  saved: boolean
  add: { mutate: () => void; isPending: boolean; error: unknown }
}) {
  const { close } = useSheet()
  const formId = useId()
  const hintId = useId()
  // закрыть — после того как шторка увидела снятый `dirty`
  useEffect(() => {
    if (saved) close()
  }, [saved, close])
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((x) => ({ ...x, [k]: v }))
  const empty = d.kind === 'link' ? d.url.trim() === '' : d.text.trim() === ''
  return (
    <>
      <SheetHeader title={ADD[d.kind]} />
      <form
        id={formId}
        noValidate
        className="grid gap-3 pt-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (!empty && !add.isPending) add.mutate()
        }}
      >
        <Segmented block label={KIND_SEGMENT} value={d.kind} options={KIND_OPTIONS} onChange={(k) => set('kind', k)} />
        {d.kind === 'link' ? (
          <div>
            <Field label={ADDRESS}>
              {({ id, describedBy }) => (
                <input
                  id={id}
                  aria-describedby={describedBy}
                  className={inputCls}
                  type="url"
                  inputMode="url"
                  autoCapitalize="none"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={ADDRESS_PLACEHOLDER}
                  value={d.url}
                  onChange={(e) => set('url', e.target.value)}
                />
              )}
            </Field>
            <Field label={LINK_TITLE}>
              {({ id, describedBy }) => (
                <input
                  id={id}
                  aria-describedby={describedBy}
                  className={inputCls}
                  autoComplete="off"
                  maxLength={200}
                  value={d.title}
                  onChange={(e) => set('title', e.target.value)}
                />
              )}
            </Field>
          </div>
        ) : (
          <Field label={TEXT}>
            {({ id, describedBy }) => (
              <Textarea id={id} aria-describedby={describedBy} value={d.text} onChange={(v) => set('text', v)} />
            )}
          </Field>
        )}
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-body text-ink">{IMPORTANT}</div>
            <div id={hintId} className="mt-0.5 text-footnote text-muted">
              {hasChat ? HINT_CHAT : HINT_NO_CHAT}
            </div>
          </div>
          <Switch aria-label={IMPORTANT} aria-describedby={hintId} checked={d.important} onChange={(c) => set('important', c)} />
        </div>
      </form>
      <SheetFooter error={add.error}>
        <Button type="submit" form={formId} variant="primary" size="lg" block disabled={empty} pending={add.isPending}>
          {SAVE}
        </Button>
      </SheetFooter>
    </>
  )
}
