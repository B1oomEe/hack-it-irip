import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useId, useRef, useState } from 'react'
import { api } from '../api/client'
import type { components } from '../api/schema'
import { EmptyState, ErrorState, InlineError, ListSkeleton, Skeleton, useToast } from '../components/feedback'
import { IconAdmin, IconLink, IconMore, IconSearch } from '../components/icons'
import { Avatar, List, Row, SearchField } from '../components/list'
import Sheet, { SheetFooter, useSheet } from '../components/Sheet'
import { ActionSheet, ConfirmSheet, SheetHeader } from '../components/sheets'
import { Button, Field, IconButton, ScreenTitle, inputCls } from '../components/ui'
import { unwrap, useMe } from '../lib/api'
import { haptic } from '../lib/haptics'
import { SEARCH_MIN, matches } from '../lib/search'
import { useBackButton } from '../lib/telegram'
import ReviewDeck from './ReviewDeck'
import ReviewQueue from './ReviewQueue'

type User = components['schemas']['UserOut']

const TITLE = 'Админка'
const WHITELIST = 'Вайтлист'
const ADD_USER = 'Добавить по @username'
const USERNAME = '@username'
const ADD = 'Добавить'
const INVITE_LINK = 'Ссылка-приглашение'
const COPY = 'Скопировать'
const COPIED = 'Скопировано'
const COPY_FAILED = 'Не получилось скопировать ссылку.'
const RETRY = 'Повторить'
const SELF = 'это вы'
const DEACTIVATE = 'Деактивировать'
const SEARCH = 'Имя или @username'
const NOT_FOUND = { title: 'Ничего не нашли', text: 'Попробуйте другое слово.' }
const NO_ACCESS = { title: 'Нет доступа', text: 'Раздел только для суперадмина.' }

/** Подтверждение деактивации (спека §5). */
const CONFIRM = {
  title: (name: string) => `Деактивировать ${name}?`,
  text: 'Доступ к мини-аппу и боту пропадёт, история останется.',
  confirmLabel: DEACTIVATE,
}

/** Добавить в вайтлист по @username: поле, «Добавить» закреплённым низом, ошибка над ней. */
function AddUserSheet({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient()
  const [username, setUsername] = useState('')
  const [saved, setSaved] = useState(false)
  const name = username.trim().replace(/^@+/, '').trim()
  const add = useMutation({
    mutationFn: async () => unwrap(await api.POST('/api/admin/users', { body: { username: name } }), 'Не удалось добавить'),
    onSuccess: () => {
      haptic.success()
      qc.invalidateQueries({ queryKey: ['users'] })
      setSaved(true)
    },
  })
  return (
    <Sheet label={ADD_USER} size="auto" dirty={!saved && name !== ''} locked={add.isPending} onClose={onClose}>
      <AddUserBody username={username} setUsername={setUsername} empty={name === ''} saved={saved} add={add} />
    </Sheet>
  )
}

function AddUserBody({
  username,
  setUsername,
  empty,
  saved,
  add,
}: {
  username: string
  setUsername: (v: string) => void
  empty: boolean
  saved: boolean
  add: { mutate: () => void; isPending: boolean; error: unknown }
}) {
  const { close } = useSheet()
  const formId = useId()
  // закрыть — после того как шторка увидела снятый `dirty`
  useEffect(() => {
    if (saved) close()
  }, [saved, close])
  return (
    <>
      <SheetHeader title={ADD_USER} />
      <form
        id={formId}
        noValidate
        className="pt-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (!empty && !add.isPending) add.mutate()
        }}
      >
        <Field label={USERNAME}>
          {({ id, describedBy }) => (
            <input
              id={id}
              aria-describedby={describedBy}
              className={inputCls}
              autoCapitalize="none"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="done"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
          )}
        </Field>
      </form>
      <SheetFooter error={add.error}>
        <Button type="submit" form={formId} variant="primary" size="lg" block disabled={empty} pending={add.isPending}>
          {ADD}
        </Button>
      </SheetFooter>
    </>
  )
}

/** Ссылка-приглашение: создаётся при открытии, показана моноширинно, «Скопировать» → тост. */
function InviteLinkSheet({ onClose }: { onClose: () => void }) {
  return (
    <Sheet label={INVITE_LINK} size="auto" onClose={onClose}>
      <InviteLinkBody />
    </Sheet>
  )
}

function InviteLinkBody() {
  const { close } = useSheet()
  const toast = useToast()
  const invite = useMutation({
    mutationFn: async () => unwrap(await api.POST('/api/admin/invite-links'), 'Не удалось создать ссылку'),
  })
  const { mutate } = invite
  // одна ссылка на открытие: StrictMode повторяет эффект, ref — нет
  const started = useRef(false)
  useEffect(() => {
    if (started.current) return
    started.current = true
    mutate()
  }, [mutate])
  const url = invite.data?.url

  const copy = async () => {
    if (!url) return
    try {
      await navigator.clipboard.writeText(url)
      haptic.success()
      toast.show({ kind: 'info', text: COPIED })
      close()
    } catch {
      toast.show({ kind: 'error', text: COPY_FAILED })
    }
  }

  return (
    <>
      <SheetHeader title={INVITE_LINK} />
      <div className="pt-2">
        {url ? (
          <code className="block rounded-(--radius-control) bg-fill px-3.5 py-3 font-mono text-subhead break-all text-ink select-all">
            {url}
          </code>
        ) : invite.isError ? null : (
          <div aria-busy="true" className="rounded-(--radius-control) bg-fill px-3.5 py-3.5">
            <span className="sr-only">Создаём ссылку…</span>
            <Skeleton className="h-4 w-4/5 rounded-full" />
          </div>
        )}
      </div>
      <SheetFooter error={invite.error}>
        {invite.isError ? (
          <Button variant="primary" size="lg" block onClick={() => invite.mutate()}>
            {RETRY}
          </Button>
        ) : (
          <Button variant="primary" size="lg" block disabled={!url} pending={invite.isPending} onClick={() => void copy()}>
            {COPY}
          </Button>
        )}
      </SheetFooter>
    </>
  )
}

/** Вайтлист: строки «＋ Добавить по @username» и «Ссылка-приглашение», ниже — люди группой
 *  (поиск, когда их больше `SEARCH_MIN`); у каждого, кроме себя, «⋯» → «Деактивировать». */
function Whitelist({ selfId }: { selfId: number }) {
  const qc = useQueryClient()
  const [q, setQ] = useState('')
  const [adding, setAdding] = useState(false)
  const [linking, setLinking] = useState(false)
  const [menu, setMenu] = useState<User | null>(null)
  const [confirm, setConfirm] = useState<User | null>(null)
  const users = useQuery({
    queryKey: ['users'],
    queryFn: async () => unwrap(await api.GET('/api/users'), 'Не удалось загрузить пользователей'),
  })
  const deactivate = useMutation({
    mutationFn: async (id: number) => {
      unwrap(await api.DELETE('/api/admin/users/{user_id}', { params: { path: { user_id: id } } }), 'Не удалось деактивировать')
    },
    onSuccess: () => {
      haptic.success()
      setConfirm(null)
      qc.invalidateQueries({ queryKey: ['users'] })
    },
  })

  const all = users.data ?? []
  // поиск — только когда поле видно: короткий список не фильтруется невидимым запросом
  const searchable = all.length > SEARCH_MIN
  const shown = searchable ? all.filter((u) => matches(q, u.display_name, u.username)) : all

  let people
  if (users.isPending) people = <ListSkeleton rows={4} avatar />
  else if (users.error)
    people = (
      <div className="mt-6">
        <InlineError error={users.error} />
      </div>
    )
  else
    people = (
      <List
        aria-label="Пользователи"
        search={searchable && <SearchField value={q} onChange={setQ} placeholder={SEARCH} />}
        empty={
          shown.length === 0 &&
          q !== '' && (
            <EmptyState
              icon={<IconSearch />}
              {...NOT_FOUND}
              action={{ label: 'Сбросить поиск', variant: 'secondary', onClick: () => setQ('') }}
            />
          )
        }
      >
        {shown.map((u) => (
          <Row
            key={u.id}
            leading={<Avatar name={u.display_name} />}
            title={u.display_name}
            // имя по умолчанию — сам username: второй раз его не показываем (как на Витрине)
            subtitle={u.username && u.display_name.replace(/^@/, '') !== u.username ? `@${u.username}` : undefined}
            trailing={
              u.id === selfId ? (
                SELF
              ) : (
                <IconButton label={`Действия: ${u.display_name}`} icon={<IconMore />} onClick={() => setMenu(u)} />
              )
            }
          />
        ))}
      </List>
    )

  return (
    <>
      <List title={WHITELIST}>
        <Row tone="action" title={ADD_USER} onClick={() => setAdding(true)} />
        <Row leading={<IconLink width={24} height={24} />} title={INVITE_LINK} chevron onClick={() => setLinking(true)} />
      </List>
      {people}

      <ActionSheet
        open={menu !== null}
        title={menu?.display_name}
        actions={
          menu
            ? [
                {
                  label: DEACTIVATE,
                  'aria-label': `${DEACTIVATE} ${menu.display_name}`,
                  destructive: true,
                  onSelect: () => setConfirm(menu),
                },
              ]
            : []
        }
        onClose={() => setMenu(null)}
      />
      {confirm && (
        <ConfirmSheet
          open
          title={CONFIRM.title(confirm.display_name)}
          text={CONFIRM.text}
          confirmLabel={CONFIRM.confirmLabel}
          pending={deactivate.isPending}
          error={deactivate.error}
          onConfirm={() => deactivate.mutate(confirm.id)}
          onCancel={() => {
            setConfirm(null)
            deactivate.reset()
          }}
        />
      )}
      {adding && <AddUserSheet onClose={() => setAdding(false)} />}
      {linking && <InviteLinkSheet onClose={() => setLinking(false)} />}
    </>
  )
}

/** Админка: самое частое — колода «На ревью» — первой, потом вайтлист, потом «Каталог». */
export default function Admin() {
  useBackButton(null)
  const me = useMe()
  return (
    <section>
      <ScreenTitle>{TITLE}</ScreenTitle>
      {me.isPending && <ListSkeleton rows={4} />}
      {me.error && <ErrorState title="Не удалось загрузить профиль" error={me.error} onRetry={() => void me.refetch()} />}
      {me.data && !me.data.is_superadmin && <EmptyState icon={<IconAdmin />} {...NO_ACCESS} />}
      {me.data?.is_superadmin && (
        <>
          <ReviewDeck />
          <Whitelist selfId={me.data.user.id} />
          <ReviewQueue />
        </>
      )}
    </section>
  )
}
